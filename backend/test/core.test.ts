import { describe, expect, it } from 'vitest';
import { DEFAULT_REPO_URL, DEFAULT_UPDATE_URL, loadConfig } from '../src/config.js';
import { JAVA_MAJORS, isSupportedJava, javaImageFor, javaMajorFor, parseMcVersion, usesModernForgeLaunch } from '../src/minecraft/java.js';
import {
  applyPropertyUpdates,
  buildGeneratorSettings,
  buildServerProperties,
  levelTypeFor,
  parseFlatLayers,
  parseProperties,
  validateRawProperties,
} from '../src/minecraft/properties.js';
import { neoForgeMcVersion, parseForgeMetadata, parseNeoForgeVersions, isValidVersionString, versionDisplay } from '../src/minecraft/versions.js';
import { computeNextRun, isValidTime } from '../src/services/scheduler.js';
import { cleanLogLine, compareVersions, isPathInside, isValidPlayerName, sanitizeServerName, slugify, timestampForFile } from '../src/util.js';

describe('core helpers: Java mapping, version parsing, properties, scheduling and utilities', () => {
  it('maps Minecraft versions to the right Java major version', () => {
    const cases: Array<[string, number]> = [
      ['1.7.10', 8],
      ['1.8.9', 8],
      ['1.12.2', 8],
      ['1.16.5', 8],
      ['1.17', 16],
      ['1.17.1', 16],
      ['1.18', 17],
      ['1.18.2', 17],
      ['1.19.4', 17],
      ['1.20', 17],
      ['1.20.4', 17],
      ['1.20.5', 21],
      ['1.20.6', 21],
      ['1.21', 21],
      ['1.21.4', 21],
      ['1.21.11', 21],
      ['26.1', 25],
      ['26.1.2', 25],
      // Unknown/snapshot ids default to 21; Vanilla overrides from Mojang metadata during install.
      ['25w14a', 21],
      ['latest', 21],
    ];
    for (const [mc, java] of cases) expect(javaMajorFor(mc), mc).toBe(java);
    expect(parseMcVersion('1.21.11')).toEqual({ major: 1, minor: 21, patch: 11 });
    expect(parseMcVersion('26.1')).toEqual({ major: 26, minor: 1, patch: 0 });
    expect(parseMcVersion('snapshot')).toBeNull();
  });

  it('maps supported Java versions to Docker images and rejects anything else', () => {
    expect([...JAVA_MAJORS]).toEqual([8, 16, 17, 21, 25]);
    expect(javaImageFor(8)).toBe('eclipse-temurin:8-jre');
    expect(javaImageFor(16)).toBe('bellsoft/liberica-openjre-debian:16');
    expect(javaImageFor(17)).toBe('eclipse-temurin:17-jre');
    expect(javaImageFor(21)).toBe('eclipse-temurin:21-jre');
    expect(javaImageFor(25)).toBe('eclipse-temurin:25-jre');
    expect(isSupportedJava(21)).toBe(true);
    expect(isSupportedJava(11)).toBe(false);
    expect(isSupportedJava(0)).toBe(false);
    expect(() => javaImageFor(11)).toThrow(/Unsupported Java/);
  });

  it('decides between legacy and modern Forge launch modes', () => {
    expect(usesModernForgeLaunch('1.12.2')).toBe(false);
    expect(usesModernForgeLaunch('1.16.5')).toBe(false);
    expect(usesModernForgeLaunch('1.17')).toBe(true);
    expect(usesModernForgeLaunch('1.21.11')).toBe(true);
    expect(usesModernForgeLaunch('26.1')).toBe(true);
    expect(usesModernForgeLaunch('weird')).toBe(true);
  });

  it('maps NeoForge loader versions back to Minecraft versions', () => {
    expect(neoForgeMcVersion('21.1.269')).toBe('1.21.1');
    expect(neoForgeMcVersion('21.4.10')).toBe('1.21.4');
    expect(neoForgeMcVersion('20.4.237')).toBe('1.20.4');
    expect(neoForgeMcVersion('20.2.88')).toBe('1.20.2');
    expect(neoForgeMcVersion('20.0.5')).toBe('1.20');
    expect(neoForgeMcVersion('26.1.5')).toBe('26.1');
    expect(neoForgeMcVersion('26.0.1')).toBe('26.0');
    expect(neoForgeMcVersion('not-a-version')).toBeNull();
    expect(neoForgeMcVersion('19.4.1')).toBeNull();
  });

  it('parses Forge maven metadata into grouped, sorted version entries', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <metadata>
        <groupId>net.minecraftforge</groupId>
        <artifactId>forge</artifactId>
        <versioning>
          <latest>1.21.11-61.0.2</latest>
          <release>1.21.11-61.0.2</release>
          <versions>
            <version>1.12.2-14.23.5.2859</version>
            <version>1.16.5-36.2.39</version>
            <version>1.20.1-47.2.0</version>
            <version>1.21.1-52.0.1</version>
            <version>1.21.11-61.0.1</version>
            <version>1.21.11-61.0.2</version>
            <version>1.21.11-61.0.10</version>
          </versions>
        </versioning>
      </metadata>`;
    const stable = parseForgeMetadata(xml, false);
    expect(stable.map((v) => v.id)).toEqual(['1.21.11', '1.21.1', '1.20.1', '1.16.5', '1.12.2']);
    const latest = stable[0]!;
    expect(latest.loaderVersions).toEqual(['61.0.10', '61.0.2', '61.0.1']);
    expect(latest).toMatchObject({ stable: true, java: 21 });
    expect(stable.find((v) => v.id === '1.12.2')).toMatchObject({ loaderVersions: ['14.23.5.2859'], java: 8 });
    expect(stable.find((v) => v.id === '1.20.1')?.java).toBe(17);

    // Junk entries are ignored rather than crashing the list.
    expect(parseForgeMetadata('<versions><version>broken</version><version>-x</version><version>1.20.1-</version></versions>', false)).toEqual([]);
  });

  it('parses NeoForge version lists, grouping by Minecraft version and filtering betas', () => {
    const all = ['21.1.269', '21.1.100', '21.1.300-beta', '20.4.237', '20.2.88', '20.0.5', '26.1.5', 'nonsense'];
    const stable = parseNeoForgeVersions(all, false);
    expect(stable.map((v) => v.id)).toEqual(['26.1', '1.21.1', '1.20.4', '1.20.2', '1.20']);
    const mc1211 = stable.find((v) => v.id === '1.21.1')!;
    expect(mc1211.loaderVersions).toEqual(['21.1.269', '21.1.100']);
    expect(stable.find((v) => v.id === '26.1')).toMatchObject({ loaderVersions: ['26.1.5'], java: 25 });

    const withBeta = parseNeoForgeVersions(all, true);
    expect(withBeta.find((v) => v.id === '1.21.1')?.loaderVersions).toEqual(['21.1.300-beta', '21.1.269', '21.1.100']);
  });

  it('validates version strings and builds display labels', () => {
    expect(isValidVersionString('1.21.11')).toBe(true);
    expect(isValidVersionString('26.1-snapshot-3')).toBe(true);
    expect(isValidVersionString('../etc')).toBe(false);
    expect(isValidVersionString('1.21 11')).toBe(false);
    expect(isValidVersionString('')).toBe(false);
    expect(isValidVersionString('a'.repeat(41))).toBe(false);

    expect(versionDisplay({ type: 'paper', mc_version: '1.21.11', loader_version: 'build 120' })).toBe('Paper 1.21.11 (build 120)');
    expect(versionDisplay({ type: 'paper', mc_version: '1.21.11', loader_version: null })).toBe('Paper 1.21.11');
    expect(versionDisplay({ type: 'purpur', mc_version: '1.20.4', loader_version: 'build 2100' })).toBe('Purpur 1.20.4 (build 2100)');
    expect(versionDisplay({ type: 'fabric', mc_version: '1.21.11', loader_version: '0.16.14' })).toBe('Fabric 1.21.11 (Fabric Loader 0.16.14)');
    expect(versionDisplay({ type: 'forge', mc_version: '1.21.11', loader_version: '61.0.2' })).toBe('Forge 1.21.11 (61.0.2)');
    expect(versionDisplay({ type: 'neoforge', mc_version: '1.21.1', loader_version: '21.1.269' })).toBe('NeoForge 1.21.1 (21.1.269)');
    expect(versionDisplay({ type: 'vanilla', mc_version: '1.21.11', loader_version: null })).toBe('Vanilla 1.21.11');
    expect(versionDisplay({ type: 'custom', mc_version: 'custom', loader_version: null })).toBe('Custom JAR custom');
  });

  describe('server.properties', () => {
    it('parses comments, blank lines, colons and escaped separators', () => {
      const raw = ['#comment', '!also a comment', '', 'motd=Hello: World', 'server-port:25565', 'weird=a\\:b\\=c', 'novalue', '=nokey', 'spaced = value '].join('\n');
      const p = parseProperties(raw);
      expect(p.map).toMatchObject({ motd: 'Hello: World', 'server-port': '25565', weird: 'a:b=c', spaced: 'value' });
      expect(p.entries.map(([k]) => k)).toEqual(['motd', 'server-port', 'weird', 'spaced']);
      expect(p.raw).toBe(raw);
    });

    it('merges updates while preserving comments and ordering, and removes keys with null', () => {
      const raw = '#header\nmotd=Old\nserver-port=25565\n#trailer\nmax-players=20\n';
      const next = applyPropertyUpdates(raw, { motd: 'New', 'max-players': '30', 'view-distance': '12', 'online-mode': 'false', 'allow-flight': null });
      const lines = next.trimEnd().split('\n');
      expect(lines[0]).toBe('#header');
      expect(lines[1]).toBe('motd=New');
      expect(lines[2]).toBe('server-port=25565');
      expect(lines[3]).toBe('#trailer');
      expect(lines[4]).toBe('max-players=30');
      expect(lines).toContain('view-distance=12');
      expect(lines).toContain('online-mode=false');
      expect(next.endsWith('\n')).toBe(true);
      expect(parseProperties(next).map).not.toHaveProperty('allow-flight');

      // Removing an existing key deletes its line.
      const removed = applyPropertyUpdates(next, { motd: null });
      expect(removed).not.toContain('motd=');
      expect(removed).toContain('server-port=25565');
    });

    it('flattens newlines in values and rejects control characters, oversized values and bad keys', () => {
      const flat = applyPropertyUpdates('motd=x\n', { motd: 'line1\r\nline2' });
      expect(parseProperties(flat).map.motd).toBe('line1 line2');
      expect(() => applyPropertyUpdates('motd=x\n', { motd: 'bad\u0000value' })).toThrow(/invalid characters/i);
      expect(() => applyPropertyUpdates('motd=x\n', { motd: 'a'.repeat(4001) })).toThrow(/too long/i);
      expect(() => applyPropertyUpdates('motd=x\n', { 'bad key': 'x' })).toThrow(/Invalid property key/);
      expect(() => applyPropertyUpdates('motd=x\n', { 'bad=key': 'x' })).toThrow(/Invalid property key/);
      expect(() => applyPropertyUpdates('motd=x\n', { 'a/b': 'x' })).toThrow(/Invalid property key/);
    });

    it('validates raw properties text', () => {
      expect(() => validateRawProperties('# ok\nmotd=Hello\nserver-port=25565\n')).not.toThrow();
      expect(() => validateRawProperties('this is not a property')).toThrow(/Invalid line 1/);
      expect(() => validateRawProperties('motd=ok\nbad key=value')).toThrow(/Invalid property key on line 2/);
      expect(() => validateRawProperties('motd=bad\u0007text')).toThrow(/control character/i);
      expect(() => validateRawProperties('a=b\n'.repeat(140000))).toThrow(/too large/i);
    });

    it('parses superflat layers and builds version-appropriate generator settings', () => {
      expect(parseFlatLayers(null)).toEqual([
        { block: 'bedrock', height: 1 },
        { block: 'dirt', height: 2 },
        { block: 'grass_block', height: 1 },
      ]);
      expect(parseFlatLayers(' Bedrock:1, stone*5, glass x 2 ')).toEqual([
        { block: 'bedrock', height: 1 },
        { block: 'stone', height: 5 },
        { block: 'glass', height: 2 },
      ]);
      for (const bad of ['bedrock', 'bedrock:0', 'bedrock:65', 'bed rock:1', 'UPPER-CASE:1', '', '   ']) {
        if (bad.trim() === '') {
          // Empty input falls back to the default layers, never an empty world.
          expect(parseFlatLayers(bad).length).toBe(3);
        } else {
          expect(() => parseFlatLayers(bad), bad).toThrow();
        }
      }
      expect(() => parseFlatLayers(Array.from({ length: 13 }, () => 'stone:1').join(','))).toThrow(/1-12 layers/);

      const modern = JSON.parse(buildGeneratorSettings('bedrock:1, stone:3', '1.21.11'));
      expect(modern).toEqual({
        layers: [
          { block: 'minecraft:bedrock', height: 1 },
          { block: 'minecraft:stone', height: 3 },
        ],
        biome: 'minecraft:plains',
      });
      expect(buildGeneratorSettings('bedrock:1, dirt:2, grass_block:1', '1.12.2')).toBe('1;7,2x3,2;1;');
      expect(buildGeneratorSettings('bedrock:1, stone:2', '1.12.2')).toBe('1;7,2x1;1;1');
      expect(() => buildGeneratorSettings('deepslate:1', '1.12.2')).toThrow(/not supported for legacy/i);
      expect(() => buildGeneratorSettings('deepslate:1', '1.21.11')).not.toThrow();
    });

    it('chooses the right level-type value per Minecraft version and world type', () => {
      expect(levelTypeFor('normal', '1.21.11')).toBe('minecraft:normal');
      expect(levelTypeFor('flat', '1.21.11')).toBe('minecraft:flat');
      expect(levelTypeFor('superflat', '1.20.4')).toBe('minecraft:flat');
      expect(levelTypeFor('normal', '1.16.5')).toBe('minecraft:normal');
      expect(levelTypeFor('flat', '1.15.2')).toBe('FLAT');
      expect(levelTypeFor('normal', '1.12.2')).toBe('DEFAULT');
      expect(levelTypeFor('superflat', '1.7.10')).toBe('FLAT');
    });

    it('builds a fresh server.properties with header, defaults and world settings', () => {
      const text = buildServerProperties({
        port: 25570,
        motd: 'My Server',
        maxPlayers: 30,
        difficulty: 'hard',
        gamemode: 'creative',
        worldType: 'superflat',
        flatLayers: 'bedrock:1, stone:4',
        onlineMode: false,
        mcVersion: '1.21.11',
        type: 'paper',
      });
      expect(text.startsWith('#Minecraft server properties\n')).toBe(true);
      const map = parseProperties(text).map;
      expect(map).toMatchObject({
        motd: 'My Server',
        'server-port': '25570',
        'max-players': '30',
        difficulty: 'hard',
        gamemode: 'creative',
        'online-mode': 'false',
        'level-type': 'minecraft:flat',
        'allow-flight': 'false',
        'enable-rcon': 'false',
        'enforce-whitelist': 'false',
      });
      expect(JSON.parse(map['generator-settings']!).layers).toHaveLength(2);
      // Modded servers allow flight by default; normal worlds have no generator-settings.
      const fabric = buildServerProperties({
        port: 25565,
        motd: 'Modded',
        maxPlayers: 20,
        difficulty: 'normal',
        gamemode: 'survival',
        worldType: 'normal',
        onlineMode: true,
        mcVersion: '1.21.11',
        type: 'fabric',
      });
      expect(parseProperties(fabric).map['allow-flight']).toBe('true');
      expect(parseProperties(fabric).map).not.toHaveProperty('generator-settings');
    });
  });

  describe('scheduling', () => {
    it('validates HH:MM times', () => {
      for (const ok of ['00:00', '03:30', '23:59']) expect(isValidTime(ok)).toBe(true);
      for (const bad of ['24:00', '3:30', '12:60', '12:5', '', null, 123, '12:00:00']) expect(isValidTime(bad)).toBe(false);
    });

    it('computes the next daily run in local time, rolling over to tomorrow when needed', () => {
      const noon = new Date(2026, 2, 10, 12, 0, 0, 0);
      const laterToday = computeNextRun('daily', '18:30', null, noon);
      expect([laterToday.getDate(), laterToday.getHours(), laterToday.getMinutes(), laterToday.getSeconds()]).toEqual([10, 18, 30, 0]);
      const alreadyPassed = computeNextRun('daily', '06:15', null, noon);
      expect([alreadyPassed.getDate(), alreadyPassed.getHours(), alreadyPassed.getMinutes()]).toEqual([11, 6, 15]);
      const exactlyNow = computeNextRun('daily', '12:00', null, noon);
      expect(exactlyNow.getTime()).toBeGreaterThan(noon.getTime());
      expect(exactlyNow.getDate()).toBe(11);
      // Month rollover
      const endOfMonth = new Date(2026, 0, 31, 23, 0, 0, 0);
      const nextMonth = computeNextRun('daily', '01:00', null, endOfMonth);
      expect([nextMonth.getMonth(), nextMonth.getDate(), nextMonth.getHours()]).toEqual([1, 1, 1]);
      expect(() => computeNextRun('daily', 'nope', null, noon)).toThrow(/Invalid time/);
    });

    it('computes interval runs and clamps them to 1 minute .. 7 days', () => {
      const from = new Date(2026, 2, 10, 12, 0, 0, 0);
      expect(computeNextRun('interval', null, 30, from).getTime()).toBe(from.getTime() + 30 * 60_000);
      // Zero/empty falls back to the 60 minute default; negative values clamp to 1 minute.
      expect(computeNextRun('interval', null, 0, from).getTime()).toBe(from.getTime() + 60 * 60_000);
      expect(computeNextRun('interval', null, -5, from).getTime()).toBe(from.getTime() + 60_000);
      expect(computeNextRun('interval', null, 999999, from).getTime()).toBe(from.getTime() + 10080 * 60_000);
      expect(computeNextRun('interval', null, null, from).getTime()).toBe(from.getTime() + 60 * 60_000);
    });
  });

  describe('utilities', () => {
    it('defaults panel updates to the official GitHub repository and still allows environment overrides', () => {
      const defaults = loadConfig({ REALMPANEL_DATA_DIR: 'data' });
      expect(defaults.updateUrl).toBe(DEFAULT_UPDATE_URL);
      expect(defaults.updateUrl).toBe('https://api.github.com/repos/Danuka-R/RealmPanel/releases/latest');
      expect(defaults.repoUrl).toBe(DEFAULT_REPO_URL);
      expect(defaults.repoUrl).toBe('https://github.com/Danuka-R/RealmPanel.git');
      expect(defaults.repoBranch).toBe('main');

      const custom = loadConfig({
        REALMPANEL_DATA_DIR: 'data',
        REALMPANEL_UPDATE_URL: 'https://api.github.com/repos/example/realmpanel/releases/latest',
        REALMPANEL_REPO: 'https://github.com/example/realmpanel.git',
        REALMPANEL_BRANCH: 'stable',
      });
      expect(custom.updateUrl).toBe('https://api.github.com/repos/example/realmpanel/releases/latest');
      expect(custom.repoUrl).toBe('https://github.com/example/realmpanel.git');
      expect(custom.repoBranch).toBe('stable');
    });

    it('compares versions numerically and sorts pre-releases before releases', () => {
      expect(compareVersions('1.21.11', '1.21.9')).toBeGreaterThan(0);
      expect(compareVersions('1.21.9', '1.21.11')).toBeLessThan(0);
      expect(compareVersions('61.0.10', '61.0.2')).toBeGreaterThan(0);
      expect(compareVersions('1.21.11', '1.21.11')).toBe(0);
      expect(compareVersions('1.2.0', '1.2')).toBe(0);
      expect(compareVersions('1.21.11-rc1', '1.21.11')).toBeLessThan(0);
      expect(compareVersions('1.21.11', '1.21.11-rc1')).toBeGreaterThan(0);
      expect(compareVersions('1.21.11-pre2', '1.21.11-pre1')).toBeGreaterThan(0);
      expect(compareVersions('26.1', '1.21.11')).toBeGreaterThan(0);
    });

    it('sanitizes names and validates player names', () => {
      expect(slugify('  My Cool Server!  ')).toBe('my-cool-server');
      expect(slugify('Café Münchén')).toBe('cafe-munchen');
      expect(slugify('!!!', 'fallback')).toBe('fallback');
      expect(slugify('a'.repeat(80)).length).toBe(32);
      expect(sanitizeServerName('  Hello\u0000\u0007   World  ')).toBe('Hello World');
      expect(sanitizeServerName('\u0001\u0002')).toBe('');
      expect(sanitizeServerName('x'.repeat(100)).length).toBe(40);
      expect(isValidPlayerName('Notch')).toBe(true);
      expect(isValidPlayerName('player_123')).toBe(true);
      for (const bad of ['', 'a'.repeat(17), 'bad name', 'bad-name', 'bad;op', '../x', 'Ünicode']) expect(isValidPlayerName(bad), bad).toBe(false);
    });

    it('cleans log lines, formats timestamps and checks path containment', () => {
      expect(cleanLogLine('\u001b[32m[12:00:00] Done\u001b[0m\r')).toBe('[12:00:00] Done');
      expect(cleanLogLine('a\u0000b')).toBe('ab');
      expect(timestampForFile(new Date(Date.UTC(2026, 0, 2, 3, 4, 5)))).toBe('20260102-030405');
      expect(isPathInside('/a/b', '/a/b/c')).toBe(true);
      expect(isPathInside('/a/b', '/a/b')).toBe(true);
      expect(isPathInside('/a/b', '/a/bc')).toBe(false);
      expect(isPathInside('/a/b', '/a/b/../c')).toBe(false);
      expect(isPathInside('/a/b', '/a/b/..')).toBe(false);
    });
  });
});
