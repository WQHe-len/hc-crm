/**
 * 冲突裁定（规则文档 4.3、6.5，只有主管理员有）：待裁定 / 已裁定两个标签，点一张单进裁定页。
 * 裁定页并排显示双方的报备（录入时间、报备日期、预算、备注）和最近 3 条跟进，下面是说明和裁定。
 * 网址带 ?case=编号，首页“待我处理”点进来就是这一张。
 */
import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { useAssistantStatus } from '../assistant/api';
import {
  CASE_DECISION_LABEL,
  CASE_KIND_LABEL,
  CASE_STATUS_LABEL,
  CLAIM_SOURCE_LABEL,
  FOLLOWUP_KIND_LABEL,
  formatBudgetFull,
  type CaseDetail,
  type CaseListRow,
  type CaseOption,
  type CaseSide,
  type DecideCaseInput,
  type MutationResult,
} from '@hc/shared';
import { api, fieldErrorsOf, messageOf } from '../api/client';
import { useOpenCustomer } from '../customers/openCustomer';
import { refreshCustomerData, refreshNotifications } from '../lib/customerData';
import { formatBizDate, formatDateTime } from '../lib/format';
import { currentSearchParams } from '../lib/urlParams';
import { Icon } from '../shell/Icon';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { useToast } from '../ui/Toast';
import { ClaimStatusBadge } from '../ui/tags';

type Tab = 'pending' | 'decided';

/** 结果写成一句话 */
function resultText(c: Pick<CaseListRow, 'status' | 'decision' | 'awardedTo' | 'kind'>): string {
  if (c.status === 'pending') return '待裁定';
  if (c.status === 'withdrawn') return '报备人已撤回';
  if (c.decision === 'merge') return `合并，归 ${c.awardedTo?.name ?? ''}`;
  if (c.decision === 'distinct') return c.kind === 'same_name' ? '不是同一家，另建客户' : '不是同一家';
  return `判给 ${c.awardedTo?.name ?? ''}`;
}

function KindBadge({ kind }: { kind: CaseListRow['kind'] }) {
  return <span className={kind === 'same_name' ? 'hc-badge hc-badge--arbitration' : 'hc-badge hc-badge--warning'}>{CASE_KIND_LABEL[kind]}</span>;
}

function caseTitle(c: CaseListRow): string {
  const name = c.customer?.name ?? '（客户已合并）';
  return c.otherCustomer ? `「${name}」和「${c.otherCustomer.name}」` : `「${name}」`;
}

