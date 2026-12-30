export const JAVA_MAJORS = [8, 16, 17, 21, 25] as const;

const JAVA_IMAGES: Record<number, string> = {
  8: 'eclipse-temurin:8-jre',
  16: 'bellsoft/liberica-openjre-debian:16',
  17: 'eclipse-temurin:17-jre',
  21: 'eclipse-temurin:21-jre',
  25: 'eclipse-temurin:25-jre',
};

export function isSupportedJava(major: number): boolean {
  return (JAVA_MAJORS as readonly number[]).includes(major);
}

/** Docker image used for a given Java major version. The user never installs Java manually. */
export function javaImageFor(major: number): string {
  const image = JAVA_IMAGES[major];
  if (!image) throw new Error(`Unsupported Java version: ${major}`);
  return image;
}

export function parseMcVersion(id: string): { major: number; minor: number; patch: number } | null {
  const m = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(id.trim());
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3] ?? 0) };
}

/**
 * Java requirement by Minecraft version:
 *  - 1.16.x and older  -> Java 8
 *  - 1.17.x            -> Java 16
 *  - 1.18 - 1.20.4     -> Java 17
 *  - 1.20.5 and newer  -> Java 21
 *  - 26.x and newer (post-1.21.11 versioning) -> Java 25, which Mojang's own metadata requires
 * Unknown / snapshot ids default to 21; for Vanilla the exact value from Mojang's version JSON
 * overrides this during installation.
 */
export function javaMajorFor(mcVersion: string): number {
  const v = parseMcVersion(mcVersion);
  if (!v) return 21;
  if (v.major > 1) return 25;
  if (v.minor < 17) return 8;
  if (v.minor === 17) return 16;
  if (v.minor === 18 || v.minor === 19) return 17;
  if (v.minor === 20) return v.patch <= 4 ? 17 : 21;
  return 21;
}

/** True when a Minecraft version needs the modern @args-file launch (Forge 1.17+ / NeoForge). */
export function usesModernForgeLaunch(mcVersion: string): boolean {
  const v = parseMcVersion(mcVersion);
  if (!v) return true;
  if (v.major > 1) return true;
  return v.minor >= 17;
}

export function javaLabel(major: number): string {
  return `Java ${major}`;
}
