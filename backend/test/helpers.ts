import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadConfig, type AppConfig } from '../src/config.js';
import { FakeRuntime } from '../src/runtime/fake.js';
import type { CommandExecutor } from '../src/services/security.js';

export const ADMIN_USERNAME = 'admin';
export const ADMIN_PASSWORD = 'AdminPass123';
export const USER_PASSWORD = 'UserPass12345';

export interface UpstreamMock {
  fetchImpl: typeof fetch;
  calls: string[];
  state: {
    paperVersions: string[];
    paperBuilds: Record<string, number[]>;
    purpurVersions: string[];
    fabricGame: Array<{ version: string; stable: boolean }>;
    forgeXmlVersions: string[];
    neoforgeVersions: string[];
    failDownloads: boolean;
    driveFiles: Map<string, { name: string; bytes: Buffer; parents: string[] }>;
    driveFolders: Map<string, string>;
    driveUploadCounter: number;
    driveUploadedBytes: number;
    driveDeleteCalls: number;
    driveRefreshFails: boolean;
    driveTokenCalls: number;
    modrinthProjects: Map<string, ModrinthProjectFixture>;
    modrinthSlugs: Map<string, string>;
    modrinthVersions: Map<string, ModrinthVersionFixture>;
    modrinthProjectVersions: Map<string, string[]>;
    modrinthDownloads: Map<string, Buffer>;
    /** Mojang profile lookups: lowercase player name -> 32 hex char UUID (no dashes, like Mojang's API). */
    mojangProfiles: Map<string, { id: string; name: string }>;
    /** Every Discord webhook call the backend made (URL + JSON body). */
    discordCalls: Array<{ url: string; body: Record<string, unknown> }>;
    discordFail: boolean;
    /** Simulated GitHub "latest release" response for panel update checks. */
    githubRelease: { tag_name: string; name: string; body: string; html_url: string; published_at: string } | null;
    /** Simulated GitHub tags list, used when a repository has no releases. */
    githubTags: Array<{ name: string }> | null;
  };
  jarBytes: Buffer;
}

export interface ModrinthProjectFixture {
  id: string;
  slug: string;
  title: string;
  description: string;
  icon_url: string | null;
  downloads: number;
  categories: string[];
  /** The project's own type as seeded. Modrinth's live API reports `project_type: "mod"` for every project. */
  project_type: 'plugin' | 'mod';
  /** Mirrors Modrinth's `all_project_types` search field: every kind of add-on the project is published as. */
  all_project_types: string[];
  loaders: string[];
  game_versions: string[];
}

export interface ModrinthVersionFixture {
  id: string;
  project_id: string;
  name: string;
  version_number: string;
  version_type: string;
  game_versions: string[];
  loaders: string[];
  date_published: string;
  downloads: number;
  files: Array<{ url: string; filename: string; primary: boolean; size: number; hashes: { sha512: string } }>;
  dependencies: Array<{ version_id: string | null; project_id: string | null; dependency_type: string }>;
}

export interface ModrinthSeedSpec {
  id: string;
  slug?: string;
  title: string;
  projectType: 'plugin' | 'mod';
  /** Kinds of add-on the project is published as (defaults to [projectType]); use ['mod', 'plugin'] for hybrid projects. */
  allProjectTypes?: Array<'plugin' | 'mod'>;
  loaders: string[];
  icon?: string | null;
  versions: Array<{
    id: string;
    versionNumber: string;
    mc: string[];
    loaders?: string[];
    deps?: Array<{ projectId?: string; versionId?: string; type?: 'required' | 'optional' | 'incompatible' | 'embedded' }>;
    corruptHash?: boolean;
  }>;
}

/** Adds a Modrinth project + versions to the mock upstream. */
export function seedModrinth(state: { modrinthProjects: Map<string, ModrinthProjectFixture>; modrinthSlugs: Map<string, string>; modrinthVersions: Map<string, ModrinthVersionFixture>; modrinthProjectVersions: Map<string, string[]>; modrinthDownloads: Map<string, Buffer> }, spec: ModrinthSeedSpec): void {
  const slug = spec.slug ?? spec.id;
  const icon = spec.icon === undefined ? `https://cdn.modrinth.com/data/${spec.id}/icon.png` : spec.icon;
  const project: ModrinthProjectFixture = {
    id: spec.id,
    slug,
    title: spec.title,
    description: `${spec.title} test fixture`,
    icon_url: icon,
    downloads: 100000,
    categories: [...spec.loaders],
    project_type: spec.projectType,
    all_project_types: [...new Set<string>(spec.allProjectTypes ?? [spec.projectType])],
    loaders: [...spec.loaders],
    game_versions: [...new Set(spec.versions.flatMap((v) => v.mc))],
  };
  state.modrinthProjects.set(spec.id, project);
  state.modrinthSlugs.set(slug, spec.id);
  const order: string[] = [];
  spec.versions.forEach((v, index) => {
    const filename = `${slug}-${v.versionNumber}.jar`;
    const url = `https://cdn.modrinth.com/data/${spec.id}/versions/${v.id}/${filename}`;
    const bytes = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from(`modrinth-jar:${spec.id}:${v.id}`)]);
    state.modrinthDownloads.set(url, bytes);
    const version: ModrinthVersionFixture = {
      id: v.id,
      project_id: spec.id,
      name: `${spec.title} ${v.versionNumber}`,
      version_number: v.versionNumber,
      version_type: 'release',
      game_versions: v.mc,
      loaders: v.loaders ?? spec.loaders,
      date_published: `2026-0${Math.min(index + 1, 9)}-01T00:00:00.000Z`,
      downloads: 5000 - index,
      files: [
        {
          url,
          filename,
          primary: true,
          size: bytes.length,
          // "corruptHash" simulates a tampered/mismatched download so checksum verification can be tested.
          hashes: { sha512: v.corruptHash ? sha512('not-the-real-file') : sha512(bytes) },
        },
      ],
      dependencies: (v.deps ?? []).map((d) => ({
        version_id: d.versionId ?? null,
        project_id: d.projectId ?? null,
        dependency_type: d.type ?? 'required',
      })),
    };
    state.modrinthVersions.set(v.id, version);
    order.push(v.id);
  });
  state.modrinthProjectVersions.set(spec.id, order);
}

