/**
 * 系统管理 · 跟进状态与提醒（规则文档 6.6、6.7、第 7 节）：一张表列出全部状态。
 * 改默认提醒周期要点“保存”，保存前提示会影响多少个没有单独设置周期的客户；可以调整顺序、新增自定义状态、
 * 删除没用过的自定义状态。内置状态不能删、不能改名。
 */
import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CUSTOM_TONES, createStatusSchema, type AdminStatusRow, type CustomTone, type MutationResult } from '@hc/shared';
import { api, fieldErrorsOf, messageOf } from '../../api/client';
import { refreshCustomerData } from '../../lib/customerData';
import { Icon } from '../../shell/Icon';
import { ConfirmDialog } from '../../ui/ConfirmDialog';
import { TextField, zodFieldErrors } from '../../ui/Field';
import { Modal } from '../../ui/Modal';
import { useToast } from '../../ui/Toast';
import { StatusTag } from '../../ui/tags';
import { ADMIN_KEY } from './useAdminAction';

const STATUSES_KEY = [...ADMIN_KEY, 'statuses'] as const;

function useRefreshStatuses() {
  const qc = useQueryClient();
  return async () => {
    await Promise.all([qc.invalidateQueries({ queryKey: STATUSES_KEY }), qc.invalidateQueries({ queryKey: ['statuses'] }), refreshCustomerData(qc)]);
  };
}

/** 色块里直接显示正在填的状态名，看得出放到看板上的样子 */
function ToneSwatches({ value, sample, onChange }: { value: CustomTone; sample: string; onChange: (t: CustomTone) => void }) {
  return (
    <div className="app-tones" role="radiogroup" aria-label="颜色">
      {CUSTOM_TONES.map((t, i) => (
        <label key={t} className="app-tone">
          <input type="radio" name="tone" aria-label={`颜色 ${i + 1}`} checked={value === t} onChange={() => onChange(t)} />
          <span className={`hc-status hc-status--${t}`}>{sample.trim() || '示例'}</span>
        </label>
      ))}
    </div>
  );
}

/** 新增时默认选一个其他自定义状态还没用的颜色，免得看板上两列一个颜色 */
function unusedTone(rows: readonly AdminStatusRow[]): CustomTone {
  const used = new Set(rows.map((s) => s.tone));
  return CUSTOM_TONES.find((t) => !used.has(t)) ?? CUSTOM_TONES[0];
}

function StatusFormModal({ status, defaultTone, onClose }: { status?: AdminStatusRow; defaultTone?: CustomTone; onClose: () => void }) {
  const toast = useToast();
  const refresh = useRefreshStatuses();
  const editing = status !== undefined;
  const [label, setLabel] = useState(status?.label ?? '');
  const [terminal, setTerminal] = useState(status?.terminal ?? false);
  const [weeks, setWeeks] = useState(String(status?.defaultThresholdWeeks ?? 2));
  const [tone, setTone] = useState<CustomTone>((status?.tone as CustomTone | undefined) ?? defaultTone ?? CUSTOM_TONES[0]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setFormError('');
    const body = editing
      ? { label, tone }
      : { label, terminal, tone, ...(terminal ? {} : { defaultThresholdWeeks: Number(weeks) }) };
    if (!editing) {
      const parsed = createStatusSchema.safeParse(body);
      if (!parsed.success) {
        setErrors(zodFieldErrors(parsed.error.issues));
        return;
      }
    } else if (!label.trim()) {
      setErrors({ label: '请输入状态名' });
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      if (editing) await api<MutationResult>(`/api/admin/statuses/${status.key}`, { method: 'PATCH', body });
      else await api<MutationResult>('/api/admin/statuses', { method: 'POST', body });
      await refresh();
      toast(editing ? '状态已修改' : `已新增状态「${label.trim()}」`);
      onClose();
    } catch (err) {
      const fields = fieldErrorsOf(err);
      if (Object.keys(fields).length > 0) setErrors(fields);
      else setFormError(messageOf(err));
      setBusy(false);
    }
  }

  return (
    <Modal
      title={editing ? `修改「${status.label}」` : '新增自定义状态'}
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="hc-btn hc-btn--text" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button type="submit" form="status-form" className="hc-btn hc-btn--primary" disabled={busy}>
            {busy && <span className="hc-spinner" />}
            {editing ? '保存' : '新增'}
          </button>
        </>
      }
    >
      <form id="status-form" className="app-form" onSubmit={(e) => void submit(e)} noValidate>
        <TextField label="状态名" required value={label} maxLength={12} onChange={(e) => setLabel(e.target.value)} error={errors.label} help="比如“待签约”，最多 12 个字" />
        {!editing && (
          <>
            <label className="hc-checkbox">
              <input type="checkbox" checked={terminal} onChange={(e) => setTerminal(e.target.checked)} />
              终止状态（像“已成交”“已流失”一样，不再提醒）
            </label>
            {!terminal && (
              <TextField
                label="默认提醒周期（周）"
                type="number"
                min={0}
                max={52}
                value={weeks}
                onChange={(e) => setWeeks(e.target.value)}
                error={errors.defaultThresholdWeeks}
                help="多少周没有动向就提醒，0 表示不提醒"
              />
            )}
          </>
        )}
        <div className="hc-field">
          <span className="hc-field__label">颜色</span>
          <ToneSwatches value={tone} sample={label} onChange={setTone} />
        </div>
        {formError && (
          <div className="hc-alert hc-alert--danger" role="alert">
            <Icon name="alert" small />
            <span>{formError}</span>
          </div>
        )}
      </form>
    </Modal>
  );
}

