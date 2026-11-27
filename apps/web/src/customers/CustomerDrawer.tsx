/**
 * 客户详情抽屉（规则文档 6.4）：从列表、看板、按销售、首页、铃铛、搜索打开的都是这一个。
 * 基本信息、提醒周期、跟进时间线（顶部“新增跟进”）、修改记录；主管理员多一栏“报备与冲突单”。
 * 表单有没保存的内容时，关抽屉前先问一句（12 节）。
 */
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import {
  AUDIT_ACTION_LABEL,
  CASE_KIND_LABEL,
  CASE_STATUS_LABEL,
  CLAIM_KIND_LABEL,
  FOLLOWUP_EDIT_FIELD_LABEL,
  FOLLOWUP_KIND_LABEL,
  FOLLOWUP_SOURCE_LABEL,
  formatBudgetFull,
  formatBudgetShort,
  updateCustomerSchema,
  type CreatedResult,
  type CustomerDetail,
  type HistoryEntry,
  type MutationResult,
  type TimelineEntry,
} from '@hc/shared';
import { api, fieldErrorsOf, messageOf } from '../api/client';
import { useStatuses } from '../api/hooks';
import { refreshCustomerData } from '../lib/customerData';
import { formatBizDate, formatDateTime } from '../lib/format';
import { Icon } from '../shell/Icon';
import { useCurrentUser } from '../shell/currentUser';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { Drawer } from '../ui/Drawer';
import { TextField, zodFieldErrors } from '../ui/Field';
import { useToast } from '../ui/Toast';
import { ClaimStatusBadge, ConflictMark, OverdueTag, SourceTag, StatusTag } from '../ui/tags';
import { CaseNoteDialog } from './CaseNoteDialog';

function budgetText(amount: number | null, note: string): string {
  if (amount === null) return note || '空';
  return note ? `${formatBudgetFull(amount)}（${note}）` : formatBudgetFull(amount);
}

function weeksText(weeks: unknown): string {
  if (weeks === null || weeks === undefined) return '跟随状态';
  return weeks === 0 ? '不提醒' : `${String(weeks)} 周`;
}

/** 修改记录写成一句话 */
function describeHistory(entry: HistoryEntry): string {
  const d = (entry.detail ?? {}) as Record<string, { from?: unknown; to?: unknown } | unknown>;
  switch (entry.action) {
    case 'customer.update': {
      const parts: string[] = [];
      const change = (key: string) => d[key] as { from: unknown; to: unknown } | undefined;
      const name = change('name');
      if (name) parts.push(`名称：${String(name.from)} → ${String(name.to)}`);
      const reported = change('reportedOn');
      if (reported) parts.push(`报备日期：${String(reported.from)} → ${String(reported.to)}`);
      const budget = change('budget') as { from: { amount: number | null; note: string }; to: { amount: number | null; note: string } } | undefined;
      if (budget) parts.push(`预算：${budgetText(budget.from.amount, budget.from.note)} → ${budgetText(budget.to.amount, budget.to.note)}`);
      if (change('notes')) parts.push('备注已修改');
      return parts.join('；') || '修改了客户信息';
    }
    case 'customer.threshold':
      return `提醒周期：${weeksText((d as { from?: unknown }).from)} → ${weeksText((d as { to?: unknown }).to)}`;
    case 'customer.transfer': {
      const t = d as { from?: unknown; to?: unknown; reason?: unknown };
      return `归属：${String(t.from)} → ${String(t.to)}${t.reason ? `（${String(t.reason)}）` : ''}`;
    }
    case 'customer.merge':
      return `合并了「${String((d as { merged?: unknown }).merged)}」，它的跟进和报备都并到这里`;
    case 'customer.delete':
      return '移到回收站';
    case 'customer.restore':
      return '从回收站恢复';
    default:
      return AUDIT_ACTION_LABEL[entry.action] ?? entry.action;
  }
}

