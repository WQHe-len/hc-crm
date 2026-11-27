/**
 * 报备（规则文档 4.2、4.5）。手工新建报备按下表处理，任何入口都不能跳过：
 *
 * | 情况                     | 系统怎么做                                         |
 * |--------------------------|----------------------------------------------------|
 * | 没有同名，也没有疑似     | 新建客户，归属报备人，报备有效                     |
 * | 同名，归属人就是自己     | 不新建客户，记一次续报                             |
 * | 同名，归属别人           | 报备进入“待裁定”，开同名冲突单；客户仍归原归属人   |
 * | 疑似，相近的是自己的客户 | 先问“是同一家吗？”：是就续报，否就新建             |
 * | 疑似，相近的是别人的客户 | 新建客户，报备有效，同时开疑似冲突单               |
 *
 * 不会因为重复而拒绝保存：后报的照样记下来，只是进入待裁定。
 */
import { and, desc, eq } from 'drizzle-orm';
import {
  beijingDate,
  NEW_CUSTOMER_STATUS,
  normalizeName,
  parseBudget,
  type ClaimResult,
  type CreateClaimInput,
  type MyClaimRow,
  type NameCheckResult,
} from '@hc/shared';
import type { Db } from '../db/client';
import { claims, conflictCases, customerAliases, customers, distinctPairs, followups, followupStatuses, salespersons } from '../db/schema';
import { badRequest, conflict, notFound } from '../http/errors';
import type { AuthUser } from '../http/types';
import { findCandidates, type Candidate } from './matching';
import { authorNameOf } from '../followups/timeline';
import { accountOf, notify, superAdminIds } from './notify';
import { isManagerLike } from './scope';

interface Context {
  db: Db;
  now: Date;
  actor: AuthUser;
  /** 报备从哪来：手工（默认）、表格导入、周报导入。所有入口走同一套查重规则（第 1 节） */
  source?: 'manual' | 'table_import' | 'weekly_import';
}

/** 报备记在哪位销售名下：销售一律记本人；管理层、主管理员从名单里选，不能手打 */
function resolveSalesperson(db: Db, actor: AuthUser, salespersonId: number | undefined): { id: number; name: string } {
  if (actor.role === 'sales') {
    if (actor.salespersonId === null || actor.salespersonName === null) throw badRequest('这个账号没有绑定销售身份');
    return { id: actor.salespersonId, name: actor.salespersonName };
  }
  if (!salespersonId) throw badRequest('请选择销售', { salespersonId: '请选择销售' });
  const sp = db.select().from(salespersons).where(eq(salespersons.id, salespersonId)).get();
  if (!sp) throw badRequest('销售不存在', { salespersonId: '销售不存在' });
  if (!sp.active) throw badRequest('这位销售已离职，不能报备到他名下', { salespersonId: '这位销售已离职' });
  return { id: sp.id, name: sp.name };
}

function isTerminal(db: Db, statusKey: string | null): boolean {
  if (!statusKey) return false;
  return db.select({ t: followupStatuses.terminal }).from(followupStatuses).where(eq(followupStatuses.key, statusKey)).get()?.t ?? false;
}

function nowIso(ctx: Context) {
  return ctx.now.toISOString();
}

/** 实时查重（填写客户名时）。销售只看到三种状态；管理层和主管理员看到候选客户和归属人 */
export function checkName(db: Db, actor: AuthUser, name: string, salespersonId?: number): NameCheckResult {
  const candidates = findCandidates(db, name);
  const mine = actor.role === 'sales' ? actor.salespersonId : (salespersonId ?? null);
  const ownExact = candidates.find((c) => c.kind === 'exact' && c.ownerSalespersonId === mine);
  const ownSimilar = candidates.find((c) => c.kind === 'similar' && c.ownerSalespersonId === mine);
  const others = candidates.filter((c) => c.ownerSalespersonId !== mine);
  const level: NameCheckResult['level'] = ownExact
    ? 'none'
    : others.some((c) => c.kind === 'exact')
      ? 'conflict'
      : others.length > 0
        ? 'similar'
        : 'none';
  const ownMatch = ownExact ?? (level === 'conflict' ? undefined : ownSimilar);
  const result: NameCheckResult = {
    level,
    own: ownMatch ? { id: ownMatch.customerId, name: ownMatch.name, kind: ownMatch.kind } : null,
  };
  if (isManagerLike(actor)) {
    result.candidates = candidates.slice(0, 8).map((c) => ({
      customerId: c.customerId,
      name: c.name,
      matchedName: c.matchedName,
      ownerName: c.ownerName,
      kind: c.kind,
    }));
  }
  return result;
}

