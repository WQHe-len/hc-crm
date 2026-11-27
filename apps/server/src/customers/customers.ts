/**
 * 客户（规则文档 3.2、4.4、6.3、6.4、第 10 节）：列表、详情、修改和改名、回收站、离职交接、提醒周期。
 * 可见范围一律从 scope.ts 取；看不到的客户当作“不存在”。
 */
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, or } from 'drizzle-orm';
import {
  activityClockDate,
  addDays,
  beijingDate,
  computeReminder,
  mondayOf,
  monthStartOf,
  normalizeName,
  parseBudget,
  type CaseRef,
  type ClaimView,
  type CustomerDetail,
  type CustomerListItem,
  type CustomerListQuery,
  type CustomerListResponse,
  type HistoryEntry,
  type StatusRow,
  type StatusTone,
  type TransferResult,
  type UpdateCustomerInput,
} from '@hc/shared';
import type { Db } from '../db/client';
import {
  auditEvents,
  claims,
  conflictCases,
  customerAliases,
  customers,
  followups,
  followupStatuses,
  salespersons,
} from '../db/schema';
import { pendingCaseForParty } from '../cases/parties';
import { authorNameOf, timelineOf } from '../followups/timeline';
import { badRequest, conflict, notFound } from '../http/errors';
import type { AuthUser } from '../http/types';
import { addAliasIfNew } from './claims';
import { findCandidates } from './matching';
import { accountOf, notify, superAdminIds } from './notify';
import { assertVisible, customerScope, isManagerLike } from './scope';

export const CUSTOMER_TRASH_DAYS = 30;
const DAY_MS = 86_400_000;

type CustomerRow = typeof customers.$inferSelect;
type FollowupRow = typeof followups.$inferSelect;

export function listStatuses(db: Db): StatusRow[] {
  return db
    .select()
    .from(followupStatuses)
    .orderBy(asc(followupStatuses.sortOrder), asc(followupStatuses.key))
    .all()
    .map((s) => ({
      key: s.key,
      label: s.label,
      terminal: s.terminal,
      defaultThresholdWeeks: s.defaultThresholdWeeks,
      sortOrder: s.sortOrder,
      tone: s.tone as StatusTone,
      builtin: s.builtin,
    }));
}

/** 起算日的候选：动向（按周记的取周日）、报备建档、归属变更，以及把终止状态拉回“新增客户”的续报 */
function clockStartOf(rows: FollowupRow[]): string | null {
  let start: string | null = null;
  for (const f of rows) {
    const counts =
      f.kind === 'activity' || f.kind === 'created' || f.kind === 'transferred' || (f.kind === 'renewed' && f.statusKey !== null);
    if (!counts) continue;
    const on = f.kind === 'activity' ? activityClockDate(f.periodStart, f.periodType) : f.periodStart;
    if (!start || on > start) start = on;
  }
  return start;
}

function lastActivityOf(rows: FollowupRow[]): CustomerListItem['lastActivity'] {
  let best: FollowupRow | null = null;
  let bestOn = '';
  for (const f of rows) {
    if (f.kind !== 'activity') continue;
    const on = activityClockDate(f.periodStart, f.periodType);
    if (!best || on > bestOn || (on === bestOn && f.id > best.id)) {
      best = f;
      bestOn = on;
    }
  }
  if (!best) return null;
  return { on: bestOn, label: best.periodType === 'week' ? best.periodLabel : best.periodStart.slice(5), note: best.note };
}

function pendingCaseCustomerIds(db: Db): Set<number> {
  const ids = new Set<number>();
  for (const c of db
    .select({ a: conflictCases.customerId, b: conflictCases.otherCustomerId })
    .from(conflictCases)
    .where(eq(conflictCases.status, 'pending'))
    .all()) {
    ids.add(c.a);
    if (c.b !== null) ids.add(c.b);
  }
  return ids;
}