/** The fixture projects used by the Modrinth tests. */
export function seedDefaultModrinth(state: Parameters<typeof seedModrinth>[0]): void {
  seedModrinth(state, {
    id: 'luckperms',
    title: 'LuckPerms',
    projectType: 'plugin',
    loaders: ['paper', 'purpur', 'spigot', 'bukkit'],
    versions: [
      { id: 'lp-v2', versionNumber: '5.4.140', mc: ['1.21.11'] },
      { id: 'lp-v1', versionNumber: '5.4.100', mc: ['1.21.11', '1.20.4'] },
      { id: 'lp-v0', versionNumber: '5.3.0', mc: ['1.20.4'] },
    ],
  });
  seedModrinth(state, {
    id: 'vault',
    title: 'Vault',
    projectType: 'plugin',
    loaders: ['paper', 'purpur', 'spigot', 'bukkit'],
    versions: [{ id: 'vault-v1', versionNumber: '1.7.3', mc: ['1.21.11'] }],
  });
  seedModrinth(state, {
    id: 'essentialsx',
    title: 'EssentialsX',
    projectType: 'plugin',
    loaders: ['paper', 'purpur', 'spigot', 'bukkit'],
    versions: [
      {
        id: 'ess-v2',
        versionNumber: '2.21.0',
        mc: ['1.21.11'],
        deps: [
          { projectId: 'vault', type: 'required' },
          { projectId: 'luckperms', type: 'optional' },
        ],
      },
      { id: 'ess-v1', versionNumber: '2.20.1', mc: ['1.21.11'], deps: [{ projectId: 'vault', type: 'required' }] },
    ],
  });
  seedModrinth(state, {
    id: 'ghost-addon',
    title: 'Ghost Addon',
    projectType: 'plugin',
    loaders: ['paper'],
    versions: [{ id: 'ghost-v1', versionNumber: '1.0.0', mc: ['1.21.11'], deps: [{ projectId: 'missing-dep', type: 'required' }] }],
  });
  seedModrinth(state, {
    id: 'old-plugin',
    title: 'Old Plugin',
    projectType: 'plugin',
    loaders: ['paper'],
    versions: [{ id: 'old-v1', versionNumber: '1.0.0', mc: ['1.20.4'] }],
  });
  seedModrinth(state, {
    id: 'tampered',
    title: 'Tampered Plugin',
    projectType: 'plugin',
    loaders: ['paper'],
    versions: [{ id: 'tampered-v1', versionNumber: '6.6.6', mc: ['1.21.11'], corruptHash: true }],
  });
  seedModrinth(state, {
    id: 'sodium',
    slug: 'sodium',
    title: 'Sodium',
    projectType: 'mod',
    loaders: ['fabric'],
    versions: [
      { id: 'sodium-v2', versionNumber: '0.7.2', mc: ['1.21.11'] },
      { id: 'sodium-v1', versionNumber: '0.7.0', mc: ['1.21.11', '1.20.4'] },
    ],
  });
  seedModrinth(state, {
    id: 'lithium',
    title: 'Lithium',
    projectType: 'mod',
    loaders: ['fabric'],
    versions: [{ id: 'lithium-v1', versionNumber: '0.15.0', mc: ['1.21.11'], deps: [{ projectId: 'sodium', type: 'required' }] }],
  });
  seedModrinth(state, {
    id: 'jei',
    title: 'Just Enough Items',
    projectType: 'mod',
    loaders: ['forge', 'neoforge', 'fabric'],
    versions: [
      { id: 'jei-forge-v1', versionNumber: '19.20.0', mc: ['1.21.11'], loaders: ['forge', 'neoforge'] },
      { id: 'jei-fabric-v1', versionNumber: '19.20.0-fabric', mc: ['1.21.11'], loaders: ['fabric'] },
    ],
  });
  // Published as both a plugin and a mod (like WorldEdit, LuckPerms or Simple Voice Chat on Modrinth).
  seedModrinth(state, {
    id: 'worldedit',
    title: 'WorldEdit',
    projectType: 'mod',
    allProjectTypes: ['mod', 'plugin'],
    loaders: ['paper', 'fabric'],
    versions: [
      { id: 'we-paper-v1', versionNumber: '7.4.0', mc: ['1.21.11'], loaders: ['paper', 'bukkit', 'spigot'] },
      { id: 'we-fabric-v1', versionNumber: '7.4.0-fabric', mc: ['1.21.11'], loaders: ['fabric'] },
    ],
  });
}

