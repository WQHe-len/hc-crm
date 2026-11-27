/**
 * 业务状态的样式（设计规范 README 的“状态 → 类名”）：
 * 跟进状态是胶囊加圆点，超期是方角实色，报备和冲突单是浅底徽标加图标。状态永远带文字。
 */
import { CLAIM_STATUS_LABEL, type ClaimStatus, type ReminderState, type StatusTone } from '@hc/shared';
import { Icon, type IconName } from '../shell/Icon';

export function StatusTag({ status }: { status: { label: string; tone: StatusTone } | null }) {
  if (!status) return <span className="hc-cap">—</span>;
  return <span className={status.tone === 'new' ? 'hc-status' : `hc-status hc-status--${status.tone}`}>{status.label}</span>;
}

export function OverdueTag({ reminder, quietWhenOff = false }: { reminder: ReminderState; quietWhenOff?: boolean }) {
  if (reminder.kind === 'over') {
    return (
      <span className="hc-overdue hc-overdue--over">
        <Icon name="clock" small />超 {reminder.weeks} 周
      </span>
    );
  }
  if (reminder.kind === 'due') {
    return (
      <span className="hc-overdue hc-overdue--due">
        <Icon name="clock" small />本周到期
      </span>
    );
  }
  if ((reminder.kind === 'off' || reminder.kind === 'none') && !quietWhenOff) {
    return (
      <span className="hc-overdue hc-overdue--off">
        <Icon name="bellOff" small />不提醒
      </span>
    );
  }
  return null;
}

export function ConflictMark() {
  return (
    <span className="hc-conflict-mark">
      <Icon name="scale" small />冲突待裁定
    </span>
  );
}

const CLAIM_BADGE: Record<ClaimStatus, { cls: string; icon: IconName }> = {
  valid: { cls: 'hc-badge--success', icon: 'check' },
  pending: { cls: 'hc-badge--arbitration', icon: 'hourglass' },
  rejected: { cls: 'hc-badge--danger', icon: 'x' },
  withdrawn: { cls: 'hc-badge--neutral', icon: 'undo' },
  transferred: { cls: 'hc-badge--neutral', icon: 'arrowRight' },
};

export function ClaimStatusBadge({ status }: { status: ClaimStatus }) {
  const style = CLAIM_BADGE[status];
  return (
    <span className={`hc-badge ${style.cls}`}>
      <Icon name={style.icon} small />
      {CLAIM_STATUS_LABEL[status]}
    </span>
  );
}

const SOURCE_ICON: Record<string, IconName> = { manual: 'pen', weekly_import: 'file', system: 'chip', legacy: 'file' };

export function SourceTag({ source, label }: { source: string; label: string }) {
  return (
    <span className="hc-source">
      <Icon name={SOURCE_ICON[source] ?? 'file'} small />
      {label}
    </span>
  );
}
