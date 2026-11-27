/**
 * 导入框（规则文档第 5 节）：一个入口，两种表格（简单表、周报），系统自动判断。
 * 上传 → 预览（逐行显示将要做什么，以及哪些行要你决定）→ 确认 → 结果（跳过的行都写明原因）。
 * “客户”模块和首页“本周跟进”上的导入按钮，打开的都是这一个；把表格拖进清宝的对话框，打开的也是它。
 * 主管理员在预览里可以点“让清宝看看”：清宝对识别不了的地方（未知销售、推进情况、预算写法）给建议，
 * 标“清宝建议”，逐条采纳才算数（16.2）。
 */
import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ImportDecision, ImportOutcome, ImportPreview, ImportResult, ImportRowView, ImportSuggestion, ImportSuggestResponse } from '@hc/shared';
import { IMPORT_OUTCOME_LABEL as OUTCOME_LABEL, IMPORT_OUTCOME_ORDER as SUMMARY_ORDER, formatBudgetShort } from '@hc/shared';
import { api, apiUpload, downloadFile, messageOf } from '../api/client';
import { useAssistantStatus } from '../assistant/api';
import { useSalespersons } from '../api/hooks';
import { refreshCustomerData, refreshNotifications } from '../lib/customerData';
import { Icon } from '../shell/Icon';
import { useCurrentUser } from '../shell/currentUser';
import { Modal } from '../ui/Modal';
import { useToast } from '../ui/Toast';

const OUTCOME_BADGE: Record<ImportOutcome, string> = {
  new: 'hc-badge hc-badge--success',
  existing: 'hc-badge hc-badge--neutral',
  renew: 'hc-badge hc-badge--neutral',
  conflict: 'hc-badge hc-badge--arbitration',
  already_pending: 'hc-badge hc-badge--arbitration',
  similar: 'hc-badge hc-badge--warning',
  confirm_same: 'hc-badge hc-badge--warning',
  not_own: 'hc-badge hc-badge--outline',
  needs_salesperson: 'hc-badge hc-badge--danger',
  skip: 'hc-badge hc-badge--outline',
};


function budgetText(b: { amount: number | null; note: string }): string {
  if (b.amount === null) return b.note || '空';
  return b.note ? `${formatBudgetShort(b.amount)}（${b.note}）` : formatBudgetShort(b.amount);
}

function Steps({ step }: { step: 1 | 2 | 3 }) {
  const items = ['上传', '预览', '结果'];
  return (
    <div className="hc-steps" aria-label="导入步骤">
      {items.map((label, i) => (
        <span key={label} className="app-row-actions">
          {i > 0 && <span className="hc-steps__line" />}
          <span className={`hc-step${i + 1 < step ? ' is-done' : ''}`} aria-current={i + 1 === step ? 'step' : undefined}>
            <span className="hc-step__n">{i + 1 < step ? '✓' : i + 1}</span>
            {label}
          </span>
        </span>
      ))}
    </div>
  );
}

function Summary({ summary, ignored }: { summary: Partial<Record<ImportOutcome, number>>; ignored: number }) {
  return (
    <div className="app-chips">
      {SUMMARY_ORDER.filter((o) => (summary[o] ?? 0) > 0).map((o) => (
        <span key={o} className={OUTCOME_BADGE[o]}>
          {OUTCOME_LABEL[o]} {summary[o]}
        </span>
      ))}
      {ignored > 0 && <span className="hc-badge hc-badge--outline">按规则忽略 {ignored} 行（讨论、应援）</span>}
    </div>
  );
}