export function submitClaim(
  db: Db,
  now: Date,
  actor: AuthUser,
  input: CreateClaimInput,
  options: { source?: Context['source'] } = {},
): ClaimResult {
  const ctx: Context = { db, now, actor, ...(options.source ? { source: options.source } : {}) };
  const sp = resolveSalesperson(db, actor, input.salespersonId);
  const today = beijingDate(now);
  const reportedOn = input.reportedOn ?? today;
  if (reportedOn > today) throw badRequest('报备日期不能晚于今天', { reportedOn: '报备日期不能晚于今天' });
  const name = input.customerName.trim();
  if (!normalizeName(name)) throw badRequest('客户名称不能只有标点和空格', { customerName: '客户名称不能只有标点和空格' });
  const budget = parseBudget(input.budget ?? '');
  const base = { sp, reportedOn, budget, notes: input.notes ?? '' };
  const whose = actor.role === 'sales' ? '你' : sp.name;

  const candidates = findCandidates(db, name);
  const exact = candidates.find((c) => c.kind === 'exact');
  if (exact) {
    if (exact.ownerSalespersonId === sp.id) {
      renew(ctx, exact.customerId, base);
      return { outcome: 'renewed', message: `这是${whose}已有的客户，已记一次续报`, customerId: exact.customerId };
    }
    const existing = db
      .select({ id: claims.id })
      .from(claims)
      .where(and(eq(claims.customerId, exact.customerId), eq(claims.salespersonId, sp.id), eq(claims.status, 'pending')))
      .get();
    if (existing) return { outcome: 'already_pending', message: '已经报备过这个客户，正在等主管理员裁定' };
    openSameNameConflict(ctx, exact, base);
    return { outcome: 'pending', message: '已有人报备，已提交主管理员裁定' };
  }

  const similar = candidates.filter((c) => c.kind === 'similar');
  const own = similar.find((c) => c.ownerSalespersonId === sp.id);
  if (own) {
    if (input.sameAsCustomerId === undefined) {
      return {
        outcome: 'confirm_same',
        message: `可能是${whose}已有的「${own.name}」，是同一家吗？`,
        candidate: { id: own.customerId, name: own.name },
      };
    }
    if (input.sameAsCustomerId !== null) {
      const chosen = similar.find((c) => c.customerId === input.sameAsCustomerId && c.ownerSalespersonId === sp.id);
      if (!chosen) throw badRequest('选择的客户不对，请重新提交');
      renew(ctx, chosen.customerId, base, name);
      return { outcome: 'renewed', message: `已记为「${chosen.name}」的一次续报，新写法存为曾用名`, customerId: chosen.customerId };
    }
  }

  const other = similar.find((c) => c.ownerSalespersonId !== sp.id);
  const customerId = createCustomer(ctx, name, base, {
    distinctFrom: input.sameAsCustomerId === null && own ? own.customerId : undefined,
    similarTo: other,
  });
  return other
    ? { outcome: 'created_similar', message: '已保存。发现名称相近的记录，主管理员会确认', customerId }
    : { outcome: 'created', message: '已保存', customerId };
}

interface ClaimBase {
  sp: { id: number; name: string };
  reportedOn: string;
  budget: { amount: number | null; note: string };
  notes: string;
}

function claimValues(ctx: Context, customerId: number, base: ClaimBase) {
  return {
    customerId,
    salespersonId: base.sp.id,
    reportedOn: base.reportedOn,
    enteredAt: nowIso(ctx),
    source: ctx.source ?? ('manual' as const),
    budgetAmount: base.budget.amount,
    budgetNote: base.budget.note,
    notes: base.notes,
    createdByUserId: ctx.actor.id,
    createdAt: nowIso(ctx),
    updatedAt: nowIso(ctx),
  };
}

function systemFollowup(ctx: Context, customerId: number, ownerId: number, entry: { kind: 'created' | 'renewed'; statusKey: string | null; note: string; on: string }) {
  return {
    customerId,
    kind: entry.kind,
    statusKey: entry.statusKey,
    note: entry.note,
    periodStart: entry.on,
    periodType: 'day' as const,
    source: 'system' as const,
    authorUserId: ctx.actor.id,
    authorName: authorNameOf(ctx.actor),
    salespersonId: ownerId,
    createdAt: nowIso(ctx),
    updatedAt: nowIso(ctx),
  };
}