interface ItemContext {
  today: string;
  now: Date;
  actor: AuthUser;
  statuses: Map<string, StatusRow>;
  followupsByCustomer: Map<number, FollowupRow[]>;
  pending: Set<number>;
}

function toItem(row: CustomerRow & { ownerName: string }, ctx: ItemContext): CustomerListItem {
  const status = row.currentStatusKey ? ctx.statuses.get(row.currentStatusKey) : undefined;
  const fus = ctx.followupsByCustomer.get(row.id) ?? [];
  const effective = row.thresholdWeeks ?? status?.defaultThresholdWeeks ?? null;
  const thisMonday = mondayOf(ctx.today);
  return {
    id: row.id,
    name: row.name,
    owner: { id: row.ownerSalespersonId, name: row.ownerName },
    status: status ? { key: status.key, label: status.label, tone: status.tone, terminal: status.terminal } : null,
    firstReportedOn: row.firstReportedOn,
    budgetAmount: row.budgetAmount,
    budgetNote: row.budgetNote,
    lastActivity: lastActivityOf(fus),
    reminder: computeReminder({
      startOn: clockStartOf(fus),
      thresholdWeeks: effective,
      terminal: status?.terminal ?? false,
      today: ctx.today,
    }),
    thresholdWeeks: row.thresholdWeeks,
    effectiveThresholdWeeks: effective,
    conflictPending: ctx.actor.role !== 'manager' && ctx.pending.has(row.id),
    updatedThisWeek: fus.some((f) => f.kind === 'activity' && mondayOf(f.periodStart) === thisMonday),
    deletedAt: row.deletedAt,
    daysLeft: row.deletedAt
      ? Math.max(0, CUSTOMER_TRASH_DAYS - Math.floor((ctx.now.getTime() - Date.parse(row.deletedAt)) / DAY_MS))
      : null,
  };
}

function itemContext(db: Db, now: Date, actor: AuthUser, customerIds: number[]): ItemContext {
  const followupsByCustomer = new Map<number, FollowupRow[]>();
  if (customerIds.length > 0) {
    for (const f of db.select().from(followups).where(inArray(followups.customerId, customerIds)).all()) {
      const list = followupsByCustomer.get(f.customerId);
      if (list) list.push(f);
      else followupsByCustomer.set(f.customerId, [f]);
    }
  }
  return {
    today: beijingDate(now),
    now,
    actor,
    statuses: new Map(listStatuses(db).map((s) => [s.key, s])),
    followupsByCustomer,
    pending: pendingCaseCustomerIds(db),
  };
}

/** 报备日期的范围（本月、上月、近 30 天……）。首页的“本月新增”也用它，和列表筛出来的条数一致（第 9 节） */
export function reportedRange(query: Pick<CustomerListQuery, 'reported' | 'from' | 'to'>, today: string): { from?: string; to?: string } {
  switch (query.reported) {
    case '30d':
      return { from: addDays(today, -29), to: today };
    case 'month':
      return { from: monthStartOf(today), to: today };
    case 'prev_month': {
      const thisMonth = monthStartOf(today);
      return { from: monthStartOf(addDays(thisMonth, -1)), to: addDays(thisMonth, -1) };
    }
    case 'custom':
      return { ...(query.from ? { from: query.from } : {}), ...(query.to ? { to: query.to } : {}) };
    default:
      return {};
  }
}

/**
 * 按筛选条件取出当前账号能看到的全部客户（不排序、不分页）。
 * 列表、看板、按销售、提醒共用这一份筛选（6.3：三个标签共用一行筛选），口径只有一个。
 */