function ThresholdControl({ detail, onSaved }: { detail: CustomerDetail; onSaved: () => Promise<void> }) {
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(String(detail.thresholdWeeks ?? detail.effectiveThresholdWeeks ?? 4));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const current =
    detail.thresholdWeeks === null
      ? `跟随状态（${detail.effectiveThresholdWeeks ? `${detail.effectiveThresholdWeeks} 周` : '不提醒'}）`
      : detail.thresholdWeeks === 0
        ? '单独设置：这个客户不提醒'
        : `单独设置 ${detail.thresholdWeeks} 周`;

  async function save(weeks: number | null) {
    setBusy(true);
    setError('');
    try {
      await api<MutationResult>(`/api/customers/${detail.id}/threshold`, { method: 'PATCH', body: { weeks } });
      await onSaved();
      toast(weeks === null ? '已恢复跟随状态的提醒周期' : weeks === 0 ? '这个客户已设为不提醒' : `提醒周期已设为 ${weeks} 周`);
      setEditing(false);
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="hc-period">
      <Icon name="clock" small />
      <span className="hc-label">提醒周期</span>
      {editing ? (
        <form
          className="app-inline-form"
          onSubmit={(e) => {
            e.preventDefault();
            const n = Number(value);
            if (!Number.isInteger(n) || n < 0 || n > 52) {
              setError('填 0 到 52 之间的整数，0 表示不提醒');
              return;
            }
            void save(n);
          }}
        >
          <div className="hc-input hc-input--sm app-input-narrow">
            <input type="number" min={0} max={52} value={value} onChange={(e) => setValue(e.target.value)} aria-label="提醒周期（周）" />
          </div>
          <span className="hc-cap">周没有动向就提醒</span>
          <button type="submit" className="hc-btn hc-btn--primary hc-btn--sm" disabled={busy}>
            保存
          </button>
          <button type="button" className="hc-btn hc-btn--text hc-btn--sm" onClick={() => setEditing(false)} disabled={busy}>
            取消
          </button>
        </form>
      ) : (
        <>
          <span>{current}</span>
          {detail.canSetThreshold && (
            <span className="app-row-actions app-push-right">
              <button type="button" className="hc-btn hc-btn--text hc-btn--sm" onClick={() => setEditing(true)}>
                修改
              </button>
              {detail.thresholdWeeks !== null && (
                <button type="button" className="hc-btn hc-btn--text hc-btn--sm" onClick={() => void save(null)} disabled={busy}>
                  恢复默认
                </button>
              )}
            </span>
          )}
        </>
      )}
      {error && <span className="hc-field__error">{error}</span>}
    </div>
  );
}

/** 状态下拉：跟进时顺手改状态 */
function StatusSelect({ id, value, onChange, allowNone = false }: { id: string; value: string; onChange: (v: string) => void; allowNone?: boolean }) {
  const statuses = useStatuses();
  return (
    <div className="hc-input">
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        {allowNone && <option value="">不记状态</option>}
        {(statuses.data ?? []).map((s) => (
          <option key={s.key} value={s.key}>
            {s.label}
            {s.terminal ? '（不再提醒）' : ''}
          </option>
        ))}
      </select>
      <Icon name="chevronDown" small />
    </div>
  );
}

/** 新增跟进：记在今天，算一次动向，超期从今天重新计时 */
function FollowupComposer({
  detail,
  onDirtyChange,
  onDone,
  onCancel,
}: {
  detail: CustomerDetail;
  onDirtyChange: (dirty: boolean) => void;
  onDone: () => Promise<void>;
  onCancel: () => void;
}) {
  const toast = useToast();
  const [statusKey, setStatusKey] = useState(detail.status?.key ?? 'new');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const noteRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    noteRef.current?.focus();
  }, []);
  useEffect(() => {
    onDirtyChange(note.trim() !== '' || statusKey !== (detail.status?.key ?? 'new'));
  }, [note, statusKey, detail.status?.key, onDirtyChange]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!note.trim()) {
      setError('请写跟进内容');
      noteRef.current?.focus();
      return;
    }
    setError('');
    setBusy(true);
    try {
      await api<CreatedResult>(`/api/customers/${detail.id}/followups`, { method: 'POST', body: { note, statusKey } });
      onDirtyChange(false);
      await onDone();
      toast(statusKey !== detail.status?.key ? '已保存跟进，状态已更新' : '已保存跟进');
    } catch (err) {
      setError(fieldErrorsOf(err).note ?? messageOf(err));
      setBusy(false);
    }
  }

  return (
    <form className="app-composer" onSubmit={(e) => void submit(e)} noValidate>
      <div className="app-composer__row">
        <label className="hc-field__label" htmlFor="fu-status">
          状态
        </label>
        <StatusSelect id="fu-status" value={statusKey} onChange={setStatusKey} />
      </div>
      <div className="hc-field">
        <label className="hc-field__label" htmlFor="fu-note">
          跟进内容<span className="hc-field__req" aria-hidden="true">*</span>
        </label>
        <textarea
          id="fu-note"
          aria-required="true"
          ref={noteRef}
          className="hc-textarea"
          value={note}
          maxLength={1000}
          placeholder="这次做了什么、客户怎么说、下一步"
          aria-invalid={error ? true : undefined}
          onChange={(e) => setNote(e.target.value)}
        />
        {error ? <span className="hc-field__error">{error}</span> : <span className="hc-field__help">记在今天，超期提醒从今天重新计时</span>}
      </div>
      <div className="app-form-actions">
        <button type="button" className="hc-btn hc-btn--text hc-btn--sm" onClick={onCancel} disabled={busy}>
          取消
        </button>
        <button type="submit" className="hc-btn hc-btn--primary hc-btn--sm" disabled={busy}>
          {busy && <span className="hc-spinner" />}
          保存跟进
        </button>
      </div>
    </form>
  );
}