function WeeksCell({ status }: { status: AdminStatusRow }) {
  const toast = useToast();
  const refresh = useRefreshStatuses();
  const [value, setValue] = useState(String(status.defaultThresholdWeeks ?? ''));
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState('');
  if (status.terminal) return <span className="hc-cap">不提醒</span>;
  const n = Number(value);
  const changed = value !== String(status.defaultThresholdWeeks ?? '');
  return (
    <div className="app-inline-form">
      <div className="hc-input hc-input--sm app-input-narrow">
        <input
          type="number"
          min={0}
          max={52}
          value={value}
          aria-label={`${status.label}的默认提醒周期（周）`}
          onChange={(e) => {
            setValue(e.target.value);
            setError('');
          }}
        />
      </div>
      <span className="hc-cap">周{n === 0 && value !== '' ? '（不提醒）' : ''}</span>
      {changed && (
        <>
          <button
            type="button"
            className="hc-btn hc-btn--primary hc-btn--sm"
            onClick={() => {
              if (!Number.isInteger(n) || n < 0 || n > 52 || value === '') {
                setError('填 0 到 52 之间的整数');
                return;
              }
              setConfirming(true);
            }}
          >
            保存
          </button>
          <button type="button" className="hc-btn hc-btn--text hc-btn--sm" onClick={() => setValue(String(status.defaultThresholdWeeks ?? ''))}>
            取消
          </button>
        </>
      )}
      {error && <span className="hc-field__error">{error}</span>}
      {confirming && (
        <ConfirmDialog
          title={`把「${status.label}」的默认提醒周期改成 ${n === 0 ? '不提醒' : `${n} 周`}？`}
          message={
            status.followingCount > 0
              ? `会影响 ${status.followingCount} 个没有单独设置周期的客户，他们的超期提醒马上按新周期计算。单独设置过周期的客户不受影响。`
              : '现在没有客户跟随这个状态的默认周期，改了以后对新进入这个状态的客户生效。'
          }
          confirmText="保存"
          onConfirm={async () => {
            await api<MutationResult>(`/api/admin/statuses/${status.key}`, { method: 'PATCH', body: { defaultThresholdWeeks: n } });
            await refresh();
            toast(`「${status.label}」的默认提醒周期已改为 ${n === 0 ? '不提醒' : `${n} 周`}`);
          }}
          onClose={() => setConfirming(false)}
        />
      )}
    </div>
  );
}