export function filterCustomers(db: Db, now: Date, actor: AuthUser, query: Partial<CustomerListQuery>): CustomerListItem[] {
  const trash = query.trash === '1';
  const ownerFilter = actor.role !== 'sales' && query.salespersonId ? eq(customers.ownerSalespersonId, query.salespersonId) : undefined;
  const rows = db
    .select({ customer: customers, ownerName: salespersons.name })
    .from(customers)
    .innerJoin(salespersons, eq(salespersons.id, customers.ownerSalespersonId))
    .where(and(trash ? isNotNull(customers.deletedAt) : isNull(customers.deletedAt), customerScope(actor), ownerFilter))
    .all()
    .map((r) => ({ ...r.customer, ownerName: r.ownerName }));

  const ids = rows.map((r) => r.id);
  const ctx = itemContext(db, now, actor, ids);
  let items = rows.map((r) => toItem(r, ctx));

  // 搜索范围（12 节）：客户名（含曾用名）、归属销售（仅管理层和主管理员）、备注和预算备注
  const q = query.q?.trim();
  if (q) {
    const qNorm = normalizeName(q);
    const qLower = q.toLowerCase();
    const aliasNorms = new Map<number, string[]>();
    if (ids.length > 0) {
      for (const a of db.select().from(customerAliases).where(inArray(customerAliases.customerId, ids)).all()) {
        aliasNorms.set(a.customerId, [...(aliasNorms.get(a.customerId) ?? []), a.aliasNorm]);
      }
    }
    const byId = new Map(rows.map((r) => [r.id, r]));
    items = items.filter((item) => {
      const row = byId.get(item.id);
      if (!row) return false;
      if (qNorm && (row.nameNorm.includes(qNorm) || (aliasNorms.get(row.id) ?? []).some((n) => n.includes(qNorm)))) return true;
      if (actor.role !== 'sales' && row.ownerName.includes(q)) return true;
      return row.notes.toLowerCase().includes(qLower) || row.budgetNote.toLowerCase().includes(qLower);
    });
  }
  if (query.status) items = items.filter((i) => i.status?.key === query.status);
  const range = reportedRange(query, ctx.today);
  if (range.from) items = items.filter((i) => i.firstReportedOn >= (range.from as string));
  if (range.to) items = items.filter((i) => i.firstReportedOn <= (range.to as string));
  if (query.overdue === '1') items = items.filter((i) => i.reminder.kind === 'over');
  return items;
}

/** 越急的越靠前：已超期（周数多的在前）→ 本周到期 → 其他；同样急的，离上次动向久的在前 */
export function urgencyCompare(a: CustomerListItem, b: CustomerListItem): number {
  const rank = (i: CustomerListItem) => (i.reminder.kind === 'over' ? 2 : i.reminder.kind === 'due' ? 1 : 0);
  const weeks = (i: CustomerListItem) => (i.reminder.kind === 'over' ? i.reminder.weeks : 0);
  const days = (i: CustomerListItem) => ('daysSince' in i.reminder ? i.reminder.daysSince : -1);
  return rank(b) - rank(a) || weeks(b) - weeks(a) || days(b) - days(a) || a.name.localeCompare(b.name, 'zh-CN');
}

export function listCustomers(db: Db, now: Date, actor: AuthUser, query: CustomerListQuery): CustomerListResponse {
  const items = filterCustomers(db, now, actor, query);
  const sort = query.sort ?? 'reported';
  const dir = (query.order ?? (sort === 'name' ? 'asc' : 'desc')) === 'asc' ? 1 : -1;
  const nullsLast = (a: number | string | null, b: number | string | null, cmp: (x: never, y: never) => number) => {
    if (a === null && b === null) return 0;
    if (a === null) return 1;
    if (b === null) return -1;
    return cmp(a as never, b as never) * dir;
  };
  items.sort((a, b) => {
    let r = 0;
    if (sort === 'name') r = a.name.localeCompare(b.name, 'zh-CN') * dir;
    else if (sort === 'budget') r = nullsLast(a.budgetAmount, b.budgetAmount, (x: number, y: number) => x - y);
    else if (sort === 'activity') r = nullsLast(a.lastActivity?.on ?? null, b.lastActivity?.on ?? null, (x: string, y: string) => x.localeCompare(y));
    else r = a.firstReportedOn.localeCompare(b.firstReportedOn) * dir;
    return r !== 0 ? r : b.id - a.id;
  });

  const pageSize = query.pageSize ?? 50;
  const total = items.length;
  const page = Math.min(query.page ?? 1, Math.max(1, Math.ceil(total / pageSize)));
  return { items: items.slice((page - 1) * pageSize, page * pageSize), total, page, pageSize };
}

