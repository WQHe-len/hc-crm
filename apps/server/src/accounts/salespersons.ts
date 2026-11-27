/**
 * 销售身份与简称（规则文档 3.2、D11）。只有主管理员能维护。
 * - 客户归属记在销售身份上；销售账号绑定一个销售身份。
 * - 简称（如“海潮”）全库唯一，导入周报时用来认销售；简称不能和别人的姓名重复，免得认错人。
 * - 设为离职前，名下客户必须先全部转出。
 */
import { and, asc, count, desc, eq, isNotNull, isNull, ne } from 'drizzle-orm';
import type { SalespersonRow } from '@hc/shared';
import type { Db } from '../db/client';
import { customers, salespersonAliases, salespersons, users } from '../db/schema';
import { badRequest, conflict, notFound } from '../http/errors';
import { customerCountOf } from './accounts';

export function listSalespersons(db: Db): SalespersonRow[] {
  const people = db.select().from(salespersons).orderBy(desc(salespersons.active), asc(salespersons.id)).all();
  const aliases = db.select().from(salespersonAliases).orderBy(asc(salespersonAliases.id)).all();
  const counts = db
    .select({ salespersonId: customers.ownerSalespersonId, n: count() })
    .from(customers)
    .where(isNull(customers.deletedAt))
    .groupBy(customers.ownerSalespersonId)
    .all();
  const accounts = db
    .select({ id: users.id, username: users.username, salespersonId: users.salespersonId })
    .from(users)
    .where(and(isNull(users.deletedAt), isNotNull(users.salespersonId)))
    .all();
  return people.map((p) => {
    const account = accounts.find((a) => a.salespersonId === p.id);
    return {
      id: p.id,
      name: p.name,
      active: p.active,
      aliases: aliases.filter((a) => a.salespersonId === p.id).map((a) => ({ id: a.id, alias: a.alias })),
      customerCount: counts.find((c) => c.salespersonId === p.id)?.n ?? 0,
      account: account ? { id: account.id, username: account.username } : null,
    };
  });
}

function findSalesperson(db: Db, id: number) {
  const sp = db.select().from(salespersons).where(eq(salespersons.id, id)).get();
  if (!sp) throw notFound('销售身份不存在');
  return sp;
}

/** 姓名不能和已有的姓名或简称重复 */
function ensureNameFree(db: Db, name: string, exceptId?: number): void {
  const sameName = db
    .select({ id: salespersons.id })
    .from(salespersons)
    .where(and(eq(salespersons.name, name), exceptId ? ne(salespersons.id, exceptId) : undefined))
    .get();
  if (sameName) throw conflict('已经有这位销售了', { name: '已经有这位销售了' });
  const asAlias = db
    .select({ owner: salespersons.name })
    .from(salespersonAliases)
    .innerJoin(salespersons, eq(salespersons.id, salespersonAliases.salespersonId))
    .where(eq(salespersonAliases.alias, name))
    .get();
  if (asAlias) throw conflict(`“${name}”已经是 ${asAlias.owner} 的简称`, { name: `已经是 ${asAlias.owner} 的简称` });
}

export function createSalesperson(db: Db, now: Date, name: string): { id: number; name: string } {
  ensureNameFree(db, name);
  const nowIso = now.toISOString();
  return db
    .insert(salespersons)
    .values({ name, createdAt: nowIso, updatedAt: nowIso })
    .returning({ id: salespersons.id, name: salespersons.name })
    .get();
}

export function updateSalesperson(
  db: Db,
  now: Date,
  id: number,
  input: { name?: string | undefined; active?: boolean | undefined },
): { name: string; changes: Record<string, { from: unknown; to: unknown }>; warning?: string } {
  const sp = findSalesperson(db, id);
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  if (input.name !== undefined && input.name !== sp.name) {
    ensureNameFree(db, input.name, id);
    changes.name = { from: sp.name, to: input.name };
  }
  let warning: string | undefined;
  if (input.active !== undefined && input.active !== sp.active) {
    if (!input.active) {
      const n = customerCountOf(db, id);
      if (n > 0) throw conflict(`${sp.name} 名下还有 ${n} 个客户，先在客户页把客户转给别人，再设为离职`);
      const account = db
        .select({ username: users.username, active: users.active })
        .from(users)
        .where(and(eq(users.salespersonId, id), isNull(users.deletedAt)))
        .get();
      if (account?.active) warning = `绑定的账号 ${account.username} 还能登录，需要的话到“账号”里停用`;
    }
    changes.active = { from: sp.active, to: input.active };
  }
  if (Object.keys(changes).length > 0) {
    db.update(salespersons)
      .set({ name: input.name ?? sp.name, active: input.active ?? sp.active, updatedAt: now.toISOString() })
      .where(eq(salespersons.id, id))
      .run();
  }
  const name = input.name ?? sp.name;
  return warning ? { name, changes, warning } : { name, changes };
}

export function addAlias(db: Db, now: Date, salespersonId: number, alias: string): { id: number; alias: string; owner: string } {
  const sp = findSalesperson(db, salespersonId);
  if (alias === sp.name) throw badRequest('简称和姓名一样，不用加', { alias: '简称和姓名一样，不用加' });
  const nameClash = db.select({ id: salespersons.id }).from(salespersons).where(eq(salespersons.name, alias)).get();
  if (nameClash) throw conflict(`“${alias}”是另一位销售的姓名，不能当简称`, { alias: '是另一位销售的姓名' });
  const existing = db
    .select({ owner: salespersons.name })
    .from(salespersonAliases)
    .innerJoin(salespersons, eq(salespersons.id, salespersonAliases.salespersonId))
    .where(eq(salespersonAliases.alias, alias))
    .get();
  if (existing) throw conflict(`简称“${alias}”已经对应了 ${existing.owner}`, { alias: `已经对应了 ${existing.owner}` });
  const row = db
    .insert(salespersonAliases)
    .values({ alias, salespersonId, createdAt: now.toISOString() })
    .returning({ id: salespersonAliases.id, alias: salespersonAliases.alias })
    .get();
  return { ...row, owner: sp.name };
}

export function removeAlias(db: Db, salespersonId: number, aliasId: number): { alias: string; owner: string } {
  const sp = findSalesperson(db, salespersonId);
  const row = db
    .select()
    .from(salespersonAliases)
    .where(and(eq(salespersonAliases.id, aliasId), eq(salespersonAliases.salespersonId, salespersonId)))
    .get();
  if (!row) throw notFound('简称不存在');
  db.delete(salespersonAliases).where(eq(salespersonAliases.id, aliasId)).run();
  return { alias: row.alias, owner: sp.name };
}