/** 续报：不改报备日期；客户是终止状态（已成交、暂缓、已流失）时，回到“新增客户”重新进入跟进和提醒 */
function renew(ctx: Context, customerId: number, base: ClaimBase, aliasName?: string): void {
  const { db } = ctx;
  const customer = db.select().from(customers).where(eq(customers.id, customerId)).get();
  if (!customer) throw notFound('客户不存在');
  const restart = isTerminal(db, customer.currentStatusKey);
  db.transaction(() => {
    db.insert(claims).values({ ...claimValues(ctx, customerId, base), kind: 'renew', status: 'valid' }).run();
    db.insert(followups)
      .values(
        systemFollowup(ctx, customerId, customer.ownerSalespersonId, {
          kind: 'renewed',
          statusKey: restart ? NEW_CUSTOMER_STATUS : null,
          note: restart ? '续报，重新开始跟进' : '续报',
          // 重新开始跟进的这一条记在今天：它是最新一条有状态的跟进，提醒也从今天重新计时
          on: restart ? beijingDate(ctx.now) : base.reportedOn,
        }),
      )
      .run();
    db.update(customers)
      .set({ currentStatusKey: restart ? NEW_CUSTOMER_STATUS : customer.currentStatusKey, updatedAt: nowIso(ctx) })
      .where(eq(customers.id, customerId))
      .run();
    if (aliasName) addAliasIfNew(db, nowIso(ctx), customerId, customer.nameNorm, aliasName);
  });
}

export function addAliasIfNew(db: Db, at: string, customerId: number, customerNorm: string, aliasName: string): void {
  const aliasNorm = normalizeName(aliasName);
  if (!aliasNorm || aliasNorm === customerNorm) return;
  const exists = db
    .select({ id: customerAliases.id })
    .from(customerAliases)
    .where(and(eq(customerAliases.customerId, customerId), eq(customerAliases.aliasNorm, aliasNorm)))
    .get();
  if (!exists) db.insert(customerAliases).values({ customerId, alias: aliasName.trim(), aliasNorm, createdAt: at }).run();
}

function createCustomer(
  ctx: Context,
  name: string,
  base: ClaimBase,
  links: { distinctFrom?: number | undefined; similarTo?: Candidate | undefined },
): number {
  const { db } = ctx;
  let created: { customerId: number; caseId: number | null };
  try {
    created = db.transaction(() => {
      const customer = db
        .insert(customers)
        .values({
          name,
          nameNorm: normalizeName(name),
          ownerSalespersonId: base.sp.id,
          firstReportedOn: base.reportedOn,
          budgetAmount: base.budget.amount,
          budgetNote: base.budget.note,
          notes: base.notes,
          currentStatusKey: NEW_CUSTOMER_STATUS,
          createdByUserId: ctx.actor.id,
          createdAt: nowIso(ctx),
          updatedAt: nowIso(ctx),
        })
        .returning({ id: customers.id })
        .get();
      const claim = db
        .insert(claims)
        .values({ ...claimValues(ctx, customer.id, base), kind: 'first', status: 'valid' })
        .returning({ id: claims.id })
        .get();
      db.insert(followups)
        .values(
          systemFollowup(ctx, customer.id, base.sp.id, { kind: 'created', statusKey: NEW_CUSTOMER_STATUS, note: '报备建档', on: base.reportedOn }),
        )
        .run();
      if (links.distinctFrom) {
        const [a, b] = [customer.id, links.distinctFrom].sort((x, y) => x - y) as [number, number];
        db.insert(distinctPairs).values({ customerAId: a, customerBId: b, createdAt: nowIso(ctx) }).onConflictDoNothing().run();
      }
      let caseId: number | null = null;
      if (links.similarTo) {
        caseId = db
          .insert(conflictCases)
          .values({
            kind: 'similar',
            customerId: customer.id,
            otherCustomerId: links.similarTo.customerId,
            holderSalespersonId: links.similarTo.ownerSalespersonId,
            claimantSalespersonId: base.sp.id,
            status: 'pending',
            openedAt: nowIso(ctx),
            updatedAt: nowIso(ctx),
          })
          .returning({ id: conflictCases.id })
          .get().id;
        db.update(claims).set({ caseId }).where(eq(claims.id, claim.id)).run();
      }
      return { customerId: customer.id, caseId };
    });
  } catch (err) {
    if (err instanceof Error && /UNIQUE constraint failed: customers\.name_norm/.test(err.message)) {
      throw conflict('刚刚有人报备了同名客户，请再提交一次');
    }
    throw err;
  }

  if (links.similarTo && created.caseId !== null) {
    const other = links.similarTo;
    notify(db, ctx.now, superAdminIds(db), {
      kind: 'case_opened',
      caseId: created.caseId,
      customerId: created.customerId,
      body: `新的冲突单：「${name}」和「${other.name}」名称相近`,
    });
    notify(db, ctx.now, [accountOf(db, base.sp.id)], {
      kind: 'case_opened',
      caseId: created.caseId,
      customerId: created.customerId,
      body: `你报备的「${name}」和已有客户名称相近，主管理员会确认`,
    });
    notify(db, ctx.now, [accountOf(db, other.ownerSalespersonId)], {
      kind: 'case_opened',
      caseId: created.caseId,
      customerId: other.customerId,
      body: `有新报备的客户和你名下的「${other.name}」名称相近，主管理员会确认`,
    });
  }
  return created.customerId;
}

