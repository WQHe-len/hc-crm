/**
 * 新建报备（规则文档 4.2、6.2 的“新建报备”抽屉）：
 * 填客户名称时实时查重，销售只看到三种结果，管理层和主管理员看到候选客户和归属人；
 * 名字和自己已有的客户相近时，提交后让报备人二选一。
 */
import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import {
  beijingDate,
  createClaimSchema,
  formatBudgetFull,
  parseBudget,
  type ClaimResult,
  type NameCheckResult,
} from '@hc/shared';
import { api, fieldErrorsOf, messageOf } from '../api/client';
import { useSalespersons } from '../api/hooks';
import { refreshCustomerData, refreshNotifications } from '../lib/customerData';
import { useDebounced } from '../lib/useDebounced';
import { Icon } from '../shell/Icon';
import { useCurrentUser } from '../shell/currentUser';
import { Drawer } from '../ui/Drawer';
import { SelectField, TextField, zodFieldErrors } from '../ui/Field';
import { useToast } from '../ui/Toast';

function CheckHint({ result, whose }: { result: NameCheckResult | undefined; whose: string }) {
  if (!result) return null;
  const candidates = result.candidates ?? [];
  const list =
    candidates.length > 0 ? (
      <ul className="app-candidates">
        {candidates.map((c) => (
          <li key={c.customerId}>
            {c.name}
            {c.matchedName !== c.name && <span className="hc-cap">（曾用名：{c.matchedName}）</span>}
            <span className="hc-cap"> · {c.ownerName} · {c.kind === 'exact' ? '同名' : '名称相近'}</span>
          </li>
        ))}
      </ul>
    ) : null;
  if (result.own?.kind === 'exact') {
    return (
      <div className="hc-alert hc-alert--info">
        <Icon name="check" small />
        <span>
          这是{whose}已有的客户「{result.own.name}」，提交会记一次续报。
        </span>
      </div>
    );
  }
  if (result.level === 'conflict') {
    return (
      <div className="hc-alert hc-alert--danger">
        <Icon name="alert" small />
        <div>
          <b>存在冲突</b>　已有人报备这个客户，提交后由主管理员裁定。
          {list}
        </div>
      </div>
    );
  }
  if (result.level === 'similar') {
    return (
      <div className="hc-alert hc-alert--warning">
        <Icon name="alert" small />
        <div>
          <b>疑似冲突</b>　有名称相近的客户，提交后主管理员会确认是不是同一家。
          {list}
        </div>
      </div>
    );
  }
  if (result.own?.kind === 'similar') {
    return (
      <div className="hc-alert hc-alert--info">
        <Icon name="alert" small />
        <span>
          可能是{whose}已有的「{result.own.name}」，提交时会让你确认是不是同一家。
        </span>
      </div>
    );
  }
  return (
    <div className="hc-alert hc-alert--success">
      <Icon name="check" small />
      <span>
        <b>无冲突</b>　可以提交。
      </span>
    </div>
  );
}

function budgetHint(text: string): string {
  if (!text.trim()) return '比如“30万”“30-50万”“2.4万/周”“待定”';
  const parsed = parseBudget(text);
  if (parsed.amount !== null && !parsed.note) return `记为 ${formatBudgetFull(parsed.amount)}`;
  if (parsed.amount !== null) return `记为 ${formatBudgetFull(parsed.amount)}，原文保存在预算备注里`;
  if (parsed.note) return '不是金额，只记在预算备注里';
  return '';
}

