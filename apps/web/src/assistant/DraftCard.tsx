/**
 * 草稿卡片（规则文档 16.2 第二步、16.6）：清宝准备的内容逐项列出来，每项都能改、能去掉；
 * 点“确认写入”才按对应的普通功能写入（新增跟进、编辑客户、新建报备），“放弃”什么都不写。
 * 写入后每项显示结果；没确认的草稿过了当天就过期。
 */
import { useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  AssistantConversationDetail,
  AssistantMessageView,
  ClaimDraft,
  DraftConfirmResponse,
  DraftItemResult,
  FollowupDraft,
  NameCheckResult,
} from '@hc/shared';
import { api, messageOf } from '../api/client';
import { useSalespersons, useStatuses } from '../api/hooks';
import { refreshCustomerData } from '../lib/customerData';
import { useDebounced } from '../lib/useDebounced';
import { Icon } from '../shell/Icon';
import { useToast } from '../ui/Toast';

const STATUS: Record<NonNullable<AssistantMessageView['draftStatus']>, { cls: string; label: string }> = {
  pending: { cls: 'hc-badge hc-badge--outline', label: '待确认' },
  written: { cls: 'hc-badge hc-badge--success', label: '已写入' },
  discarded: { cls: 'hc-badge hc-badge--neutral', label: '已放弃' },
  expired: { cls: 'hc-badge hc-badge--neutral', label: '已过期' },
};

/** 写入后的消息换进对话里（不用重新拉整个对话） */
function useReplaceMessage(conversationId: number) {
  const qc = useQueryClient();
  return (message: AssistantMessageView) =>
    qc.setQueryData<AssistantConversationDetail>(['assistant', 'conversation', conversationId], (old) =>
      old ? { ...old, messages: old.messages.map((m) => (m.id === message.id ? message : m)) } : old,
    );
}

function Results({ results }: { results: DraftItemResult[] }) {
  return (
    <ul className="app-qb-draft__results">
      {results.map((r, i) => (
        <li key={i} className={r.ok ? 'is-ok' : 'is-failed'}>
          <Icon name={r.ok ? 'check' : 'x'} small />
          {r.ok ? r.message : `没写成：${r.message}`}
        </li>
      ))}
    </ul>
  );
}

function Shell({ title, message, children }: { title: string; message: AssistantMessageView; children: ReactNode }) {
  const status = message.draftStatus ? STATUS[message.draftStatus] : null;
  const muted = message.draftStatus === 'discarded' || message.draftStatus === 'expired';
  return (
    <section className={muted ? 'app-qb-draft is-muted' : 'app-qb-draft'} aria-label={`${title}草稿`}>
      <header className="app-qb-draft__head">
        <b>{title}</b>
        {status && <span className={status.cls}>{status.label}</span>}
      </header>
      {children}
      {message.draftStatus === 'expired' && <p className="hc-cap">草稿已过期（只在生成当天有效），请让清宝重新生成。</p>}
      {message.draftStatus === 'discarded' && <p className="hc-cap">已放弃，什么都没写。</p>}
    </section>
  );
}

