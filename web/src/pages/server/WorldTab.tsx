import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Download, FolderTree, Globe2, Import, Layers, Pencil, Plus, RefreshCw, Save, Trash2, Upload } from 'lucide-react';
import {
  api,
  downloadFile,
  errorMessage,
  type Server,
  type WorldRegenerateResult,
  type WorldResponse,
  type WorldTemplate,
} from '../../api';
import { useAuth } from '../../auth';
import { useResource } from '../../hooks';
import { Badge, Button, EmptyState, Field, IconButton, LoadingBlock, Modal, Notice, useConfirm, useToast } from '../../ui';
import { formatBytes, formatDateTime } from '../../format';

interface TemplateDraft {
  id: string | null;
  name: string;
  description: string;
  worldType: 'normal' | 'flat' | 'superflat';
  flatLayers: string;
  seed: string;
}

const WORLD_TYPES: Array<{ value: 'normal' | 'flat' | 'superflat'; label: string }> = [
  { value: 'normal', label: 'Normal — standard terrain with every biome' },
  { value: 'flat', label: 'Flat — classic superflat world' },
  { value: 'superflat', label: 'Superflat — custom layers' },
];

function templateWorldType(t: WorldTemplate): string {
  return t.worldType ?? t.world_type ?? 'normal';
}

function templateFlatLayers(t: WorldTemplate): string {
  return t.flatLayers ?? t.flat_layers ?? '';
}

