import { useEffect, useMemo, useState } from 'react';
import { Code2, Info, RotateCcw, Save, SlidersHorizontal } from 'lucide-react';
import { api, errorMessage, type PropertiesResponse, type Server } from '../../api';
import { useResource } from '../../hooks';
import { Button, LoadingBlock, Notice, Toggle, useConfirm, useToast } from '../../ui';

type Section = 'General' | 'World' | 'Network' | 'Advanced';

interface PropDef {
  key: string;
  label: string;
  hint?: string;
  section: Section;
  kind: 'text' | 'number' | 'bool' | 'select';
  options?: string[];
  min?: number;
  max?: number;
  /** Editing requires the server to be stopped. */
  stoppedOnly?: boolean;
}

const DIFFICULTIES = ['peaceful', 'easy', 'normal', 'hard'];
const GAMEMODES = ['survival', 'creative', 'adventure', 'spectator'];
const LEVEL_TYPES = ['minecraft:normal', 'minecraft:flat', 'minecraft:large_biomes', 'minecraft:amplified', 'DEFAULT', 'FLAT', 'LARGEBIOMES', 'AMPLIFIED'];

const PROPS: PropDef[] = [
  { key: 'motd', label: 'Message of the day', hint: 'Shown in the Minecraft server list. Up to 59 characters.', section: 'General', kind: 'text' },
  { key: 'max-players', label: 'Max players', hint: '1–500 players.', section: 'General', kind: 'number', min: 1, max: 500 },
  { key: 'difficulty', label: 'Difficulty', section: 'General', kind: 'select', options: DIFFICULTIES },
  { key: 'gamemode', label: 'Default game mode', section: 'General', kind: 'select', options: GAMEMODES },
  { key: 'force-gamemode', label: 'Force game mode', hint: 'Players always join with the default game mode.', section: 'General', kind: 'bool' },
  { key: 'hardcore', label: 'Hardcore mode', hint: 'Players are put in spectator mode when they die.', section: 'General', kind: 'bool' },
  { key: 'pvp', label: 'PvP', hint: 'Allow players to fight each other.', section: 'General', kind: 'bool' },

  { key: 'level-name', label: 'World folder name', hint: 'The folder inside the server directory that holds the main world.', section: 'World', kind: 'text' },
  { key: 'level-seed', label: 'Level seed', hint: 'Leave empty for a random world.', section: 'World', kind: 'text' },
  { key: 'level-type', label: 'Level type', hint: 'Changing this only affects worlds generated after the old one is removed.', section: 'World', kind: 'select', options: LEVEL_TYPES },
  { key: 'allow-nether', label: 'Allow the Nether', section: 'World', kind: 'bool' },
  { key: 'spawn-protection', label: 'Spawn protection', hint: 'Radius in blocks around spawn where only operators can build. 0 disables it.', section: 'World', kind: 'number', min: 0, max: 1000 },
  { key: 'spawn-monsters', label: 'Spawn monsters', section: 'World', kind: 'bool' },
  { key: 'spawn-animals', label: 'Spawn animals', section: 'World', kind: 'bool' },
  { key: 'spawn-npcs', label: 'Spawn villagers', section: 'World', kind: 'bool' },
  { key: 'generate-structures', label: 'Generate structures', hint: 'Villages, temples, strongholds and other structures.', section: 'World', kind: 'bool' },
  { key: 'max-world-size', label: 'Max world size', hint: 'World border radius in blocks (1–29999984).', section: 'World', kind: 'number', min: 1, max: 29999984 },

  { key: 'server-port', label: 'Server port', hint: 'The port players connect to. Stop the server before changing it.', section: 'Network', kind: 'number', min: 1024, max: 65535, stoppedOnly: true },
  { key: 'online-mode', label: 'Online mode', hint: 'Verify players with their Mojang/Microsoft account. Only turn off for private testing or proxy setups.', section: 'Network', kind: 'bool' },
  { key: 'white-list', label: 'Whitelist', hint: 'Only players on the whitelist can join.', section: 'Network', kind: 'bool' },
  { key: 'enforce-whitelist', label: 'Enforce whitelist', hint: 'Kicks whitelisted players who were removed from the list.', section: 'Network', kind: 'bool' },
  { key: 'allow-flight', label: 'Allow flight', hint: 'Needed for many mods and flying plugins. Can let hacked clients fly in vanilla.', section: 'Network', kind: 'bool' },
  { key: 'view-distance', label: 'View distance', hint: 'Chunks sent to players (3–32). Higher uses much more CPU and bandwidth.', section: 'Network', kind: 'number', min: 3, max: 32 },
  { key: 'simulation-distance', label: 'Simulation distance', hint: 'Chunks that are fully simulated (3–32).', section: 'Network', kind: 'number', min: 3, max: 32 },
  { key: 'enable-status', label: 'Show in server list', hint: 'Responds to server list pings. Turn off to hide the server.', section: 'Network', kind: 'bool' },
  { key: 'hide-online-players', label: 'Hide online players', hint: 'Hides the player list in the server list ping.', section: 'Network', kind: 'bool' },
  { key: 'player-idle-timeout', label: 'Idle timeout (minutes)', hint: 'Kick players who are idle for this many minutes. 0 disables it.', section: 'Network', kind: 'number', min: 0, max: 1440 },
  { key: 'network-compression-threshold', label: 'Compression threshold', hint: 'Packet size in bytes before compression is used. -1 disables it, 256 is the default.', section: 'Network', kind: 'number', min: -1, max: 65535 },
  { key: 'prevent-proxy-connections', label: 'Prevent proxy connections', hint: 'Rejects players whose IP does not match their Mojang account.', section: 'Network', kind: 'bool' },

  { key: 'enable-command-block', label: 'Enable command blocks', section: 'Advanced', kind: 'bool' },
  { key: 'op-permission-level', label: 'Operator permission level', hint: '0–4. 4 gives operators full access.', section: 'Advanced', kind: 'number', min: 0, max: 4 },
  { key: 'function-permission-level', label: 'Function permission level', hint: '1–4. Permission level used by functions in datapacks.', section: 'Advanced', kind: 'number', min: 1, max: 4 },
  { key: 'broadcast-console-to-ops', label: 'Broadcast console to operators', section: 'Advanced', kind: 'bool' },
  { key: 'log-ips', label: 'Log player IPs', section: 'Advanced', kind: 'bool' },
  { key: 'max-tick-time', label: 'Max tick time (ms)', hint: 'A single tick taking longer than this triggers the watchdog. -1 disables it.', section: 'Advanced', kind: 'number', min: -1, max: 600000 },
  { key: 'sync-chunk-writes', label: 'Sync chunk writes', section: 'Advanced', kind: 'bool' },
  { key: 'use-native-transport', label: 'Use native transport', hint: 'Linux optimisations for networking.', section: 'Advanced', kind: 'bool' },
  { key: 'require-resource-pack', label: 'Require resource pack', section: 'Advanced', kind: 'bool' },
  { key: 'enable-query', label: 'Enable GameSpy4 query', section: 'Advanced', kind: 'bool' },
  { key: 'enable-rcon', label: 'Enable RCON', hint: 'RCON is not exposed by RealmPanel. Use the console instead.', section: 'Advanced', kind: 'bool' },
  { key: 'rate-limit', label: 'Packet rate limit', hint: 'Max packets per second per player. 0 disables it.', section: 'Advanced', kind: 'number', min: 0, max: 10000 },
];