export function StatusesPage() {
  const toast = useToast();
  const refresh = useRefreshStatuses();
  const list = useQuery({ queryKey: STATUSES_KEY, queryFn: () => api<AdminStatusRow[]>('/api/admin/statuses') });
  const [dialog, setDialog] = useState<{ kind: 'create' } | { kind: 'edit' | 'delete'; status: AdminStatusRow } | null>(null);
  const [moving, setMoving] = useState(false);
  const rows = list.data ?? [];

  async function move(index: number, delta: -1 | 1) {
    const keys = rows.map((s) => s.key);
    const target = index + delta;
    if (target < 0 || target >= keys.length) return;
    [keys[index], keys[target]] = [keys[target] as string, keys[index] as string];
    setMoving(true);
    try {
      await api<MutationResult>('/api/admin/statuses/order', { method: 'PUT', body: { keys } });
      await refresh();
    } catch (err) {
      toast(messageOf(err), { error: true });
    } finally {
      setMoving(false);
    }
  }

  return (
    <div className="app-page">
      <div className="app-page__head">
        <div>
          <h1 className="hc-title-page">跟进状态与提醒</h1>
          <p className="hc-cap">这里改的是全公司的规则：各状态多少周没有动向就提醒、看板上的顺序。单个客户的提醒周期在客户详情里改。</p>
        </div>
        <div className="app-page__actions">
          <button type="button" className="hc-btn hc-btn--primary" onClick={() => setDialog({ kind: 'create' })}>
            <Icon name="plus" small />
            新增自定义状态
          </button>
        </div>
      </div>
      {list.isPending ? (
        <div className="hc-empty">
          <span className="hc-spinner" />
        </div>
      ) : list.isError ? (
        <div className="hc-empty hc-empty--error">
          <span className="hc-empty__icon">!</span>
          <span className="hc-empty__title">{list.error.message}</span>
        </div>
      ) : (
        <div className="hc-table-wrap">
          <table className="hc-table app-table--static">
            <thead>
              <tr>
                <th>顺序</th>
                <th>状态</th>
                <th>类型</th>
                <th>默认提醒周期</th>
                <th>客户数</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((s, i) => (
                <tr key={s.key}>
                  <td>
                    <div className="app-row-actions">
                      <button type="button" className="hc-btn hc-btn--text hc-btn--icon hc-btn--sm" aria-label={`把「${s.label}」往前移`} disabled={i === 0 || moving} onClick={() => void move(i, -1)}>
                        ↑
                      </button>
                      <button
                        type="button"
                        className="hc-btn hc-btn--text hc-btn--icon hc-btn--sm"
                        aria-label={`把「${s.label}」往后移`}
                        disabled={i === rows.length - 1 || moving}
                        onClick={() => void move(i, 1)}
                      >
                        ↓
                      </button>
                    </div>
                  </td>
                  <td>
                    <StatusTag status={s} />
                  </td>
                  <td className="is-muted">
                    {s.builtin ? '内置' : '自定义'}
                    {s.terminal ? ' · 终止' : ''}
                  </td>
                  <td>
                    <WeeksCell key={`${s.key}-${s.defaultThresholdWeeks ?? 'x'}`} status={s} />
                  </td>
                  <td>
                    {s.customerCount}
                    {s.customerCount > 0 && !s.terminal && <span className="hc-cap">（{s.followingCount} 个跟随默认周期）</span>}
                  </td>
                  <td>
                    {s.builtin ? (
                      <span className="hc-cap">—</span>
                    ) : (
                      <div className="app-row-actions">
                        <button type="button" className="hc-btn hc-btn--text hc-btn--sm" onClick={() => setDialog({ kind: 'edit', status: s })}>
                          <Icon name="edit" small />
                          改名 / 颜色
                        </button>
                        <button
                          type="button"
                          className="hc-btn hc-btn--text hc-btn--sm hc-btn--danger-text"
                          disabled={s.used}
                          title={s.used ? '已经有客户或跟进记录用过，不能删除' : undefined}
                          onClick={() => setDialog({ kind: 'delete', status: s })}
                        >
                          删除
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="hc-cap">内置状态不能删、不能改名；自定义状态被客户或跟进记录用过以后也不能删。</p>

      {dialog?.kind === 'create' && <StatusFormModal defaultTone={unusedTone(rows)} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'edit' && <StatusFormModal status={dialog.status} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'delete' && (
        <ConfirmDialog
          danger
          title={`删除状态「${dialog.status.label}」？`}
          message="这个状态还没有被用过，删除后看板上就没有这一列了。"
          confirmText="删除"
          onConfirm={async () => {
            await api<MutationResult>(`/api/admin/statuses/${dialog.status.key}`, { method: 'DELETE' });
            await refresh();
            toast(`状态「${dialog.status.label}」已删除`);
          }}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}
