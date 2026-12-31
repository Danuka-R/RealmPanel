import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db.js';
import { createTestApp, type TestApp } from './helpers.js';

const tempDirs: string[] = [];
const apps: TestApp[] = [];

function seedDatabase(users: Array<{ username: string; role: string; createdAt: string }>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'realmpanel-owner-migration-'));
  tempDirs.push(dir);
  const db = openDatabase(path.join(dir, 'realmpanel.db'));
  try {
    const insert = db.prepare('INSERT INTO users (id, username, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)');
    for (const user of users) {
      insert.run(`user-${user.username}`, user.username, 'not-a-real-password-hash', user.role, user.createdAt);
    }
  } finally {
    db.close();
  }
  return dir;
}

async function openApp(dataDir: string): Promise<TestApp> {
  const t = await createTestApp({ env: { REALMPANEL_DATA_DIR: dataDir } });
  apps.push(t);
  return t;
}

function roles(t: TestApp): Array<{ id: string; username: string; role: string }> {
  return t.app.ctx.db.prepare('SELECT id, username, role FROM users ORDER BY created_at ASC').all() as Array<{
    id: string;
    username: string;
    role: string;
  }>;
}

afterEach(async () => {
  while (apps.length) {
    await apps.pop()!.close();
  }
  while (tempDirs.length) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

describe('Owner migration for existing installs', () => {
  it('promotes the earliest-created Admin to Owner when no Owner account exists, and logs it', async () => {
    const dir = seedDatabase([
      { username: 'viewer-first', role: 'viewer', createdAt: '2025-12-01T00:00:00.000Z' },
      { username: 'admin-later', role: 'admin', createdAt: '2026-02-01T00:00:00.000Z' },
      { username: 'admin-earliest', role: 'admin', createdAt: '2026-01-01T00:00:00.000Z' },
      { username: 'moderator', role: 'moderator', createdAt: '2026-03-01T00:00:00.000Z' },
    ]);

    const t = await openApp(dir);
    const after = roles(t);

    expect(after.map((u) => [u.username, u.role])).toEqual([
      ['viewer-first', 'viewer'],
      ['admin-earliest', 'owner'],
      ['admin-later', 'admin'],
      ['moderator', 'moderator'],
    ]);
    expect(after.filter((u) => u.role === 'owner')).toHaveLength(1);
    expect(after).toHaveLength(4);

    const audit = t.app.ctx.audit.list({ action: 'user.migrate_owner', limit: 10 }).entries;
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ username: 'admin-earliest', action: 'user.migrate_owner' });
    expect(audit[0]?.details).toContain('admin-earliest');
  });

  it('leaves the database unchanged when an Owner account already exists', async () => {
    const dir = seedDatabase([
      { username: 'earlier-admin', role: 'admin', createdAt: '2026-01-01T00:00:00.000Z' },
      { username: 'existing-owner', role: 'owner', createdAt: '2026-02-01T00:00:00.000Z' },
      { username: 'another-admin', role: 'admin', createdAt: '2026-03-01T00:00:00.000Z' },
    ]);

    const t = await openApp(dir);
    const after = roles(t);

    expect(after.map((u) => [u.username, u.role])).toEqual([
      ['earlier-admin', 'admin'],
      ['existing-owner', 'owner'],
      ['another-admin', 'admin'],
    ]);
    expect(after.filter((u) => u.role === 'owner')).toHaveLength(1);
    expect(after).toHaveLength(3);
    expect(t.app.ctx.audit.list({ action: 'user.migrate_owner', limit: 10 }).entries).toHaveLength(0);
  });
});
