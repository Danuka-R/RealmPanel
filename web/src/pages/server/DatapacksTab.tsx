import { useRef, useState } from 'react';
import { FileArchive, FolderOpen, RefreshCw, Trash2, Upload } from 'lucide-react';
import { api, errorMessage, type Datapack, type DatapackList } from '../../api';
import { useResource } from '../../hooks';
import { Badge, Button, EmptyState, IconButton, LoadingBlock, Notice, Toggle, useConfirm, useToast } from '../../ui';
import { formatBytes, formatDateTime } from '../../format';

export function DatapacksTab({ serverId }: { serverId: string }) {
  const toast = useToast();
  const confirm = useConfirm();
  const res = useResource<DatapackList>(() => api.get<DatapackList>(`/api/servers/${serverId}/datapacks`), [serverId]);
  const [uploading, setUploading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const packs = res.data?.packs ?? [];

  const upload = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    if (!/\.zip$/i.test(file.name)) {
      toast.error('Datapacks must be .zip files. Rename the folder to a .zip first if needed.');
      if (fileRef.current) fileRef.current.value = '';
      return;
    }
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('file', file, file.name);
      const r = await api.form<DatapackList>(`/api/servers/${serverId}/datapacks`, fd);
      res.setData({ folder: r.folder, packs: r.packs });
      toast.success(`Datapack “${file.name}” uploaded. Use /reload or restart the server to load it.`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const toggle = async (pack: Datapack, enabled: boolean) => {
    setBusy(pack.name);
    try {
      const r = await api.post<DatapackList>(`/api/servers/${serverId}/datapacks/${encodeURIComponent(pack.name)}/toggle`, { enabled });
      res.setData({ folder: r.folder, packs: r.packs });
      toast.success(enabled ? `Enabled “${pack.name}”` : `Disabled “${pack.name}”`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const remove = async (pack: Datapack) => {
    const ok = await confirm({ title: `Delete datapack “${pack.name}”?`, message: 'The datapack file is removed from the world’s datapacks folder. This cannot be undone.', confirmLabel: 'Delete datapack', danger: true });
    if (!ok) return;
    setBusy(pack.name);
    try {
      const r = await api.delete<DatapackList>(`/api/servers/${serverId}/datapacks/${encodeURIComponent(pack.name)}`);
      res.setData({ folder: r.folder, packs: r.packs });
      toast.success(`Deleted “${pack.name}”`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="card">
      <div className="card-header card-header-between">
        <div>
          <h2 className="card-title">
            <FileArchive size={18} /> Datapacks
            {packs.length > 0 && <Badge tone="slate">{packs.length}</Badge>}
            {res.data?.folder && <Badge tone="teal">{res.data.folder}</Badge>}
          </h2>
          <p className="card-subtitle">
            Datapacks add custom recipes, advancements, loot tables and functions to a world without plugins. Upload a <code>.zip</code> datapack; disabled packs are renamed
            with <code>.disabled</code> at the end so Minecraft ignores them. Reload with <code>/reload</code> or restart the server after changes.
          </p>
        </div>
        <div className="row wrap">
          <Button variant="outline" size="sm" icon={<RefreshCw size={14} />} loading={res.loading && res.data !== null} onClick={() => void res.reload()}>
            Refresh
          </Button>
          <Button size="sm" icon={<Upload size={15} />} loading={uploading} onClick={() => fileRef.current?.click()}>
            Upload datapack
          </Button>
          <input ref={fileRef} type="file" accept=".zip,application/zip" className="sr-only" onChange={(e) => void upload(e.target.files)} aria-label="Choose a datapack zip file" />
        </div>
      </div>
      <div className="card-body stack">
        {res.error && !res.data && (
          <Notice kind="error" action={<Button size="sm" variant="outline" onClick={() => void res.reload()}>Try again</Button>}>
            {res.error}
          </Notice>
        )}
        {res.loading && !res.data ? (
          <LoadingBlock label="Loading datapacks…" />
        ) : packs.length === 0 && !res.error ? (
          <EmptyState
            icon={<FolderOpen size={30} />}
            title="No datapacks yet"
            text="Upload a .zip datapack to add it to this world. The folder is created automatically the first time."
          />
        ) : (
          <div className="list-rows">
            {packs.map((pack) => {
              const pending = busy === pack.name;
              return (
                <div key={pack.name} className="list-row">
                  <div className="user-info grow">
                    <div className="user-title-line">
                      <span className="user-name mono">{pack.name}</span>
                      {pack.enabled ? <Badge tone="green">Enabled</Badge> : <Badge tone="slate">Disabled</Badge>}
                      {pack.isDir && <Badge tone="amber">Folder</Badge>}
                    </div>
                    <div className="user-meta muted small">
                      {pack.isDir ? 'Datapack folder' : formatBytes(pack.size)} · modified {formatDateTime(pack.modifiedAt)}
                    </div>
                  </div>
                  <div className="user-actions">
                    <Toggle checked={pack.enabled} disabled={pending} onChange={(v) => void toggle(pack, v)} label={`${pack.enabled ? 'Disable' : 'Enable'} ${pack.name}`} />
                    <IconButton label={`Delete ${pack.name}`} className="icon-btn-danger" disabled={pending} onClick={() => void remove(pack)}>
                      <Trash2 size={15} />
                    </IconButton>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