export function sha256(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function sha1(data: Buffer | string): string {
  return crypto.createHash('sha1').update(data).digest('hex');
}

export function sha512(data: Buffer | string): string {
  return crypto.createHash('sha512').update(data).digest('hex');
}

function jsonResponse(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function textResponse(text: string, status = 200): Response {
  return new Response(text, { status, headers: { 'content-type': 'text/plain' } });
}

function jarResponse(bytes: Buffer): Response {
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: { 'content-type': 'application/java-archive', 'content-length': String(bytes.length) },
  });
}

export const VANILLA_VERSIONS: Array<{ id: string; type: 'release' | 'snapshot'; java: number }> = [
  { id: '26.4.1', type: 'release', java: 25 },
  { id: '1.21.11', type: 'release', java: 21 },
  { id: '1.20.5', type: 'release', java: 21 },
  { id: '1.20.4', type: 'release', java: 17 },
  { id: '1.18.2', type: 'release', java: 17 },
  { id: '1.17.1', type: 'release', java: 16 },
  { id: '1.16.5', type: 'release', java: 8 },
  { id: '1.8.9', type: 'release', java: 8 },
  { id: '26.4-snapshot-1', type: 'snapshot', java: 25 },
];

/** Offline mock of every upstream API RealmPanel talks to. URL patterns mirror the real services. */
export function createUpstreamMock(): UpstreamMock {
  const jarBytes = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('realmpanel-test-jar-payload')]);
  const calls: string[] = [];
  const pendingUploads = new Map<string, { name: string; parents: string[] }>();
  const state: UpstreamMock['state'] = {
    paperVersions: ['1.21.11', '1.21.5', '1.20.4', '1.8.9'],
    paperBuilds: { '1.21.11': [120, 121], '1.21.5': [80], '1.20.4': [499], '1.8.9': [445] },
    purpurVersions: ['1.21.11', '1.21.4', '1.20.4', '1.8.9'],
    fabricGame: [
      { version: '1.21.11', stable: true },
      { version: '1.20.4', stable: true },
      { version: '26.4-snapshot-1', stable: false },
    ],
    forgeXmlVersions: ['1.21.11-61.0.2', '1.21.11-61.0.1', '1.20.4-49.0.30', '1.12.2-14.23.5.2859', '1.8.9-11.15.1.2318-1.8.9'],
    neoforgeVersions: ['21.1.269', '21.1.268', '26.4.12-beta'],
    failDownloads: false,
    driveFiles: new Map(),
    driveFolders: new Map(),
    driveUploadCounter: 0,
    driveUploadedBytes: 0,
    driveDeleteCalls: 0,
    driveRefreshFails: false,
    driveTokenCalls: 0,
    modrinthProjects: new Map(),
    modrinthSlugs: new Map(),
    modrinthVersions: new Map(),
    modrinthProjectVersions: new Map(),
    modrinthDownloads: new Map(),
    mojangProfiles: new Map(),
    discordCalls: [],
    discordFail: false,
    githubRelease: null,
    githubTags: null,
  };
  // A few well-known players so whitelist/op/ban tests resolve the same UUID "from Mojang".
  state.mojangProfiles.set('notch', { id: '069a79f444e94726a5befca90e38aaf5', name: 'Notch' });
  state.mojangProfiles.set('jeb_', { id: '853c80ef3c3749fdaa49938b674adae6', name: 'jeb_' });
  seedDefaultModrinth(state);

  const fetchImpl = (async (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push(url);
    const u = new URL(url);
    const host = u.hostname;
    const pathname = u.pathname;

    if (host === 'piston-meta.mojang.com') {
      if (pathname === '/mc/game/version_manifest_v2.json') {
        return jsonResponse({
          latest: { release: '26.4.1', snapshot: '26.4-snapshot-1' },
          versions: VANILLA_VERSIONS.map((v) => ({
            id: v.id,
            type: v.type,
            url: `https://piston-meta.mojang.com/v1/packages/${v.id}/version.json`,
            time: '2026-01-01T00:00:00.000Z',
            releaseTime: '2026-01-01T00:00:00.000Z',
          })),
        });
      }
      const m = /^\/v1\/packages\/([^/]+)\/version\.json$/.exec(pathname);
      if (m) {
        const v = VANILLA_VERSIONS.find((x) => x.id === decodeURIComponent(m[1]!));
        if (!v) return jsonResponse({ error: 'not found' }, 404);
        return jsonResponse({
          id: v.id,
          javaVersion: { majorVersion: v.java },
          downloads: {
            server: {
              url: `https://piston-data.mojang.com/v1/objects/${v.id}/server.jar`,
              sha1: sha1(jarBytes),
              size: jarBytes.length,
            },
          },
        });
      }
    }

    if (host === 'piston-data.mojang.com' || host === 'fill.papermc.io' || host === 'api.purpurmc.org' || host === 'meta.fabricmc.net' || host === 'maven.minecraftforge.net' || host === 'maven.neoforged.net') {
      const isBinaryDownload = /\/downloads\/server$|\/download$|\/server\.jar$|\/server\/jar$|-installer\.jar$/.test(pathname);
      if (state.failDownloads && isBinaryDownload) return textResponse('upstream failure', 500);
    }

    if (host === 'piston-data.mojang.com' && /^\/v1\/objects\/[^/]+\/server\.jar$/.test(pathname)) return jarResponse(jarBytes);

    if (host === 'fill.papermc.io') {
      if (pathname === '/v3/projects/paper') return jsonResponse({ project: 'paper', versions: { main: state.paperVersions } });
      const mb = /^\/v3\/projects\/paper\/versions\/([^/]+)\/builds$/.exec(pathname);
      if (mb) {
        const v = decodeURIComponent(mb[1]!);
        const builds = state.paperBuilds[v];
        if (!builds) return jsonResponse({ error: 'version not found' }, 404);
        return jsonResponse(
          builds.map((id) => ({
            id,
            channel: 'STABLE',
            downloads: {
              'server:default': {
                name: `paper-${v}-${id}.jar`,
                url: `https://fill.papermc.io/v3/projects/paper/versions/${v}/builds/${id}/downloads/server`,
                checksums: { sha256: sha256(jarBytes) },
              },
            },
          })),
        );
      }
      if (/^\/v3\/projects\/paper\/versions\/[^/]+\/builds\/\d+\/downloads\/server$/.test(pathname)) return jarResponse(jarBytes);
    }

    if (host === 'api.purpurmc.org') {
      if (pathname === '/v2/purpur') return jsonResponse({ metadata: { current: state.purpurVersions[0] }, versions: [...state.purpurVersions].reverse() });
      const ml = /^\/v2\/purpur\/([^/]+)\/latest$/.exec(pathname);
      if (ml) {
        const v = decodeURIComponent(ml[1]!);
        if (!state.purpurVersions.includes(v)) return jsonResponse({ error: 'not found' }, 404);
        return jsonResponse({ project: 'purpur', version: v, build: '2500', md5: crypto.createHash('md5').update(jarBytes).digest('hex') });
      }
      if (/^\/v2\/purpur\/[^/]+\/\d+\/download$/.test(pathname)) return jarResponse(jarBytes);
    }

    if (host === 'meta.fabricmc.net') {
      if (pathname === '/v2/versions/game') return jsonResponse(state.fabricGame);
      if (pathname === '/v2/versions/loader') return jsonResponse([{ version: '0.19.0', stable: true }, { version: '0.18.0', stable: true }]);
      if (pathname === '/v2/versions/installer') return jsonResponse([{ version: '2.0.1', stable: true }, { version: '1.1.0', stable: true }]);
      if (/^\/v2\/versions\/loader\/[^/]+\/[^/]+\/[^/]+\/server\/jar$/.test(pathname)) return jarResponse(jarBytes);
    }

    if (host === 'maven.minecraftforge.net') {
      if (pathname === '/net/minecraftforge/forge/maven-metadata.xml') {
        return textResponse(
          `<?xml version="1.0" encoding="UTF-8"?><metadata><groupId>net.minecraftforge</groupId><artifactId>forge</artifactId><versioning><versions>${state.forgeXmlVersions
            .map((v) => `<version>${v}</version>`)
            .join('')}</versions></versioning></metadata>`,
        );
      }
      if (pathname.endsWith('.sha1')) return textResponse(sha1(jarBytes));
      if (/^\/net\/minecraftforge\/forge\/[^/]+\/forge-[^/]+-installer\.jar$/.test(pathname)) return jarResponse(jarBytes);
    }

    if (host === 'maven.neoforged.net') {
      if (pathname === '/api/maven/versions/releases/net/neoforged/neoforge') return jsonResponse({ versions: state.neoforgeVersions });
      if (pathname.endsWith('.sha1')) return textResponse(sha1(jarBytes));
      if (/^\/releases\/net\/neoforged\/neoforge\/[^/]+\/neoforge-[^/]+-installer\.jar$/.test(pathname)) return jarResponse(jarBytes);
    }

    // ---------------------------------------------------------------- Modrinth (mock)

    if (host === 'api.modrinth.com' && pathname.startsWith('/v2/')) {
      const resolveId = (idOrSlug: string) => state.modrinthSlugs.get(idOrSlug) ?? idOrSlug;
      if (pathname === '/v2/search') {
        const q = (u.searchParams.get('query') ?? '').toLowerCase().trim();
        const limit = Number(u.searchParams.get('limit') ?? 20);
        const offset = Number(u.searchParams.get('offset') ?? 0);
        // Facets are AND-ed groups of OR-ed values, e.g. [["project_type:plugin"],["versions:1.21.11"],["categories:paper","categories:spigot"]].
        const facets = JSON.parse(u.searchParams.get('facets') ?? '[]') as string[][];
        const matchesFacet = (p: ModrinthProjectFixture, facet: string): boolean => {
          const [key, ...rest] = facet.split(':');
          const value = rest.join(':');
          if (key === 'project_type') return p.all_project_types.includes(value);
          if (key === 'categories') return p.categories.includes(value);
          if (key === 'versions') return p.game_versions.includes(value);
          return true;
        };
        const hits = [...state.modrinthProjects.values()]
          .filter((p) => !q || `${p.title} ${p.slug} ${p.description}`.toLowerCase().includes(q))
          .filter((p) => facets.every((group) => group.some((facet) => matchesFacet(p, facet))))
          .map((p) => ({
            project_id: p.id,
            slug: p.slug,
            title: p.title,
            description: p.description,
            icon_url: p.icon_url,
            downloads: p.downloads,
            follows: 10,
            categories: p.categories,
            versions: p.game_versions,
            // Like the live Modrinth API: `project_type` is always "mod" and `all_project_types` lists the real kinds.
            project_type: 'mod',
            all_project_types: p.all_project_types,
            date_modified: '2026-01-01T00:00:00.000Z',
            author: 'testauthor',
          }));
        return jsonResponse({ hits: hits.slice(offset, offset + limit), total_hits: hits.length, offset, limit });
      }
      const mp = /^\/v2\/project\/([^/]+)\/version$/.exec(pathname);
      if (mp) {
        const pid = resolveId(decodeURIComponent(mp[1]!));
        if (!state.modrinthProjects.has(pid)) return jsonResponse({ error: 'not_found', description: 'project not found' }, 404);
        const loaders = JSON.parse(u.searchParams.get('loaders') ?? '[]') as string[];
        const gameVersions = JSON.parse(u.searchParams.get('game_versions') ?? '[]') as string[];
        const ids = state.modrinthProjectVersions.get(pid) ?? [];
        const versions = ids
          .map((vid) => state.modrinthVersions.get(vid)!)
          .filter((v) => (!loaders.length || v.loaders.some((l) => loaders.includes(l))) && (!gameVersions.length || v.game_versions.some((g) => gameVersions.includes(g))));
        return jsonResponse(versions);
      }
      const mpr = /^\/v2\/project\/([^/]+)$/.exec(pathname);
      if (mpr) {
        const pid = resolveId(decodeURIComponent(mpr[1]!));
        const p = state.modrinthProjects.get(pid);
        if (!p) return jsonResponse({ error: 'not_found', description: 'project not found' }, 404);
        // The live project endpoint also says "mod" for every project and has no `all_project_types`;
        // the platform loaders are what reveal whether a project is a plugin, a mod or both.
        const project: Record<string, unknown> = { ...p, project_type: 'mod' };
        delete project.all_project_types;
        return jsonResponse(project);
      }
      const mv = /^\/v2\/version\/([^/]+)$/.exec(pathname);
      if (mv) {
        const v = state.modrinthVersions.get(decodeURIComponent(mv[1]!));
        if (!v) return jsonResponse({ error: 'not_found', description: 'version not found' }, 404);
        return jsonResponse(v);
      }
    }
    if (host === 'cdn.modrinth.com') {
      const key = `https://cdn.modrinth.com${pathname}`;
      const bytes = state.modrinthDownloads.get(key);
      if (bytes) return jarResponse(bytes);
      return jsonResponse({ error: 'file not found' }, 404);
    }

    // ---------------------------------------------------------------- Google OAuth + Drive (mock)

    if (host === 'oauth2.googleapis.com' && pathname === '/token' && init?.method === 'POST') {
      state.driveTokenCalls++;
      const params = new URLSearchParams(String(init.body ?? ''));
      const grant = params.get('grant_type');
      if (grant === 'authorization_code') {
        return jsonResponse({
          access_token: 'mock-access-token',
          refresh_token: 'mock-refresh-token',
          expires_in: 3600,
          scope: 'https://www.googleapis.com/auth/drive.file',
          token_type: 'Bearer',
        });
      }
      if (grant === 'refresh_token') {
        if (state.driveRefreshFails) return jsonResponse({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }, 400);
        return jsonResponse({ access_token: 'mock-access-token-refreshed', expires_in: 3600, token_type: 'Bearer' });
      }
      return jsonResponse({ error: 'unsupported_grant_type' }, 400);
    }
    if (host === 'oauth2.googleapis.com' && pathname === '/revoke') return textResponse('', 200);

    if (host === 'www.googleapis.com' && pathname.startsWith('/drive/v3/')) {
      if (pathname === '/drive/v3/about') return jsonResponse({ user: { emailAddress: 'backups@example.com' } });

      if (pathname === '/drive/v3/files' && (init?.method ?? 'GET') === 'GET') {
        const files = [...state.driveFolders.entries()].map(([id, name]) => ({ id, name }));
        return jsonResponse({ files });
      }
      if (pathname === '/drive/v3/files' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}')) as { name?: string };
        const id = `folder-${state.driveFolders.size + 1}`;
        state.driveFolders.set(id, body.name ?? 'folder');
        return jsonResponse({ id });
      }
      const mf = /^\/drive\/v3\/files\/([^/]+)$/.exec(pathname);
      if (mf) {
        const id = decodeURIComponent(mf[1]!);
        if (state.driveFolders.has(id) && (init?.method ?? 'GET') === 'GET' && u.searchParams.get('alt') !== 'media') {
          return jsonResponse({ id, trashed: false, name: state.driveFolders.get(id) });
        }
        const file = state.driveFiles.get(id);
        if (!file) return jsonResponse({ error: { code: 404, message: 'File not found' } }, 404);
        if (init?.method === 'DELETE') {
          state.driveFiles.delete(id);
          state.driveDeleteCalls++;
          return new Response(null, { status: 204 });
        }
        if (u.searchParams.get('alt') === 'media') {
          return new Response(new Uint8Array(file.bytes), { status: 200, headers: { 'content-type': 'application/zip' } });
        }
        return jsonResponse({ id, name: file.name, size: String(file.bytes.length) });
      }
    }

    if (host === 'www.googleapis.com' && pathname === '/upload/drive/v3/files' && init?.method === 'POST') {
      // Resumable upload initiation: hand back a session URL.
      const meta = JSON.parse(String(init.body ?? '{}')) as { name?: string; parents?: string[] };
      const session = `session-${state.driveUploadCounter + 1}`;
      pendingUploads.set(session, { name: meta.name ?? 'backup.zip', parents: meta.parents ?? [] });
      return new Response(null, { status: 200, headers: { location: `https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=${session}` } });
    }
    if (host === 'www.googleapis.com' && pathname === '/upload/drive/v3/files' && init?.method === 'PUT') {
      const session = u.searchParams.get('upload_id') ?? '';
      const meta = pendingUploads.get(session) ?? { name: 'unknown.zip', parents: [] };
      pendingUploads.delete(session);
      const chunks: Buffer[] = [];
      const body = init.body as AsyncIterable<Uint8Array> | Uint8Array | string | null | undefined;
      if (body && typeof body === 'object' && Symbol.asyncIterator in body) {
        for await (const chunk of body as AsyncIterable<Uint8Array>) chunks.push(Buffer.from(chunk));
      } else if (typeof body === 'string') chunks.push(Buffer.from(body));
      else if (body && typeof (body as Uint8Array).length === 'number') chunks.push(Buffer.from(body as Uint8Array));
      const bytes = Buffer.concat(chunks);
      const id = `drive-file-${state.driveFiles.size + 1}`;
      state.driveFiles.set(id, { name: meta.name, bytes, parents: meta.parents });
      state.driveUploadedBytes = bytes.length;
      state.driveUploadCounter++;
      return jsonResponse({ id, size: String(bytes.length), createdTime: '2026-01-01T00:00:00.000Z' });
    }

    // ---------------------------------------------------------------- Mojang profile lookup (mock)

    if (host === 'api.mojang.com') {
      const mm = /^\/users\/profiles\/minecraft\/([^/]+)$/.exec(pathname);
      if (mm) {
        const profile = state.mojangProfiles.get(decodeURIComponent(mm[1]!).toLowerCase());
        if (!profile) return new Response(null, { status: 204 });
        return jsonResponse(profile);
      }
    }

    // ---------------------------------------------------------------- Discord webhooks (mock)

    if ((host === 'discord.com' || host === 'discordapp.com') && pathname.startsWith('/api/webhooks/')) {
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      } catch {
        body = {};
      }
      state.discordCalls.push({ url, body });
      if (state.discordFail) return jsonResponse({ message: 'webhook failed' }, 500);
      return new Response(null, { status: 204 });
    }

    // ---------------------------------------------------------------- GitHub release endpoint (mock)

    if (host === 'api.github.com' && pathname.endsWith('/releases/latest')) {
      if (!state.githubRelease) return jsonResponse({ message: 'Not Found' }, 404);
      return jsonResponse(state.githubRelease);
    }

    if (host === 'api.github.com' && pathname.endsWith('/tags')) {
      if (!state.githubTags) return jsonResponse({ message: 'Not Found' }, 404);
      return jsonResponse(state.githubTags);
    }

    return jsonResponse({ error: `Unmocked URL: ${url}` }, 404);
  }) as typeof fetch;

  return { fetchImpl, calls, state, jarBytes };
}

