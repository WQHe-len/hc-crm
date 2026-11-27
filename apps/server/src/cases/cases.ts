/**
 * 冲突裁定（规则文档 4.3、4.4、6.5）。只有主管理员能打开冲突单和裁定（D3）；
 * 当事销售在待裁定期间可以在冲突单里写说明，只看得到自己写的。
 *
 * - 同名单：选定归属人（判给原归属人，新报备标为“未通过”；判给新报备人，客户转给他，原归属人的报备显示“已转出”）；
 *   同名但确实是两家，就给新报备人另建一个能区分开的客户。
 * - 疑似单：是同一家，两个客户合并成一个（留下建档早的），再选定归属人；不是同一家，关闭并记入“已确认不同”。
 * - 已裁定的可以重新打开改判，同样要写理由；每次裁定都写审计，全程留痕。
 */
import { and, asc, count, desc, eq, inArray, ne, or } from 'drizzle-orm';
import {
  beijingDate,
  diffDays,
  NEW_CUSTOMER_STATUS,
  normalizeName,
  type CaseDetail,
  type CaseHistoryEntry,
  type CaseListRow,
  type CaseNotesResponse,
  type CaseNoteView,
  type CaseOption,
  type CaseSide,
  type CasesSummary,
  type ClaimView,
  type DecideCaseInput,
  type SalespersonRef,
} from '@hc/shared';
import type { Db } from '../db/client';
import {
  auditEvents,
  caseNotes,
  claims,
  conflictCases,
  customerAliases,
  customers,
  distinctPairs,
  followupEdits,
  followups,
  notifications,
  salespersons,
} from '../db/schema';
import { listStatuses } from '../customers/customers';
import { findCandidates } from '../customers/matching';
import { accountOf, notify } from '../customers/notify';
import { refreshCustomerState } from '../followups/followups';
import { authorNameOf, timelineOf } from '../followups/timeline';
import { badRequest, conflict, notFound } from '../http/errors';
import type { AuthUser } from '../http/types';
import { isParty, partiesOf, type Parties } from './parties';

type CaseRow = typeof conflictCases.$inferSelect;
type CustomerRow = typeof customers.$inferSelect;
type ClaimRow = typeof claims.$inferSelect;
type Party = 'holder' | 'claimant';

function loadCase(db: Db, id: number): CaseRow {
  const c = db.select().from(conflictCases).where(eq(conflictCases.id, id)).get();
  if (!c) throw notFound('冲突单不存在');
  return c;
}

function customerRow(db: Db, id: number | null): CustomerRow | undefined {
  return id === null ? undefined : db.select().from(customers).where(eq(customers.id, id)).get();
}

function spRef(db: Db, id: number | null): SalespersonRef | null {
  if (id === null) return null;
  const sp = db.select({ id: salespersons.id, name: salespersons.name }).from(salespersons).where(eq(salespersons.id, id)).get();
  return sp ?? null;
}

function spName(db: Db, id: number | null): string {
  return spRef(db, id)?.name ?? '';
}

function daysBetween(fromIso: string, toDate: string): number {
  return Math.max(0, diffDays(toDate, beijingDate(new Date(fromIso))));
}

function listRow(db: Db, now: Date, c: CaseRow, parties: Parties): CaseListRow {
  const customer = customerRow(db, c.customerId);
  const other = customerRow(db, c.otherCustomerId);
  return {
    id: c.id,
    kind: c.kind,
    status: c.status,
    decision: c.decision,
    customer: customer ? { id: customer.id, name: customer.name } : null,
    otherCustomer: other ? { id: other.id, name: other.name } : null,
    holder: spRef(db, parties.holder),
    claimant: spRef(db, parties.claimant),
    awardedTo: spRef(db, c.awardedSalespersonId),
    openedAt: c.openedAt,
    decidedAt: c.decidedAt,
    waitingDays: daysBetween(c.openedAt, c.decidedAt ? beijingDate(new Date(c.decidedAt)) : beijingDate(now)),
  };
}