const SECTIONS: Section[] = ['General', 'World', 'Network', 'Advanced'];

function fallbackValue(server: Server, key: string): string {
  const fallbacks: Record<string, string> = {
    motd: server.motd,
    'server-port': String(server.port),
    'max-players': String(server.maxPlayers),
    difficulty: server.difficulty,
    gamemode: server.gamemode,
    'force-gamemode': 'false',
    hardcore: 'false',
    pvp: 'true',
    'level-name': 'world',
    'level-seed': '',
    'level-type': 'minecraft:normal',
    'allow-nether': 'true',
    'spawn-protection': '16',
    'spawn-monsters': 'true',
    'spawn-animals': 'true',
    'spawn-npcs': 'true',
    'generate-structures': 'true',
    'max-world-size': '29999984',
    'online-mode': server.onlineMode ? 'true' : 'false',
    'white-list': 'false',
    'enforce-whitelist': 'false',
    'allow-flight': 'false',
    'view-distance': '10',
    'simulation-distance': '10',
    'enable-status': 'true',
    'hide-online-players': 'false',
    'player-idle-timeout': '0',
    'network-compression-threshold': '256',
    'prevent-proxy-connections': 'false',
    'enable-command-block': 'true',
    'op-permission-level': '4',
    'function-permission-level': '2',
    'broadcast-console-to-ops': 'true',
    'log-ips': 'true',
    'max-tick-time': '60000',
    'sync-chunk-writes': 'true',
    'use-native-transport': 'true',
    'require-resource-pack': 'false',
    'enable-query': 'false',
    'enable-rcon': 'false',
    'rate-limit': '0',
  };
  return fallbacks[key] ?? '';
}