export interface TestApp {
  app: FastifyInstance;
  dir: string;
  runtime: FakeRuntime;
  upstream: UpstreamMock;
  config: AppConfig;
  close: () => Promise<void>;
}

export async function createTestApp(
  opts: {
    env?: Record<string, string>;
    upstream?: UpstreamMock;
    runtime?: FakeRuntime;
    now?: () => Date;
    webDistDir?: string | null;
    systemExec?: CommandExecutor;
  } = {},
): Promise<TestApp> {
  process.env.REALMPANEL_SKIP_PORT_PROBE = '1';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'realmpanel-test-'));
  const upstream = opts.upstream ?? createUpstreamMock();
  const runtime = opts.runtime ?? new FakeRuntime();
  const config = loadConfig({
    REALMPANEL_DATA_DIR: dir,
    REALMPANEL_RUNTIME: 'fake',
    REALMPANEL_WEB_DIST: opts.webDistDir ?? path.join(dir, 'no-web-dist'),
    REALMPANEL_LOGIN_MAX_ATTEMPTS: '5',
    REALMPANEL_LOGIN_WINDOW_MS: String(15 * 60 * 1000),
    ...opts.env,
  });
  const app = await buildApp({ config, runtime, fetchImpl: upstream.fetchImpl, now: opts.now, logger: false, systemExec: opts.systemExec });
  return {
    app,
    dir,
    runtime,
    upstream,
    config,
    close: async () => {
      await app.close().catch(() => undefined);
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}

export function authHeaders(token: string): { authorization: string } {
  return { authorization: `Bearer ${token}` };
}

export async function setupAdmin(app: FastifyInstance, username = ADMIN_USERNAME, password = ADMIN_PASSWORD): Promise<{ token: string; user: { id: string; username: string; role: string } }> {
  const res = await app.inject({ method: 'POST', url: '/api/setup', payload: { username, password } });
  if (res.statusCode !== 201) throw new Error(`setup failed: ${res.statusCode} ${res.body}`);
  return res.json();
}

export async function login(app: FastifyInstance, username: string, password: string): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } });
  if (res.statusCode !== 200) throw new Error(`login failed: ${res.statusCode} ${res.body}`);
  return (res.json() as { token: string }).token;
}