/** 待裁定：等得最久的在前；已裁定（含已排除、已撤回）：最近处理的在前 */
export function listCases(db: Db, now: Date, status: 'pending' | 'closed'): CaseListRow[] {
  const rows =
    status === 'pending'
      ? db.select().from(conflictCases).where(eq(conflictCases.status, 'pending')).orderBy(asc(conflictCases.openedAt), asc(conflictCases.id)).all()
      : db.select().from(conflictCases).where(ne(conflictCases.status, 'pending')).orderBy(desc(conflictCases.updatedAt), desc(conflictCases.id)).all();
  return rows.map((c) => listRow(db, now, c, partiesOf(db, c)));
}

export function casesSummary(db: Db): CasesSummary {
  return { pending: db.select({ n: count() }).from(conflictCases).where(eq(conflictCases.status, 'pending')).get()?.n ?? 0 };
}

/** 现在能做的裁定 */
function optionsOf(c: CaseRow): CaseOption[] {
  if (c.status === 'withdrawn') return [];
  if (c.kind === 'same_name') {
    if (c.status === 'pending') return ['award_holder', 'award_claimant', 'split'];
    // 另建客户以后已经是两个客户，不再改判
    return c.status === 'decided' ? ['award_holder', 'award_claimant'] : [];
  }
  if (c.status === 'pending') return ['merge_holder', 'merge_claimant', 'distinct'];
  // 合并以后只能改归属；确认不同以后可以改判为同一家
  return c.status === 'decided' ? ['award_holder', 'award_claimant'] : ['merge_holder', 'merge_claimant'];
}

function claimView(db: Db, cl: ClaimRow): ClaimView {
  return {
    id: cl.id,
    salesperson: spRef(db, cl.salespersonId) ?? { id: cl.salespersonId, name: '' },
    kind: cl.kind,
    status: cl.status,
    source: cl.source,
    reportedOn: cl.reportedOn,
    enteredAt: cl.enteredAt,
    budgetAmount: cl.budgetAmount,
    budgetNote: cl.budgetNote,
    notes: cl.notes,
    caseId: cl.caseId,
  };
}

/** 一方的报备：新报备人优先取挂在这张单上的那条；否则取这一方在相关客户上最早的报备 */
function claimOf(db: Db, c: CaseRow, party: Party, parties: Parties): ClaimRow | undefined {
  const sp = parties[party];
  if (sp === null) return undefined;
  if (party === 'claimant') {
    const linked = db.select().from(claims).where(and(eq(claims.caseId, c.id), eq(claims.salespersonId, sp))).orderBy(asc(claims.id)).get();
    if (linked) return linked;
  }
  const customerId = c.kind === 'similar' && party === 'holder' ? (c.otherCustomerId ?? c.customerId) : c.customerId;
  return db
    .select()
    .from(claims)
    .where(and(eq(claims.customerId, customerId), eq(claims.salespersonId, sp), ne(claims.status, 'withdrawn')))
    .orderBy(asc(claims.enteredAt), asc(claims.id))
    .get();
}