function findRow(db: Db, id: number) {
  const r = db
    .select({ customer: customers, ownerName: salespersons.name })
    .from(customers)
    .innerJoin(salespersons, eq(salespersons.id, customers.ownerSalespersonId))
    .where(eq(customers.id, id))
    .get();
  return r ? { ...r.customer, ownerName: r.ownerName } : undefined;
}

export function getCustomerDetail(db: Db, now: Date, actor: AuthUser, id: number): CustomerDetail {
  const row = findRow(db, id);
  assertVisible(actor, row);
  const ctx = itemContext(db, now, actor, [id]);
  const item = toItem(row, ctx);
  const statuses = ctx.statuses;

  const timeline = timelineOf(db, actor, row, ctx.followupsByCustomer.get(id) ?? [], statuses);

  const history: HistoryEntry[] = db
    .select()
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.objectType, 'customer'),
        eq(auditEvents.objectId, String(id)),
        inArray(auditEvents.action, ['customer.update', 'customer.threshold', 'customer.transfer', 'customer.merge', 'customer.delete', 'customer.restore']),
      ),
    )
    .orderBy(desc(auditEvents.at), desc(auditEvents.id))
    .limit(50)
    .all()
    .map((e) => ({
      at: e.at,
      username: e.username,
      action: e.action as HistoryEntry['action'],
      detail: e.detail ? (JSON.parse(e.detail) as unknown) : null,
    }));

  const aliases = db
    .select({ alias: customerAliases.alias })
    .from(customerAliases)
    .where(eq(customerAliases.customerId, id))
    .orderBy(asc(customerAliases.id))
    .all()
    .map((a) => a.alias);

  const detail: CustomerDetail = {
    ...item,
    aliases,
    notes: row.notes,
    createdAt: row.createdAt,
    timeline,
    history,
    canEdit: row.deletedAt === null,
    canDelete: row.deletedAt === null,
    canPurge: row.deletedAt !== null && isManagerLike(actor),
    canSetThreshold: row.deletedAt === null && isManagerLike(actor),
    canAddFollowup: row.deletedAt === null,
    noteCaseId: row.deletedAt === null ? pendingCaseForParty(db, actor, id) : null,
  };

  // 报备和冲突单只给主管理员看（D3：管理层只看最终结果）
  if (actor.role === 'super_admin') {
    detail.claims = db
      .select({ claim: claims, spName: salespersons.name })
      .from(claims)
      .innerJoin(salespersons, eq(salespersons.id, claims.salespersonId))
      .where(eq(claims.customerId, id))
      .orderBy(asc(claims.enteredAt), asc(claims.id))
      .all()
      .map(
        (r): ClaimView => ({
          id: r.claim.id,
          salesperson: { id: r.claim.salespersonId, name: r.spName },
          kind: r.claim.kind,
          status: r.claim.status,
          source: r.claim.source,
          reportedOn: r.claim.reportedOn,
          enteredAt: r.claim.enteredAt,
          budgetAmount: r.claim.budgetAmount,
          budgetNote: r.claim.budgetNote,
          notes: r.claim.notes,
          caseId: r.claim.caseId,
        }),
      );
    detail.cases = db
      .select()
      .from(conflictCases)
      .where(or(eq(conflictCases.customerId, id), eq(conflictCases.otherCustomerId, id)))
      .orderBy(desc(conflictCases.openedAt))
      .all()
      .map((c): CaseRef => {
        const otherId = c.customerId === id ? c.otherCustomerId : c.customerId;
        const other = otherId ? db.select({ id: customers.id, name: customers.name }).from(customers).where(eq(customers.id, otherId)).get() : undefined;
        return { id: c.id, kind: c.kind, status: c.status, openedAt: c.openedAt, otherCustomer: other ?? null };
      });
  }
  return detail;
}