export async function createUser(app: FastifyInstance, adminToken: string, username: string, password = USER_PASSWORD, role = 'user'): Promise<{ id: string; username: string }> {
  const res = await app.inject({ method: 'POST', url: '/api/users', headers: authHeaders(adminToken), payload: { username, password, role } });
  if (res.statusCode !== 201) throw new Error(`create user failed: ${res.statusCode} ${res.body}`);
  return (res.json() as { user: { id: string; username: string } }).user;
}

export async function waitFor<T>(fn: () => Promise<T | null | undefined | false> | T | null | undefined | false, timeoutMs = 8000, intervalMs = 40): Promise<T> {
  const start = Date.now();
  let lastErr: unknown;
  for (;;) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastErr = err;
    }
    if (Date.now() - start > timeoutMs) throw new Error(`waitFor timed out${lastErr ? `: ${(lastErr as Error).message}` : ''}`);
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

export interface CreateServerInput {
  name?: string;
  type?: string;
  mcVersion?: string;
  loaderVersion?: string | null;
  ramMb?: number;
  port?: number;
  maxPlayers?: number;
  motd?: string;
  onlineMode?: boolean;
  difficulty?: string;
  gamemode?: string;
  worldType?: string;
  flatLayers?: string | null;
}

export async function nextPort(app: FastifyInstance, token: string): Promise<number> {
  const res = await app.inject({ method: 'GET', url: '/api/ports/suggest', headers: authHeaders(token) });
  if (res.statusCode !== 200) throw new Error(`suggest port failed: ${res.body}`);
  return (res.json() as { port: number }).port;
}