export function getCase(db: Db, now: Date, actor: AuthUser, id: number): CaseDetail {
  const c = loadCase(db, id);
  const parties = partiesOf(db, c);
  const statuses = new Map(listStatuses(db).map((s) => [s.key, s]));
  const claimsBySide = { holder: claimOf(db, c, 'holder', parties), claimant: claimOf(db, c, 'claimant', parties) };

  // 谁先报：看系统录入时间；有一方是旧系统迁移来的，就看报备日期（D4）
  const h = claimsBySide.holder;
  const k = claimsBySide.claimant;
  const legacy = h?.source === 'legacy' || k?.source === 'legacy';
  const keyOf = (cl: ClaimRow) => (legacy ? cl.reportedOn : cl.enteredAt);
  const firstSide: Party | null = h && k ? (keyOf(h) <= keyOf(k) ? 'holder' : 'claimant') : h ? 'holder' : k ? 'claimant' : null;

  const side = (party: Party): CaseSide => {
    const cl = claimsBySide[party];
    const fallbackId = party === 'holder' && c.kind === 'similar' ? (c.otherCustomerId ?? c.customerId) : c.customerId;
    const customer = customerRow(db, cl?.customerId ?? fallbackId);
    // 同名单里新报备人的报备挂在原归属人的客户上，跟进只在原归属人那一边显示
    const sharesHolderCustomer = c.kind === 'same_name' && party === 'claimant' && customer?.id === c.customerId;
    const recent =
      customer && !sharesHolderCustomer
        ? timelineOf(db, actor, customer, db.select().from(followups).where(eq(followups.customerId, customer.id)).all(), statuses).slice(0, 3)
        : [];
    return {
      role: party,
      salesperson: spRef(db, parties[party]),
      customer: customer ? { id: customer.id, name: customer.name, ownerName: spName(db, customer.ownerSalespersonId), deleted: customer.deletedAt !== null } : null,
      claim: cl ? claimView(db, cl) : null,
      first: firstSide === party,
      recentFollowups: recent,
    };
  };

  const notes: CaseNoteView[] = db
    .select()
    .from(caseNotes)
    .where(eq(caseNotes.caseId, id))
    .orderBy(asc(caseNotes.createdAt), asc(caseNotes.id))
    .all()
    .map((n) => ({ id: n.id, authorName: n.authorName, body: n.body, createdAt: n.createdAt, mine: n.authorUserId === actor.id }));

  const history: CaseHistoryEntry[] = db
    .select()
    .from(auditEvents)
    .where(and(eq(auditEvents.objectType, 'case'), eq(auditEvents.objectId, String(id)), inArray(auditEvents.action, ['case.open', 'case.decide'])))
    .orderBy(asc(auditEvents.at), asc(auditEvents.id))
    .all()
    .map((e) => ({ at: e.at, username: e.username, action: e.action as CaseHistoryEntry['action'], detail: e.detail ? (JSON.parse(e.detail) as unknown) : null }));

  const decidedBy = c.decidedByUserId !== null ? (history.filter((e) => e.action === 'case.decide').at(-1)?.username ?? null) : null;
  return {
    ...listRow(db, now, c, parties),
    internalNote: c.internalNote,
    publicNote: c.publicNote,
    decidedBy,
    holderSide: side('holder'),
    claimantSide: side('claimant'),
    notes,
    history,
    options: optionsOf(c),
  };
}

// ---------- 说明 ----------

function assertCanSeeNotes(actor: AuthUser, parties: Parties): void {
  // 不是当事人就当作不存在（2.3），不提示“无权限”
  if (actor.role !== 'super_admin' && !isParty(actor, parties)) throw notFound('冲突单不存在');
}

/** 主管理员看全部说明；当事销售只看自己写的（看不到对方是谁） */
export function caseNotesFor(db: Db, actor: AuthUser, id: number): CaseNotesResponse {
  const c = loadCase(db, id);
  assertCanSeeNotes(actor, partiesOf(db, c));
  const rows = db
    .select()
    .from(caseNotes)
    .where(actor.role === 'super_admin' ? eq(caseNotes.caseId, id) : and(eq(caseNotes.caseId, id), eq(caseNotes.authorUserId, actor.id)))
    .orderBy(asc(caseNotes.createdAt), asc(caseNotes.id))
    .all();
  return {
    notes: rows.map((n) => ({ id: n.id, authorName: n.authorName, body: n.body, createdAt: n.createdAt, mine: n.authorUserId === actor.id })),
    canWrite: actor.role === 'super_admin' || c.status === 'pending',
  };
}