function CaseList({ tab, onOpen }: { tab: Tab; onOpen: (id: number) => void }) {
  const list = useQuery({
    queryKey: ['cases', tab],
    queryFn: () => api<CaseListRow[]>(`/api/cases?status=${tab === 'pending' ? 'pending' : 'closed'}`),
  });
  const rows = list.data ?? [];
  return (
    <div className="app-page">
      <div className="app-page__head">
        <div>
          <h1 className="hc-title-page">{tab === 'pending' ? '待裁定' : '已裁定'}</h1>
          <p className="hc-cap">
            {tab === 'pending'
              ? '等得最久的在最上面。谁先报看系统录入时间，只是参考，最终由你来定。'
              : '已经处理完的冲突单，最近处理的在最上面。点开可以重新打开改判。'}
          </p>
        </div>
      </div>
      {list.isPending ? (
        <div className="hc-empty">
          <span className="hc-spinner" />
        </div>
      ) : list.isError ? (
        <div className="hc-empty hc-empty--error">
          <span className="hc-empty__icon">!</span>
          <span className="hc-empty__title">冲突单没读出来</span>
          <span className="hc-cap">{list.error.message}</span>
        </div>
      ) : rows.length === 0 ? (
        <div className="hc-empty">
          <span className="hc-empty__icon">
            <Icon name="scale" />
          </span>
          <span className="hc-empty__title">{tab === 'pending' ? '没有待裁定的冲突单' : '还没有处理过的冲突单'}</span>
        </div>
      ) : (
        <div className="hc-table-wrap">
          <table className="hc-table">
            <thead>
              <tr>
                {tab === 'pending' && <th>等待</th>}
                <th>客户</th>
                <th>类型</th>
                <th>原归属人</th>
                <th>新报备人</th>
                <th>{tab === 'pending' ? '开单时间' : '结果'}</th>
                {tab === 'decided' && <th>处理时间</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.id} onClick={() => onOpen(c.id)}>
                  {tab === 'pending' && <td className={c.waitingDays >= 3 ? 'app-text-danger' : undefined}>{c.waitingDays === 0 ? '今天' : `${c.waitingDays} 天`}</td>}
                  <td>
                    <b>{caseTitle(c)}</b>
                  </td>
                  <td>
                    <KindBadge kind={c.kind} />
                  </td>
                  <td>{c.holder?.name ?? '—'}</td>
                  <td>{c.claimant?.name ?? '—'}</td>
                  <td>{tab === 'pending' ? formatDateTime(c.openedAt) : resultText(c)}</td>
                  {tab === 'decided' && <td>{formatDateTime(c.decidedAt)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function SidePanel({ side, label }: { side: CaseSide; label: string }) {
  const openCustomer = useOpenCustomer();
  const claim = side.claim;
  return (
    <section className="app-case-side" aria-label={label}>
      <header className="app-case-side__head">
        <span className="hc-label">{label}</span>
        <b>{side.salesperson?.name ?? '—'}</b>
        {side.first && <span className="hc-badge hc-badge--success">先报</span>}
      </header>
      {side.customer ? (
        <button type="button" className="hc-link app-link-button app-case-customer" onClick={() => side.customer && openCustomer(side.customer.id)}>
          {side.customer.name}
          {side.customer.ownerName !== side.salesperson?.name && <span className="hc-cap">（现在归 {side.customer.ownerName}）</span>}
        </button>
      ) : (
        <span className="hc-cap">客户已经合并到另一边</span>
      )}
      {claim ? (
        <dl className="hc-kv">
          <dt>录入时间</dt>
          <dd>{formatDateTime(claim.enteredAt)}</dd>
          <dt>报备日期</dt>
          <dd>{claim.reportedOn}</dd>
          <dt>预算</dt>
          <dd>
            {claim.budgetAmount !== null ? formatBudgetFull(claim.budgetAmount) : '—'}
            {claim.budgetNote && <div className="hc-cap">{claim.budgetNote}</div>}
          </dd>
          <dt>备注</dt>
          <dd className="app-pre">{claim.notes || '—'}</dd>
          <dt>来源</dt>
          <dd>{CLAIM_SOURCE_LABEL[claim.source]}</dd>
          <dt>报备状态</dt>
          <dd>
            <ClaimStatusBadge status={claim.status} />
          </dd>
        </dl>
      ) : (
        <p className="hc-cap">没有找到这一方的报备</p>
      )}
      <div className="app-case-recent">
        <span className="hc-label">最近 3 条跟进</span>
        {side.recentFollowups.length === 0 ? (
          <p className="hc-cap">{side.role === 'claimant' ? '新报备人在这个客户上还没有跟进' : '还没有跟进'}</p>
        ) : (
          <ul className="app-plain-list">
            {side.recentFollowups.map((f) => (
              <li key={f.id}>
                <span className="hc-cap">
                  {f.periodType === 'week' ? f.periodLabel : formatBizDate(f.periodStart)} · {f.kind === 'activity' ? (f.statusLabel ?? '') : FOLLOWUP_KIND_LABEL[f.kind]} · {f.authorName}
                </span>
                {f.note && f.note !== FOLLOWUP_KIND_LABEL[f.kind] && <div className="app-pre">{f.note}</div>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

interface OptionInfo {
  title: string;
  hint: string;
}

function optionInfo(option: CaseOption, d: CaseDetail): OptionInfo {
  const holder = d.holder?.name ?? '原归属人';
  const claimant = d.claimant?.name ?? '新报备人';
  const merged = d.kind === 'similar' && d.status === 'decided';
  switch (option) {
    case 'award_holder':
      return merged
        ? { title: `归 ${holder}（原归属人）`, hint: `客户归 ${holder}，${claimant} 的报备显示“未通过”` }
        : { title: `判给 ${holder}（原归属人）`, hint: `客户仍归 ${holder}，${claimant} 的报备标为“未通过”` };
    case 'award_claimant':
      return merged
        ? { title: `归 ${claimant}（新报备人）`, hint: `客户转给 ${claimant}，${holder} 的报备显示“已转出”` }
        : { title: `判给 ${claimant}（新报备人）`, hint: `客户转给 ${claimant}，${holder} 的报备显示“已转出”，时间线记一条“归属变更”` };
    case 'split':
      return { title: `不是同一家：给 ${claimant} 另建客户`, hint: '同一集团的不同品牌这类情况。新客户的名字要能区分开，比如加上品牌或地区' };
    case 'merge_holder':
      return { title: `是同一家：合并，归 ${holder}`, hint: `留下建档早的客户，跟进、报备、曾用名都并过去；${claimant} 的报备标为“未通过”` };
    case 'merge_claimant':
      return { title: `是同一家：合并，归 ${claimant}`, hint: `留下建档早的客户，跟进、报备、曾用名都并过去；${holder} 的报备显示“已转出”` };
    case 'distinct':
      return { title: '不是同一家', hint: '关闭这张单，以后这两个客户不再互相提示' };
  }
}

function toInput(option: CaseOption, newName: string, internalNote: string, publicNote: string): DecideCaseInput {
  const base = { internalNote, ...(publicNote.trim() ? { publicNote } : {}) };
  switch (option) {
    case 'award_holder':
      return { action: 'award', awardTo: 'holder', ...base };
    case 'award_claimant':
      return { action: 'award', awardTo: 'claimant', ...base };
    case 'merge_holder':
      return { action: 'merge', awardTo: 'holder', ...base };
    case 'merge_claimant':
      return { action: 'merge', awardTo: 'claimant', ...base };
    case 'split':
      return { action: 'split', newName, ...base };
    case 'distinct':
      return { action: 'distinct', ...base };
  }
}

function DecisionForm({ detail, redecide, onDone, onCancel }: { detail: CaseDetail; redecide: boolean; onDone: () => Promise<void>; onCancel?: () => void }) {
  const toast = useToast();
  const [option, setOption] = useState<CaseOption | null>(null);
  const [newName, setNewName] = useState('');
  const [internalNote, setInternalNote] = useState('');
  // 改判时说明从空白开始：结果变了，上一次的说明很可能对不上，带过来容易误导销售
  const [publicNote, setPublicNote] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [confirming, setConfirming] = useState(false);

  function check(e: FormEvent) {
    e.preventDefault();
    const next: Record<string, string> = {};
    if (!option) next.option = '请选择裁定结果';
    if (option === 'split' && !newName.trim()) next.newName = '请填写另建客户的名称';
    if (!internalNote.trim()) next.internalNote = '请写裁定理由';
    setErrors(next);
    if (Object.keys(next).length === 0) setConfirming(true);
  }

  const chosen = option ? optionInfo(option, detail) : null;
  return (
    <form className="app-decision" onSubmit={check} noValidate>
      <div className="app-choices" role="radiogroup" aria-label="裁定结果">
        {detail.options.map((o) => {
          const info = optionInfo(o, detail);
          return (
            <label key={o} className="app-choice">
              <input type="radio" name="case-option" value={o} checked={option === o} onChange={() => setOption(o)} />
              <span className="app-choice__text">
                <b>{info.title}</b>
                <span className="hc-cap">{info.hint}</span>
              </span>
            </label>
          );
        })}
        {errors.option && <span className="hc-field__error">{errors.option}</span>}
      </div>
      {option === 'split' && (
        <div className="hc-field">
          <label className="hc-field__label" htmlFor="split-name">
            另建客户的名称<span className="hc-field__req" aria-hidden="true">*</span>
          </label>
          <div className={`hc-input${errors.newName ? ' is-error' : ''}`}>
            <input id="split-name" aria-required="true" value={newName} maxLength={100} placeholder={`比如“${detail.customer?.name ?? ''}（华东）”`} onChange={(e) => setNewName(e.target.value)} />
          </div>
          {errors.newName && <span className="hc-field__error">{errors.newName}</span>}
        </div>
      )}
      <div className="hc-field">
        <label className="hc-field__label" htmlFor="internal-note">
          裁定理由<span className="hc-field__req" aria-hidden="true">*</span>
        </label>
        <textarea id="internal-note" aria-required="true" className="hc-textarea" value={internalNote} maxLength={1000} onChange={(e) => setInternalNote(e.target.value)} aria-invalid={errors.internalNote ? true : undefined} />
        {errors.internalNote ? <span className="hc-field__error">{errors.internalNote}</span> : <span className="hc-field__help">只有主管理员能看</span>}
      </div>
      <div className="hc-field">
        <label className="hc-field__label" htmlFor="public-note">
          销售可见说明（选填）
        </label>
        <textarea id="public-note" className="hc-textarea" value={publicNote} maxLength={500} onChange={(e) => setPublicNote(e.target.value)} />
        <span className="hc-field__help">
          当事销售能在消息和“报备记录”里看到，不会写出对方是谁{redecide ? '。改判会替换上一次的说明' : ''}
        </span>
      </div>
      {errors.form && (
        <div className="hc-alert hc-alert--danger" role="alert">
          <Icon name="alert" small />
          <span>{errors.form}</span>
        </div>
      )}
      <div className="app-form-actions">
        {onCancel && (
          <button type="button" className="hc-btn hc-btn--text" onClick={onCancel}>
            取消
          </button>
        )}
        <button type="submit" className="hc-btn hc-btn--primary">
          {redecide ? '确认改判' : '确认裁定'}
        </button>
      </div>
      {confirming && option && chosen && (
        <ConfirmDialog
          danger={option.startsWith('merge')}
          title={`${redecide ? '改判' : '裁定'}：${chosen.title}？`}
          message={
            <>
              <p>{chosen.hint}。</p>
              {option.startsWith('merge') && <p>合并以后不能拆开。</p>}
              <p>结果会发消息告诉当事双方。</p>
            </>
          }
          confirmText={redecide ? '确认改判' : '确认裁定'}
          onConfirm={async () => {
            try {
              await api<MutationResult>(`/api/cases/${detail.id}/decide`, { method: 'POST', body: toInput(option, newName, internalNote, publicNote) });
            } catch (err) {
              const fields = fieldErrorsOf(err);
              setErrors({ ...fields, ...(Object.keys(fields).length === 0 ? { form: messageOf(err) } : {}) });
              throw err;
            }
            await onDone();
            toast(redecide ? '已改判，结果已发给当事双方' : '已裁定，结果已发给当事双方');
          }}
          onClose={() => setConfirming(false)}
        />
      )}
    </form>
  );
}

function NotesSection({ detail, onAdded }: { detail: CaseDetail; onAdded: () => Promise<void> }) {
  const toast = useToast();
  const [body, setBody] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!body.trim()) {
      setError('请写说明');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api<MutationResult>(`/api/cases/${detail.id}/notes`, { method: 'POST', body: { body } });
      setBody('');
      await onAdded();
      toast('说明已保存');
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="app-section">
      <h2 className="hc-title-section">说明</h2>
      {detail.notes.length === 0 ? (
        <p className="hc-cap">当事销售还没有写说明</p>
      ) : (
        <ul className="app-plain-list app-case-notes">
          {detail.notes.map((n) => (
            <li key={n.id}>
              <span className="hc-cap">
                {formatDateTime(n.createdAt)} · {n.authorName}
              </span>
              <div className="app-pre">{n.body}</div>
            </li>
          ))}
        </ul>
      )}
      <form className="app-inline-note" onSubmit={(e) => void submit(e)} noValidate>
        <textarea className="hc-textarea" aria-label="写一条说明" placeholder="核实情况、和销售沟通的结果……" value={body} maxLength={1000} onChange={(e) => setBody(e.target.value)} />
        {error && <span className="hc-field__error">{error}</span>}
        <button type="submit" className="hc-btn hc-btn--secondary hc-btn--sm" disabled={busy}>
          {busy && <span className="hc-spinner" />}
          写说明
        </button>
      </form>
    </section>
  );
}

function historyText(detail: unknown): string {
  const d = (detail ?? {}) as { option?: CaseOption; awardedTo?: string | null; internalNote?: string; redecide?: boolean; newCustomer?: string; merged?: string };
  const what =
    d.option === 'split'
      ? `另建客户「${d.newCustomer ?? ''}」`
      : d.option === 'distinct'
        ? '不是同一家'
        : d.option?.startsWith('merge')
          ? `合并（并入「${d.merged ?? ''}」），归 ${d.awardedTo ?? ''}`
          : `判给 ${d.awardedTo ?? ''}`;
  return `${d.redecide ? '改判为' : '裁定'}${what}。理由：${d.internalNote ?? ''}`;
}

function CaseDetailView({ id, onBack }: { id: number; onBack: () => void }) {
  const qc = useQueryClient();
  const assistant = useAssistantStatus(true);
  const [redeciding, setRedeciding] = useState(false);
  const query = useQuery({ queryKey: ['case', id], queryFn: () => api<CaseDetail>(`/api/cases/${id}`), retry: false });
  const d = query.data;

  async function refresh() {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['case', id] }),
      qc.invalidateQueries({ queryKey: ['cases'] }),
      refreshCustomerData(qc),
      refreshNotifications(qc),
    ]);
  }

  return (
    <div className="app-page">
      <button type="button" className="hc-btn hc-btn--text hc-btn--sm app-back" onClick={onBack}>
        <Icon name="undo" small />
        返回列表
      </button>
      {query.isPending ? (
        <div className="hc-empty">
          <span className="hc-spinner" />
        </div>
      ) : query.isError || !d ? (
        <div className="hc-empty hc-empty--error">
          <span className="hc-empty__icon">!</span>
          <span className="hc-empty__title">{query.error ? messageOf(query.error) : '冲突单不存在'}</span>
        </div>
      ) : (
        <>
          <div className="app-page__head">
            <div>
              <h1 className="hc-title-page">
                {CASE_KIND_LABEL[d.kind]}冲突 · {caseTitle(d)}
              </h1>
              <p className="hc-cap">
                开单 {formatDateTime(d.openedAt)}
                {d.status === 'pending' ? ` · 已等 ${d.waitingDays} 天` : d.decidedAt ? ` · 处理于 ${formatDateTime(d.decidedAt)}` : ''}
              </p>
            </div>
            <div className="app-page__actions">
              {assistant.data?.enabled && (
                <Link
                  className="hc-btn hc-btn--secondary hc-btn--sm"
                  to={`/assistant?ask=${encodeURIComponent(`整理冲突单 #${d.id}（${caseTitle(d)}）的材料：双方的报备、跟进和说明，只摆事实。`)}`}
                >
                  <Icon name="qingbao" small />
                  让清宝整理
                </Link>
              )}
              <KindBadge kind={d.kind} />
              <span className={d.status === 'pending' ? 'hc-badge hc-badge--arbitration' : 'hc-badge hc-badge--neutral'}>
                <Icon name="scale" small />
                {CASE_STATUS_LABEL[d.status]}
              </span>
            </div>
          </div>

          <div className="app-case-sides">
            <SidePanel side={d.holderSide} label="原归属人" />
            <SidePanel side={d.claimantSide} label="新报备人" />
          </div>

          <NotesSection detail={d} onAdded={refresh} />

          <section className="app-section">
            <h2 className="hc-title-section">{d.status === 'pending' ? '裁定' : '结果'}</h2>
            {d.status === 'pending' ? (
              <DecisionForm detail={d} redecide={false} onDone={refresh} />
            ) : (
              <>
                <div className={`hc-alert ${d.status === 'withdrawn' ? 'hc-alert--neutral' : 'hc-alert--success'}`}>
                  <Icon name={d.status === 'withdrawn' ? 'undo' : 'check'} small />
                  <div>
                    <b>{resultText(d)}</b>
                    {d.decision && d.status !== 'withdrawn' && <span className="hc-cap">（{CASE_DECISION_LABEL[d.decision]}）</span>}
                    {d.internalNote && <div>裁定理由：{d.internalNote}</div>}
                    {d.publicNote && <div>销售可见说明：{d.publicNote}</div>}
                    {d.decidedBy && <div className="hc-cap">由 {d.decidedBy} 处理</div>}
                  </div>
                </div>
                {d.options.length > 0 &&
                  (redeciding ? (
                    <DecisionForm
                      detail={d}
                      redecide
                      onCancel={() => setRedeciding(false)}
                      onDone={async () => {
                        setRedeciding(false);
                        await refresh();
                      }}
                    />
                  ) : (
                    <button type="button" className="hc-btn hc-btn--secondary app-seg-fit" onClick={() => setRedeciding(true)}>
                      <Icon name="restore" small />
                      重新打开改判
                    </button>
                  ))}
              </>
            )}
          </section>

          {d.history.some((h) => h.action === 'case.decide') && (
            <section className="app-section">
              <h2 className="hc-title-section">处理记录</h2>
              <ul className="app-plain-list">
                {d.history
                  .filter((h) => h.action === 'case.decide')
                  .map((h, i) => (
                    <li key={i}>
                      <span className="hc-cap">
                        {formatDateTime(h.at)} · {h.username ?? '系统'}
                      </span>
                      <div>{historyText(h.detail)}</div>
                    </li>
                  ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}

export function ConflictsPage({ tab }: { tab: Tab }) {
  const [params, setParams] = useSearchParams();
  const caseId = Number(params.get('case')) || null;

  function setCase(id: number | null) {
    const next = currentSearchParams();
    if (id) next.set('case', String(id));
    else next.delete('case');
    setParams(next);
  }

  return caseId ? <CaseDetailView key={caseId} id={caseId} onBack={() => setCase(null)} /> : <CaseList tab={tab} onOpen={(id) => setCase(id)} />;
}