/** 修改一条跟进：改内容或状态，每次修改都留改前改后 */
function FollowupEditor({
  entry,
  onDirtyChange,
  onDone,
  onCancel,
}: {
  entry: TimelineEntry;
  onDirtyChange: (dirty: boolean) => void;
  onDone: () => Promise<void>;
  onCancel: () => void;
}) {
  const toast = useToast();
  const [statusKey, setStatusKey] = useState(entry.statusKey ?? '');
  const [note, setNote] = useState(entry.note);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const changedNote = note.trim() !== entry.note;
  const changedStatus = statusKey !== '' && statusKey !== entry.statusKey;

  useEffect(() => {
    onDirtyChange(changedNote || changedStatus);
  }, [changedNote, changedStatus, onDirtyChange]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!changedNote && !changedStatus) {
      onCancel();
      return;
    }
    if (!note.trim()) {
      setError('请写跟进内容');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api<MutationResult>(`/api/followups/${entry.id}`, {
        method: 'PATCH',
        body: { ...(changedNote ? { note } : {}), ...(changedStatus ? { statusKey } : {}) },
      });
      onDirtyChange(false);
      await onDone();
      toast('跟进已修改');
    } catch (err) {
      setError(messageOf(err));
      setBusy(false);
    }
  }

  return (
    <form className="app-composer" onSubmit={(e) => void submit(e)} noValidate>
      <div className="app-composer__row">
        <label className="hc-field__label" htmlFor={`fe-status-${entry.id}`}>
          状态
        </label>
        <StatusSelect id={`fe-status-${entry.id}`} value={statusKey} onChange={setStatusKey} allowNone={entry.statusKey === null} />
      </div>
      <textarea
        className="hc-textarea"
        aria-label="跟进内容"
        value={note}
        maxLength={1000}
        onChange={(e) => setNote(e.target.value)}
        aria-invalid={error ? true : undefined}
      />
      {error && <span className="hc-field__error">{error}</span>}
      <div className="app-form-actions">
        <button type="button" className="hc-btn hc-btn--text hc-btn--sm" onClick={onCancel} disabled={busy}>
          取消
        </button>
        <button type="submit" className="hc-btn hc-btn--primary hc-btn--sm" disabled={busy}>
          {busy && <span className="hc-spinner" />}
          保存修改
        </button>
      </div>
    </form>
  );
}