export function addCaseNote(db: Db, now: Date, actor: AuthUser, id: number, body: string): { customerName: string } {
  const c = loadCase(db, id);
  assertCanSeeNotes(actor, partiesOf(db, c));
  if (actor.role !== 'super_admin' && c.status !== 'pending') throw badRequest('冲突单已经处理完，不能再写说明');
  db.insert(caseNotes).values({ caseId: id, authorUserId: actor.id, authorName: authorNameOf(actor), body, createdAt: now.toISOString() }).run();
  return { customerName: customerRow(db, c.customerId)?.name ?? '' };
}

// ---------- 裁定 ----------

interface DecideContext {
  db: Db;
  at: string;
  today: string;
  actor: AuthUser;
  c: CaseRow;
  parties: { holder: number; claimant: number };
}

export interface CustomerTransfer {
  id: number;
  name: string;
  from: string;
  to: string;
}

export interface DecideOutcome {
  caseId: number;
  customerName: string;
  option: CaseOption;
  redecide: boolean;
  previous: { status: string; decision: string | null; awardedTo: string | null };
  awardedTo: string | null;
  transfers: CustomerTransfer[];
  newCustomer?: { id: number; name: string };
  merged?: { keptId: number; keptName: string; removedName: string };
}

function optionFrom(input: DecideCaseInput): CaseOption {
  switch (input.action) {
    case 'award':
    case 'merge':
      if (!input.awardTo) throw badRequest('请选择判给谁', { awardTo: '请选择判给谁' });
      return `${input.action}_${input.awardTo}` as CaseOption;
    case 'split':
      return 'split';
    case 'distinct':
      return 'distinct';
  }
}

/**
 * 把客户判给一方：归属不同就转过去（时间线记“归属变更”，提醒重新计时）。
 * 双方在这个客户上的报备：拿到客户的一方有效；没拿到的，原归属人显示“已转出”，新报备人显示“未通过”。
 */
function applyOwner(ctx: DecideContext, customerId: number, winner: Party, transfers: CustomerTransfer[]): void {
  const { db, at, today, actor, c, parties } = ctx;
  const customer = customerRow(db, customerId);
  if (!customer) throw badRequest('客户已经不在了');
  if (customer.deletedAt) throw badRequest('客户在回收站里，先恢复再裁定');
  const winnerSp = parties[winner];
  const loser: Party = winner === 'holder' ? 'claimant' : 'holder';
  const loserSp = parties[loser];
  if (customer.ownerSalespersonId !== winnerSp) {
    const from = spName(db, customer.ownerSalespersonId);
    const to = spName(db, winnerSp);
    db.update(customers).set({ ownerSalespersonId: winnerSp, updatedAt: at }).where(eq(customers.id, customerId)).run();
    db.insert(followups)
      .values({
        customerId,
        kind: 'transferred',
        note: `冲突裁定：由 ${from} 转给 ${to}`,
        periodStart: today,
        periodType: 'day',
        source: 'system',
        authorUserId: actor.id,
        authorName: authorNameOf(actor),
        salespersonId: winnerSp,
        createdAt: at,
        updatedAt: at,
      })
      .run();
    transfers.push({ id: customerId, name: customer.name, from, to });
  }
  const related = db
    .select()
    .from(claims)
    .where(and(eq(claims.customerId, customerId), inArray(claims.salespersonId, [winnerSp, loserSp]), ne(claims.status, 'withdrawn')))
    .all()
    // 别的冲突单上的报备不动
    .filter((cl) => cl.caseId === null || cl.caseId === c.id);
  for (const cl of related) {
    const target = cl.salespersonId === winnerSp ? 'valid' : loser === 'holder' ? 'transferred' : 'rejected';
    if (cl.status !== target) db.update(claims).set({ status: target, updatedAt: at }).where(eq(claims.id, cl.id)).run();
  }
}

