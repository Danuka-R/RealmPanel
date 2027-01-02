import { useState } from 'react';
import { ChevronLeft, ChevronRight, Download, RefreshCw, ScrollText } from 'lucide-react';
import { api, downloadFile, errorMessage, type AuditEntry, type AuditResponse } from '../../api';
import { useResource } from '../../hooks';
import { Badge, Button, EmptyState, LoadingBlock, Notice, useToast } from '../../ui';
import { formatDateTime } from '../../format';
import { titleCase } from '../../format';

const GROUP_LABELS: Record<string, string> = {
  auth: 'Sign in & passwords',
  setup: 'First-time setup',
  user: 'Users',
  server: 'Servers, worlds & power',
  file: 'Files',
  addon: 'Plugins & mods',
  backup: 'Backups',
  task: 'Scheduled tasks',
  drive: 'Google Drive',
  settings: 'Panel settings',
  player: 'Player lists',
  role: 'Roles & permissions',
  access: 'Server access sharing',
  security: 'Security & updates',
  system: 'VPS & swap',
};

type Tone = 'slate' | 'teal' | 'green' | 'amber' | 'red' | 'blue';

function toneForAction(action: string): Tone {
  if (/failed|blocked|denied|error/.test(action)) return 'red';
  if (action.startsWith('auth.logout') || action.startsWith('auth.login')) return 'slate';
  if (action.startsWith('setup')) return 'teal';
  if (action.startsWith('user.create')) return 'green';
  if (action.startsWith('user.delete') || action.startsWith('server.delete')) return 'red';
  if (action.startsWith('drive')) return 'blue';
  if (action.startsWith('backup')) return 'amber';
  return 'teal';
}

const PAGE_SIZE = 50;

export function AuditTab() {
  const toast = useToast();
  const [group, setGroup] = useState('');
  const [offset, setOffset] = useState(0);
  const [exporting, setExporting] = useState(false);
  const res = useResource<AuditResponse>(() => api.get<AuditResponse>('/api/audit', { limit: PAGE_SIZE, offset, group: group || undefined }), [group, offset]);
  const data = res.data;
  const entries = data?.entries ?? [];
  const total = data?.total ?? 0;
  const groups = data?.groups ?? [];

  const changeGroup = (next: string) => {
    setGroup(next);
    setOffset(0);
  };

  const exportCsv = async () => {
    setExporting(true);
    try {
      await downloadFile('/api/audit/export.csv', { group: group || undefined });
      toast.success('Audit log exported as CSV.');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="stack">
      <div className="card">
        <div className="card-header card-header-between">
          <div>
            <h2 className="card-title">
              <ScrollText size={18} /> Audit log
              {data && <Badge tone="slate">{total} event{total === 1 ? '' : 's'}</Badge>}
            </h2>
            <p className="card-subtitle">A record of important actions on this panel: who did what, to which server and when. Details never include passwords or tokens.</p>
          </div>
          <div className="row wrap">
            <label className="sr-only" htmlFor="audit-group">
              Filter by category
            </label>
            <select id="audit-group" className="select select-sm" value={group} onChange={(e) => changeGroup(e.target.value)}>
              <option value="">All categories</option>
              {groups.map((g) => (
                <option key={g} value={g}>
                  {GROUP_LABELS[g] ?? titleCase(g)}
                </option>
              ))}
            </select>
            <Button variant="outline" size="sm" icon={<RefreshCw size={15} />} onClick={() => void res.reload()} loading={res.loading && data !== null}>
              Refresh
            </Button>
            <Button variant="outline" size="sm" icon={<Download size={15} />} loading={exporting} onClick={() => void exportCsv()} title="Download the newest 10,000 events as a spreadsheet-friendly CSV file (same category filter)">
              Export CSV
            </Button>
          </div>
        </div>

        <div className="card-body">
          {res.error && !data && (
            <Notice kind="error" action={<Button size="sm" variant="outline" onClick={() => void res.reload()}>Try again</Button>}>
              {res.error}
            </Notice>
          )}
          {res.loading && !data ? (
            <LoadingBlock label="Loading audit log…" />
          ) : entries.length === 0 && !res.error ? (
            <EmptyState
              icon={<ScrollText size={30} />}
              title="No events recorded yet"
              text={group ? 'No events in this category. Try “All categories”.' : 'Actions like signing in, creating servers, changing settings and managing backups will show up here.'}
            />
          ) : (
            <>
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>When</th>
                      <th>User</th>
                      <th>Action</th>
                      <th>Server</th>
                      <th>Details</th>
                      <th>IP address</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(entries as AuditEntry[]).map((e) => (
                      <tr key={e.id}>
                        <td className="nowrap">
                          <span title={e.created_at}>{formatDateTime(e.created_at)}</span>
                        </td>
                        <td className="nowrap">
                          {e.username ? (
                            <span className="audit-user">{e.username}</span>
                          ) : (
                            <span className="muted">System</span>
                          )}
                        </td>
                        <td>
                          <Badge tone={toneForAction(e.action)}>{e.action}</Badge>
                        </td>
                        <td>{e.server_name ? <span className="audit-server">{e.server_name}</span> : <span className="muted">—</span>}</td>
                        <td className="audit-details">{e.details || <span className="muted">—</span>}</td>
                        <td className="mono small nowrap">{e.ip || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="pagination">
                <span className="muted small">
                  Showing {total === 0 ? 0 : offset + 1}–{Math.min(offset + entries.length, total)} of {total}
                </span>
                <div className="row">
                  <Button size="sm" variant="outline" icon={<ChevronLeft size={15} />} disabled={offset === 0 || res.loading} onClick={() => setOffset((o) => Math.max(0, o - PAGE_SIZE))}>
                    Newer
                  </Button>
                  <Button size="sm" variant="outline" disabled={offset + PAGE_SIZE >= total || res.loading} onClick={() => setOffset((o) => o + PAGE_SIZE)}>
                    Older <ChevronRight size={15} />
                  </Button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