export async function createServer(app: FastifyInstance, token: string, input: CreateServerInput = {}): Promise<Record<string, unknown>> {
  const port = input.port ?? (await nextPort(app, token));
  const payload = {
    name: 'Test Server',
    type: 'paper',
    mcVersion: '1.21.11',
    ramMb: 2048,
    maxPlayers: 20,
    motd: 'Hello from tests',
    onlineMode: true,
    difficulty: 'normal',
    gamemode: 'survival',
    worldType: 'normal',
    ...input,
    port,
  };
  const res = await app.inject({ method: 'POST', url: '/api/servers', headers: authHeaders(token), payload });
  if (res.statusCode !== 201) throw new Error(`create server failed: ${res.statusCode} ${res.body}`);
  const server = (res.json() as { server: Record<string, unknown> }).server;
  await waitFor(async () => {
    const r = await app.inject({ method: 'GET', url: `/api/servers/${server.id as string}`, headers: authHeaders(token) });
    const s = (r.json() as { server: { installState: string; installError?: string } }).server;
    if (s.installState === 'failed') throw new Error(`install failed: ${s.installError}`);
    return s.installState === 'ready' ? s : null;
  }, 10000);
  return server;
}

export async function power(app: FastifyInstance, token: string, serverId: string, action: 'start' | 'stop' | 'restart' | 'kill'): Promise<LightMyRequestResponse> {
  return app.inject({ method: 'POST', url: `/api/servers/${serverId}/power`, headers: authHeaders(token), payload: { action } });
}