/** 同名但确实是两家：给新报备人另建一个能区分开的客户，报备挂过去，两个客户记入“已确认不同” */
function applySplit(ctx: DecideContext, newName: string): { id: number; name: string } {
  const { db, at, actor, c, parties } = ctx;
  const name = newName.trim();
  const norm = normalizeName(name);
  if (!norm) throw badRequest('客户名称不能只有标点和空格', { newName: '客户名称不能只有标点和空格' });
  const clash = findCandidates(db, name).find((x) => x.kind === 'exact');
  if (clash) {
    throw conflict(`这个名字和「${clash.name}」重名，换一个能区分开的名字（比如加上品牌或地区）`, { newName: '和已有客户重名' });
  }
  const claim = db.select().from(claims).where(and(eq(claims.caseId, c.id), eq(claims.salespersonId, parties.claimant))).orderBy(asc(claims.id)).get();
  if (!claim) throw badRequest('找不到新报备人的报备');
  const created = db
    .insert(customers)
    .values({
      name,
      nameNorm: norm,
      ownerSalespersonId: claim.salespersonId,
      firstReportedOn: claim.reportedOn,
      budgetAmount: claim.budgetAmount,
      budgetNote: claim.budgetNote,
      notes: claim.notes,
      currentStatusKey: NEW_CUSTOMER_STATUS,
      createdByUserId: actor.id,
      createdAt: at,
      updatedAt: at,
    })
    .returning({ id: customers.id })
    .get();
  db.update(claims).set({ customerId: created.id, status: 'valid', updatedAt: at }).where(eq(claims.id, claim.id)).run();
  db.insert(followups)
    .values({
      customerId: created.id,
      kind: 'created',
      statusKey: NEW_CUSTOMER_STATUS,
      note: '报备建档（冲突裁定：和已有客户不是同一家）',
      periodStart: claim.reportedOn,
      periodType: 'day',
      source: 'system',
      authorUserId: actor.id,
      authorName: authorNameOf(actor),
      salespersonId: claim.salespersonId,
      createdAt: at,
      updatedAt: at,
    })
    .run();
  const [a, b] = [c.customerId, created.id].sort((x, y) => x - y) as [number, number];
  db.insert(distinctPairs).values({ customerAId: a, customerBId: b, caseId: c.id, createdAt: at }).onConflictDoNothing().run();
  return { id: created.id, name };
}

/**
 * 合并两个客户（4.4）：留下建档较早的；跟进、报备、曾用名都并过去，被合并客户的名字存为曾用名。
 * 同一周两边各有一条周报导入的动向，合并成一条（内容拼接），并留修改记录。
 */