function hasPendingCase(db: Db, id: number): boolean {
  return !!db
    .select({ id: conflictCases.id })
    .from(conflictCases)
    .where(and(eq(conflictCases.status, 'pending'), or(eq(conflictCases.customerId, id), eq(conflictCases.otherCustomerId, id))))
    .get();
}

export interface UpdateCustomerResult {
  name: string;
  changes: Record<string, { from: unknown; to: unknown }>;
  caseId?: number;
}

/** 修改客户。改名后旧名字存为曾用名并重新查重；和别人的客户名称相近就开冲突单，改名洗不掉冲突（4.4） */
export function updateCustomer(db: Db, now: Date, actor: AuthUser, id: number, input: UpdateCustomerInput): UpdateCustomerResult {
  const row = findRow(db, id);
  assertVisible(actor, row);
  if (row.deletedAt) throw badRequest('客户在回收站里，先恢复再修改');
  const at = now.toISOString();
  const changes: UpdateCustomerResult['changes'] = {};
  const set: Partial<typeof customers.$inferInsert> = {};
  let similarOther: { customerId: number; name: string; ownerSalespersonId: number } | undefined;

  if (input.name !== undefined && input.name.trim() !== row.name) {
    const name = input.name.trim();
    const norm = normalizeName(name);
    if (!norm) throw badRequest('客户名称不能只有标点和空格', { name: '客户名称不能只有标点和空格' });
    if (norm !== row.nameNorm) {
      const candidates = findCandidates(db, name, { excludeCustomerId: id });
      const exact = candidates.find((c) => c.kind === 'exact');
      if (exact) {
        const message = isManagerLike(actor)
          ? `已经有同名客户「${exact.name}」（归 ${exact.ownerName}），不能改成这个名字；如果是同一家，请联系主管理员合并`
          : exact.ownerSalespersonId === actor.salespersonId
            ? `你已经有一个同名客户「${exact.name}」，不能改成这个名字`
            : '已经有同名客户，不能改成这个名字';
        throw conflict(message, { name: message });
      }
      similarOther = candidates.find((c) => c.kind === 'similar' && c.ownerSalespersonId !== row.ownerSalespersonId);
    }
    set.name = name;
    set.nameNorm = norm;
    changes.name = { from: row.name, to: name };
  }
  if (input.reportedOn !== undefined && input.reportedOn !== row.firstReportedOn) {
    if (input.reportedOn > beijingDate(now)) throw badRequest('报备日期不能晚于今天', { reportedOn: '报备日期不能晚于今天' });
    set.firstReportedOn = input.reportedOn;
    changes.reportedOn = { from: row.firstReportedOn, to: input.reportedOn };
  }
  if (input.budget !== undefined) {
    const budget = parseBudget(input.budget);
    if (budget.amount !== row.budgetAmount || budget.note !== row.budgetNote) {
      set.budgetAmount = budget.amount;
      set.budgetNote = budget.note;
      changes.budget = { from: { amount: row.budgetAmount, note: row.budgetNote }, to: budget };
    }
  }
  if (input.notes !== undefined && input.notes !== row.notes) {
    set.notes = input.notes;
    changes.notes = { from: row.notes, to: input.notes };
  }
  if (Object.keys(changes).length === 0) return { name: row.name, changes };

  let caseId: number | undefined;
  db.transaction(() => {
    db.update(customers).set({ ...set, updatedAt: at }).where(eq(customers.id, id)).run();
    if (set.nameNorm) {
      // 旧名字存为曾用名；如果是改回某个曾用名，这个曾用名就不再需要
      addAliasIfNew(db, at, id, set.nameNorm, row.name);
      db.delete(customerAliases).where(and(eq(customerAliases.customerId, id), eq(customerAliases.aliasNorm, set.nameNorm))).run();
    }
    if (similarOther) {
      const other = similarOther;
      const already = db
        .select({ id: conflictCases.id })
        .from(conflictCases)
        .where(
          and(
            eq(conflictCases.status, 'pending'),
            or(
              and(eq(conflictCases.customerId, id), eq(conflictCases.otherCustomerId, other.customerId)),
              and(eq(conflictCases.customerId, other.customerId), eq(conflictCases.otherCustomerId, id)),
            ),
          ),
        )
        .get();
      if (!already) {
        caseId = db
          .insert(conflictCases)
          .values({
            kind: 'similar',
            customerId: id,
            otherCustomerId: other.customerId,
            // 改名的一方算“新报备人”，名字原本就在的一方算“原归属人”
            holderSalespersonId: other.ownerSalespersonId,
            claimantSalespersonId: row.ownerSalespersonId,
            status: 'pending',
            openedAt: at,
            updatedAt: at,
          })
          .returning({ id: conflictCases.id })
          .get().id;
      }
    }
  });

  if (caseId !== undefined && similarOther) {
    const newName = set.name ?? row.name;
    notify(db, now, superAdminIds(db), {
      kind: 'case_opened',
      caseId,
      customerId: id,
      body: `新的冲突单：「${newName}」改名后和「${similarOther.name}」名称相近`,
    });
    notify(db, now, [accountOf(db, row.ownerSalespersonId)], {
      kind: 'case_opened',
      caseId,
      customerId: id,
      body: `「${newName}」改名后和已有客户名称相近，主管理员会确认`,
    });
    notify(db, now, [accountOf(db, similarOther.ownerSalespersonId)], {
      kind: 'case_opened',
      caseId,
      customerId: similarOther.customerId,
      body: `有客户改名后和你名下的「${similarOther.name}」名称相近，主管理员会确认`,
    });
  }
  return caseId !== undefined ? { name: set.name ?? row.name, changes, caseId } : { name: set.name ?? row.name, changes };
}