function useDraftActions(message: AssistantMessageView, conversationId: number) {
  const qc = useQueryClient();
  const toast = useToast();
  const replace = useReplaceMessage(conversationId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function confirm(body: Record<string, unknown>): Promise<DraftConfirmResponse | null> {
    setBusy(true);
    setError('');
    try {
      const res = await api<DraftConfirmResponse>(`/api/assistant/messages/${message.id}/draft/confirm`, { method: 'POST', body });
      if (!res.confirmSame) {
        replace(res.message);
        await refreshCustomerData(qc);
        const results = res.message.draft?.result ?? [];
        toast(results.every((r) => r.ok) ? '已写入' : '有没写成的项，原因写在卡片上', results.every((r) => r.ok) ? undefined : { error: true });
      }
      return res;
    } catch (err) {
      setError(messageOf(err));
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function discard() {
    setBusy(true);
    setError('');
    try {
      replace(await api<AssistantMessageView>(`/api/assistant/messages/${message.id}/draft/discard`, { method: 'POST' }));
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, confirm, discard };
}

function Actions({ busy, error, canConfirm, onConfirm, onDiscard }: { busy: boolean; error: string; canConfirm: boolean; onConfirm: () => void; onDiscard: () => void }) {
  return (
    <footer className="app-qb-draft__foot">
      {error && <span className="hc-field__error">{error}</span>}
      <button type="button" className="hc-btn hc-btn--text hc-btn--sm" disabled={busy} onClick={onDiscard}>
        放弃
      </button>
      <button type="button" className="hc-btn hc-btn--primary hc-btn--sm" disabled={busy || !canConfirm} onClick={onConfirm}>
        {busy ? <span className="hc-spinner" /> : <Icon name="check" small />}
        确认写入
      </button>
    </footer>
  );
}

/* ---------- 一句话写跟进 ---------- */

function FollowupDraftCard({ message, draft, conversationId }: { message: AssistantMessageView; draft: FollowupDraft; conversationId: number }) {
  const statuses = useStatuses();
  const { busy, error, confirm, discard } = useDraftActions(message, conversationId);
  const [customerId, setCustomerId] = useState<number | null>(draft.customer?.id ?? null);
  const [note, setNote] = useState(draft.note);
  const [budgetOn, setBudgetOn] = useState(draft.budget !== null);
  const [budget, setBudget] = useState(draft.budget?.to ?? '');
  // 状态修改默认不勾（16.2）
  const [statusOn, setStatusOn] = useState(false);
  const [statusKey, setStatusKey] = useState(draft.status?.to.key ?? '');
  const target = statuses.data?.find((s) => s.key === statusKey);

  if (message.draftStatus !== 'pending') {
    return (
      <Shell title="新增跟进" message={message}>
        <dl className="hc-kv">
          <dt>客户</dt>
          <dd>{draft.customer?.name ?? '还没选'}</dd>
          <dt>跟进</dt>
          <dd className="app-pre">{draft.note}</dd>
          {draft.budget && (
            <>
              <dt>预算</dt>
              <dd>
                {draft.budget.from || '没填'} → {draft.budget.to}
              </dd>
            </>
          )}
          {draft.status && (
            <>
              <dt>状态</dt>
              <dd>
                {draft.status.from?.label ?? '无'} → {draft.status.to.label}
              </dd>
            </>
          )}
        </dl>
        {draft.result && <Results results={draft.result} />}
      </Shell>
    );
  }

  return (
    <Shell title="新增跟进" message={message}>
      {draft.result && <Results results={draft.result} />}
      {draft.candidates.length > 0 && (
        <fieldset className="app-qb-draft__field">
          <legend className="hc-label">有几个名字相近的客户，是哪一个？</legend>
          <div className="app-qb-draft__choices">
            {draft.candidates.map((c) => (
              <label key={c.id} className="hc-checkbox">
                <input type="radio" name={`draft-${message.id}-customer`} checked={customerId === c.id} onChange={() => setCustomerId(c.id)} />
                {c.name}
                <span className="hc-cap">（{c.owner}）</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {draft.customer && (
        <p className="app-qb-draft__line">
          <span className="hc-cap">客户</span>
          <b>{draft.customer.name}</b>
          <span className="hc-cap">归 {draft.customer.owner}</span>
        </p>
      )}
      <label className="app-qb-draft__field">
        <span className="hc-label">跟进（记在今天）</span>
        <textarea className="hc-textarea app-qb-draft__note" maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      {draft.budget && (
        <div className="app-qb-draft__item">
          <label className="hc-checkbox">
            <input type="checkbox" checked={budgetOn} onChange={(e) => setBudgetOn(e.target.checked)} />
            改预算：{draft.budget.from || '没填'} →
          </label>
          <label className="hc-input hc-input--sm app-qb-draft__budget">
            <input aria-label="新的预算" maxLength={100} value={budget} disabled={!budgetOn} onChange={(e) => setBudget(e.target.value)} />
          </label>
        </div>
      )}
      {draft.status && (
        <div className="app-qb-draft__item">
          <label className="hc-checkbox">
            <input type="checkbox" checked={statusOn} onChange={(e) => setStatusOn(e.target.checked)} />
            改状态：{draft.status.from?.label ?? '无'} →
          </label>
          <div className="hc-input hc-input--sm app-filter-select">
            <select aria-label="新的状态" value={statusKey} disabled={!statusOn} onChange={(e) => setStatusKey(e.target.value)}>
              {(statuses.data ?? []).map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </select>
            <Icon name="chevronDown" small />
          </div>
          {statusOn && target?.terminal && <span className="hc-cap">改成“{target.label}”以后不再提醒</span>}
        </div>
      )}
      <Actions
        busy={busy}
        error={error}
        canConfirm={customerId !== null && note.trim() !== '' && (!budgetOn || budget.trim() !== '')}
        onDiscard={() => void discard()}
        onConfirm={() =>
          void confirm({
            kind: 'followup',
            customerId,
            note: note.trim(),
            ...(budgetOn && budget.trim() ? { budget: budget.trim() } : {}),
            ...(statusOn && statusKey ? { statusKey } : {}),
          })
        }
      />
    </Shell>
  );
}

/* ---------- 新建报备：截图录入、一句话新建报备、写跟进时客户还没建档 ---------- */

function DedupHint({ name, salespersonId }: { name: string; salespersonId: number | null }) {
  const q = useDebounced(name.trim(), 300);
  const check = useQuery({
    queryKey: ['customers', 'check', q, salespersonId],
    queryFn: () => api<NameCheckResult>(`/api/customers/check?name=${encodeURIComponent(q)}${salespersonId ? `&salespersonId=${salespersonId}` : ''}`),
    enabled: q !== '',
  });
  const r = check.data;
  if (!q || !r) return null;
  if (r.level === 'none' && !r.own) {
    return (
      <div className="hc-alert hc-alert--success">
        <Icon name="check" small />
        <span>无冲突</span>
      </div>
    );
  }
  const list = r.candidates?.length ? `：${r.candidates.map((c) => `${c.name}（${c.ownerName}）`).join('、')}` : '';
  if (r.level === 'conflict') {
    return (
      <div className="hc-alert hc-alert--danger">
        <Icon name="alert" small />
        <span>存在冲突，确认后会开冲突单交你裁定{list}</span>
      </div>
    );
  }
  return (
    <div className="hc-alert hc-alert--warning">
      <Icon name="alert" small />
      <span>
        {r.own ? `和这位销售已有的「${r.own.name}」${r.own.kind === 'exact' ? '同名，确认后记一次续报' : '相近，确认时会问是不是同一家'}` : `疑似冲突${list}`}
      </span>
    </div>
  );
}

function ClaimDraftCard({ message, draft, conversationId }: { message: AssistantMessageView; draft: ClaimDraft; conversationId: number }) {
  const people = useSalespersons(true);
  const active = (people.data ?? []).filter((p) => p.active);
  const { busy, error, confirm, discard } = useDraftActions(message, conversationId);
  const [customerName, setCustomerName] = useState(draft.customerName);
  const [salespersonId, setSalespersonId] = useState<number | null>(draft.salespersonId);
  const [budget, setBudget] = useState(draft.budget);
  const [notes, setNotes] = useState(draft.notes);
  // 联系人、电话这类档案里没有的字段：默认不写入，勾选后放进备注（16.2）
  const [extras, setExtras] = useState<Set<number>>(new Set());
  const [same, setSame] = useState<DraftConfirmResponse['confirmSame'] | null>(null);
  const spName = (id: number | null) => (people.data ?? []).find((p) => p.id === id)?.name ?? '—';

  if (message.draftStatus !== 'pending') {
    return (
      <Shell title="新建报备" message={message}>
        <dl className="hc-kv">
          <dt>客户名称</dt>
          <dd>{draft.customerName}</dd>
          <dt>归属销售</dt>
          <dd>{spName(draft.salespersonId)}</dd>
          <dt>预算</dt>
          <dd>{draft.budget || '—'}</dd>
          <dt>备注</dt>
          <dd className="app-pre">{draft.notes || '—'}</dd>
        </dl>
        {draft.result && <Results results={draft.result} />}
      </Shell>
    );
  }

  const notesWithExtras = () =>
    [notes.trim(), ...draft.extras.filter((_, i) => extras.has(i)).map((x) => `${x.label}：${x.value}`)].filter(Boolean).join('；');
  const submit = async (sameAsCustomerId?: number | null) => {
    const res = await confirm({
      kind: 'claim',
      customerName: customerName.trim(),
      salespersonId,
      ...(budget.trim() ? { budget: budget.trim() } : {}),
      ...(notesWithExtras() ? { notes: notesWithExtras() } : {}),
      ...(sameAsCustomerId !== undefined ? { sameAsCustomerId } : {}),
    });
    setSame(res?.confirmSame ?? null);
  };

  return (
    <Shell title="新建报备" message={message}>
      {draft.result && <Results results={draft.result} />}
      <div className="app-qb-draft__grid">
        <label className="app-qb-draft__field">
          <span className="hc-label">客户名称</span>
          <span className="hc-input hc-input--sm">
            <input maxLength={100} value={customerName} onChange={(e) => setCustomerName(e.target.value)} />
          </span>
        </label>
        <label className="app-qb-draft__field">
          <span className="hc-label">归属销售</span>
          <span className="hc-input hc-input--sm app-filter-select">
            <select value={salespersonId ?? ''} onChange={(e) => setSalespersonId(e.target.value ? Number(e.target.value) : null)}>
              <option value="">选择销售</option>
              {active.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <Icon name="chevronDown" small />
          </span>
          {salespersonId === null && draft.salespersonHint && <span className="hc-cap">你说的“{draft.salespersonHint}”没在在职销售名单里对上，请选一位</span>}
        </label>
        <label className="app-qb-draft__field">
          <span className="hc-label">预算</span>
          <span className="hc-input hc-input--sm">
            <input maxLength={100} placeholder="比如 30万、30-50万、待定" value={budget} onChange={(e) => setBudget(e.target.value)} />
          </span>
        </label>
      </div>
      <label className="app-qb-draft__field">
        <span className="hc-label">备注</span>
        <textarea className="hc-textarea app-qb-draft__note" maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </label>
      {draft.extras.length > 0 && (
        <fieldset className="app-qb-draft__field">
          <legend className="hc-label">截图里还认出这些（档案里没有这些字段，不会自动写入）</legend>
          {draft.extras.map((x, i) => (
            <label key={i} className="hc-checkbox">
              <input
                type="checkbox"
                checked={extras.has(i)}
                onChange={(e) =>
                  setExtras((prev) => {
                    const next = new Set(prev);
                    if (e.target.checked) next.add(i);
                    else next.delete(i);
                    return next;
                  })
                }
              />
              {x.label}：{x.value}
              <span className="hc-cap">（勾选后放进备注）</span>
            </label>
          ))}
        </fieldset>
      )}
      <DedupHint name={customerName} salespersonId={salespersonId} />
      {same && (
        <div className="hc-alert hc-alert--warning app-qb-draft__same">
          <span>{same.message}</span>
          <span className="app-row-actions">
            <button type="button" className="hc-btn hc-btn--secondary hc-btn--sm" disabled={busy} onClick={() => void submit(same.candidate.id)}>
              是同一家，记一次续报
            </button>
            <button type="button" className="hc-btn hc-btn--secondary hc-btn--sm" disabled={busy} onClick={() => void submit(null)}>
              不是，新建客户
            </button>
          </span>
        </div>
      )}
      <Actions
        busy={busy}
        error={error}
        canConfirm={customerName.trim() !== '' && salespersonId !== null && !same}
        onDiscard={() => void discard()}
        onConfirm={() => void submit()}
      />
    </Shell>
  );
}

export function DraftCard({ message, conversationId }: { message: AssistantMessageView; conversationId: number }) {
  const draft = message.draft;
  if (!draft) return null;
  return draft.kind === 'followup' ? (
    <FollowupDraftCard message={message} draft={draft} conversationId={conversationId} />
  ) : (
    <ClaimDraftCard message={message} draft={draft} conversationId={conversationId} />
  );
}