export async function waitForState(app: FastifyInstance, token: string, serverId: string, state: string, timeoutMs = 8000): Promise<Record<string, unknown>> {
  return waitFor(async () => {
    const r = await app.inject({ method: 'GET', url: `/api/servers/${serverId}/status`, headers: authHeaders(token) });
    const status = (r.json() as { status: { state: string } }).status;
    return status.state === state ? (status as unknown as Record<string, unknown>) : null;
  }, timeoutMs);
}

export function multipartBody(fields: Record<string, string>, files: Array<{ field: string; filename: string; content: Buffer; contentType?: string }>): { payload: Buffer; headers: Record<string, string> } {
  const boundary = `----RealmPanelTest${crypto.randomBytes(8).toString('hex')}`;
  const chunks: Buffer[] = [];
  for (const [key, value] of Object.entries(fields)) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`));
  }
  for (const file of files) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${file.field}"; filename="${file.filename}"\r\nContent-Type: ${file.contentType ?? 'application/octet-stream'}\r\n\r\n`,
      ),
    );
    chunks.push(file.content);
    chunks.push(Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(chunks), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

export async function createCustomServer(app: FastifyInstance, token: string, fields: Record<string, string>, jar?: { filename: string; content: Buffer }): Promise<LightMyRequestResponse> {
  const port = fields.port ?? String(await nextPort(app, token));
  const body = multipartBody(
    { name: 'Custom Server', javaVersion: '21', ramMb: '1024', port, maxPlayers: '10', motd: 'Custom', onlineMode: 'true', difficulty: 'normal', gamemode: 'survival', worldType: 'normal', ...fields },
    [{ field: 'jar', ...(jar ?? { filename: 'my-server.jar', content: Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('custom jar data')]) }) }],
  );
  return app.inject({ method: 'POST', url: '/api/servers/custom', headers: { ...authHeaders(token), ...body.headers }, payload: body.payload });
}

