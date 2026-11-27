/**
 * 首页（规则文档 6.2、第 9 节）：只放现在要处理的事。
 * 页头一行数字，点哪个就打开筛好的客户列表；下面三块按优先级排，没有待办的块收成一行“✓ 没有……”。
 * 超期未跟进和铃铛是同一份数据：点一行打开客户详情，“新增跟进”已经展开，写完这一行自动消失。
 */
import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import {
  CASE_KIND_LABEL,
  formatBudgetShort,
  HOME_CLAIM_RESULT_LABEL,
  type CustomerListItem,
  type HomeClaimRow,
  type HomeResponse,
  type PendingCaseRow,
  type WeeklyRow,
} from '@hc/shared';
import { api } from '../api/client';
import { useReminders } from '../api/hooks';
import { ExportWeeklyButton } from '../customers/ExportMenu';
import { ImportButton } from '../customers/ImportDialog';
import { useOpenCustomer } from '../customers/openCustomer';
import { formatBizDate, formatDateTime } from '../lib/format';
import { Icon, type IconName } from '../shell/Icon';
import { useCurrentUser } from '../shell/currentUser';
import { ConflictMark, OverdueTag, StatusTag } from '../ui/tags';

/** 一块：有内容时显示标题和列表；没有待办时收成一行 */
function Block({ title, count, done, extra, children }: { title: string; count?: number; done?: string; extra?: ReactNode; children?: ReactNode }) {
  if (done) {
    return (
      <div className="hc-block-done app-home-block">
        <Icon name="check" />
        <b>{title}</b>
        {done}
      </div>
    );
  }
  return (
    <section className="app-home-block" aria-label={title}>
      <header className="app-home-block__head">
        <h2 className="hc-title-section">{title}</h2>
        {count !== undefined && <span className="hc-count">{count}</span>}
        {extra}
      </header>
      {children}
    </section>
  );
}

function Stat({ to, label, value, sub }: { to: string; label: string; value: string; sub?: ReactNode }) {
  return (
    <div className="app-home-stat">
      <Link className="hc-stat" to={to}>
        <span className="hc-stat__label">{label}</span>
        <span className="hc-stat__value">{value}</span>
      </Link>
      {sub}
    </div>
  );
}

function RowAction({ text, icon = 'arrowRight' }: { text: string; icon?: IconName }) {
  return (
    <span className="hc-row-link__action">
      {text}
      <Icon name={icon} small />
    </span>
  );
}

/** 主管理员：待裁定的冲突单 */
function CaseRows({ cases }: { cases: PendingCaseRow[] }) {
  return (
    <div className="app-home-rows">
      {cases.map((c) => (
        <Link key={c.id} className="hc-row-link app-row-case" to={`/conflicts/pending?case=${c.id}`}>
          <span className={c.waitingDays >= 3 ? 'app-text-danger' : 'hc-cap'}>{c.waitingDays === 0 ? '今天' : `已等 ${c.waitingDays} 天`}</span>
          <span className="app-row-main">
            <b>{c.customer.name}</b>
            {c.otherCustomer && <span className="hc-cap"> 和「{c.otherCustomer.name}」</span>}
          </span>
          <span className={c.kind === 'same_name' ? 'hc-badge hc-badge--arbitration' : 'hc-badge hc-badge--warning'}>{CASE_KIND_LABEL[c.kind]}</span>
          <span className="hc-cap app-hide-tight">{c.parties.join('、')}</span>
          <RowAction text="去裁定" />
        </Link>
      ))}
    </div>
  );
}

const CLAIM_BADGE: Record<HomeClaimRow['result'], string> = {
  pending: 'hc-badge hc-badge--arbitration',
  awarded: 'hc-badge hc-badge--success',
  rejected: 'hc-badge hc-badge--danger',
  transferred: 'hc-badge hc-badge--neutral',
};

/** 销售：我的报备 */
function ClaimRows({ rows }: { rows: HomeClaimRow[] }) {
  return (
    <div className="app-home-rows">
      {rows.map((r) => (
        <Link key={r.id} className="hc-row-link app-row-claim" to="/customers/claims">
          <span className={CLAIM_BADGE[r.result]}>{HOME_CLAIM_RESULT_LABEL[r.result]}</span>
          <span className="app-row-main">
            <b>{r.customerName}</b>
          </span>
          <span className="hc-cap">报备 {formatBizDate(r.reportedOn)}</span>
          <span className="hc-cap app-hide-tight app-row-note">
            {r.publicNote || (r.result === 'pending' ? '等主管理员裁定' : r.resultAt ? `${formatDateTime(r.resultAt)} 出结果` : '')}
          </span>
          <RowAction text="查看" />
        </Link>
      ))}
    </div>
  );
}

function OverdueRow({ item, onOpen }: { item: CustomerListItem; onOpen: () => void }) {
  return (
    <button type="button" className="hc-row-link app-row-overdue" onClick={onOpen}>
      <span>
        <OverdueTag reminder={item.reminder} quietWhenOff />
      </span>
      <span className="app-row-main">
        <b>{item.name}</b>
        {item.conflictPending && <ConflictMark />}
      </span>
      <span>
        <StatusTag status={item.status} />
      </span>
      <span className="hc-cap app-hide-tight app-row-note">{item.lastActivity ? `${item.lastActivity.label} · ${item.lastActivity.note}` : '还没有跟进记录'}</span>
      <RowAction text="写跟进" icon="pen" />
    </button>
  );
}