function openSameNameConflict(ctx: Context, exact: Candidate, base: ClaimBase): void {
  const { db } = ctx;
  const caseId = db.transaction(() => {
    const id = db
      .insert(conflictCases)
      .values({
        kind: 'same_name',
        customerId: exact.customerId,
        holderSalespersonId: exact.ownerSalespersonId,
        claimantSalespersonId: base.sp.id,
        status: 'pending',
        openedAt: nowIso(ctx),
        updatedAt: nowIso(ctx),
      })
      .returning({ id: conflictCases.id })
      .get().id;
    db.insert(claims).values({ ...claimValues(ctx, exact.customerId, base), kind: 'conflict', status: 'pending', caseId: id }).run();
    return id;
  });
  notify(db, ctx.now, superAdminIds(db), {
    kind: 'case_opened',
    caseId,
    customerId: exact.customerId,
    body: `新的冲突单：「${exact.name}」同名撞单`,
  });
  notify(db, ctx.now, [accountOf(db, base.sp.id)], {
    kind: 'case_opened',
    caseId,
    body: `你报备的「${exact.name}」已经有人报备，已提交主管理员裁定`,
  });
  notify(db, ctx.now, [accountOf(db, exact.ownerSalespersonId)], {
    kind: 'case_opened',
    caseId,
    customerId: exact.customerId,
    body: `有人报备了你名下的「${exact.name}」，已提交主管理员裁定`,
  });
}

/** 撤回自己“待裁定”的报备，对应的冲突单随之关闭（4.5） */
export function withdrawClaim(db: Db, now: Date, actor: AuthUser, claimId: number): { customerName: string } {
  const row = db
    .select({ claim: claims, customerName: customers.name })
    .from(claims)
    .innerJoin(customers, eq(customers.id, claims.customerId))
    .where(eq(claims.id, claimId))
    .get();
  if (!row || (actor.role === 'sales' && row.claim.salespersonId !== actor.salespersonId)) throw notFound('报备不存在');
  if (row.claim.status !== 'pending') throw badRequest('只有待裁定的报备可以撤回');
  db.transaction(() => {
    db.update(claims).set({ status: 'withdrawn', updatedAt: now.toISOString() }).where(eq(claims.id, claimId)).run();
    if (row.claim.caseId !== null) {
      db.update(conflictCases)
        .set({ status: 'withdrawn', updatedAt: now.toISOString() })
        .where(and(eq(conflictCases.id, row.claim.caseId), eq(conflictCases.status, 'pending')))
        .run();
    }
  });
  return { customerName: row.customerName };
}

/** 销售的“报备记录”：本人所有报备和状态，附主管理员写的销售可见说明 */
export function myClaims(db: Db, actor: AuthUser): MyClaimRow[] {
  if (actor.salespersonId === null) return [];
  return db
    .select({ claim: claims, customerName: customers.name, publicNote: conflictCases.publicNote })
    .from(claims)
    .innerJoin(customers, eq(customers.id, claims.customerId))
    .leftJoin(conflictCases, eq(conflictCases.id, claims.caseId))
    .where(eq(claims.salespersonId, actor.salespersonId))
    .orderBy(desc(claims.enteredAt), desc(claims.id))
    .all()
    .map((r) => ({
      id: r.claim.id,
      customerName: r.customerName,
      kind: r.claim.kind,
      status: r.claim.status,
      reportedOn: r.claim.reportedOn,
      enteredAt: r.claim.enteredAt,
      publicNote: r.publicNote ?? '',
      canWithdraw: r.claim.status === 'pending',
      caseId: r.claim.status === 'pending' ? r.claim.caseId : null,
    }));
}