export function injectJson(app: FastifyInstance, opts: InjectOptions & { token?: string }): Promise<LightMyRequestResponse> {
  const { token, ...rest } = opts;
  return app.inject({ ...rest, headers: { ...(rest.headers ?? {}), ...(token ? authHeaders(token) : {}) } });
}

export const MOCK_DRIVE_CLIENT_ID = '1234567890-mockclient.apps.googleusercontent.com';
export const MOCK_DRIVE_CLIENT_SECRET = 'GOCSPX-mock-client-secret-value';

/** Configures the mock Google OAuth client and completes the OAuth callback, returning the connected status. */
export async function connectDrive(app: FastifyInstance, adminToken: string, opts: { keepSecret?: boolean } = {}): Promise<Record<string, unknown>> {
  const cfg = await app.inject({
    method: 'PUT',
    url: '/api/drive/config',
    headers: authHeaders(adminToken),
    payload: opts.keepSecret ? { clientId: MOCK_DRIVE_CLIENT_ID } : { clientId: MOCK_DRIVE_CLIENT_ID, clientSecret: MOCK_DRIVE_CLIENT_SECRET },
  });
  if (cfg.statusCode !== 200) throw new Error(`drive config failed: ${cfg.statusCode} ${cfg.body}`);
  const authUrlRes = await app.inject({ method: 'GET', url: '/api/drive/auth-url', headers: authHeaders(adminToken) });
  if (authUrlRes.statusCode !== 200) throw new Error(`drive auth-url failed: ${authUrlRes.statusCode} ${authUrlRes.body}`);
  const authUrl = new URL((authUrlRes.json() as { url: string }).url);
  const state = authUrl.searchParams.get('state')!;
  const cb = await app.inject({ method: 'GET', url: `/api/drive/callback?code=mock-auth-code&state=${encodeURIComponent(state)}`, headers: { accept: 'application/json' } });
  if (cb.statusCode !== 200) throw new Error(`drive callback failed: ${cb.statusCode} ${cb.body}`);
  const status = await app.inject({ method: 'GET', url: '/api/drive/status', headers: authHeaders(adminToken) });
  return status.json() as Record<string, unknown>;
}

/**
 * Builds a small "stored" (uncompressed) zip with raw entry names, so tests can craft
 * archives with hostile names (e.g. "../../escape.txt") or symlink attributes that normal
 * zip writers refuse to produce.
 */
export function buildRawZip(entries: Array<{ name: string; data?: Buffer | string; unixMode?: number }>): Buffer {
  const crc32 = (buf: Buffer): number => {
    let c = ~0;
    for (const byte of buf) {
      c ^= byte;
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return ~c >>> 0;
  };
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data ?? '', 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4); // made by unix
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(((e.unixMode ?? (e.name.endsWith('/') ? 0o040755 : 0o100644)) << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + data.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, centralBuf, eocd]);
}

export async function freePort(): Promise<number> {
  const net = await import('node:net');
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen({ port: 0, host: '127.0.0.1' }, () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}