export function WorldTab({ server, onServerChange }: { server: Server; onServerChange: (s: Server) => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  const { can } = useAuth();
  const canWrite = can('server.world');
  const canViewPerformance = can('server.view');

  const res = useResource<WorldResponse>(() => api.get<WorldResponse>(`/api/servers/${server.id}/world`), [server.id]);
  const [templateId, setTemplateId] = useState('');
  const [worldType, setWorldType] = useState('normal');
  const [flatLayers, setFlatLayers] = useState('');
  const [seed, setSeed] = useState('');
  const [initialized, setInitialized] = useState(false);
  const [saving, setSaving] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [busyExport, setBusyExport] = useState<string | null>(null);
  const importRef = useRef<HTMLInputElement>(null);

  // Template manager
  const [draft, setDraft] = useState<TemplateDraft | null>(null);
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [templateError, setTemplateError] = useState<string | null>(null);
  const [busyTemplate, setBusyTemplate] = useState<string | null>(null);

  const config = res.data?.config;
  const running = res.data?.running ?? ['online', 'starting', 'stopping'].includes(server.status.state);
  const templates = useMemo(() => res.data?.templates ?? [], [res.data]);
  const exports = res.data?.exports ?? [];

  // Fill the form once when the world config first arrives (and after a save/regenerate refreshes it).
  useEffect(() => {
    if (!config || initialized) return;
    setTemplateId(config.template && templates.some((t) => t.id === config.template) ? config.template : '');
    setWorldType(config.worldType || 'normal');
    setFlatLayers(config.flatLayers ?? '');
    setSeed(config.seed ?? '');
    setInitialized(true);
  }, [config, templates, initialized]);

  const onPickTemplate = (id: string) => {
    setTemplateId(id);
    const t = templates.find((x) => x.id === id);
    if (t && id) {
      setWorldType(templateWorldType(t));
      setFlatLayers(templateFlatLayers(t));
      if (t.seed) setSeed(t.seed);
    }
  };

  const saveWorld = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const body = templateId
        ? { templateId, seed: seed.trim() || undefined }
        : { templateId: null, worldType, flatLayers: worldType === 'normal' ? null : flatLayers.trim() || null, seed: seed.trim() || null };
      const r = await api.put<{ config: WorldResponse['config']; server: Server }>(`/api/servers/${server.id}/world`, body);
      res.setData((cur) => (cur ? { ...cur, config: r.config } : cur));
      onServerChange(r.server);
      setInitialized(false);
      toast.success('World settings saved. They apply the next time the world is created or regenerated.');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const regenerate = async () => {
    const ok = await confirm({
      title: `Regenerate the world of “${server.name}”?`,
      message: (
        <>
          <p>The current world folders are deleted and a fresh world is generated with the saved settings on the next start. A pre-change backup is created first, so you can restore it from the Backups tab.</p>
          <p className="muted small">Players&apos; builds in the world will be gone. The server must be stopped.</p>
        </>
      ),
      confirmLabel: 'Delete world and regenerate',
      danger: true,
    });
    if (!ok) return;
    setRegenerating(true);
    try {
      const r = await api.post<WorldRegenerateResult>(`/api/servers/${server.id}/world/regenerate`, {});
      res.setData((cur) => (cur ? { ...cur, config: r.config } : cur));
      onServerChange(r.server);
      toast.success(`World deleted (${r.deleted.join(', ') || 'none'}). Start the server to generate a fresh world.${r.backupId ? ' A backup was saved.' : ''}`);
      void res.reload({ quiet: true });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setRegenerating(false);
    }
  };

  const exportWorld = async () => {
    setExporting(true);
    try {
      const r = await api.post<{ exports: WorldResponse['exports'] }>(`/api/servers/${server.id}/world/exports`);
      res.setData((cur) => (cur ? { ...cur, exports: r.exports } : cur));
      toast.success('World exported. Download the zip below and keep it somewhere safe.');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setExporting(false);
    }
  };

  const downloadExport = async (file: string) => {
    setBusyExport(file);
    try {
      await downloadFile(`/api/servers/${server.id}/world/exports/${encodeURIComponent(file)}`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusyExport(null);
    }
  };

  const importWorld = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    setImporting(true);
    try {
      const fd = new FormData();
      fd.append('file', file, file.name);
      const r = await api.form<{ ok: boolean; folders: string[]; backupId: string | null }>(`/api/servers/${server.id}/world/import`, fd);
      toast.success(`World imported (${r.folders.join(', ')}).${r.backupId ? ' The old world was backed up first.' : ''} Start the server to play.`);
      void res.reload({ quiet: true });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setImporting(false);
      if (importRef.current) importRef.current.value = '';
    }
  };

  // ---- templates

  const openNewTemplate = () => {
    setTemplateError(null);
    setDraft({ id: null, name: '', description: '', worldType: 'superflat', flatLayers: 'bedrock:1, dirt:2, grass_block:1', seed: '' });
  };

  const openEditTemplate = (t: WorldTemplate) => {
    setTemplateError(null);
    setDraft({
      id: t.id,
      name: t.name,
      description: t.description ?? '',
      worldType: (templateWorldType(t) as TemplateDraft['worldType']) || 'normal',
      flatLayers: templateFlatLayers(t),
      seed: t.seed ?? '',
    });
  };

  const saveTemplate = async (e: FormEvent) => {
    e.preventDefault();
    if (!draft || savingTemplate) return;
    if (draft.name.trim().length < 2) {
      setTemplateError('Give the template a name of at least 2 characters.');
      return;
    }
    setSavingTemplate(true);
    setTemplateError(null);
    try {
      const body = {
        name: draft.name.trim(),
        description: draft.description.trim() || null,
        worldType: draft.worldType,
        flatLayers: draft.worldType === 'normal' ? null : draft.flatLayers.trim() || null,
        seed: draft.seed.trim() || null,
      };
      if (draft.id) {
        const r = await api.patch<{ template: WorldTemplate }>(`/api/world-templates/${encodeURIComponent(draft.id)}`, body);
        res.setData((cur) => (cur ? { ...cur, templates: cur.templates.map((t) => (t.id === r.template.id ? r.template : t)) } : cur));
        toast.success(`Template “${r.template.name}” updated.`);
      } else {
        const r = await api.post<{ template: WorldTemplate }>('/api/world-templates', body);
        res.setData((cur) => (cur ? { ...cur, templates: [...cur.templates, r.template] } : cur));
        toast.success(`Template “${r.template.name}” saved to your templates.`);
      }
      setDraft(null);
    } catch (err) {
      setTemplateError(errorMessage(err));
    } finally {
      setSavingTemplate(false);
    }
  };

  const deleteTemplate = async (t: WorldTemplate) => {
    const ok = await confirm({ title: `Delete template “${t.name}”?`, message: 'Servers already using it keep their current world settings.', confirmLabel: 'Delete template', danger: true });
    if (!ok) return;
    setBusyTemplate(t.id);
    try {
      await api.delete(`/api/world-templates/${encodeURIComponent(t.id)}`);
      res.setData((cur) => (cur ? { ...cur, templates: cur.templates.filter((x) => x.id !== t.id) } : cur));
      if (templateId === t.id) setTemplateId('');
      toast.success(`Deleted template “${t.name}”`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusyTemplate(null);
    }
  };

  if (res.loading && !res.data) {
    return (
      <div className="card">
        <LoadingBlock label="Loading world settings…" />
      </div>
    );
  }

  if (!res.data || !config) {
    return (
      <div className="card">
        <div className="card-body">
          <Notice kind="error" action={<Button size="sm" variant="outline" onClick={() => void res.reload()}>Try again</Button>}>
            {res.error || 'Could not load the world settings.'}
          </Notice>
        </div>
      </div>
    );
  }

  const isFlat = worldType !== 'normal';

  return (
    <div className="stack">
      {/* ------------------------------------------------------------ world config */}
      <div className="card">
        <div className="card-header card-header-between">
          <div>
            <h2 className="card-title">
              <Globe2 size={18} /> World
              <Badge tone="slate">{config.levelName}</Badge>
            </h2>
            <p className="card-subtitle">
              Choose the kind of world, the flat layers and the seed. These settings are written to <code>server.properties</code>. Stop the server before changing or
              regenerating the world.
            </p>
          </div>
          <Button size="sm" variant="outline" icon={<RefreshCw size={14} />} loading={res.loading && res.data !== null} onClick={() => void res.reload({ quiet: true })}>
            Refresh
          </Button>
        </div>
        <div className="card-body stack">
          {running && (
            <Notice kind="warning">The server is running. Stop it first to change the world settings, regenerate, or import a world.</Notice>
          )}
          <form onSubmit={(e) => void saveWorld(e)} className="stack">
            <Field label="Start from a template" htmlFor="world-template" hint="Pick a ready-made world or one of your own templates. Choose “Custom” to set every option by hand.">
              <select id="world-template" className="select" value={templateId} onChange={(e) => onPickTemplate(e.target.value)} disabled={!canWrite || running}>
                <option value="">Custom settings</option>
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                    {t.builtin ? ' (built-in)' : t.id === config.template ? ' — current' : ''}
                  </option>
                ))}
              </select>
            </Field>
            <div className="form-grid">
              <Field label="World type" htmlFor="world-type">
                <select
                  id="world-type"
                  className="select"
                  value={worldType}
                  onChange={(e) => {
                    setWorldType(e.target.value);
                    setTemplateId('');
                  }}
                  disabled={!canWrite || running || Boolean(templateId)}
                >
                  {WORLD_TYPES.map((w) => (
                    <option key={w.value} value={w.value}>
                      {w.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Seed (optional)" htmlFor="world-seed" hint="Letters, numbers, dashes or a number. Leave empty for a random world.">
                <input id="world-seed" className="input mono" value={seed} onChange={(e) => setSeed(e.target.value)} placeholder="Random" maxLength={40} disabled={!canWrite || running} spellCheck={false} />
              </Field>
            </div>
            {isFlat && (
              <Field
                label="Flat layers"
                htmlFor="world-layers"
                hint="One layer per entry: block:count separated by commas. Example: bedrock:1, dirt:2, grass_block:1"
              >
                <input
                  id="world-layers"
                  className="input mono"
                  value={flatLayers}
                  onChange={(e) => {
                    setFlatLayers(e.target.value);
                    setTemplateId('');
                  }}
                  placeholder="bedrock:1, dirt:2, grass_block:1"
                  maxLength={500}
                  disabled={!canWrite || running || Boolean(templateId)}
                  spellCheck={false}
                />
              </Field>
            )}
            {canWrite && (
              <div className="row wrap">
                <Button type="submit" loading={saving} disabled={running} icon={<Save size={16} />}>
                  Save world settings
                </Button>
                <Button variant="danger-outline" loading={regenerating} disabled={running} onClick={() => void regenerate()} icon={<Trash2 size={15} />}>
                  Delete world &amp; regenerate
                </Button>
              </div>
            )}
          </form>
          <div className="muted small">
            Saved settings: type <strong>{config.worldType}</strong>
            {config.flatLayers ? (
              <>
                {' '}
                · layers <code>{config.flatLayers}</code>
              </>
            ) : null}
            {config.seed ? (
              <>
                {' '}
                · seed <code>{config.seed}</code>
              </>
            ) : null}
            {config.template ? (
              <>
                {' '}
                · template <code>{config.template}</code>
              </>
            ) : null}
          </div>
        </div>
      </div>

      {/* ------------------------------------------------------------ export / import */}
      <div className="card">
        <div className="card-header card-header-between">
          <div>
            <h2 className="card-title">
              <Layers size={18} /> Export &amp; import worlds
              {exports.length > 0 && <Badge tone="slate">{exports.length} export{exports.length === 1 ? '' : 's'}</Badge>}
            </h2>
            <p className="card-subtitle">
              Export zips the world folders so you can download a copy. Import a world zip to replace this server&apos;s world (a backup is made first). Imports
              need the server stopped; exports are safest while stopped too.
            </p>
          </div>
          {canWrite && (
            <div className="row wrap">
              <Button variant="outline" size="sm" loading={exporting} onClick={() => void exportWorld()} icon={<Download size={15} />}>
                Export world now
              </Button>
              <Button size="sm" loading={importing} disabled={running} onClick={() => importRef.current?.click()} icon={<Upload size={15} />}>
                Import world zip
              </Button>
              <input ref={importRef} type="file" accept=".zip,application/zip" className="sr-only" onChange={(e) => void importWorld(e.target.files)} aria-label="Import world zip file" />
            </div>
          )}
        </div>
        <div className="card-body stack">
          {running && <Notice kind="info">Stop the server before importing a world zip.</Notice>}
          {exports.length === 0 ? (
            <EmptyState
              icon={<FolderTree size={28} />}
              title="No world exports yet"
              text="Export the world to download a zip copy of the overworld, Nether and End folders."
            />
          ) : (
            <div className="list-rows">
              {exports.map((ex) => (
                <div key={ex.file} className="list-row">
                  <div className="user-info grow">
                    <div className="user-title-line">
                      <span className="user-name mono">{ex.file}</span>
                      <Badge tone="slate">{formatBytes(ex.size)}</Badge>
                    </div>
                    <div className="user-meta muted small">Created {formatDateTime(ex.createdAt)}</div>
                  </div>
                  <Button size="sm" variant="outline" icon={<Download size={14} />} loading={busyExport === ex.file} onClick={() => void downloadExport(ex.file)}>
                    Download
                  </Button>
                </div>
              ))}
            </div>
          )}
          <p className="muted small">
            <Import size={13} /> Import accepts zips that contain a world folder with <code>level.dat</code> (for example an export from this panel, or a single
            world folder zipped with <code>level.dat</code> at the top).
          </p>
        </div>
      </div>

      {/* ------------------------------------------------------------ templates */}
      <div className="card">
        <div className="card-header card-header-between">
          <div>
            <h2 className="card-title">
              <Globe2 size={18} /> World templates
              <Badge tone="slate">{templates.length}</Badge>
            </h2>
            <p className="card-subtitle">
              Reusable world presets for this account. Built-in templates cover normal, superflat plains, desert, snow, stone arena and ocean worlds. Your own
              templates are private to you and can be reused when creating new servers.
            </p>
          </div>
          {canWrite && (
            <Button size="sm" icon={<Plus size={15} />} onClick={openNewTemplate}>
              New template
            </Button>
          )}
        </div>
        <div className="card-body stack">
          {templates.length === 0 ? (
            <p className="muted small">No templates available.</p>
          ) : (
            <div className="list-rows">
              {templates.map((t) => (
                <div key={t.id} className="list-row">
                  <div className="user-info grow">
                    <div className="user-title-line">
                      <span className="user-name">{t.name}</span>
                      <Badge tone={t.builtin ? 'slate' : 'teal'}>{t.builtin ? 'Built-in' : 'My template'}</Badge>
                      <Badge tone="blue">{templateWorldType(t)}</Badge>
                      {(templateWorldType(t) !== 'normal' || templateFlatLayers(t)) && templateFlatLayers(t) && (
                        <span className="muted small mono">{templateFlatLayers(t)}</span>
                      )}
                    </div>
                    {t.description && <div className="user-meta small">{t.description}</div>}
                    {t.seed && <div className="user-meta muted small">Seed: <code>{t.seed}</code></div>}
                  </div>
                  {!t.builtin && canWrite && (
                    <div className="user-actions">
                      <IconButton label={`Edit template ${t.name}`} disabled={busyTemplate === t.id} onClick={() => openEditTemplate(t)}>
                        <Pencil size={15} />
                      </IconButton>
                      <IconButton label={`Delete template ${t.name}`} className="icon-btn-danger" disabled={busyTemplate === t.id} onClick={() => void deleteTemplate(t)}>
                        <Trash2 size={15} />
                      </IconButton>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
          {canViewPerformance && (
            <p className="muted small">Tip: pick a template above to load its settings into the form, then press “Save world settings”.</p>
          )}
        </div>
      </div>

      {draft && (
        <Modal
          title={draft.id ? 'Edit world template' : 'New world template'}
          onClose={() => !savingTemplate && setDraft(null)}
          busy={savingTemplate}
          icon={<Globe2 size={18} />}
          footer={
            <>
              <Button variant="outline" onClick={() => setDraft(null)} disabled={savingTemplate}>
                Cancel
              </Button>
              <Button type="submit" form="template-form" loading={savingTemplate}>
                {draft.id ? 'Save template' : 'Create template'}
              </Button>
            </>
          }
        >
          <form id="template-form" onSubmit={(e) => void saveTemplate(e)} className="stack" noValidate>
            {templateError && <Notice kind="error">{templateError}</Notice>}
            <Field label="Template name" htmlFor="tpl-name">
              <input id="tpl-name" className="input" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="e.g. PvP arena" maxLength={50} autoFocus />
            </Field>
            <Field label="Description (optional)" htmlFor="tpl-desc">
              <input id="tpl-desc" className="input" value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} placeholder="What is this world for?" maxLength={300} />
            </Field>
            <Field label="World type" htmlFor="tpl-type">
              <select id="tpl-type" className="select" value={draft.worldType} onChange={(e) => setDraft({ ...draft, worldType: e.target.value as TemplateDraft['worldType'] })}>
                {WORLD_TYPES.map((w) => (
                  <option key={w.value} value={w.value}>
                    {w.label}
                  </option>
                ))}
              </select>
            </Field>
            {draft.worldType !== 'normal' && (
              <Field label="Flat layers" htmlFor="tpl-layers" hint="block:count separated by commas, e.g. bedrock:1, stone:10">
                <input id="tpl-layers" className="input mono" value={draft.flatLayers} onChange={(e) => setDraft({ ...draft, flatLayers: e.target.value })} maxLength={500} spellCheck={false} />
              </Field>
            )}
            <Field label="Seed (optional)" htmlFor="tpl-seed">
              <input id="tpl-seed" className="input mono" value={draft.seed} onChange={(e) => setDraft({ ...draft, seed: e.target.value })} placeholder="Random" maxLength={40} spellCheck={false} />
            </Field>
          </form>
        </Modal>
      )}
    </div>
  );
}