/** 超期未跟进：管理层和主管理员按销售分组 */
function OverdueRows({ items, grouped }: { items: CustomerListItem[]; grouped: boolean }) {
  const openCustomer = useOpenCustomer();
  const open = (id: number) => openCustomer(id, { followup: true });
  if (!grouped) {
    return (
      <div className="app-home-rows">
        {items.map((i) => (
          <OverdueRow key={i.id} item={i} onOpen={() => open(i.id)} />
        ))}
      </div>
    );
  }
  const groups = new Map<string, CustomerListItem[]>();
  for (const i of items) groups.set(i.owner.name, [...(groups.get(i.owner.name) ?? []), i]);
  return (
    <div className="app-home-groups">
      {[...groups.entries()].map(([owner, list]) => (
        <div key={owner} className="app-home-group">
          <div className="app-home-group__head">
            <span className="hc-avatar hc-avatar--sm">{owner.slice(0, 1)}</span>
            <b>{owner}</b>
            <span className="hc-cap">{list.length} 个</span>
          </div>
          <div className="app-home-rows">
            {list.map((i) => (
              <OverdueRow key={i.id} item={i} onOpen={() => open(i.id)} />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function WeeklyRows({ rows, isSales }: { rows: WeeklyRow[]; isSales: boolean }) {
  return (
    <div className="app-home-rows">
      {rows.map((r) => {
        const ratio = r.activeCount > 0 ? Math.round((r.updatedThisWeek / r.activeCount) * 100) : 0;
        const complete = r.activeCount > 0 && r.updatedThisWeek === r.activeCount;
        return (
          <Link
            key={r.salesperson.id}
            className="hc-row-link app-row-weekly"
            to={isSales ? '/customers/list' : `/customers/by-sales?sp=${r.salesperson.id}`}
          >
            <span className="app-row-main">
              <span className="hc-avatar hc-avatar--sm">{r.salesperson.name.slice(0, 1)}</span>
              <b>{r.salesperson.name}</b>
            </span>
            <span>
              本周已更新 <b>{r.updatedThisWeek}</b> / {r.activeCount} 个客户
            </span>
            <div
              className={`hc-progress${complete ? ' is-complete' : ''}`}
              role="progressbar"
              aria-label={`${r.salesperson.name}本周已更新`}
              aria-valuemin={0}
              aria-valuemax={r.activeCount}
              aria-valuenow={r.updatedThisWeek}
            >
              <span style={{ width: `${ratio}%` }} />
            </div>
          </Link>
        );
      })}
    </div>
  );
}

export function HomePage() {
  const user = useCurrentUser();
  const isSales = user.role === 'sales';
  const home = useQuery({ queryKey: ['home'], queryFn: () => api<HomeResponse>('/api/home') });
  const reminders = useReminders();

  if (home.isPending) {
    return (
      <div className="hc-empty">
        <span className="hc-spinner" />
      </div>
    );
  }
  if (home.isError) {
    return (
      <div className="hc-empty hc-empty--error">
        <span className="hc-empty__icon">!</span>
        <span className="hc-empty__title">首页没读出来</span>
        <span className="hc-cap">{home.error.message}</span>
      </div>
    );
  }

  const { stats, pendingCases, myClaims, weekly } = home.data;
  const overdueItems = reminders.data?.items ?? [];
  const overCount = overdueItems.filter((i) => i.reminder.kind === 'over').length;
  const dueCount = overdueItems.length - overCount;

  return (
    <div className="app-page app-home">
      <div className="app-home-stats" role="group" aria-label="本月概况">
        <Stat to="/customers/list" label={isSales ? '我的客户' : '客户'} value={String(stats.customers)} />
        <Stat
          to="/customers/list?rep=month"
          label="本月新增"
          value={String(stats.newThisMonth)}
          sub={
            <Link className="hc-cap app-home-stat__sub" to="/customers/list?rep=prev_month">
              上月 {stats.newLastMonth}
            </Link>
          }
        />
        <Stat to="/customers/list?rep=month" label="本月预算" value={stats.budgetThisMonth > 0 ? formatBudgetShort(stats.budgetThisMonth) : '0'} />
      </div>

      {pendingCases !== undefined && (
        <Block
          title="待我处理"
          count={pendingCases.length}
          done={pendingCases.length === 0 ? '没有待裁定的冲突单' : undefined}
          extra={pendingCases[0] && pendingCases[0].waitingDays > 0 && <span className="hc-cap">最早一件已等 {pendingCases[0].waitingDays} 天</span>}
        >
          <CaseRows cases={pendingCases} />
        </Block>
      )}
      {myClaims !== undefined && (
        <Block title="我的报备" count={myClaims.length} done={myClaims.length === 0 ? '没有待裁定或刚出结果的报备' : undefined}>
          <ClaimRows rows={myClaims} />
        </Block>
      )}

      {reminders.isPending ? (
        <section className="app-home-block">
          <span className="hc-spinner" />
        </section>
      ) : (
        <Block
          title="超期未跟进"
          count={overdueItems.length}
          done={overdueItems.length === 0 ? '没有超期或本周到期的客户' : undefined}
          extra={
            <span className="hc-cap">
              超期 {overCount} · 本周到期 {dueCount}
            </span>
          }
        >
          <OverdueRows items={overdueItems} grouped={!isSales} />
        </Block>
      )}

      {weekly.length > 0 && (
        <Block
          title="本周跟进"
          extra={
            <>
              <span className="hc-cap">本周一到周日，手工跟进和周报导入都算</span>
              <span className="app-row-actions app-push-right">
                <ImportButton label="导入周报" />
                <ExportWeeklyButton />
              </span>
            </>
          }
        >
          <WeeklyRows rows={weekly} isSales={isSales} />
        </Block>
      )}
    </div>
  );
}
