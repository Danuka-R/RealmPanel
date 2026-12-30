import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';

const BCRYPT_ROUNDS = 12;

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  try {
    return await bcrypt.compare(password, hash);
  } catch {
    return false;
  }
}

export function sha256Hex(value: string | Buffer): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function generateToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

/** Loads the 32-byte encryption key from <dataDir>/secret.key, creating it (0600) on first run. */
export function loadOrCreateKey(dataDir: string): Buffer {
  fs.mkdirSync(dataDir, { recursive: true });
  const keyPath = path.join(dataDir, 'secret.key');
  if (fs.existsSync(keyPath)) {
    const raw = fs.readFileSync(keyPath, 'utf8').trim();
    const key = Buffer.from(raw, 'base64');
    if (key.length !== 32) throw new Error(`Invalid encryption key in ${keyPath}`);
    return key;
  }
  const key = crypto.randomBytes(32);
  fs.writeFileSync(keyPath, key.toString('base64') + '\n', { mode: 0o600 });
  return key;
}

/**
 * AES-256-GCM encryption for secrets stored in the database (Google OAuth tokens, client secret).
 * Format: enc:v1:<iv b64>:<auth tag b64>:<ciphertext b64>
 */
export class SecretBox {
  constructor(private readonly key: Buffer) {
    if (key.length !== 32) throw new Error('SecretBox requires a 32 byte key');
  }

  encrypt(plain: string): string {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `enc:v1:${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
  }

  decrypt(payload: string): string {
    const parts = payload.split(':');
    if (parts.length !== 5 || parts[0] !== 'enc' || parts[1] !== 'v1') {
      throw new Error('Unsupported secret format');
    }
    const iv = Buffer.from(parts[2]!, 'base64');
    const tag = Buffer.from(parts[3]!, 'base64');
    const data = Buffer.from(parts[4]!, 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  }

  static isEncrypted(value: string | null | undefined): boolean {
    return typeof value === 'string' && value.startsWith('enc:v1:');
  }

  /** Encrypts arbitrary bytes (used for encrypted backups). Format: "RPENC1" + iv(12) + tag(16) + ciphertext. */
  encryptBuffer(plain: Buffer): Buffer {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const enc = Buffer.concat([cipher.update(plain), cipher.final()]);
    return Buffer.concat([Buffer.from('RPENC1'), iv, cipher.getAuthTag(), enc]);
  }

  isEncryptedBuffer(payload: Buffer): boolean {
    return payload.length > 7 + 12 + 16 && payload.subarray(0, 6).toString('ascii') === 'RPENC1';
  }

  decryptBuffer(payload: Buffer): Buffer {
    if (!this.isEncryptedBuffer(payload)) throw new Error('Unsupported encrypted payload');
    const iv = payload.subarray(6, 18);
    const tag = payload.subarray(18, 34);
    const data = payload.subarray(34);
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]);
  }
}

const COMMON_PASSWORDS = new Set([
  'password', 'password1', 'password123', '1234567890', '12345678', '123456789', 'qwertyuiop', 'qwerty123',
  'letmein123', 'welcome123', 'admin12345', 'administrator', 'iloveyou1', 'minecraft123', 'realmpanel',
  'changeme123', 'passw0rd123', 'abc1234567', '1111111111', '0000000000',
]);

/** Password policy: 10-200 chars, upper + lower + digit, not a well-known password. */
export function validatePasswordStrength(password: string): string | null {
  if (typeof password !== 'string') return 'Password is required';
  if (password.length < 10) return 'Password must be at least 10 characters long';
  if (password.length > 200) return 'Password must be at most 200 characters long';
  if (!/[a-z]/.test(password)) return 'Password must contain a lowercase letter';
  if (!/[A-Z]/.test(password)) return 'Password must contain an uppercase letter';
  if (!/[0-9]/.test(password)) return 'Password must contain a digit';
  if (COMMON_PASSWORDS.has(password.toLowerCase())) return 'That password is too common, pick another one';
  return null;
}

export function validateUsername(username: string): string | null {
  if (typeof username !== 'string') return 'Username is required';
  if (!/^[A-Za-z0-9_.-]{3,32}$/.test(username)) {
    return 'Username must be 3-32 characters and contain only letters, numbers, dot, dash or underscore';
  }
  return null;
}
