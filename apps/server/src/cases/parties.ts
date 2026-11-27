/**
 * 冲突单的当事双方：原归属人（holder）和新报备人（claimant）。
 * 开单时记在冲突单上；更早开的单没记，就按现在的数据推出来。
 * 这里只依赖表结构，客户模块和裁定模块都从这里取。
 */
import { and, asc, eq, inArray, or } from 'drizzle-orm';
import type { Db } from '../db/client';
import { claims, conflictCases, customers } from '../db/schema';
import type { AuthUser } from '../http/types';

type CaseRow = typeof conflictCases.$inferSelect;

export interface Parties {
  holder: number | null;
  claimant: number | null;
}

function ownerOf(db: Db, customerId: number | null): number | null {
  if (customerId === null) return null;
  return db.select({ owner: customers.ownerSalespersonId }).from(customers).where(eq(customers.id, customerId)).get()?.owner ?? null;
}

export function partiesOf(db: Db, c: CaseRow): Parties {
  let holder = c.holderSalespersonId;
  let claimant = c.claimantSalespersonId;
  if (c.kind === 'same_name') {
    holder ??= ownerOf(db, c.customerId);
    claimant ??= db.select({ sp: claims.salespersonId }).from(claims).where(eq(claims.caseId, c.id)).orderBy(asc(claims.id)).get()?.sp ?? null;
  } else {
    holder ??= ownerOf(db, c.otherCustomerId);
    claimant ??= ownerOf(db, c.customerId);
  }
  return { holder, claimant };
}

export function isParty(actor: AuthUser, parties: Parties): boolean {
  return actor.salespersonId !== null && (actor.salespersonId === parties.holder || actor.salespersonId === parties.claimant);
}

/** 这个客户上、当前销售是当事人的待裁定冲突单（用来让当事销售写说明） */
export function pendingCaseForParty(db: Db, actor: AuthUser, customerId: number): number | null {
  if (actor.role !== 'sales') return null;
  const pending = db
    .select()
    .from(conflictCases)
    .where(and(inArray(conflictCases.status, ['pending']), or(eq(conflictCases.customerId, customerId), eq(conflictCases.otherCustomerId, customerId))))
    .orderBy(asc(conflictCases.openedAt), asc(conflictCases.id))
    .all();
  return pending.find((c) => isParty(actor, partiesOf(db, c)))?.id ?? null;
}