function applyMerge(ctx: DecideContext): { keptId: number; keptName: string; removedName: string } {
  const { db, at, actor, c } = ctx;
  const a = customerRow(db, c.customerId);
  const b = customerRow(db, c.otherCustomerId);
  if (!a || !b) throw badRequest('另一个客户已经不在了，不能合并');
  if (a.deletedAt || b.deletedAt) throw badRequest('有一个客户在回收站里，先恢复再合并');
  const [keep, remove] = a.createdAt < b.createdAt || (a.createdAt === b.createdAt && a.id < b.id) ? [a, b] : [b, a];
  const weekly = (customerId: number) =>
    db
      .select()
      .from(followups)
      .where(and(eq(followups.customerId, customerId), eq(followups.source, 'weekly_import'), eq(followups.kind, 'activity')))
      .all();

  const keepWeekly = new Map(weekly(keep.id).map((f) => [f.periodStart, f]));
  for (const f of weekly(remove.id)) {
    const same = keepWeekly.get(f.periodStart);
    if (!same) continue;
    const merged = !f.note || f.note === same.note ? same.note : same.note ? `${same.note}\n${f.note}` : f.note;
    if (merged !== same.note) {
      db.update(followups).set({ note: merged, editCount: same.editCount + 1, updatedAt: at }).where(eq(followups.id, same.id)).run();
      db.insert(followupEdits)
        .values({ followupId: same.id, field: 'note', oldValue: same.note, newValue: merged, editorUserId: actor.id, editorName: authorNameOf(actor), editedAt: at })
        .run();
    }
    db.delete(followups).where(eq(followups.id, f.id)).run();
  }
  db.update(followups).set({ customerId: keep.id }).where(eq(followups.customerId, remove.id)).run();
  db.update(claims).set({ customerId: keep.id }).where(eq(claims.customerId, remove.id)).run();

  const known = new Set(db.select({ n: customerAliases.aliasNorm }).from(customerAliases).where(eq(customerAliases.customerId, keep.id)).all().map((r) => r.n));
  known.add(keep.nameNorm);
  for (const al of db.select().from(customerAliases).where(eq(customerAliases.customerId, remove.id)).all()) {
    if (known.has(al.aliasNorm)) {
      db.delete(customerAliases).where(eq(customerAliases.id, al.id)).run();
    } else {
      db.update(customerAliases).set({ customerId: keep.id }).where(eq(customerAliases.id, al.id)).run();
      known.add(al.aliasNorm);
    }
  }
  if (!known.has(remove.nameNorm)) {
    db.insert(customerAliases).values({ customerId: keep.id, alias: remove.name, aliasNorm: remove.nameNorm, createdAt: at }).run();
  }

  // 这张单和别的单、已确认不同、消息里指向被合并客户的，都改指向留下的客户
  db.update(conflictCases).set({ customerId: keep.id, otherCustomerId: null, updatedAt: at }).where(eq(conflictCases.id, c.id)).run();
  db.update(conflictCases).set({ customerId: keep.id }).where(eq(conflictCases.customerId, remove.id)).run();
  db.update(conflictCases).set({ otherCustomerId: keep.id }).where(eq(conflictCases.otherCustomerId, remove.id)).run();
  // 合并以后变成“自己和自己”的冲突单（同一对客户开过两张单），一并关掉
  for (const dup of db.select().from(conflictCases).where(and(eq(conflictCases.customerId, keep.id), eq(conflictCases.otherCustomerId, keep.id))).all()) {
    const wasPending = dup.status === 'pending';
    db.update(conflictCases)
      .set({
        otherCustomerId: null,
        ...(wasPending ? { status: 'decided' as const, decision: 'merge' as const, internalNote: `随冲突单 #${c.id} 一起合并`, decidedByUserId: actor.id, decidedAt: at } : {}),
        updatedAt: at,
      })
      .where(eq(conflictCases.id, dup.id))
      .run();
  }
  for (const p of db.select().from(distinctPairs).where(or(eq(distinctPairs.customerAId, remove.id), eq(distinctPairs.customerBId, remove.id))).all()) {
    const otherId = p.customerAId === remove.id ? p.customerBId : p.customerAId;
    if (otherId === keep.id) continue;
    const [x, y] = [keep.id, otherId].sort((m, n) => m - n) as [number, number];
    db.insert(distinctPairs).values({ customerAId: x, customerBId: y, caseId: p.caseId, createdAt: at }).onConflictDoNothing().run();
  }
  db.update(notifications).set({ customerId: keep.id }).where(eq(notifications.customerId, remove.id)).run();

  // 客户信息：报备日期取早的；留下的客户没填的预算、提醒周期用另一个的；两边的备注都保留
  const notes = [...new Set([keep.notes, remove.notes].filter((n) => n.trim() !== ''))].join('\n');
  const keepHasBudget = keep.budgetAmount !== null || keep.budgetNote !== '';
  db.update(customers)
    .set({
      firstReportedOn: keep.firstReportedOn <= remove.firstReportedOn ? keep.firstReportedOn : remove.firstReportedOn,
      ...(keepHasBudget ? {} : { budgetAmount: remove.budgetAmount, budgetNote: remove.budgetNote }),
      thresholdWeeks: keep.thresholdWeeks ?? remove.thresholdWeeks,
      notes,
      updatedAt: at,
    })
    .where(eq(customers.id, keep.id))
    .run();
  db.delete(customers).where(eq(customers.id, remove.id)).run();
  refreshCustomerState(db, keep.id, at);
  return { keptId: keep.id, keptName: keep.name, removedName: remove.name };
}