export function NewClaimDrawer({ onClose }: { onClose: () => void }) {
  const user = useCurrentUser();
  const isSales = user.role === 'sales';
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const people = useSalespersons(!isSales);

  const today = beijingDate(new Date());
  const [customerName, setCustomerName] = useState('');
  const [salespersonId, setSalespersonId] = useState<number | null>(null);
  const [reportedOn, setReportedOn] = useState(today);
  const [budget, setBudget] = useState('');
  const [notes, setNotes] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<{ id: number; name: string; message: string } | null>(null);

  const debouncedName = useDebounced(customerName.trim(), 400);
  const check = useQuery({
    queryKey: ['claim-check', debouncedName, isSales ? null : salespersonId],
    queryFn: () =>
      api<NameCheckResult>(
        `/api/customers/check?name=${encodeURIComponent(debouncedName)}${!isSales && salespersonId ? `&salespersonId=${salespersonId}` : ''}`,
      ),
    enabled: debouncedName.length >= 2,
    staleTime: 10_000,
  });
  const spName = isSales ? '你' : (people.data?.find((p) => p.id === salespersonId)?.name ?? '这位销售');

  async function submit(sameAsCustomerId?: number | null) {
    setFormError('');
    const input = {
      customerName,
      ...(isSales ? {} : salespersonId ? { salespersonId } : {}),
      reportedOn,
      budget,
      notes,
      ...(sameAsCustomerId !== undefined ? { sameAsCustomerId } : {}),
    };
    const parsed = createClaimSchema.safeParse(input);
    const fieldErrors = parsed.success ? {} : zodFieldErrors(parsed.error.issues);
    if (!isSales && !salespersonId) fieldErrors.salespersonId = '请选择销售';
    setErrors(fieldErrors);
    if (!parsed.success || Object.keys(fieldErrors).length > 0) return;

    setBusy(true);
    try {
      const result = await api<ClaimResult>('/api/claims', { method: 'POST', body: parsed.data });
      if (result.outcome === 'confirm_same' && result.candidate) {
        setConfirm({ ...result.candidate, message: result.message });
        setBusy(false);
        return;
      }
      await Promise.all([refreshCustomerData(qc), refreshNotifications(qc), qc.invalidateQueries({ queryKey: ['claims'] })]);
      toast(result.message);
      onClose();
      if (result.customerId && result.outcome !== 'pending' && result.outcome !== 'already_pending') {
        navigate(`/customers/list?c=${result.customerId}`);
      }
    } catch (err) {
      const fields = fieldErrorsOf(err);
      if (Object.keys(fields).length > 0) setErrors(fields);
      else setFormError(messageOf(err));
      setBusy(false);
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    void submit();
  }

  return (
    <Drawer
      title={<h3 className="hc-title-section">新建报备</h3>}
      label="新建报备"
      busy={busy}
      onClose={onClose}
      footer={
        confirm ? undefined : (
          <>
            <button type="button" className="hc-btn hc-btn--text" onClick={onClose} disabled={busy}>
              取消
            </button>
            <button type="submit" form="new-claim-form" className="hc-btn hc-btn--primary" disabled={busy}>
              {busy && <span className="hc-spinner" />}
              提交报备
            </button>
          </>
        )
      }
    >
      {confirm ? (
        <div className="app-form">
          <div className="hc-alert hc-alert--warning">
            <Icon name="alert" small />
            <span>{confirm.message}</span>
          </div>
          <p className="hc-cap">
            选“是同一家”会记为「{confirm.name}」的一次续报，并把“{customerName.trim()}”存为曾用名；选“不是”会新建一个客户，以后不再提示这两个名字相近。
          </p>
          <div className="app-form-actions">
            <button type="button" className="hc-btn hc-btn--secondary" disabled={busy} onClick={() => void submit(null)}>
              不是，新建客户
            </button>
            <button type="button" className="hc-btn hc-btn--primary" disabled={busy} onClick={() => void submit(confirm.id)}>
              {busy && <span className="hc-spinner" />}
              是同一家，记续报
            </button>
          </div>
          {formError && <div className="hc-alert hc-alert--danger">{formError}</div>}
        </div>
      ) : (
        <form id="new-claim-form" className="app-form" onSubmit={onSubmit} noValidate>
          <TextField
            label="客户名称"
            required
            autoComplete="off"
            value={customerName}
            onChange={(e) => setCustomerName(e.target.value)}
            error={errors.customerName}
            help="支持全角半角、空格、括号的差异，系统会统一比对"
          />
          {debouncedName.length >= 2 && debouncedName === customerName.trim() && <CheckHint result={check.data} whose={spName} />}
          {isSales ? (
            <TextField label="销售" value={user.salesperson ?? ''} readOnly help="销售账号只能报到本人名下" />
          ) : (
            <SelectField
              label="销售"
              required
              value={salespersonId ?? ''}
              onChange={(e) => setSalespersonId(e.target.value ? Number(e.target.value) : null)}
              error={errors.salespersonId}
              help="名单里没有的人，要先由主管理员在“系统管理 → 销售身份与简称”里添加"
            >
              <option value="">选择销售</option>
              {(people.data ?? [])
                .filter((p) => p.active)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </SelectField>
          )}
          <TextField
            label="报备日期"
            type="date"
            required
            max={today}
            value={reportedOn}
            onChange={(e) => setReportedOn(e.target.value)}
            error={errors.reportedOn}
            help="谁先报看系统录入时间，报备日期只用于统计"
          />
          <TextField label="预算" autoComplete="off" value={budget} onChange={(e) => setBudget(e.target.value)} error={errors.budget} help={budgetHint(budget)} />
          <div className="hc-field">
            <label className="hc-field__label" htmlFor="new-claim-notes">
              备注
            </label>
            <textarea id="new-claim-notes" className="hc-textarea" value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
          {formError && (
            <div className="hc-alert hc-alert--danger" role="alert">
              <Icon name="alert" small />
              <span>{formError}</span>
            </div>
          )}
        </form>
      )}
    </Drawer>
  );
}
