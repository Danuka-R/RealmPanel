import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Download,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Home,
  Pencil,
  RefreshCw,
  Save,
  Trash2,
  Upload,
} from 'lucide-react';
import { api, ApiError, downloadFile, errorMessage, type FileListing, type Server } from '../../api';
import { useAuth } from '../../auth';
import { useResource } from '../../hooks';
import { Button, EmptyState, Field, IconButton, LoadingBlock, Modal, Notice, useConfirm, useToast } from '../../ui';
import { formatBytes, formatDateTime } from '../../format';

interface EditorState {
  path: string;
  content: string;
  original: string;
  size: number;
}

export function FilesTab({ server }: { server: Server }) {
  const toast = useToast();
  const confirm = useConfirm();
  const { can } = useAuth();
  const canWrite = can('server.files.write');
  const [path, setPath] = useState('');
  const [uploading, setUploading] = useState(false);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [saving, setSaving] = useState(false);
  const [openingPath, setOpeningPath] = useState<string | null>(null);
  const [mkdirOpen, setMkdirOpen] = useState(false);
  const [mkdirName, setMkdirName] = useState('');
  const [mkdirBusy, setMkdirBusy] = useState(false);
  const [renameTarget, setRenameTarget] = useState<{ path: string; name: string; isDir: boolean } | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [renameBusy, setRenameBusy] = useState(false);
  const [deletingPath, setDeletingPath] = useState<string | null>(null);
  const [downloadingPath, setDownloadingPath] = useState<string | null>(null);
  const uploadRef = useRef<HTMLInputElement>(null);

  const listing = useResource<FileListing>(() => api.get<FileListing>(`/api/servers/${server.id}/files`, { path }), [server.id, path]);
  const entries = listing.data?.entries ?? [];
  const crumbs = path ? path.split('/').filter(Boolean) : [];
  const parentPath = crumbs.slice(0, -1).join('/');

  const refresh = () => void listing.reload({ quiet: false });

  const openEntry = async (entryPath: string, isDir: boolean) => {
    if (isDir) {
      setPath(entryPath);
      return;
    }
    setOpeningPath(entryPath);
    try {
      const file = await api.get<{ path: string; content: string; size: number }>(`/api/servers/${server.id}/files/read`, { path: entryPath });
      setEditor({ path: file.path, content: file.content, original: file.content, size: file.size });
    } catch (err) {
      const code = err instanceof ApiError ? err.code : undefined;
      if (code === 'BINARY_FILE' || code === 'FILE_TOO_LARGE') {
        toast.info(`${errorMessage(err)} Starting a download instead.`);
        try {
          await downloadFile(`/api/servers/${server.id}/files/download`, { path: entryPath });
        } catch (dlErr) {
          toast.error(errorMessage(dlErr));
        }
      } else {
        toast.error(errorMessage(err));
      }
    } finally {
      setOpeningPath(null);
    }
  };

  const closeEditor = async () => {
    if (!editor) return;
    if (editor.content !== editor.original) {
      const ok = await confirm({ title: 'Discard unsaved changes?', message: `Your changes to ${editor.path} have not been saved.`, confirmLabel: 'Discard changes', danger: true });
      if (!ok) return;
    }
    setEditor(null);
  };

  const saveEditor = async () => {
    if (!editor || saving || !canWrite) return;
    setSaving(true);
    try {
      await api.put(`/api/servers/${server.id}/files/write`, { path: editor.path, content: editor.content });
      toast.success(`Saved ${editor.path}`);
      setEditor({ ...editor, original: editor.content });
      void listing.reload({ quiet: true });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const downloadEntry = async (entryPath: string) => {
    setDownloadingPath(entryPath);
    try {
      await downloadFile(`/api/servers/${server.id}/files/download`, { path: entryPath });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setDownloadingPath(null);
    }
  };

  const uploadFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploading(true);
    try {
      const fd = new FormData();
      for (const f of Array.from(files)) fd.append('files', f, f.name);
      const r = await api.form<{ uploaded: Array<{ name: string; size: number }> }>(`/api/servers/${server.id}/files/upload`, fd, { path });
      toast.success(r.uploaded.length === 1 ? `Uploaded ${r.uploaded[0]!.name}` : `Uploaded ${r.uploaded.length} files`);
      void listing.reload({ quiet: true });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setUploading(false);
      if (uploadRef.current) uploadRef.current.value = '';
    }
  };

  const createFolder = async () => {
    if (mkdirBusy) return;
    const name = mkdirName.trim();
    if (!name) return;
    setMkdirBusy(true);
    try {
      await api.post(`/api/servers/${server.id}/files/mkdir`, { path, name });
      toast.success(`Created folder “${name}”`);
      setMkdirOpen(false);
      setMkdirName('');
      void listing.reload({ quiet: true });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setMkdirBusy(false);
    }
  };

  const doRename = async () => {
    if (!renameTarget || renameBusy) return;
    const newName = renameValue.trim();
    if (!newName || newName === renameTarget.name) {
      setRenameTarget(null);
      return;
    }
    setRenameBusy(true);
    try {
      await api.post(`/api/servers/${server.id}/files/rename`, { path: renameTarget.path, newName });
      toast.success(`Renamed to “${newName}”`);
      setRenameTarget(null);
      void listing.reload({ quiet: true });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setRenameBusy(false);
    }
  };

  const doDelete = async (entry: { path: string; name: string; isDir: boolean }) => {
    const ok = await confirm({
      title: `Delete “${entry.name}”?`,
      message: entry.isDir ? 'This folder and everything inside it will be permanently deleted. This cannot be undone.' : 'This file will be permanently deleted. This cannot be undone.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    setDeletingPath(entry.path);
    try {
      await api.delete(`/api/servers/${server.id}/files`, { path: entry.path });
      toast.success(`Deleted “${entry.name}”`);
      void listing.reload({ quiet: true });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setDeletingPath(null);
    }
  };

  // Warn before leaving the page with unsaved editor changes.
  useEffect(() => {
    if (!editor || editor.content === editor.original) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [editor]);

  return (
    <div className="card">
      <div className="card-header card-header-between">
        <div>
          <h2 className="card-title">
            <FolderOpen size={18} /> Files
          </h2>
          <p className="card-subtitle">
            {canWrite ? 'Browse, edit and upload files inside this server\u2019s folder.' : 'Browse and download files inside this server\u2019s folder. Your role has read-only access.'}
          </p>
        </div>
        <div className="row wrap">
          {canWrite && (
            <>
              <Button variant="outline" size="sm" icon={<FolderPlus size={15} />} onClick={() => { setMkdirOpen(true); setMkdirName(''); }}>
                New folder
              </Button>
              <Button variant="outline" size="sm" icon={<Upload size={15} />} loading={uploading} onClick={() => uploadRef.current?.click()}>
                Upload
              </Button>
              <input ref={uploadRef} type="file" multiple className="sr-only" onChange={(e) => void uploadFiles(e.target.files)} aria-label="Upload files" />
            </>
          )}
          <Button variant="outline" size="sm" icon={<RefreshCw size={15} />} onClick={refresh} loading={listing.loading && listing.data !== null}>
            Refresh
          </Button>
        </div>
      </div>

      {!canWrite && (
        <div className="card-body" style={{ paddingBottom: 0 }}>
          <Notice kind="info">Your role can view and download files, but cannot edit, upload, rename or delete them. Ask the server owner if you need write access.</Notice>
        </div>
      )}

      <div className="file-toolbar">
        <button type="button" className="icon-btn" onClick={() => setPath(parentPath)} disabled={!path} aria-label="Go to parent folder" title="Up one folder">
          <ArrowLeft size={17} />
        </button>
        <nav className="breadcrumb" aria-label="Folder path">
          <button type="button" className={`crumb ${path === '' ? 'current' : ''}`} onClick={() => setPath('')}>
            <Home size={14} /> Server folder
          </button>
          {crumbs.map((seg, i) => {
            const target = crumbs.slice(0, i + 1).join('/');
            const isLast = i === crumbs.length - 1;
            return (
              <span key={target} className="crumb-wrap">
                <span className="crumb-sep">/</span>
                <button type="button" className={`crumb ${isLast ? 'current' : ''}`} onClick={() => !isLast && setPath(target)}>
                  {seg}
                </button>
              </span>
            );
          })}
        </nav>
      </div>

      {listing.error && (
        <div className="card-body">
          <Notice
            kind="error"
            action={
              <Button size="sm" variant="outline" onClick={refresh}>
                Try again
              </Button>
            }
          >
            {listing.error}
          </Notice>
        </div>
      )}

      {listing.loading && !listing.data ? (
        <LoadingBlock label="Opening folder…" />
      ) : entries.length === 0 && !listing.error ? (
        <EmptyState
          icon={<Folder size={32} />}
          title="This folder is empty"
          text={
            canWrite
              ? 'Upload files or create a folder to get started. The server writes its world and configuration files here.'
              : 'Nothing here yet. The server writes its world and configuration files here once it runs.'
          }
          action={
            canWrite ? (
              <div className="row">
                <Button variant="outline" onClick={() => { setMkdirOpen(true); setMkdirName(''); }} icon={<FolderPlus size={15} />}>
                  New folder
                </Button>
                <Button onClick={() => uploadRef.current?.click()} loading={uploading} icon={<Upload size={15} />}>
                  Upload files
                </Button>
              </div>
            ) : undefined
          }
        />
      ) : (
        <div className="file-list" role="table" aria-label="Files">
          <div className="file-row file-row-head" role="row">
            <span role="columnheader">Name</span>
            <span role="columnheader" className="col-size">Size</span>
            <span role="columnheader" className="col-modified">Modified</span>
            <span role="columnheader" className="col-actions">Actions</span>
          </div>
          {entries.map((entry) => (
            <div key={entry.path} className={`file-row ${entry.isDir ? 'is-dir' : ''}`} role="row">
              <button type="button" className="file-name" onClick={() => void openEntry(entry.path, entry.isDir)} title={entry.isDir ? 'Open folder' : 'Open file'} disabled={openingPath === entry.path}>
                {entry.isDir ? <Folder size={17} className="file-icon-dir" /> : <FileText size={17} className="file-icon-file" />}
                <span className="file-name-text">{entry.name}</span>
                {entry.isSymlink && <span className="badge badge-slate">link</span>}
                {openingPath === entry.path && <span className="muted small">opening…</span>}
              </button>
              <span className="col-size muted small">{entry.isDir ? '—' : formatBytes(entry.size)}</span>
              <span className="col-modified muted small">{formatDateTime(entry.modifiedAt)}</span>
              <span className="col-actions file-actions">
                {!entry.isDir && canWrite && (
                  <IconButton label={`Edit ${entry.name}`} onClick={() => void openEntry(entry.path, false)}>
                    <Pencil size={15} />
                  </IconButton>
                )}
                {!entry.isDir && (
                  <IconButton label={`Download ${entry.name}`} onClick={() => void downloadEntry(entry.path)} disabled={downloadingPath === entry.path}>
                    <Download size={15} />
                  </IconButton>
                )}
                {!entry.isDir && !canWrite && (
                  <IconButton label={`View ${entry.name}`} onClick={() => void openEntry(entry.path, false)} title="View (read-only)">
                    <FileText size={15} />
                  </IconButton>
                )}
                {canWrite && (
                  <>
                    <IconButton label={`Rename ${entry.name}`} onClick={() => { setRenameTarget({ path: entry.path, name: entry.name, isDir: entry.isDir }); setRenameValue(entry.name); }}>
                      <span className="text-icon">Aa</span>
                    </IconButton>
                    <IconButton label={`Delete ${entry.name}`} className="icon-btn-danger" onClick={() => void doDelete(entry)} disabled={deletingPath === entry.path}>
                      <Trash2 size={15} />
                    </IconButton>
                  </>
                )}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* New folder */}
      {mkdirOpen && (
        <Modal
          title="New folder"
          size="sm"
          onClose={() => !mkdirBusy && setMkdirOpen(false)}
          busy={mkdirBusy}
          footer={
            <>
              <Button variant="outline" onClick={() => setMkdirOpen(false)} disabled={mkdirBusy}>
                Cancel
              </Button>
              <Button onClick={() => void createFolder()} loading={mkdirBusy} disabled={!mkdirName.trim()} icon={<FolderPlus size={15} />}>
                Create folder
              </Button>
            </>
          }
        >
          <Field label="Folder name" htmlFor="mkdir-name" hint={path ? `Created inside “${path}”.` : 'Created in the server folder.'}>
            <input
              id="mkdir-name"
              className="input"
              value={mkdirName}
              onChange={(e) => setMkdirName(e.target.value)}
              placeholder="e.g. datapacks"
              maxLength={120}
              data-autofocus
              onKeyDown={(e) => e.key === 'Enter' && void createFolder()}
            />
          </Field>
        </Modal>
      )}

      {/* Rename */}
      {renameTarget && (
        <Modal
          title={`Rename ${renameTarget.isDir ? 'folder' : 'file'}`}
          size="sm"
          onClose={() => !renameBusy && setRenameTarget(null)}
          busy={renameBusy}
          footer={
            <>
              <Button variant="outline" onClick={() => setRenameTarget(null)} disabled={renameBusy}>
                Cancel
              </Button>
              <Button onClick={() => void doRename()} loading={renameBusy} disabled={!renameValue.trim() || renameValue.trim() === renameTarget.name}>
                Rename
              </Button>
            </>
          }
        >
          <Field label="New name" htmlFor="rename-name">
            <input
              id="rename-name"
              className="input"
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              maxLength={120}
              data-autofocus
              onKeyDown={(e) => e.key === 'Enter' && void doRename()}
            />
          </Field>
        </Modal>
      )}

      {/* Text editor */}
      {editor && (
        <Modal
          title={
            <span className="row">
              <FileText size={17} /> {editor.path}
              {!canWrite && <span className="badge badge-slate">Read only</span>}
              {editor.content !== editor.original && <span className="badge badge-amber">Unsaved</span>}
            </span>
          }
          size="xl"
          onClose={() => void closeEditor()}
          busy={saving}
          footer={
            <>
              <Button variant="outline" onClick={() => void downloadEntry(editor.path)} icon={<Download size={15} />}>
                Download
              </Button>
              <span className="spacer" />
              <Button variant="outline" onClick={() => void closeEditor()} disabled={saving}>
                {canWrite ? 'Cancel' : 'Close'}
              </Button>
              {canWrite && (
                <Button onClick={() => void saveEditor()} loading={saving} disabled={editor.content === editor.original} icon={<Save size={15} />}>
                  Save changes
                </Button>
              )}
            </>
          }
        >
          <p className="muted small editor-meta">
            {formatBytes(new Blob([editor.content]).size)} · {editor.content.split('\n').length} lines
            {!canWrite && ' · Your role can only view this file'}
            {canWrite && editor.path === 'server.properties' && ' · Tip: restart the server after editing server.properties so changes take effect.'}
          </p>
          <textarea
            className="textarea code-editor"
            value={editor.content}
            readOnly={!canWrite}
            onChange={(e) => canWrite && setEditor({ ...editor, content: e.target.value })}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            wrap="off"
            aria-label={`Contents of ${editor.path}`}
            data-autofocus
          />
        </Modal>
      )}
    </div>
  );
}