/** 疑似单不是同一家：两个客户记入“已确认不同”，以后不再互相提示 */
function applyDistinct(ctx: DecideContext): void {
  const { db, at, c } = ctx;
  if (c.otherCustomerId === null) throw badRequest('另一个客户已经不在了');
  const [x, y] = [c.customerId, c.otherCustomerId].sort((m, n) => m - n) as [number, number];
  db.insert(distinctPairs).values({ customerAId: x, customerBId: y, caseId: c.id, createdAt: at }).onConflictDoNothing().run();
}

const INVALID_OPTION: Record<string, string> = {
  same_name: '同名单只能选定归属人，或者另建客户',
  similar: '疑似单只能合并或者确认不是同一家',
};

export function decideCase(db: Db, now: Date, actor: AuthUser, id: number, input: DecideCaseInput): DecideOutcome {
  const c = loadCase(db, id);
  if (c.status === 'withdrawn') throw badRequest('报备人已经撤回，这张冲突单已经关闭');
  const found = partiesOf(db, c);
  if (found.holder === null || found.claimant === null) throw badRequest('找不到这张冲突单的当事双方');
  const parties = { holder: found.holder, claimant: found.claimant };
  const option = optionFrom(input);
  const allowed = optionsOf(c);
  if (!allowed.includes(option)) {
    throw badRequest(allowed.length === 0 ? '这张冲突单已经另建客户，不能改判' : (INVALID_OPTION[c.kind] ?? '不能这样裁定'));
  }
  if (option === 'split' && !input.newName?.trim()) throw badRequest('请填写另建客户的名称', { newName: '请填写另建客户的名称' });

  const at = now.toISOString();
  const ctx: DecideContext = { db, at, today: beijingDate(now), actor, c, parties };
  const customerName = customerRow(db, c.customerId)?.name ?? '';
  const otherName = customerRow(db, c.otherCustomerId)?.name ?? '';
  const outcome: DecideOutcome = {
    caseId: id,
    customerName,
    option,
    redecide: c.status !== 'pending',
    previous: { status: c.status, decision: c.decision, awardedTo: c.awardedSalespersonId !== null ? spName(db, c.awardedSalespersonId) : null },
    awardedTo: null,
    transfers: [],
  };

  db.transaction(() => {
    let status: CaseRow['status'] = 'decided';
    let decision: NonNullable<CaseRow['decision']>;
    let awarded: number | null = null;
    switch (option) {
      case 'award_holder':
      case 'award_claimant': {
        const winner: Party = option === 'award_holder' ? 'holder' : 'claimant';
        applyOwner(ctx, c.customerId, winner, outcome.transfers);
        decision = c.kind === 'similar' ? 'merge' : winner === 'holder' ? 'keep_owner' : 'transfer';
        awarded = parties[winner];
        break;
      }
      case 'split':
        outcome.newCustomer = applySplit(ctx, input.newName ?? '');
        status = 'dismissed';
        decision = 'distinct';
        break;
      case 'merge_holder':
      case 'merge_claimant': {
        const winner: Party = option === 'merge_holder' ? 'holder' : 'claimant';
        outcome.merged = applyMerge(ctx);
        applyOwner(ctx, outcome.merged.keptId, winner, outcome.transfers);
        decision = 'merge';
        awarded = parties[winner];
        break;
      }
      case 'distinct':
        applyDistinct(ctx);
        status = 'dismissed';
        decision = 'distinct';
        break;
    }
    db.update(conflictCases)
      .set({
        status,
        decision,
        awardedSalespersonId: awarded,
        internalNote: input.internalNote,
        publicNote: input.publicNote ?? '',
        decidedByUserId: actor.id,
        decidedAt: at,
        holderSalespersonId: parties.holder,
        claimantSalespersonId: parties.claimant,
        updatedAt: at,
      })
      .where(eq(conflictCases.id, id))
      .run();
    outcome.awardedTo = awarded !== null ? spName(db, awarded) : null;
  });

  notifyDecision(db, now, c, parties, outcome, { customerName, otherName, publicNote: input.publicNote ?? '' });
  return outcome;
}

