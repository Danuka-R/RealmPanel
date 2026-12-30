// Generates the RealmPanel Android app icons (no external image libraries needed).
// Run with: node scripts/generate-icons.mjs
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(__dirname, '..', 'assets');
fs.mkdirSync(outDir, { recursive: true });

// ---------------------------------------------------------------- PNG encoder
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}
function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------------------------------------------------------------- geometry
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const mix = (a, b, t) => a + (b - a) * t;
const smooth = (edge0, edge1, x) => {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
};
const dist = (x, y, ax, ay, bx, by) => {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = x - ax;
  const wy = y - ay;
  const t = clamp((wx * vx + wy * vy) / (vx * vx + vy * vy), 0, 1);
  return Math.hypot(wx - vx * t, wy - vy * t);
};

// Hexagon (pointy top) vertices normalised to [-1, 1] around the centre.
const HEX = [0, 1, 2, 3, 4, 5].map((i) => {
  const a = (-90 + i * 60) * (Math.PI / 180);
  return [Math.cos(a), Math.sin(a)];
});

/**
 * Draws the RealmPanel hexagon logo into a supersampled buffer.
 * cx, cy: centre in pixels, r: hexagon radius in pixels. Returns {r,g,b,a} coverage style via callback.
 */
function shadeLogo(x, y, cx, cy, r, scale) {
  // Returns [alpha, r, g, b] for the logo shape at pixel (x, y), or null.
  const nx = (x - cx) / r;
  const ny = (y - cy) / r;
  const stroke = 0.105 / scale; // stroke half-ish width in normalised units
  const aa = 0.012 / scale;

  let dEdge = Infinity;
  for (let i = 0; i < 6; i++) {
    const a = HEX[i];
    const b = HEX[(i + 1) % 6];
    dEdge = Math.min(dEdge, dist(nx, ny, a[0], a[1], b[0], b[1]));
  }
  const outerAlpha = 1 - smooth(stroke - aa, stroke + aa, dEdge);

  // Inner struts: centre → top vertex, and centre → upper-left / upper-right (cube-like Y shape).
  const strutW = 0.075 / scale;
  let dStrut = dist(nx, ny, 0, 0, HEX[0][0], HEX[0][1]);
  dStrut = Math.min(dStrut, dist(nx, ny, 0, 0, HEX[2][0], HEX[2][1]));
  dStrut = Math.min(dStrut, dist(nx, ny, 0, 0, HEX[4][0], HEX[4][1]));
  // Only inside the hexagon.
  const innerAlpha = (1 - smooth(strutW - aa, strutW + aa, dStrut)) * 0.78;

  const dotR = 0.19;
  const dotD = Math.hypot(nx, ny);
  const dotAlpha = 1 - smooth(dotR - aa, dotR + aa, dotD);

  // Gradient from teal (#2dd4bf) at top-left to green (#059669) at bottom-right.
  const t = clamp((nx * 0.45 + ny * 0.55 + 1) / 2, 0, 1);
  let cr = mix(0x2d, 0x05, t);
  let cg = mix(0xd4, 0x96, t);
  let cb = mix(0xbf, 0x69, t);
  // Dot is brighter.
  if (dotAlpha > 0) {
    cr = mix(cr, 0x8f, dotAlpha);
    cg = mix(cg, 0xf7, dotAlpha);
    cb = mix(cb, 0xee, dotAlpha);
  }
  const alpha = Math.max(outerAlpha, innerAlpha, dotAlpha);
  if (alpha <= 0.001) return null;
  return [alpha, cr, cg, cb];
}

function render(size, { background, logoScale = 0.66, rounded = false }) {
  const SS = 3; // supersampling
  const buf = Buffer.alloc(size * size * 4);
  const cx = size / 2;
  const cy = size / 2;
  const r = (size / 2) * logoScale;
  const radius = size * 0.225;

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let aSum = 0;
      let bgCover = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const x = px + (sx + 0.5) / SS;
          const y = py + (sy + 0.5) / SS;

          let bgA = 1;
          let br = 0;
          let bgc = 0;
          let bb = 0;
          if (background) {
            if (rounded) {
              // Rounded square (signed distance).
              const qx = Math.abs(x - cx) - (size / 2 - radius);
              const qy = Math.abs(y - cy) - (size / 2 - radius);
              const sd = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
              bgA = 1 - smooth(-0.8, 0.8, sd);
            }
            if (bgA > 0) {
              const t = clamp((x / size) * 0.55 + (y / size) * 0.45, 0, 1);
              br = mix(0x12, 0x07, t);
              bgc = mix(0x22, 0x0f, t);
              bb = mix(0x3b, 0x1e, t);
              // subtle glow behind the logo
              const glow = Math.exp(-((x - cx) ** 2 + (y - cy) ** 2) / (2 * (size * 0.26) ** 2));
              br += 9 * glow;
              bgc += 34 * glow;
              bb += 30 * glow;
            }
          }
          bgCover += bgA;
          const visBgA = background ? bgA : 0;

          const logo = shadeLogo(x, y, cx, cy, r, 1);
          let la = 0;
          let lr = 0;
          let lg = 0;
          let lb = 0;
          if (logo) {
            la = logo[0];
            lr = logo[1];
            lg = logo[2];
            lb = logo[3];
          }
          // Composite logo over background (premultiplied accumulation).
          const outA = la + visBgA * (1 - la);
          const outR = lr * la + br * visBgA * (1 - la);
          const outG = lg * la + bgc * visBgA * (1 - la);
          const outB = lb * la + bb * visBgA * (1 - la);
          rSum += outR;
          gSum += outG;
          bSum += outB;
          aSum += outA;
        }
      }
      const n = SS * SS;
      const a = aSum / n;
      const i = (py * size + px) * 4;
      if (a <= 0.0001) {
        buf[i] = 0;
        buf[i + 1] = 0;
        buf[i + 2] = 0;
        buf[i + 3] = 0;
      } else {
        buf[i] = Math.round(clamp(rSum / aSum, 0, 255));
        buf[i + 1] = Math.round(clamp(gSum / aSum, 0, 255));
        buf[i + 2] = Math.round(clamp(bSum / aSum, 0, 255));
        buf[i + 3] = Math.round(clamp(a * 255, 0, 255));
      }
    }
  }
  return encodePng(size, size, buf);
}

fs.writeFileSync(path.join(outDir, 'icon.png'), render(1024, { background: true, rounded: true, logoScale: 0.56 }));
fs.writeFileSync(path.join(outDir, 'adaptive-icon.png'), render(1024, { background: false, logoScale: 0.42 }));
fs.writeFileSync(path.join(outDir, 'splash-icon.png'), render(512, { background: false, logoScale: 0.72 }));
console.log('Wrote assets/icon.png, assets/adaptive-icon.png, assets/splash-icon.png');
