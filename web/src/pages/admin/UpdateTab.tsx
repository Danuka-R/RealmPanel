import { useState } from 'react';
import { ArrowUpCircle, ExternalLink, RefreshCw, RotateCcw, Rocket } from 'lucide-react';
import { api, errorMessage, type PanelUpdateApplyResult, type PanelUpdateStatus } from '../../api';
import { useResource } from '../../hooks';
import { Badge, Button, LoadingBlock, Notice, useConfirm, useToast } from '../../ui';
import { formatDateTime } from '../../format';

export function UpdateTab() {
  const toast = useToast();
  const confirm = useConfirm();
  const res = useResource<PanelUpdateStatus>(() => api.get<PanelUpdateStatus>('/api/security/update'), []);
  const [busy, setBusy] = useState<'update' | 'rollback' | null>(null);
  const [result, setResult] = useState<PanelUpdateApplyResult | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const status = res.data;

  const apply = async (action: 'update' | 'rollback') => {
    const ok = await confirm(
      action === 'update'
        ? {
            title: 'Update RealmPanel now?',
            message: 'The panel will pull the newest version from the configured git repository, install dependencies, rebuild it and restart. The panel is briefly unavailable while it restarts. Your servers keep running.',
            confirmLabel: 'Update panel',
          }
        : {
            title: 'Roll back to the previous panel version?',
            message: 'The panel will switch back to the version it used before the last update and restart. Your data, users and servers are not changed.',
            confirmLabel: 'Roll back',
            danger: true,
          },
    );
    if (!ok) return;
    setBusy(action);
    setActionError(null);
    setResult(null);
    try {
      const r = await api.post<PanelUpdateApplyResult>('/api/security/update/apply', { action });
      setResult(r);
      if (r.started) toast.success(r.message);
      else toast.info(r.message);
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  if (res.loading && !status) {
    return (
      <div className="card">
        <LoadingBlock label="Checking the panel version…" />
      </div>
    );
  }

  if (!status) {
    return (
      <div className="card">
        <div className="card-body">
          <Notice kind="error" action={<Button size="sm" variant="outline" onClick={() => void res.reload()}>Try again</Button>}>
            {res.error || 'Could not check for panel updates.'}
          </Notice>
        </div>
      </div>
    );
  }

  return (
    <div className="stack">
      <div className="card">
        <div className="card-header card-header-between">
          <div>
            <h2 className="card-title">
              <ArrowUpCircle size={18} /> Panel updates
              {status.updateAvailable ? <Badge tone="amber">Update available</Badge> : <Badge tone="green">Up to date</Badge>}
              {!status.canApply && <Badge tone="slate">Apply on the VPS only</Badge>}
            </h2>
            <p className="card-subtitle">Check for a newer RealmPanel release and update or roll back from here on an installed Linux VPS.</p>
          </div>
          <Button size="sm" variant="outline" icon={<RefreshCw size={14} />} loading={res.loading} onClick={() => void res.reload()}>
            Check again
          </Button>
        </div>
        <div className="card-body stack">
          <div className="kv-list kv-list-2col">
            <div className="kv">
              <span className="kv-key">Installed version</span>
              <span className="kv-value">v{status.currentVersion}</span>
            </div>
            <div className="kv">
              <span className="kv-key">Latest version</span>
              <span className="kv-value">{status.latestVersion ? `v${status.latestVersion}` : '—'}</span>
            </div>
            <div className="kv">
              <span className="kv-key">Published</span>
              <span className="kv-value">{status.publishedAt ? formatDateTime(status.publishedAt) : '—'}</span>
            </div>
            <div className="kv">
              <span className="kv-key">Last checked</span>
              <span className="kv-value">{status.lastCheck ? formatDateTime(status.lastCheck) : 'Just now'}</span>
            </div>
          </div>

          {status.error && <Notice kind={status.updateAvailable ? 'info' : 'warning'}>{status.error}</Notice>}
          {!status.repoConfigured && (
            <Notice kind="info">
              Automatic updates need a git repository setting. Run <code>update.sh --repo &lt;your repository URL&gt;</code> on the VPS or set{' '}
              <code>REALMPANEL_REPO</code> (and optionally <code>REALMPANEL_BRANCH</code>) in the panel service environment. The update check uses{' '}
              <code>REALMPANEL_UPDATE_URL</code>.
            </Notice>
          )}
          {!status.canApply && (
            <Notice kind="info">
              This environment cannot change system files, so the Update and Rollback buttons are shown for reference. On a real VPS install the panel runs a
              helper that updates the code and restarts the service.
            </Notice>
          )}

          {actionError && <Notice kind="error">{actionError}</Notice>}
          {result && (
            <Notice kind={result.started ? 'success' : 'info'}>
              {result.message}
              {result.output ? (
                <>
                  {' '}
                  <span className="muted small mono">{result.output}</span>
                </>
              ) : null}
            </Notice>
          )}

          <div className="row wrap">
            <Button
              loading={busy === 'update'}
              disabled={busy !== null || !status.repoConfigured}
              onClick={() => void apply('update')}
              icon={<Rocket size={16} />}
            >
              Update to {status.latestVersion ? `v${status.latestVersion}` : 'latest'}
            </Button>
            <Button variant="outline" loading={busy === 'rollback'} disabled={busy !== null} onClick={() => void apply('rollback')} icon={<RotateCcw size={15} />}>
              Roll back to previous version
            </Button>
            {status.htmlUrl && (
              <a className="btn btn-ghost" href={status.htmlUrl} target="_blank" rel="noreferrer noopener">
                <ExternalLink size={15} /> Release notes
              </a>
            )}
          </div>
        </div>
      </div>

      {(status.changelog || status.htmlUrl) && (
        <div className="card">
          <div className="card-header">
            <h2 className="card-title">What&apos;s new{status.latestVersion ? ` in v${status.latestVersion}` : ''}</h2>
          </div>
          <div className="card-body">
            {status.changelog ? (
              <pre className="code-editor" style={{ whiteSpace: 'pre-wrap', padding: 12, margin: 0, overflow: 'auto' }}>
                {status.changelog}
              </pre>
            ) : (
              <p className="muted small">Open the release notes link above to read the changelog.</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
