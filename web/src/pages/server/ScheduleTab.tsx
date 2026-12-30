import { useState, type FormEvent } from 'react';
import { CalendarClock, Clock, ListChecks, MessageSquare, Pencil, Plus, RefreshCw, RotateCw, Save, Trash2, Zap } from 'lucide-react';
import { api, errorMessage, type Server, type Task } from '../../api';
import { useResource, useTicker } from '../../hooks';
import { Badge, Button, EmptyState, Field, IconButton, LoadingBlock, Modal, Notice, Toggle, useConfirm, useToast } from '../../ui';
import { formatDateTime, timeAgo } from '../../format';

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

interface TaskDraft {
  type: 'restart' | 'command';
  command: string;
  scheduleKind: 'daily' | 'interval';
  atTime: string;
  intervalMinutes: string;
  enabled: boolean;
}

const EMPTY_DRAFT: TaskDraft = { type: 'restart', command: '', scheduleKind: 'daily', atTime: '04:00', intervalMinutes: '60', enabled: true };

function scheduleText(task: Pick<Task, 'schedule_kind' | 'at_time' | 'interval_minutes'>): string {
  if (task.schedule_kind === 'daily') return `Every day at ${task.at_time ?? '—'}`;
  const m = task.interval_minutes ?? 0;
  if (m % 1440 === 0) return `Every ${m / 1440} day${m === 1440 ? '' : 's'}`;
  if (m % 60 === 0) return `Every ${m / 60} hour${m === 60 ? '' : 's'}`;
  return `Every ${m} minute${m === 1 ? '' : 's'}`;
}

function validateDraft(d: TaskDraft): string | null {
  if (d.type === 'command' && !d.command.trim()) return 'Enter the console command to run';
  if (d.scheduleKind === 'daily' && !TIME_RE.test(d.atTime)) return 'Choose a valid time of day (HH:MM)';
  if (d.scheduleKind === 'interval') {
    const n = Number(d.intervalMinutes);
    if (!Number.isInteger(n) || n < 1 || n > 10080) return 'Interval must be between 1 and 10080 minutes (7 days)';
  }
  return null;
}

function draftToBody(d: TaskDraft) {
  return {
    command: d.type === 'command' ? d.command.trim() : null,
    scheduleKind: d.scheduleKind,
    atTime: d.scheduleKind === 'daily' ? d.atTime : undefined,
    intervalMinutes: d.scheduleKind === 'interval' ? Number(d.intervalMinutes) : undefined,
    enabled: d.enabled,
  };
}