export function PropertiesTab({ server, onServerChange }: { server: Server; onServerChange: (s: Server) => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  const res = useResource<PropertiesResponse>(() => api.get<PropertiesResponse>(`/api/servers/${server.id}/properties`), [server.id]);

  const [mode, setMode] = useState<'friendly' | 'raw'>('friendly');
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [rawDraft, setRawDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const original = useMemo(() => {
    const map: Record<string, string> = {};
    for (const p of PROPS) map[p.key] = res.data?.map[p.key] ?? fallbackValue(server, p.key);
    return map;
  }, [res.data, server]);

  // Reset the local drafts whenever fresh server data arrives from the backend.
  useEffect(() => {
    if (!res.data) return;
    setDraft({ ...original });
    setRawDraft(res.data.raw);
    setErrors({});
  }, [res.data]);

  const running = server.status.state === 'online' || server.status.state === 'starting' || server.status.state === 'stopping';

  const changedKeys = useMemo(() => PROPS.filter((p) => (draft[p.key] ?? '') !== (original[p.key] ?? '')).map((p) => p.key), [draft, original]);
  const rawDirty = rawDraft !== (res.data?.raw ?? '');
  const friendlyDirty = changedKeys.length > 0;

  const setValue = (key: string, value: string) => {
    setDraft((d) => ({ ...d, [key]: value }));
    setErrors((e) => {
      if (!e[key]) return e;
      const next = { ...e };
      delete next[key];
      return next;
    });
  };

  const validate = (): Record<string, string> => {
    const errs: Record<string, string> = {};
    for (const p of PROPS) {
      if (!changedKeys.includes(p.key)) continue;
      const value = draft[p.key] ?? '';
      if (p.kind === 'number') {
        const n = Number(value);
        if (value.trim() === '' || !Number.isInteger(n)) {
          errs[p.key] = 'Enter a whole number';
        } else if ((p.min !== undefined && n < p.min) || (p.max !== undefined && n > p.max)) {
          errs[p.key] = `Must be between ${p.min} and ${p.max}`;
        }
      } else if (p.kind === 'text') {
        const max = p.key === 'motd' ? 59 : 200;
        if (value.length > max) errs[p.key] = `Use at most ${max} characters`;
        if (p.key === 'level-name' && !/^[A-Za-z0-9_.-]{1,80}$/.test(value)) errs[p.key] = 'Use letters, numbers, dot, dash or underscore';
      }
    }
    return errs;
  };

  const saveFriendly = async () => {
    if (saving || !res.data) return;
    const errs = validate();
    setErrors(errs);
    if (Object.keys(errs).length) {
      toast.error('Please fix the highlighted fields before saving.');
      return;
    }
    if (!friendlyDirty) return;
    if (changedKeys.includes('server-port') && running) {
      toast.error('Stop the server before changing the server port.');
      return;
    }
    const updates: Record<string, string> = {};
    for (const key of changedKeys) updates[key] = draft[key] ?? '';
    setSaving(true);
    try {
      const r = await api.put<PropertiesResponse & { server?: Server }>(`/api/servers/${server.id}/properties`, { updates });
      res.setData({ raw: r.raw, map: r.map, entries: r.entries, exists: r.exists, serverPort: r.serverPort });
      if (r.server) onServerChange(r.server);
      toast.success(changedKeys.includes('server-port') ? 'server.properties saved. The new port is used the next time the server starts.' : 'server.properties saved. Restart the server to apply the changes.');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const saveRaw = async () => {
    if (saving || !res.data || !rawDirty) return;
    setSaving(true);
    try {
      const r = await api.put<PropertiesResponse & { server?: Server }>(`/api/servers/${server.id}/properties`, { raw: rawDraft });
      res.setData({ raw: r.raw, map: r.map, entries: r.entries, exists: r.exists, serverPort: r.serverPort });
      setRawDraft(r.raw);
      if (r.server) onServerChange(r.server);
      toast.success('server.properties saved. Restart the server to apply the changes.');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const switchMode = async (next: 'friendly' | 'raw') => {
    if (next === mode) return;
    const dirty = next === 'friendly' ? rawDirty : friendlyDirty;
    if (dirty) {
      const ok = await confirm({
        title: 'Discard unsaved changes?',
        message: 'You have edits that have not been saved to server.properties. Switching view will discard them.',
        confirmLabel: 'Discard changes',
        danger: true,
      });
      if (!ok) return;
      setDraft({ ...original });
      setRawDraft(res.data?.raw ?? '');
      setErrors({});
    }
    setMode(next);
  };

  const discard = async () => {
    const dirty = mode === 'friendly' ? friendlyDirty : rawDirty;
    if (!dirty) return;
    const ok = await confirm({ title: 'Discard unsaved changes?', message: 'Your edits will be lost.', confirmLabel: 'Discard changes', danger: true });
    if (!ok) return;
    setDraft({ ...original });
    setRawDraft(res.data?.raw ?? '');
    setErrors({});
  };

  if (res.loading && !res.data) {
    return (
      <div className="card">
        <LoadingBlock label="Reading server.properties…" />
      </div>
    );
  }

  if (res.error && !res.data) {
    return (
      <div className="card">
        <div className="card-body">
          <Notice kind="error" action={<Button size="sm" variant="outline" onClick={() => void res.reload()}>Try again</Button>}>
            Could not load server.properties: {res.error}
          </Notice>
        </div>
      </div>
    );
  }

  const dirty = mode === 'friendly' ? friendlyDirty : rawDirty;

  return (
    <div className="stack">
      <div className="card">
        <div className="card-header card-header-between">
          <div>
            <h2 className="card-title">
              <SlidersHorizontal size={18} /> server.properties
            </h2>
            <p className="card-subtitle">Change the most important Minecraft settings with friendly controls, or edit the raw file directly.</p>
          </div>
          <div className="segmented" role="tablist" aria-label="Editor mode">
            <button type="button" role="tab" aria-selected={mode === 'friendly'} className={mode === 'friendly' ? 'active' : ''} onClick={() => void switchMode('friendly')}>
              <SlidersHorizontal size={14} /> Friendly
            </button>
            <button type="button" role="tab" aria-selected={mode === 'raw'} className={mode === 'raw' ? 'active' : ''} onClick={() => void switchMode('raw')}>
              <Code2 size={14} /> Raw file
            </button>
          </div>
        </div>

        <div className="card-body stack">
          {!res.data?.exists && (
            <Notice kind="info">
              No server.properties file exists yet — this form shows the defaults that will be written when you save. The server normally creates this file on its first start.
            </Notice>
          )}
          {running && (
            <Notice kind="info">
              The server is running. Settings are saved to disk immediately but Minecraft only reads server.properties at startup — <strong>restart the server</strong> to apply changes.
            </Notice>
          )}

          {mode === 'friendly' ? (
            <>
              {SECTIONS.map((section) => (
                <section key={section} className="prop-section">
                  <h3 className="prop-section-title">{section}</h3>
                  <div className="prop-rows">
                    {PROPS.filter((p) => p.section === section).map((p) => {
                      const value = draft[p.key] ?? '';
                      const changed = value !== (original[p.key] ?? '');
                      const id = `prop-${p.key}`;
                      const lockedPort = Boolean(p.stoppedOnly && running);
                      return (
                        <div key={p.key} className={`prop-row ${changed ? 'prop-changed' : ''}`}>
                          <div className="prop-info">
                            <label className="prop-label" htmlFor={id}>
                              {p.label}
                              {changed && <span className="badge badge-amber">Changed</span>}
                            </label>
                            {p.hint && <div className="prop-hint">{p.hint}</div>}
                            {changed && <div className="prop-key mono">{p.key}</div>}
                            {errors[p.key] && <div className="field-error" role="alert">{errors[p.key]}</div>}
                            {lockedPort && changed && <div className="field-error">Stop the server before changing the port.</div>}
                          </div>
                          <div className="prop-control">
                            {p.kind === 'bool' ? (
                              <Toggle checked={value === 'true'} onChange={(next) => setValue(p.key, next ? 'true' : 'false')} label={p.label} />
                            ) : p.kind === 'select' ? (
                              <select id={id} className="select" value={value} onChange={(e) => setValue(p.key, e.target.value)}>
                                {(p.options ?? []).map((o) => (
                                  <option key={o} value={o}>
                                    {o}
                                  </option>
                                ))}
                                {!(p.options ?? []).includes(value) && value !== '' && <option value={value}>{value}</option>}
                              </select>
                            ) : (
                              <input
                                id={id}
                                className="input"
                                type={p.kind === 'number' ? 'text' : 'text'}
                                inputMode={p.kind === 'number' ? 'numeric' : undefined}
                                value={value}
                                onChange={(e) => setValue(p.key, p.kind === 'number' ? e.target.value.replace(/[^\d-]/g, '') : e.target.value)}
                                maxLength={p.key === 'motd' ? 80 : p.kind === 'number' ? 12 : 160}
                                spellCheck={false}
                                disabled={lockedPort}
                                placeholder={p.key === 'level-seed' ? 'Random' : undefined}
                              />
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              ))}
            </>
          ) : (
            <div className="stack">
              <p className="muted small">
                <Info size={13} /> One <code>key=value</code> pair per line. Lines starting with <code>#</code> are comments. Unknown or unsupported keys are ignored by Minecraft.
              </p>
              <textarea
                className="textarea code-editor raw-properties"
                value={rawDraft}
                onChange={(e) => setRawDraft(e.target.value)}
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                wrap="off"
                aria-label="Raw server.properties contents"
              />
            </div>
          )}
        </div>

        <div className="card-footer card-footer-between">
          <span className="muted small">{dirty ? 'You have unsaved changes.' : 'No unsaved changes.'}</span>
          <div className="row">
            <Button variant="outline" size="sm" icon={<RotateCcw size={14} />} onClick={() => void discard()} disabled={!dirty || saving}>
              Discard
            </Button>
            <Button
              size="sm"
              icon={<Save size={15} />}
              loading={saving}
              disabled={!dirty || (mode === 'friendly' && changedKeys.includes('server-port') && running)}
              onClick={() => void (mode === 'friendly' ? saveFriendly() : saveRaw())}
            >
              Save server.properties
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