/**
 * 裁定和改判之后，把结果发给当事双方（4.3）：不写对方是谁；有“销售可见说明”就附在后面。管理层不收。
 * 疑似单里，customer 是新报备人的客户，otherCustomer 是原归属人的客户。
 */
function notifyDecision(
  db: Db,
  now: Date,
  c: CaseRow,
  parties: { holder: number; claimant: number },
  outcome: DecideOutcome,
  names: { customerName: string; otherName: string; publicNote: string },
): void {
  const prefix = outcome.redecide ? '改判：' : '';
  const suffix = names.publicNote ? `。说明：${names.publicNote}` : '';
  const send = (party: Party, body: string, customerId?: number) =>
    notify(db, now, [accountOf(db, parties[party])], {
      kind: 'case_decided',
      caseId: c.id,
      ...(customerId !== undefined ? { customerId } : {}),
      body: `${prefix}${body}${suffix}`,
    });
  const name = names.customerName;
  const claimantCustomer = names.customerName;
  const holderCustomer = names.otherName;
  const kept = outcome.merged;
  switch (outcome.option) {
    case 'award_holder':
      if (c.kind === 'same_name') {
        send('holder', `「${name}」的撞单已裁定：客户仍归你`, c.customerId);
        send('claimant', `你报备的「${name}」未通过`);
      } else {
        send('holder', `「${name}」的归属已裁定：客户归你`, c.customerId);
        send('claimant', `「${name}」的归属已裁定：客户归别的同事`);
      }
      break;
    case 'award_claimant':
      if (c.kind === 'same_name') {
        send('claimant', `你报备的「${name}」已判给你`, c.customerId);
        send('holder', `「${name}」的撞单已裁定：客户已转给别的同事`);
      } else {
        send('claimant', `「${name}」的归属已裁定：客户归你`, c.customerId);
        send('holder', `「${name}」的归属已裁定：客户归别的同事`);
      }
      break;
    case 'split':
      send('claimant', `你报备的「${name}」和已有客户不是同一家，已为你另建客户「${outcome.newCustomer?.name ?? ''}」`, outcome.newCustomer?.id);
      send('holder', `有人报备的「${name}」已确认和你名下的客户不是同一家，客户仍归你`, c.customerId);
      break;
    case 'merge_holder':
      send('holder', `「${holderCustomer}」和名称相近的「${claimantCustomer}」是同一家，已合并到你名下`, kept?.keptId);
      send('claimant', `你名下的「${claimantCustomer}」和已有客户是同一家，已合并，客户归别的同事`);
      break;
    case 'merge_claimant':
      send('claimant', `「${claimantCustomer}」和已有客户是同一家，已合并到你名下（合并后叫「${kept?.keptName ?? claimantCustomer}」）`, kept?.keptId);
      send('holder', `你名下的「${holderCustomer}」和名称相近的客户是同一家，已合并，客户转给了别的同事`);
      break;
    case 'distinct':
      send('claimant', `你名下的「${claimantCustomer}」已确认和已有客户不是同一家，照常跟进`, c.customerId);
      send('holder', `有客户和你名下的「${holderCustomer}」名称相近，已确认不是同一家`, c.otherCustomerId ?? undefined);
      break;
  }
}