/** 删除到回收站（保留 30 天）。有待裁定冲突单的客户不能删除 */
export function deleteCustomer(db: Db, now: Date, actor: AuthUser, id: number): { name: string } {
  const row = findRow(db, id);
  assertVisible(actor, row);
  if (row.deletedAt) throw badRequest('客户已经在回收站里了');
  if (hasPendingCase(db, id)) {
    throw conflict(actor.role === 'manager' ? '正在由主管理员处理，暂不能删除' : '这个客户有待裁定的冲突单，裁定后才能删除');
  }
  db.update(customers).set({ deletedAt: now.toISOString(), updatedAt: now.toISOString() }).where(eq(customers.id, id)).run();
  return { name: row.name };
}

export function restoreCustomer(db: Db, now: Date, actor: AuthUser, id: number): { name: string } {
  const row = findRow(db, id);
  assertVisible(actor, row);
  if (!row.deletedAt) throw badRequest('客户不在回收站里');
  const clash = findCandidates(db, row.name, { excludeCustomerId: id }).find((c) => c.kind === 'exact');
  if (clash) {
    throw conflict(isManagerLike(actor) ? `已经有同名客户「${clash.name}」（归 ${clash.ownerName}），不能恢复` : '已经有同名客户，不能恢复');
  }
  db.update(customers).set({ deletedAt: null, updatedAt: now.toISOString() }).where(eq(customers.id, id)).run();
  return { name: row.name };
}

/** 彻底删除：连同报备和跟进一起删掉，审计记录保留。只有管理层和主管理员能做 */
export function purgeCustomer(db: Db, actor: AuthUser, id: number): { name: string } {
  const row = findRow(db, id);
  assertVisible(actor, row);
  if (!row.deletedAt) throw badRequest('只能彻底删除回收站里的客户');
  db.delete(customers).where(eq(customers.id, id)).run();
  return { name: row.name };
}

