/**
 * 查重：拿一个客户名去和所有未删除的客户（含曾用名）比对（规则文档 4.1）。
 * 同名优先；疑似按相似度从高到低。已经裁定为“不是同一客户”的两个客户，不再互相提示疑似。
 */
import { eq, isNull, or } from 'drizzle-orm';
import { matchNames, normalizeName, similarity } from '@hc/shared';
import type { Db } from '../db/client';
import { customerAliases, customers, distinctPairs, salespersons } from '../db/schema';

export interface Candidate {
  customerId: number;
  name: string;
  /** 命中的是哪个名字（客户名或曾用名） */
  matchedName: string;
  ownerSalespersonId: number;
  ownerName: string;
  kind: 'exact' | 'similar';
  score: number;
}

export function findCandidates(db: Db, rawName: string, options: { excludeCustomerId?: number } = {}): Candidate[] {
  const norm = normalizeName(rawName);
  if (!norm) return [];
  const rows = db
    .select({
      id: customers.id,
      name: customers.name,
      nameNorm: customers.nameNorm,
      ownerId: customers.ownerSalespersonId,
      ownerName: salespersons.name,
    })
    .from(customers)
    .innerJoin(salespersons, eq(salespersons.id, customers.ownerSalespersonId))
    .where(isNull(customers.deletedAt))
    .all();
  const aliases = db
    .select({ customerId: customerAliases.customerId, alias: customerAliases.alias, aliasNorm: customerAliases.aliasNorm })
    .from(customerAliases)
    .innerJoin(customers, eq(customers.id, customerAliases.customerId))
    .where(isNull(customers.deletedAt))
    .all();

  const excluded = options.excludeCustomerId;
  const distinct = new Set<number>();
  if (excluded) {
    for (const p of db
      .select()
      .from(distinctPairs)
      .where(or(eq(distinctPairs.customerAId, excluded), eq(distinctPairs.customerBId, excluded)))
      .all()) {
      distinct.add(p.customerAId === excluded ? p.customerBId : p.customerAId);
    }
  }

  const result: Candidate[] = [];
  for (const row of rows) {
    if (row.id === excluded) continue;
    const names = [
      { name: row.name, norm: row.nameNorm },
      ...aliases.filter((a) => a.customerId === row.id).map((a) => ({ name: a.alias, norm: a.aliasNorm })),
    ];
    let best: Candidate | null = null;
    for (const n of names) {
      const kind = matchNames(norm, n.norm);
      if (!kind) continue;
      if (kind === 'similar' && distinct.has(row.id)) continue;
      const score = kind === 'exact' ? 1 : similarity(norm, n.norm);
      const better =
        !best || (kind === 'exact' && best.kind !== 'exact') || (kind === best.kind && score > best.score);
      if (better) {
        best = {
          customerId: row.id,
          name: row.name,
          matchedName: n.name,
          ownerSalespersonId: row.ownerId,
          ownerName: row.ownerName,
          kind,
          score,
        };
      }
    }
    if (best) result.push(best);
  }
  return result.sort((a, b) => (a.kind === b.kind ? b.score - a.score : a.kind === 'exact' ? -1 : 1));
}
