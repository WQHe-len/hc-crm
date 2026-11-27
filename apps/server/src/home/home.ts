/**
 * 首页（规则文档 6.2、第 9 节）：只放现在要处理的事。
 * - 页头数字：客户数 · 本月新增（上月 N）· 本月预算。和列表共用筛选，点进去的条数和数字一致。
 * - 待我处理：主管理员是待裁定的冲突单（等得最久的在前）；销售是我的报备（待裁定的和 7 天内出了结果的）；管理层没有。
 * - 本周跟进：每位销售一行“本周已更新 X / Y 个客户”；销售只看到自己这一行。
 * - 超期未跟进和铃铛是同一份数据，前端直接用 /api/reminders。
 */
import { and, asc, eq, inArray } from 'drizzle-orm';
import {
  beijingDate,
  diffDays,
  type HomeClaimRow,
  type HomeResponse,
  type HomeStats,
  type PendingCaseRow,
} from '@hc/shared';
import type { Db } from '../db/client';
import { claims, conflictCases, customers, salespersons } from '../db/schema';
import { filterCustomers, reportedRange } from '../customers/customers';
import { groupBySalesperson } from '../followups/views';
import type { AuthUser } from '../http/types';

const DAY_MS = 86_400_000;
/** 出了结果的报备在首页留 7 天 */
const RESULT_KEEP_DAYS = 7;

function statsOf(items: ReturnType<typeof filterCustomers>, today: string): HomeStats {
  const inRange = (range: { from?: string; to?: string }) =>
    items.filter((i) => (!range.from || i.firstReportedOn >= range.from) && (!range.to || i.firstReportedOn <= range.to));
  const thisMonth = inRange(reportedRange({ reported: 'month' }, today));
  return {
    customers: items.length,
    newThisMonth: thisMonth.length,
    newLastMonth: inRange(reportedRange({ reported: 'prev_month' }, today)).length,
    budgetThisMonth: thisMonth.reduce((sum, i) => sum + (i.budgetAmount ?? 0), 0),
  };
}

/** 主管理员：全部待裁定的冲突单，按等待天数排，最早的在前 */
function pendingCases(db: Db, today: string): PendingCaseRow[] {
  const cases = db.select().from(conflictCases).where(eq(conflictCases.status, 'pending')).orderBy(asc(conflictCases.openedAt), asc(conflictCases.id)).all();
  if (cases.length === 0) return [];
  const customerIds = [...new Set(cases.flatMap((c) => (c.otherCustomerId !== null ? [c.customerId, c.otherCustomerId] : [c.customerId])))];
  const customerRows = new Map(
    db
      .select({ id: customers.id, name: customers.name, ownerName: salespersons.name })
      .from(customers)
      .innerJoin(salespersons, eq(salespersons.id, customers.ownerSalespersonId))
      .where(inArray(customers.id, customerIds))
      .all()
      .map((r) => [r.id, r]),
  );
  const claimants = new Map<number, string[]>();
  for (const r of db
    .select({ caseId: claims.caseId, name: salespersons.name })
    .from(claims)
    .innerJoin(salespersons, eq(salespersons.id, claims.salespersonId))
    .where(and(inArray(claims.caseId, cases.map((c) => c.id)), eq(claims.status, 'pending')))
    .all()) {
    if (r.caseId !== null) claimants.set(r.caseId, [...(claimants.get(r.caseId) ?? []), r.name]);
  }
  return cases.map((c) => {
    const customer = customerRows.get(c.customerId);
    const other = c.otherCustomerId !== null ? customerRows.get(c.otherCustomerId) : undefined;
    const parties = [customer?.ownerName, other?.ownerName, ...(claimants.get(c.id) ?? [])].filter((n): n is string => !!n);
    return {
      id: c.id,
      kind: c.kind,
      customer: { id: c.customerId, name: customer?.name ?? `#${c.customerId}` },
      otherCustomer: other ? { id: other.id, name: other.name } : null,
      parties: [...new Set(parties)],
      openedAt: c.openedAt,
      waitingDays: Math.max(0, diffDays(today, beijingDate(new Date(c.openedAt)))),
    };
  });
}

/** 销售：本人待裁定的报备，以及 7 天内出了结果的（判给你 / 未通过 / 已转出），附主管理员写的说明 */
function myClaims(db: Db, now: Date, actor: AuthUser): HomeClaimRow[] {
  if (actor.salespersonId === null) return [];
  const since = new Date(now.getTime() - RESULT_KEEP_DAYS * DAY_MS).toISOString();
  const rows = db
    .select({
      claim: claims,
      customerName: customers.name,
      caseStatus: conflictCases.status,
      awardedTo: conflictCases.awardedSalespersonId,
      publicNote: conflictCases.publicNote,
    })
    .from(claims)
    .innerJoin(customers, eq(customers.id, claims.customerId))
    .leftJoin(conflictCases, eq(conflictCases.id, claims.caseId))
    .where(eq(claims.salespersonId, actor.salespersonId))
    .all();
  const result: HomeClaimRow[] = [];
  for (const r of rows) {
    const c = r.claim;
    const recent = c.updatedAt >= since;
    let outcome: HomeClaimRow['result'] | null = null;
    if (c.status === 'pending') outcome = 'pending';
    else if (recent && c.status === 'rejected') outcome = 'rejected';
    else if (recent && c.status === 'transferred') outcome = 'transferred';
    // 这张冲突单裁定判给了自己（同名单判给新报备人，或者疑似单合并后归自己）
    else if (recent && c.status === 'valid' && r.caseStatus === 'decided' && r.awardedTo === c.salespersonId) outcome = 'awarded';
    if (!outcome) continue;
    result.push({
      id: c.id,
      customerName: r.customerName,
      result: outcome,
      reportedOn: c.reportedOn,
      resultAt: outcome === 'pending' ? null : c.updatedAt,
      publicNote: r.publicNote ?? '',
    });
  }
  // 待裁定的在前（先报的在前），出了结果的按时间倒排
  return result.sort((a, b) => {
    if (a.result === 'pending' || b.result === 'pending') {
      if (a.result !== b.result) return a.result === 'pending' ? -1 : 1;
      return a.id - b.id;
    }
    return (b.resultAt ?? '').localeCompare(a.resultAt ?? '') || b.id - a.id;
  });
}

export function homeView(db: Db, now: Date, actor: AuthUser): HomeResponse {
  const today = beijingDate(now);
  const items = filterCustomers(db, now, actor, {});
  const weekly = groupBySalesperson(db, items, actor.role === 'sales' ? (actor.salespersonId ?? -1) : undefined).map((g) => ({
    salesperson: g.salesperson,
    activeCount: g.activeCount,
    updatedThisWeek: g.updatedThisWeek,
  }));
  const res: HomeResponse = { stats: statsOf(items, today), weekly };
  if (actor.role === 'super_admin') res.pendingCases = pendingCases(db, today);
  if (actor.role === 'sales') res.myClaims = myClaims(db, now, actor);
  return res;
}