export function ScheduleTab({ server }: { server: Server }) {
  const toast = useToast();
  const confirm = useConfirm();
  useTicker(20000);
  const res = useResource<{ tasks: Task[] }>(() => api.get<{ tasks: Task[] }>(`/api/servers/${server.id}/tasks`), [server.id], { intervalMs: 15000 });
  const tasks = res.data?.tasks ?? [];

  const [draft, setDraft] = useState<TaskDraft>(EMPTY_DRAFT);
  const [touched, setTouched] = useState(false);
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [editing, setEditing] = useState<Task | null>(null);
  const [editDraft, setEditDraft] = useState<TaskDraft>(EMPTY_DRAFT);
  const [editTouched, setEditTouched] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);

  const createError = touched ? validateDraft(draft) : null;

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (validateDraft(draft) || creating) return;
    setCreating(true);
    try {
      const body = draftToBody(draft);
      const r = await api.post<{ task: Task }>(`/api/servers/${server.id}/tasks`, {
        type: draft.type,
        command: body.command ?? undefined,
        scheduleKind: body.scheduleKind,
        atTime: body.atTime,
        intervalMinutes: body.intervalMinutes,
        enabled: draft.enabled,
      });
      res.setData((cur) => ({ tasks: [...(cur?.tasks ?? []), r.task] }));
      toast.success(draft.type === 'restart' ? 'Scheduled restart created' : 'Scheduled command created');
      setDraft({ ...EMPTY_DRAFT, atTime: draft.atTime, scheduleKind: draft.scheduleKind, intervalMinutes: draft.intervalMinutes });
      setTouched(false);
      void res.reload({ quiet: true });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setCreating(false);
    }
  };

  const toggleTask = async (task: Task, nextEnabled: boolean) => {
    setBusyId(task.id);
    try {
      const r = await api.patch<{ task: Task }>(`/api/servers/${server.id}/tasks/${task.id}`, { enabled: nextEnabled });
      res.setData((cur) => (cur ? { tasks: cur.tasks.map((t) => (t.id === task.id ? r.task : t)) } : cur));
      toast.success(`${task.type === 'restart' ? 'Restart' : 'Command'} ${nextEnabled ? 'enabled' : 'paused'}`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const removeTask = async (task: Task) => {
    const ok = await confirm({
      title: task.type === 'restart' ? 'Delete scheduled restart?' : 'Delete scheduled command?',
      message: (
        <>
          {task.type === 'command' ? (
            <>
              The command <code>{task.command}</code> will no longer run automatically.
            </>
          ) : (
            <>The server will no longer restart at {task.at_time}.</>
          )}{' '}
          This only removes the schedule — it does not stop or change the server.
        </>
      ),
      confirmLabel: 'Delete schedule',
      danger: true,
    });
    if (!ok) return;
    setBusyId(task.id);
    try {
      await api.delete(`/api/servers/${server.id}/tasks/${task.id}`);
      res.setData((cur) => (cur ? { tasks: cur.tasks.filter((t) => t.id !== task.id) } : cur));
      toast.success('Schedule deleted');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const openEdit = (task: Task) => {
    setEditing(task);
    setEditTouched(false);
    setEditDraft({
      type: task.type,
      command: task.command ?? '',
      scheduleKind: task.schedule_kind,
      atTime: task.at_time ?? '04:00',
      intervalMinutes: String(task.interval_minutes ?? 60),
      enabled: task.enabled === 1,
    });
  };

  const saveEdit = async () => {
    if (!editing || savingEdit) return;
    setEditTouched(true);
    if (validateDraft(editDraft)) return;
    setSavingEdit(true);
    try {
      const body = draftToBody(editDraft);
      const r = await api.patch<{ task: Task }>(`/api/servers/${server.id}/tasks/${editing.id}`, {
        command: body.command ?? undefined,
        scheduleKind: body.scheduleKind,
        atTime: body.atTime,
        intervalMinutes: body.intervalMinutes,
        enabled: editDraft.enabled,
      });
      res.setData((cur) => (cur ? { tasks: cur.tasks.map((t) => (t.id === r.task.id ? r.task : t)) } : cur));
      toast.success('Schedule updated');
      setEditing(null);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSavingEdit(false);
    }
  };

  const editError = editTouched ? validateDraft(editDraft) : null;

  const draftFields = (d: TaskDraft, set: (next: TaskDraft) => void, idPrefix: string, error: string | null, disabled = false) => (
    <div className="stack">
      <div className="choice-cards" role="radiogroup" aria-label="Task type">
        <button type="button" role="radio" aria-checked={d.type === 'restart'} className={`choice-card choice-card-compact ${d.type === 'restart' ? 'selected' : ''}`} onClick={() => set({ ...d, type: 'restart' })} disabled={disabled || idPrefix === 'edit'}>
          <RotateCw size={18} />
          <span>
            <strong>Restart the server</strong>
            <span className="muted small">Saves the world, stops and starts the server again to keep it fresh and fast.</span>
          </span>
        </button>
        <button type="button" role="radio" aria-checked={d.type === 'command'} className={`choice-card choice-card-compact ${d.type === 'command' ? 'selected' : ''}`} onClick={() => set({ ...d, type: 'command' })} disabled={disabled || idPrefix === 'edit'}>
          <MessageSquare size={18} />
          <span>
            <strong>Run a console command</strong>
            <span className="muted small">For example <code>say Back in 5 minutes!</code> or <code>save-all</code>. The server must be online.</span>
          </span>
        </button>
      </div>

      {d.type === 'command' && (
        <Field label="Console command" htmlFor={`${idPrefix}-command`} error={error && !d.command.trim() ? error : null} hint="Typed exactly as in the console, without a leading slash.">
          <input
            id={`${idPrefix}-command`}
            className="input mono"
            value={d.command}
            onChange={(e) => set({ ...d, command: e.target.value })}
            placeholder="e.g. say Server restarting soon!"
            maxLength={500}
            spellCheck={false}
            autoComplete="off"
            disabled={disabled}
          />
        </Field>
      )}

      <div className="form-grid">
        <Field label="Repeat" htmlFor={`${idPrefix}-kind`}>
          <select id={`${idPrefix}-kind`} className="select" value={d.scheduleKind} onChange={(e) => set({ ...d, scheduleKind: e.target.value as TaskDraft['scheduleKind'] })} disabled={disabled}>
            <option value="daily">Every day at a set time</option>
            <option value="interval">Every few minutes / hours</option>
          </select>
        </Field>
        {d.scheduleKind === 'daily' ? (
          <Field label="Time of day" htmlFor={`${idPrefix}-time`} hint="24-hour clock, VPS local time.">
            <input id={`${idPrefix}-time`} type="time" className="input" value={d.atTime} onChange={(e) => set({ ...d, atTime: e.target.value })} disabled={disabled} />
          </Field>
        ) : (
          <Field label="Every … minutes" htmlFor={`${idPrefix}-interval`} hint="1–10080 minutes. 60 = hourly, 1440 = daily." error={error && d.scheduleKind === 'interval' && error.startsWith('Interval') ? error : null}>
            <div className="input-unit">
              <input
                id={`${idPrefix}-interval`}
                className="input"
                inputMode="numeric"
                value={d.intervalMinutes}
                onChange={(e) => set({ ...d, intervalMinutes: e.target.value.replace(/[^\d]/g, '') })}
                maxLength={5}
                disabled={disabled}
              />
              <span className="unit">min</span>
            </div>
          </Field>
        )}
      </div>

      <div className="toggle-line">
        <Toggle checked={d.enabled} onChange={(v) => set({ ...d, enabled: v })} label="Enabled" disabled={disabled} />
        <span>{d.enabled ? 'Enabled — runs automatically' : 'Paused — saved but does not run'}</span>
      </div>
    </div>
  );

  return (
    <div className="stack">
      <div className="card">
        <div className="card-header card-header-between">
          <div>
            <h2 className="card-title">
              <CalendarClock size={18} /> Scheduled tasks
              {tasks.length > 0 && <Badge tone="slate">{tasks.length}</Badge>}
            </h2>
            <p className="card-subtitle">Automatically restart your server or run console commands at set times. Schedules use the VPS local timezone and only run while the server is online.</p>
          </div>
          <Button variant="outline" size="sm" icon={<RefreshCw size={15} />} onClick={() => void res.reload()} loading={res.loading && res.data !== null}>
            Refresh
          </Button>
        </div>
        <div className="card-body stack">
          {res.error && !res.data && (
            <Notice kind="error" action={<Button size="sm" variant="outline" onClick={() => void res.reload()}>Try again</Button>}>
              {res.error}
            </Notice>
          )}
          {res.loading && !res.data ? (
            <LoadingBlock label="Loading schedules…" />
          ) : tasks.length === 0 ? (
            <EmptyState
              icon={<CalendarClock size={30} />}
              title="No scheduled tasks yet"
              text="Use the form below to add a daily restart or a scheduled command. Many servers restart once every night to keep memory fresh."
            />
          ) : (
            <div className="task-list">
              {tasks.map((task) => {
                const enabled = task.enabled === 1;
                const busy = busyId === task.id;
                return (
                  <div key={task.id} className={`task-row ${enabled ? '' : 'task-paused'}`}>
                    <span className={`task-icon ${task.type === 'restart' ? 'task-icon-restart' : 'task-icon-command'}`}>
                      {task.type === 'restart' ? <RotateCw size={18} /> : <MessageSquare size={18} />}
                    </span>
                    <div className="task-info">
                      <div className="task-title-line">
                        <span className="task-title">{task.type === 'restart' ? 'Restart server' : 'Run command'}</span>
                        <Badge tone={enabled ? 'teal' : 'slate'}>{enabled ? 'Active' : 'Paused'}</Badge>
                      </div>
                      {task.type === 'command' && task.command && <code className="task-command">{task.command}</code>}
                      <div className="task-meta muted small">
                        <span>
                          <Clock size={12} /> {scheduleText(task)}
                        </span>
                        {enabled && task.next_run_at && (
                          <span>
                            <Zap size={12} /> Next: {timeAgo(task.next_run_at)} ({formatDateTime(task.next_run_at)})
                          </span>
                        )}
                        <span>
                          <ListChecks size={12} /> Last run: {task.last_run_at ? timeAgo(task.last_run_at) : 'never'}
                        </span>
                      </div>
                    </div>
                    <div className="task-actions">
                      <Toggle checked={enabled} onChange={(next) => void toggleTask(task, next)} disabled={busyId !== null} label={`${enabled ? 'Pause' : 'Enable'} ${task.type} schedule`} />
                      <IconButton label="Edit schedule" onClick={() => openEdit(task)} disabled={busyId !== null}>
                        <Pencil size={15} />
                      </IconButton>
                      <IconButton label="Delete schedule" className="icon-btn-danger" onClick={() => void removeTask(task)} disabled={busyId !== null}>
                        {busy ? <span className="spinner" style={{ width: 15, height: 15 }} /> : <Trash2 size={15} />}
                      </IconButton>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <form className="card" onSubmit={(e) => void create(e)} noValidate>
        <div className="card-header">
          <h2 className="card-title">
            <Plus size={18} /> Add a scheduled task
          </h2>
          <p className="card-subtitle">Pick what should happen and when. You can pause or edit it at any time.</p>
        </div>
        <div className="card-body stack">
          {draftFields(draft, setDraft, 'new', createError, creating)}
          <div className="row">
            <Button type="submit" loading={creating} icon={<Plus size={16} />}>
              Add schedule
            </Button>
          </div>
        </div>
      </form>

      {editing && (
        <Modal
          title={
            <span className="row">
              <Pencil size={17} /> Edit scheduled {editing.type === 'restart' ? 'restart' : 'command'}
            </span>
          }
          onClose={() => !savingEdit && setEditing(null)}
          busy={savingEdit}
          footer={
            <>
              <Button variant="outline" onClick={() => setEditing(null)} disabled={savingEdit}>
                Cancel
              </Button>
              <Button onClick={() => void saveEdit()} loading={savingEdit} icon={<Save size={15} />}>
                Save changes
              </Button>
            </>
          }
        >
          <div className="stack">
            {editing.type === 'restart' && (
              <Notice kind="info">
                <RotateCw size={14} /> A restart saves the world, stops the server and starts it again. Players are disconnected for a few seconds.
              </Notice>
            )}
            {draftFields(editDraft, setEditDraft, 'edit', editError, savingEdit)}
          </div>
        </Modal>
      )}
    </div>
  );
}