function RowDecision({
  row,
  decision,
  onChange,
}: {
  row: ImportRowView;
  decision: ImportDecision;
  onChange: (d: ImportDecision | null) => void;
}) {
  const people = useSalespersons(true);
  const active = (people.data ?? []).filter((p) => p.active);
  if (row.outcome === 'needs_salesperson' || (decision.salespersonId && row.salespersonMatch === 'chosen')) {
    return (
      <div className="app-import-decide">
        {row.suggestion && !decision.salespersonId && (
          <button type="button" className="hc-btn hc-btn--secondary hc-btn--sm" onClick={() => onChange({ salespersonId: row.suggestion?.id })}>
            就是 {row.suggestion.name}
          </button>
        )}
        <div className="hc-input hc-input--sm app-filter-select">
          <select aria-label={`第 ${row.rowNos[0]} 行的销售`} value={decision.salespersonId ?? ''} onChange={(e) => onChange(e.target.value ? { salespersonId: Number(e.target.value) } : null)}>
            <option value="">选择销售</option>
            {active.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <Icon name="chevronDown" small />
        </div>
        <button type="button" className="hc-btn hc-btn--text hc-btn--sm" onClick={() => onChange({ skip: true })}>
          跳过这一行
        </button>
      </div>
    );
  }
  if (row.outcome === 'confirm_same' && row.candidate) {
    return (
      <div className="app-import-decide">
        <button type="button" className="hc-btn hc-btn--secondary hc-btn--sm" onClick={() => onChange({ sameAs: row.candidate?.id ?? null })}>
          是同一家，并入「{row.candidate.name}」
        </button>
        <button type="button" className="hc-btn hc-btn--secondary hc-btn--sm" onClick={() => onChange({ sameAs: null })}>
          不是，新建客户
        </button>
      </div>
    );
  }
  return null;
}

/** 预览里交给清宝看的地方：未知销售、对不上状态的推进情况、看不懂的预算写法 */
function lookItemsOf(preview: ImportPreview, decisions: Record<string, ImportDecision>) {
  return preview.rows.flatMap((r) => {
    const d = decisions[r.key] ?? {};
    const part = {
      ...(r.outcome === 'needs_salesperson' && !d.salespersonId && !d.skip ? { salespersonText: r.salespersonText } : {}),
      ...(r.status && !r.status.key && !d.statusKey ? { statusRaw: r.status.raw } : {}),
      ...(r.budget && r.budget.amount === null && r.budget.note && !d.budgetText ? { budgetRaw: r.budget.note } : {}),
    };
    return Object.keys(part).length > 0 ? [{ key: r.key, customerName: r.customerName, ...part }] : [];
  });
}

/** 清宝的建议：写成一句话 */
function suggestionText(s: ImportSuggestion): string {
  return [
    s.salesperson ? `销售：${s.salesperson.name}` : '',
    s.status ? `状态：${s.status.label}` : '',
    s.budgetText ? `预算写成“${s.budgetText}”${s.budgetPreview ? (s.budgetPreview.amount !== null ? `（按 ${formatBudgetShort(s.budgetPreview.amount)}记）` : '（只记备注）') : ''}` : '',
  ]
    .filter(Boolean)
    .join('；');
}

export function ImportDialog({ onClose, initialFile }: { onClose: () => void; initialFile?: File }) {
  const user = useCurrentUser();
  const qc = useQueryClient();
  const toast = useToast();
  const isSales = user.role === 'sales';
  const people = useSalespersons(!isSales);
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [decisions, setDecisions] = useState<Record<string, ImportDecision>>({});
  const [year, setYear] = useState<number | undefined>();
  const [defaultSp, setDefaultSp] = useState<number | undefined>();
  const [saveAliases, setSaveAliases] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // 清宝的建议（只有主管理员、清宝开通了才有）
  const assistant = useAssistantStatus(user.role === 'super_admin');
  const [suggestions, setSuggestions] = useState<Record<string, ImportSuggestion>>({});
  const [suggesting, setSuggesting] = useState(false);

  const options = { decisions, ...(year ? { year } : {}), ...(defaultSp ? { defaultSalespersonId: defaultSp } : {}), saveAliases };

  async function runPreview(target: File, opts = options) {
    setBusy(true);
    setError('');
    try {
      setPreview(await apiUpload<ImportPreview>('/api/import/preview', target, opts));
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  // 从清宝的对话框拖进来的表格：打开就预览（只做一次）
  const startedWith = useRef<File | null>(null);
  useEffect(() => {
    if (!initialFile || startedWith.current === initialFile) return;
    startedWith.current = initialFile;
    setFile(initialFile);
    void runPreview(initialFile, { decisions: {}, saveAliases });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialFile]);

  async function askQingbao(items: ReturnType<typeof lookItemsOf>) {
    setSuggesting(true);
    setError('');
    try {
      const res = await api<ImportSuggestResponse>('/api/assistant/import-suggest', { method: 'POST', body: { items } });
      setSuggestions(Object.fromEntries(res.suggestions.map((s) => [s.key, s])));
      if (res.suggestions.length === 0) toast('清宝也拿不准，这几处还是要你自己定');
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setSuggesting(false);
    }
  }

  /** 采纳清宝的建议：变成这一行的决定，预览跟着重算 */
  function adopt(s: ImportSuggestion) {
    setDecisions((prev) => ({
      ...prev,
      [s.key]: {
        ...prev[s.key],
        ...(s.salesperson ? { salespersonId: s.salesperson.id } : {}),
        ...(s.status ? { statusKey: s.status.key } : {}),
        ...(s.budgetText ? { budgetText: s.budgetText } : {}),
        viaAssistant: true,
      },
    }));
    dropSuggestion(s.key);
  }

  function dropSuggestion(key: string) {
    setSuggestions((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }

  // 改了决定、年份、默认销售：重新预览（结果会跟着变，比如选了销售以后才知道是新客户还是撞单）
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (file) void runPreview(file);
    // 只在这些选择变化时重新预览
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [decisions, year, defaultSp]);

  function pick(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    // 清空选择框，再选同一份文件也能重新预览（比如刚在系统管理里加了销售身份）
    e.target.value = '';
    if (!f) return;
    void qc.invalidateQueries({ queryKey: ['salespersons'] });
    setFile(f);
    setDecisions({});
    setYear(undefined);
    setDefaultSp(undefined);
    void runPreview(f, { decisions: {}, saveAliases });
  }

  function decide(key: string, d: ImportDecision | null) {
    setDecisions((prev) => {
      const next = { ...prev };
      if (d === null) delete next[key];
      else {
        // 改选销售、跳过、认同一家时，预算的选择和采纳过的状态、预算写法都留着
        const { budget, statusKey, budgetText, viaAssistant } = prev[key] ?? {};
        next[key] = { ...(budget ? { budget } : {}), ...(statusKey ? { statusKey } : {}), ...(budgetText ? { budgetText } : {}), ...(viaAssistant ? { viaAssistant } : {}), ...d };
      }
      return next;
    });
  }

  function setBudget(key: string, choice: 'keep' | 'replace') {
    // 预算的选择不影响预览结果，只在确认导入时带上
    setDecisions((prev) => ({ ...prev, [key]: { ...prev[key], budget: choice } }));
  }

  async function confirm() {
    if (!file) return;
    setBusy(true);
    setError('');
    try {
      const res = await apiUpload<ImportResult>('/api/import/commit', file, options);
      setResult(res);
      await Promise.all([refreshCustomerData(qc), refreshNotifications(qc), qc.invalidateQueries({ queryKey: ['claims'] })]);
      toast('导入完成');
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  const step: 1 | 2 | 3 = result ? 3 : preview ? 2 : 1;
  const decideRows = preview?.rows.filter((r) => r.needsDecision || decisions[r.key]?.salespersonId || decisions[r.key]?.skip !== undefined || decisions[r.key]?.sameAs !== undefined) ?? [];
  const pendingCount = preview?.rows.filter((r) => r.needsDecision).length ?? 0;
  const importable = preview ? preview.rows.filter((r) => ['new', 'existing', 'renew', 'conflict', 'similar'].includes(r.outcome)).length : 0;
  const thisYear = new Date().getFullYear();

  return (
    <Modal
      title="导入"
      wide
      busy={busy}
      onClose={onClose}
      footer={
        result ? (
          <button type="button" className="hc-btn hc-btn--primary" onClick={onClose}>
            完成
          </button>
        ) : (
          <>
            {preview?.canSaveAliases && decideRows.some((r) => decisions[r.key]?.salespersonId) && (
              <label className="hc-checkbox app-push-right-auto">
                <input type="checkbox" checked={saveAliases} onChange={(e) => setSaveAliases(e.target.checked)} />
                把确认过的销售写法存进简称表
              </label>
            )}
            <button type="button" className="hc-btn hc-btn--text" onClick={onClose} disabled={busy}>
              取消
            </button>
            {preview && (
              <button type="button" className="hc-btn hc-btn--primary" disabled={busy || !preview.ready || importable === 0} onClick={() => void confirm()}>
                {busy && <span className="hc-spinner" />}
                {pendingCount > 0 ? `还有 ${pendingCount} 行要决定` : `确认导入 ${importable} 行`}
              </button>
            )}
          </>
        )
      }
    >
      <Steps step={step} />

      {step === 1 && (
        <div className="app-import-upload">
          <p>
            支持两种表格，系统自动判断：<b>周报</b>（销售、客户、推进情况、预算，后面每周一列）和<b>简单表</b>（客户名称、销售、报备日期、预算、预算备注、备注）。
          </p>
          <p className="hc-cap">只收 .xlsx 和 .csv，单个文件不超过 10MB、5000 行。{isSales ? '销售只导入本人的行。' : ''}</p>
          <div className="app-row-actions">
            <input ref={inputRef} type="file" accept=".xlsx,.csv" hidden onChange={pick} aria-label="选择要导入的文件" />
            <button type="button" className="hc-btn hc-btn--primary" onClick={() => inputRef.current?.click()} disabled={busy}>
              {busy ? <span className="hc-spinner" /> : <Icon name="file" small />}
              选择文件
            </button>
            <button type="button" className="hc-btn hc-btn--text" onClick={() => void downloadFile('/api/import/template').catch((err) => setError(messageOf(err)))}>
              下载简单表模板
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="hc-alert hc-alert--danger" role="alert">
          <Icon name="alert" small />
          <span>{error}</span>
        </div>
      )}

      {step === 2 && preview && (
        <div className="app-import-preview">
          <div className="app-import-meta">
            <span>
              <b>{preview.fileName}</b> · {preview.kind === 'weekly' ? `周报，${preview.weeks.length} 个周列` : '简单表'} · 表头在第 {preview.headerRow} 行
            </span>
            {preview.kind === 'weekly' && preview.year && (
              <label className="app-row-actions">
                <span className="hc-cap">周列年份</span>
                <div className="hc-input hc-input--sm app-filter-select">
                  <select value={year ?? preview.year} onChange={(e) => setYear(Number(e.target.value))} aria-label="周列年份">
                    {[thisYear, thisYear - 1, thisYear - 2].map((y) => (
                      <option key={y} value={y}>
                        {y} 年
                      </option>
                    ))}
                  </select>
                  <Icon name="chevronDown" small />
                </div>
              </label>
            )}
            <button type="button" className="hc-btn hc-btn--text hc-btn--sm" onClick={() => inputRef.current?.click()} disabled={busy}>
              换一个文件
            </button>
            <input ref={inputRef} type="file" accept=".xlsx,.csv" hidden onChange={pick} aria-label="换一个要导入的文件" />
          </div>
          {preview.kind === 'weekly' && preview.weeks.length > 0 && (
            <p className="hc-cap">
              周列：{preview.weeks.map((w) => `${w.label}（${w.periodStart.slice(5)} 那周）`).join('、')}
            </p>
          )}
          {!preview.hasSalespersonColumn && !isSales && (
            <div className="hc-alert hc-alert--warning">
              <Icon name="alert" small />
              <span>表格里没有“销售”列，选一下这批记在谁名下：</span>
              <div className="hc-input hc-input--sm app-filter-select">
                <select aria-label="这批记在哪位销售名下" value={defaultSp ?? ''} onChange={(e) => setDefaultSp(e.target.value ? Number(e.target.value) : undefined)}>
                  <option value="">选择销售</option>
                  {(people.data ?? [])
                    .filter((p) => p.active)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                </select>
                <Icon name="chevronDown" small />
              </div>
            </div>
          )}
          {!isSales && preview.rows.some((r) => r.outcome === 'needs_salesperson') && (
            <div className="hc-alert hc-alert--info">
              <Icon name="alert" small />
              <span>名单里没有的人，要先由主管理员在“系统管理 → 销售身份与简称”里添加；加好后点上面的“换一个文件”，重新选这份表。</span>
            </div>
          )}
          <Summary summary={preview.summary} ignored={preview.ignored} />
          {assistant.data?.enabled && lookItemsOf(preview, decisions).length > 0 && (
            <div className="hc-alert hc-alert--neutral app-import-qingbao">
              <Icon name="qingbao" small />
              <span>有 {lookItemsOf(preview, decisions).length} 行的销售、推进情况或预算写法对不上，可以让清宝先看看，给出建议再由你决定。</span>
              <button type="button" className="hc-btn hc-btn--secondary hc-btn--sm" disabled={suggesting || busy} onClick={() => void askQingbao(lookItemsOf(preview, decisions))}>
                {suggesting ? <span className="hc-spinner" /> : <Icon name="qingbao" small />}
                {suggesting ? '清宝在看……' : '让清宝看看'}
              </button>
            </div>
          )}
          <div className="hc-table-wrap app-import-table">
            <table className="hc-table hc-table--compact app-table--static">
              <thead>
                <tr>
                  <th>行</th>
                  <th>客户</th>
                  <th>销售</th>
                  <th>结果</th>
                  <th>说明</th>
                </tr>
              </thead>
              <tbody>
                {preview.rows.map((r) => (
                  <tr key={r.key} className={r.needsDecision ? 'app-row-attention' : undefined}>
                    <td className="is-muted app-import-short">{r.rowNos.join('、')}</td>
                    <td className="app-import-customer">
                      <b>{r.customerName || '—'}</b>
                    </td>
                    <td className="app-import-short">
                      {r.salesperson?.name ?? (r.salespersonText || '—')}
                      {r.salespersonMatch === 'alias' && <span className="hc-cap">（{r.salespersonText}）</span>}
                    </td>
                    <td className="app-import-short">
                      <span className={OUTCOME_BADGE[r.outcome]}>{OUTCOME_LABEL[r.outcome]}</span>
                    </td>
                    <td className="app-import-note">
                      <div>{r.message}</div>
                      {r.status && !r.status.key && <div className="hc-cap">推进情况“{r.status.raw}”对不上状态，这一行照样导入，只是不写状态</div>}
                      {r.reportedOnFix && <div className="hc-cap">报备日期从 {r.reportedOnFix.from} 往前校正到 {r.reportedOnFix.to}</div>}
                      {r.budgetDiffers && r.budget && (
                        <div className="app-import-decide">
                          <span className="hc-cap">预算不一样：</span>
                          <label className="hc-checkbox">
                            <input type="radio" name={`budget-${r.key}`} checked={decisions[r.key]?.budget !== 'replace'} onChange={() => setBudget(r.key, 'keep')} />
                            保留现有（{budgetText(r.budgetDiffers.existing)}）
                          </label>
                          <label className="hc-checkbox">
                            <input type="radio" name={`budget-${r.key}`} checked={decisions[r.key]?.budget === 'replace'} onChange={() => setBudget(r.key, 'replace')} />
                            改用导入值（{budgetText(r.budget)}）
                          </label>
                        </div>
                      )}
                      {suggestions[r.key] && (
                        <div className="app-qb-suggestion">
                          <span className="app-qb-suggest-tag">
                            <Icon name="qingbao" small />
                            清宝建议
                          </span>
                          <span>{suggestionText(suggestions[r.key] as ImportSuggestion)}</span>
                          {suggestions[r.key]?.reason && <span className="hc-cap">{suggestions[r.key]?.reason}</span>}
                          <span className="app-row-actions">
                            <button type="button" className="hc-btn hc-btn--secondary hc-btn--sm" onClick={() => adopt(suggestions[r.key] as ImportSuggestion)}>
                              采纳
                            </button>
                            <button type="button" className="hc-btn hc-btn--text hc-btn--sm" onClick={() => dropSuggestion(r.key)}>
                              不用
                            </button>
                          </span>
                        </div>
                      )}
                      {(decisions[r.key]?.statusKey || decisions[r.key]?.budgetText) && (
                        <div className="hc-cap">
                          已改用：{[decisions[r.key]?.statusKey && r.status?.label ? `状态“${r.status.label}”` : '', decisions[r.key]?.budgetText ? `预算写法“${decisions[r.key]?.budgetText}”` : ''].filter(Boolean).join('，')}
                        </div>
                      )}
                      <RowDecision row={r} decision={decisions[r.key] ?? {}} onChange={(d) => decide(r.key, d)} />
                      {(decisions[r.key]?.skip || decisions[r.key]?.salespersonId || decisions[r.key]?.sameAs !== undefined || decisions[r.key]?.statusKey || decisions[r.key]?.budgetText) && !r.needsDecision && (
                        <button type="button" className="hc-btn hc-btn--text hc-btn--sm" onClick={() => decide(r.key, null)}>
                          撤销这个决定
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {step === 3 && result && (
        <div className="app-import-preview">
          <div className="hc-alert hc-alert--success">
            <Icon name="check" small />
            <span>
              导入完成。{result.aliasesSaved > 0 ? `存进简称表 ${result.aliasesSaved} 个写法。` : ''}撞单和疑似已提交主管理员，结果会发消息通知。
            </span>
          </div>
          <Summary summary={result.summary} ignored={result.ignored} />
          {result.rows.some((r) => !['new', 'existing', 'renew', 'similar'].includes(r.outcome)) && (
            <>
              <h4 className="hc-label">没有直接写入的行</h4>
              <div className="hc-table-wrap app-import-table">
                <table className="hc-table hc-table--compact app-table--static">
                  <thead>
                    <tr>
                      <th>行</th>
                      <th>客户</th>
                      <th>结果</th>
                      <th>原因</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.rows
                      .filter((r) => !['new', 'existing', 'renew', 'similar'].includes(r.outcome))
                      .map((r) => (
                        <tr key={r.key}>
                          <td className="is-muted">{r.rowNos.join('、')}</td>
                          <td>{r.customerName || '—'}</td>
                          <td>
                            <span className={OUTCOME_BADGE[r.outcome]}>{OUTCOME_LABEL[r.outcome]}</span>
                          </td>
                          <td className="app-import-note">{r.message}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}
    </Modal>
  );
}

/** “导入”按钮：打开导入框 */
export function ImportButton({ label = '导入' }: { label?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="hc-btn hc-btn--secondary hc-btn--sm" onClick={() => setOpen(true)}>
        <Icon name="file" small />
        {label}
      </button>
      {open && <ImportDialog onClose={() => setOpen(false)} />}
    </>
  );
}
