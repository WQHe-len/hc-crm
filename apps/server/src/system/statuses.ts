/**
 * 跟进状态与提醒（规则文档 6.6、第 7 节，只有主管理员）：
 * 改默认提醒周期和排序、新增自定义状态（比如“待签约”）、删除没用过的自定义状态。
 * 内置状态不能删、不能改名；被用过的自定义状态也不能删。改了默认周期，没有单独设置周期的客户马上按新周期算。
 */
import { count, eq, isNotNull, isNull, and, sql } from 'drizzle-orm';
import { CUSTOM_TONES, type AdminStatusRow, type CreateStatusInput, type UpdateStatusInput } from '@hc/shared';
import type { Db } from '../db/client';
import { customers, followups, followupStatuses } from '../db/schema';
import { listStatuses } from '../customers/customers';
import { badRequest, conflict, notFound } from '../http/errors';

const clean = (s: string) => s.normalize('NFKC').replace(/\s+/g, '');

export function listAdminStatuses(db: Db): AdminStatusRow[] {
  const statuses = listStatuses(db);
  const counts = new Map<string, { total: number; following: number }>();
  for (const r of db
    .select({ key: customers.currentStatusKey, following: sql<number>`sum(case when ${customers.thresholdWeeks} is null then 1 else 0 end)`, total: count() })
    .from(customers)
    .where(and(isNull(customers.deletedAt), isNotNull(customers.currentStatusKey)))
    .groupBy(customers.currentStatusKey)
    .all()) {
    if (r.key) counts.set(r.key, { total: r.total, following: Number(r.following ?? 0) });
  }
  const used = new Set<string>([
    ...db.selectDistinct({ key: followups.statusKey }).from(followups).where(isNotNull(followups.statusKey)).all().map((r) => r.key as string),
    ...db.selectDistinct({ key: customers.currentStatusKey }).from(customers).where(isNotNull(customers.currentStatusKey)).all().map((r) => r.key as string),
  ]);
  return statuses.map((s) => ({
    ...s,
    customerCount: counts.get(s.key)?.total ?? 0,
    followingCount: counts.get(s.key)?.following ?? 0,
    used: used.has(s.key),
  }));
}

function find(db: Db, key: string) {
  const row = db.select().from(followupStatuses).where(eq(followupStatuses.key, key)).get();
  if (!row) throw notFound('没有这个状态');
  return row;
}

function assertLabelFree(db: Db, label: string, exceptKey?: string): void {
  const taken = listStatuses(db).find((s) => s.key !== exceptKey && clean(s.label) === clean(label));
  if (taken) throw conflict(`已经有“${taken.label}”这个状态了`, { label: '和已有的状态重名' });
}

export function createStatus(db: Db, now: Date, input: CreateStatusInput): { key: string; label: string } {
  const label = input.label.trim();
  assertLabelFree(db, label);
  const all = listStatuses(db);
  const keys = new Set(all.map((s) => s.key));
  let n = 1;
  while (keys.has(`c${n}`)) n++;
  const key = `c${n}`;
  const usedTones = new Set(all.map((s) => s.tone));
  const tone = input.tone ?? CUSTOM_TONES.find((t) => !usedTones.has(t)) ?? 'custom-1';
  // 新状态排在：非终止状态的最后（终止状态的前面）；终止状态排在最后
  const sortOrder = input.terminal
    ? Math.max(0, ...all.map((s) => s.sortOrder)) + 10
    : Math.max(0, ...all.filter((s) => !s.terminal).map((s) => s.sortOrder)) + 1;
  const at = now.toISOString();
  db.insert(followupStatuses)
    .values({
      key,
      label,
      terminal: input.terminal,
      defaultThresholdWeeks: input.terminal ? null : (input.defaultThresholdWeeks ?? 2),
      sortOrder,
      builtin: false,
      tone,
      createdAt: at,
      updatedAt: at,
    })
    .run();
  return { key, label };
}

export function updateStatus(db: Db, now: Date, key: string, input: UpdateStatusInput): { label: string; changes: Record<string, { from: unknown; to: unknown }> } {
  const row = find(db, key);
  const set: Partial<typeof followupStatuses.$inferInsert> = {};
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  if (input.label !== undefined && input.label.trim() !== row.label) {
    if (row.builtin) throw badRequest('内置状态不能改名', { label: '内置状态不能改名' });
    assertLabelFree(db, input.label, key);
    set.label = input.label.trim();
    changes.label = { from: row.label, to: set.label };
  }
  if (input.defaultThresholdWeeks !== undefined && input.defaultThresholdWeeks !== row.defaultThresholdWeeks) {
    if (row.terminal) throw badRequest('终止状态不提醒，不用设提醒周期', { defaultThresholdWeeks: '终止状态不提醒' });
    set.defaultThresholdWeeks = input.defaultThresholdWeeks;
    changes.defaultThresholdWeeks = { from: row.defaultThresholdWeeks, to: input.defaultThresholdWeeks };
  }
  if (input.tone !== undefined && input.tone !== row.tone) {
    if (row.builtin) throw badRequest('内置状态的颜色不能改');
    set.tone = input.tone;
    changes.tone = { from: row.tone, to: input.tone };
  }
  if (Object.keys(set).length > 0) db.update(followupStatuses).set({ ...set, updatedAt: now.toISOString() }).where(eq(followupStatuses.key, key)).run();
  return { label: set.label ?? row.label, changes };
}

export function deleteStatus(db: Db, key: string): { label: string } {
  const row = find(db, key);
  if (row.builtin) throw badRequest('内置状态不能删除');
  if (listAdminStatuses(db).find((s) => s.key === key)?.used) throw conflict('这个状态已经有客户或跟进记录用过了，不能删除');
  db.delete(followupStatuses).where(eq(followupStatuses.key, key)).run();
  return { label: row.label };
}

/** 调整顺序：传入全部状态的新顺序 */
/** 返回调整前后的状态名顺序（记审计用：记名字而不是 key，日后改了名也看得出当时的样子） */
export function reorderStatuses(db: Db, now: Date, keys: string[]): { from: string[]; to: string[] } {
  const all = listStatuses(db);
  const current = all.map((s) => s.key);
  const labelOf = new Map(all.map((s) => [s.key, s.label]));
  if (keys.length !== current.length || new Set(keys).size !== keys.length || keys.some((k) => !current.includes(k))) {
    throw badRequest('状态列表有变化，请刷新页面后再调整');
  }
  const at = now.toISOString();
  db.transaction(() => {
    keys.forEach((key, i) => {
      db.update(followupStatuses).set({ sortOrder: (i + 1) * 10, updatedAt: at }).where(eq(followupStatuses.key, key)).run();
    });
  });
  const labels = (list: string[]) => list.map((k) => labelOf.get(k) ?? k);
  return { from: labels(current), to: labels(keys) };
}