function TimelineItem({
  entry,
  editing,
  onEdit,
  onDirtyChange,
  onEdited,
  onCancelEdit,
}: {
  entry: TimelineEntry;
  editing: boolean;
  onEdit: () => void;
  onDirtyChange: (dirty: boolean) => void;
  onEdited: () => Promise<void>;
  onCancelEdit: () => void;
}) {
  const [showEdits, setShowEdits] = useState(false);
  const showNote = entry.note && entry.note !== FOLLOWUP_KIND_LABEL[entry.kind];
  return (
    <li className="hc-timeline__item">
      <span className="hc-timeline__dot" />
      <div className="app-timeline-body">
        <div className="hc-timeline__head">
          <b>{entry.periodType === 'week' ? entry.periodLabel : formatBizDate(entry.periodStart)}</b>
          {entry.kind !== 'activity' && <span className="hc-badge hc-badge--neutral">{FOLLOWUP_KIND_LABEL[entry.kind]}</span>}
          {entry.statusLabel && entry.kind === 'activity' && <span className="hc-cap">{entry.statusLabel}</span>}
          <SourceTag source={entry.source} label={FOLLOWUP_SOURCE_LABEL[entry.source]} />
          <span className="hc-cap">{entry.authorName}</span>
          {entry.editCount > 0 && (
            <button type="button" className="hc-link app-link-button" aria-expanded={showEdits} onClick={() => setShowEdits((v) => !v)}>
              改过 {entry.editCount} 次
            </button>
          )}
          {entry.canEdit && !editing && (
            <button type="button" className="hc-btn hc-btn--text hc-btn--sm app-push-right" onClick={onEdit}>
              <Icon name="edit" small />
              修改
            </button>
          )}
        </div>
        {editing ? (
          <FollowupEditor entry={entry} onDirtyChange={onDirtyChange} onDone={onEdited} onCancel={onCancelEdit} />
        ) : (
          showNote && <p className="app-timeline-note">{entry.note}</p>
        )}
        {showEdits && entry.edits.length > 0 && (
          <ul className="app-edits">
            {entry.edits.map((e, i) => (
              <li key={i}>
                <span className="hc-cap">
                  {formatDateTime(e.at)} · {e.editorName} 改了{FOLLOWUP_EDIT_FIELD_LABEL[e.field]}
                </span>
                <div className="app-edits__change">
                  <del>{e.from || '空'}</del>
                  <Icon name="arrowRight" small />
                  <span>{e.to || '空'}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </li>
  );
}

function EditForm({
  detail,
  onDirtyChange,
  onDone,
  onCancel,
}: {
  detail: CustomerDetail;
  onDirtyChange: (dirty: boolean) => void;
  onDone: (warning?: string) => Promise<void>;
  onCancel: () => void;
}) {
  const originalBudget = detail.budgetNote || (detail.budgetAmount !== null ? formatBudgetShort(detail.budgetAmount) : '');
  const [name, setName] = useState(detail.name);
  const [reportedOn, setReportedOn] = useState(detail.firstReportedOn);
  const [budget, setBudget] = useState(originalBudget);
  const [notes, setNotes] = useState(detail.notes);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);

  const body: Record<string, string> = {};
  if (name.trim() !== detail.name) body.name = name;
  if (reportedOn !== detail.firstReportedOn) body.reportedOn = reportedOn;
  if (budget.trim() !== originalBudget) body.budget = budget;
  if (notes !== detail.notes) body.notes = notes;
  const dirty = Object.keys(body).length > 0;

  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setFormError('');
    if (!dirty) {
      onCancel();
      return;
    }
    const parsed = updateCustomerSchema.safeParse(body);
    if (!parsed.success) {
      setErrors(zodFieldErrors(parsed.error.issues));
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      const res = await api<MutationResult>(`/api/customers/${detail.id}`, { method: 'PATCH', body: parsed.data });
      onDirtyChange(false);
      await onDone(res.warning);
    } catch (err) {
      const fields = fieldErrorsOf(err);
      if (Object.keys(fields).length > 0) setErrors(fields);
      else setFormError(messageOf(err));
      setBusy(false);
    }
  }

  return (
    <form className="app-form" onSubmit={(e) => void submit(e)} noValidate>
      <TextField label="客户名称" required value={name} onChange={(e) => setName(e.target.value)} error={errors.name} help="改名后旧名字会存为曾用名，并重新查重" />
      <TextField label="报备日期" type="date" required value={reportedOn} onChange={(e) => setReportedOn(e.target.value)} error={errors.reportedOn} />
      <TextField label="预算" value={budget} onChange={(e) => setBudget(e.target.value)} error={errors.budget} help="比如“30万”“30-50万”“待定”" />
      <div className="hc-field">
        <label className="hc-field__label" htmlFor="edit-notes">
          备注
        </label>
        <textarea id="edit-notes" className="hc-textarea" value={notes} onChange={(e) => setNotes(e.target.value)} />
      </div>
      {formError && (
        <div className="hc-alert hc-alert--danger" role="alert">
          <Icon name="alert" small />
          <span>{formError}</span>
        </div>
      )}
      <div className="app-form-actions">
        <button type="button" className="hc-btn hc-btn--text" onClick={onCancel} disabled={busy}>
          取消
        </button>
        <button type="submit" className="hc-btn hc-btn--primary" disabled={busy}>
          {busy && <span className="hc-spinner" />}
          保存修改
        </button>
      </div>
    </form>
  );
}

export function CustomerDrawer({
  id,
  openFollowup = false,
  onFollowupOpened,
  onClose,
}: {
  id: number;
  openFollowup?: boolean;
  /** 表单展开以后，网址里就不用再留着“展开新增跟进”的标记，刷新页面不会再弹出来 */
  onFollowupOpened?: () => void;
  onClose: () => void;
}) {
  const user = useCurrentUser();
  const qc = useQueryClient();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [composing, setComposing] = useState(openFollowup);
  const [editingFollowup, setEditingFollowup] = useState<number | null>(null);
  const [dialog, setDialog] = useState<'delete' | 'purge' | 'discard' | null>(null);
  const [noteOpen, setNoteOpen] = useState(false);
  const dirtyRef = useRef(false);
  const query = useQuery({ queryKey: ['customer', id], queryFn: () => api<CustomerDetail>(`/api/customers/${id}`), retry: false });
  const detail = query.data;

  // 从铃铛、“新增跟进”打开（包括再次打开同一个客户）时，展开表单
  useEffect(() => {
    if (!openFollowup) return;
    setComposing(true);
    onFollowupOpened?.();
  }, [openFollowup, onFollowupOpened]);

  const setDirty = useCallback((dirty: boolean) => {
    dirtyRef.current = dirty;
  }, []);

  const requestClose = () => {
    if (dirtyRef.current) setDialog('discard');
    else onClose();
  };

  async function refresh() {
    await refreshCustomerData(qc, id);
  }

  async function restore() {
    try {
      await api(`/api/customers/${id}/restore`, { method: 'POST', body: {} });
      await refresh();
      toast('客户已恢复');
    } catch (err) {
      toast(messageOf(err), { error: true });
    }
  }

  const title = detail ? (
    <div className="app-drawer-heading">
      <h3 className="hc-title-section">{detail.name}</h3>
      <div className="app-cell-inline">
        <StatusTag status={detail.status} />
        {!detail.deletedAt && <OverdueTag reminder={detail.reminder} quietWhenOff />}
        {detail.conflictPending && <ConflictMark />}
        {detail.noteCaseId !== null && (
          <button type="button" className="hc-btn hc-btn--text hc-btn--sm" onClick={() => setNoteOpen(true)}>
            <Icon name="pen" small />
            给主管理员写说明
          </button>
        )}
        {detail.deletedAt && <span className="hc-badge hc-badge--neutral">在回收站 · 还剩 {detail.daysLeft} 天</span>}
      </div>
    </div>
  ) : (
    <h3 className="hc-title-section">客户详情</h3>
  );

  const footer =
    detail && !editing ? (
      detail.deletedAt ? (
        <>
          {detail.canPurge && (
            <button type="button" className="hc-btn hc-btn--text hc-btn--danger-text" onClick={() => setDialog('purge')}>
              彻底删除
            </button>
          )}
          <button type="button" className="hc-btn hc-btn--primary" onClick={() => void restore()}>
            <Icon name="restore" small />
            恢复
          </button>
        </>
      ) : (
        <>
          {detail.canDelete && (
            <button type="button" className="hc-btn hc-btn--text hc-btn--danger-text" onClick={() => setDialog('delete')}>
              删除
            </button>
          )}
          {detail.canEdit && (
            <button type="button" className="hc-btn hc-btn--secondary" onClick={() => setEditing(true)}>
              <Icon name="edit" small />
              编辑
            </button>
          )}
        </>
      )
    ) : undefined;

  return (
    <Drawer title={title} label={detail ? `客户详情：${detail.name}` : '客户详情'} onClose={requestClose} footer={footer}>
      {query.isPending ? (
        <div className="hc-empty">
          <span className="hc-spinner" />
        </div>
      ) : query.isError ? (
        <div className="hc-empty hc-empty--error">
          <span className="hc-empty__icon">!</span>
          <span className="hc-empty__title">{messageOf(query.error)}</span>
        </div>
      ) : !detail ? null : editing ? (
        <EditForm
          detail={detail}
          onDirtyChange={setDirty}
          onCancel={() => {
            setDirty(false);
            setEditing(false);
          }}
          onDone={async (warning) => {
            await refresh();
            setEditing(false);
            toast('客户已修改');
            if (warning) toast(warning, { error: true });
          }}
        />
      ) : (
        <>
          <dl className="hc-kv">
            <dt>归属销售</dt>
            <dd>{detail.owner.name}</dd>
            <dt>报备日期</dt>
            <dd>{detail.firstReportedOn}</dd>
            <dt>预算</dt>
            <dd>
              {detail.budgetAmount !== null ? formatBudgetFull(detail.budgetAmount) : '—'}
              {detail.budgetNote && <div className="hc-cap">{detail.budgetNote}</div>}
            </dd>
            <dt>曾用名</dt>
            <dd>{detail.aliases.length > 0 ? detail.aliases.join('、') : '—'}</dd>
            <dt>备注</dt>
            <dd className="app-pre">{detail.notes || '—'}</dd>
            <dt>建档时间</dt>
            <dd>{formatDateTime(detail.createdAt)}</dd>
          </dl>

          {!detail.deletedAt && <ThresholdControl detail={detail} onSaved={refresh} />}

          <section className="app-section">
            <div className="app-section__head">
              <h4 className="hc-label">跟进时间线</h4>
              {detail.canAddFollowup && !composing && (
                <button type="button" className="hc-btn hc-btn--secondary hc-btn--sm app-push-right" onClick={() => setComposing(true)}>
                  <Icon name="plus" small />
                  新增跟进
                </button>
              )}
            </div>
            {composing && detail.canAddFollowup && (
              <FollowupComposer
                detail={detail}
                onDirtyChange={setDirty}
                onCancel={() => {
                  setDirty(false);
                  setComposing(false);
                }}
                onDone={async () => {
                  setComposing(false);
                  await refresh();
                }}
              />
            )}
            {detail.timeline.length === 0 ? (
              <p className="hc-cap">还没有跟进记录</p>
            ) : (
              <ol className="hc-timeline">
                {detail.timeline.map((e) => (
                  <TimelineItem
                    key={e.id}
                    entry={e}
                    editing={editingFollowup === e.id}
                    onEdit={() => setEditingFollowup(e.id)}
                    onDirtyChange={setDirty}
                    onCancelEdit={() => {
                      setDirty(false);
                      setEditingFollowup(null);
                    }}
                    onEdited={async () => {
                      setEditingFollowup(null);
                      await refresh();
                    }}
                  />
                ))}
              </ol>
            )}
          </section>

          {user.role === 'super_admin' && detail.claims && (
            <section className="app-section">
              <h4 className="hc-label">报备与冲突单</h4>
              <ul className="app-plain-list">
                {detail.claims.map((c) => (
                  <li key={c.id} className="app-cell-inline">
                    <ClaimStatusBadge status={c.status} />
                    <span>{c.salesperson.name}</span>
                    <span className="hc-cap">
                      {CLAIM_KIND_LABEL[c.kind]} · 报备日期 {c.reportedOn} · 录入 {formatDateTime(c.enteredAt)}
                    </span>
                  </li>
                ))}
                {(detail.cases ?? []).map((c) => (
                  <li key={`case-${c.id}`}>
                    <Link className="app-cell-inline app-case-link" to={`/conflicts/${c.status === 'pending' ? 'pending' : 'decided'}?case=${c.id}`}>
                      <span className={c.status === 'pending' ? 'hc-badge hc-badge--arbitration' : 'hc-badge hc-badge--neutral'}>
                        <Icon name="scale" small />
                        {CASE_STATUS_LABEL[c.status]}
                      </span>
                      <span className="hc-badge hc-badge--outline">{CASE_KIND_LABEL[c.kind]}</span>
                      <span className="hc-cap">
                        {c.otherCustomer ? `和「${c.otherCustomer.name}」 · ` : ''}开单 {formatDateTime(c.openedAt)}
                      </span>
                      <span className="hc-cap app-push-right">{c.status === 'pending' ? '去裁定' : '查看'} →</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="app-section">
            <h4 className="hc-label">修改记录</h4>
            {detail.history.length === 0 ? (
              <p className="hc-cap">没有修改过</p>
            ) : (
              <ul className="app-plain-list">
                {detail.history.map((h, i) => (
                  <li key={i}>
                    <span className="hc-cap">
                      {formatDateTime(h.at)} · {h.username ?? '系统'}
                    </span>
                    <div>{describeHistory(h)}</div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}

      {detail && dialog === 'delete' && (
        <ConfirmDialog
          danger
          title={`删除客户「${detail.name}」？`}
          message="客户会移到回收站，保留 30 天，期间可以恢复。"
          confirmText="删除"
          onConfirm={async () => {
            await api(`/api/customers/${id}`, { method: 'DELETE' });
            await refreshCustomerData(qc);
            toast(`「${detail.name}」已移到回收站`);
            onClose();
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {detail && dialog === 'purge' && (
        <ConfirmDialog
          danger
          title={`彻底删除「${detail.name}」？`}
          message="彻底删除后不能恢复，客户的报备和跟进记录会一起删掉；审计记录会保留。"
          confirmText="彻底删除"
          onConfirm={async () => {
            await api(`/api/customers/${id}/purge`, { method: 'DELETE' });
            await refreshCustomerData(qc);
            toast(`「${detail.name}」已彻底删除`);
            onClose();
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {detail && noteOpen && detail.noteCaseId !== null && (
        <CaseNoteDialog caseId={detail.noteCaseId} customerName={detail.name} onClose={() => setNoteOpen(false)} />
      )}
      {dialog === 'discard' && (
        <ConfirmDialog
          title="放弃没保存的内容？"
          message="跟进或修改还没保存，关掉就没有了。"
          confirmText="放弃"
          onConfirm={() => {
            dirtyRef.current = false;
            onClose();
          }}
          onClose={() => setDialog(null)}
        />
      )}
    </Drawer>
  );
}