export function purgeExpiredCustomers(db: Db, now: Date): Array<{ id: number; name: string }> {
  const cutoff = new Date(now.getTime() - CUSTOMER_TRASH_DAYS * DAY_MS).toISOString();
  const expired = db
    .select({ id: customers.id, name: customers.name })
    .from(customers)
    .where(and(isNotNull(customers.deletedAt), lt(customers.deletedAt, cutoff)))
    .all();
  for (const row of expired) db.delete(customers).where(eq(customers.id, row.id)).run();
  return expired;
}

/** 单个客户的提醒周期（D8：只有管理层和主管理员能改）；null 表示跟随状态 */
export function setThreshold(db: Db, now: Date, id: number, weeks: number | null): { name: string; from: number | null; to: number | null } {
  const row = db.select().from(customers).where(eq(customers.id, id)).get();
  if (!row || row.deletedAt) throw notFound('客户不存在');
  db.update(customers).set({ thresholdWeeks: weeks, updatedAt: now.toISOString() }).where(eq(customers.id, id)).run();
  return { name: row.name, from: row.thresholdWeeks, to: weeks };
}

export interface TransferOutcome extends TransferResult {
  moved: Array<{ id: number; name: string; from: string; to: string }>;
}

/**
 * 离职交接：把客户批量转给另一位销售（第 10 节）。原归属人的报备显示“已转出”，
 * 时间线记一条“归属变更”（提醒从这天重新计时），转出、转入的销售各收到一条消息。
 */
export function transferCustomers(db: Db, now: Date, actor: AuthUser, customerIds: number[], toSalespersonId: number): TransferOutcome {
  const target = db.select().from(salespersons).where(eq(salespersons.id, toSalespersonId)).get();
  if (!target) throw badRequest('接收的销售不存在', { toSalespersonId: '接收的销售不存在' });
  if (!target.active) throw badRequest('不能转给已离职的销售', { toSalespersonId: '这位销售已离职' });
  const at = now.toISOString();
  const today = beijingDate(now);
  const result: TransferOutcome = { transferred: 0, skipped: [], moved: [] };

  for (const id of [...new Set(customerIds)]) {
    const row = findRow(db, id);
    if (!row || row.deletedAt) {
      result.skipped.push({ id, name: row?.name ?? `#${id}`, reason: '客户不存在或在回收站里' });
      continue;
    }
    if (row.ownerSalespersonId === target.id) {
      result.skipped.push({ id, name: row.name, reason: '已经归这位销售' });
      continue;
    }
    if (hasPendingCase(db, id)) {
      result.skipped.push({ id, name: row.name, reason: '有待裁定的冲突单，裁定后再转' });
      continue;
    }
    db.transaction(() => {
      db.update(customers).set({ ownerSalespersonId: target.id, updatedAt: at }).where(eq(customers.id, id)).run();
      db.update(claims)
        .set({ status: 'transferred', updatedAt: at })
        .where(and(eq(claims.customerId, id), eq(claims.salespersonId, row.ownerSalespersonId), eq(claims.status, 'valid')))
        .run();
      db.insert(followups)
        .values({
          customerId: id,
          kind: 'transferred',
          note: `由 ${row.ownerName} 转给 ${target.name}`,
          periodStart: today,
          periodType: 'day',
          source: 'system',
          authorUserId: actor.id,
          authorName: authorNameOf(actor),
          salespersonId: target.id,
          createdAt: at,
          updatedAt: at,
        })
        .run();
    });
    notify(db, now, [accountOf(db, row.ownerSalespersonId)], { kind: 'customer_out', customerId: id, body: `「${row.name}」已转给别的同事` });
    notify(db, now, [accountOf(db, target.id)], { kind: 'customer_in', customerId: id, body: `「${row.name}」已转到你名下` });
    result.transferred += 1;
    result.moved.push({ id, name: row.name, from: row.ownerName, to: target.name });
  }
  return result;
}
