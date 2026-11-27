/**
 * 确认导入（规则文档 5.2、5.4、5.5、5.6）：按预览的结果一次性写入，出错整体回滚。
 *
 * - 新客户、撞单、疑似：交给报备（submitClaim），和手工新建报备走同一套查重和开单规则。
 * - 周报的动向：同一客户同一周只有一条周报导入的动向；已有的那一周只更新内容（留修改记录），
 *   所以同一份表导两次，结果和导一次一样。
 * - 历史周只记动向，只有最新一周写“推进情况”对应的状态；推进情况为空，状态保持不变。
 */
import { and, eq } from 'drizzle-orm';
import { beijingDate, parseBudget, type ImportOptions, type ImportOutcome, type ImportResult, type IsoDate } from '@hc/shared';
import type { Db } from '../db/client';
import { customers, followupEdits, followups, salespersonAliases, salespersons } from '../db/schema';
import { addAliasIfNew, submitClaim } from '../customers/claims';
import { findCandidates } from '../customers/matching';
import { accountOf } from '../customers/notify';
import { refreshCustomerState } from '../followups/followups';
import { authorNameOf } from '../followups/timeline';
import { badRequest } from '../http/errors';
import type { AuthUser } from '../http/types';
import type { ParsedPeriod } from './parse';
import type { ImportPlan, PlannedRow } from './plan';

export interface CustomerChange {
  id: number;
  name: string;
  changes: Record<string, { from: unknown; to: unknown }>;
}

export interface ApplyOutcome extends ImportResult {
  /** 报备日期校正、预算改用导入值：路由里逐个客户写“修改客户”审计 */
  customerChanges: CustomerChange[];
}

interface WriteContext {
  db: Db;
  now: Date;
  at: string;
  today: IsoDate;
  actor: AuthUser;
}

/** 写一个客户的各周动向：没有的那一周新增，已有的只在内容或状态变了时更新并留修改记录 */
function writeWeeks(ctx: WriteContext, customerId: number, salespersonId: number, periods: ParsedPeriod[], statusKey: string | null): { inserted: number; updated: number } {
  const { db, at, today, actor } = ctx;
  const customer = db.select().from(customers).where(eq(customers.id, customerId)).get();
  if (!customer) throw badRequest('导入时找不到客户，请重新预览');
  const sp = db.select({ id: salespersons.id, name: salespersons.name }).from(salespersons).where(eq(salespersons.id, salespersonId)).get();
  const existing = new Map(
    db
      .select()
      .from(followups)
      .where(and(eq(followups.customerId, customerId), eq(followups.source, 'weekly_import'), eq(followups.kind, 'activity')))
      .all()
      .map((f) => [f.periodStart, f]),
  );
  const latest = periods.at(-1)?.periodStart;
  // 周报导入的作者记为那一行的销售（3.2）
  const authorUserId = accountOf(db, salespersonId);
  let inserted = 0;
  let updated = 0;
  for (const p of periods) {
    const status = p.periodStart === latest ? statusKey : null;
    const ex = existing.get(p.periodStart);
    if (!ex) {
      db.insert(followups)
        .values({
          customerId,
          kind: 'activity',
          statusKey: status,
          note: p.note,
          periodStart: p.periodStart,
          periodType: 'week',
          periodLabel: p.label,
          source: 'weekly_import',
          authorUserId,
          authorName: sp?.name ?? '',
          importedByUserId: actor.id,
          salespersonId: customer.ownerSalespersonId,
          createdAt: at,
          updatedAt: at,
        })
        .run();
      inserted++;
      continue;
    }
    const edits: Array<{ field: 'note' | 'status'; from: string | null; to: string }> = [];
    if (ex.note !== p.note) edits.push({ field: 'note', from: ex.note, to: p.note });
    if (status !== null && ex.statusKey !== status) edits.push({ field: 'status', from: ex.statusKey, to: status });
    if (edits.length === 0) continue;
    db.update(followups)
      .set({ note: p.note, ...(status !== null ? { statusKey: status } : {}), editCount: ex.editCount + 1, importedByUserId: actor.id, updatedAt: at })
      .where(eq(followups.id, ex.id))
      .run();
    for (const e of edits) {
      db.insert(followupEdits)
        .values({ followupId: ex.id, field: e.field, oldValue: e.from, newValue: e.to, editorUserId: actor.id, editorName: authorNameOf(actor), editedAt: at })
        .run();
    }
    updated++;
  }
  // 表格里只有推进情况、没有任何一周的动向：只改状态，不算一次跟进
  if (periods.length === 0 && statusKey && customer.currentStatusKey !== statusKey) {
    db.insert(followups)
      .values({
        customerId,
        kind: 'status_changed',
        statusKey,
        note: '周报导入：推进情况更新',
        periodStart: today,
        periodType: 'day',
        source: 'weekly_import',
        authorUserId,
        authorName: sp?.name ?? '',
        importedByUserId: actor.id,
        salespersonId: customer.ownerSalespersonId,
        createdAt: at,
        updatedAt: at,
      })
      .run();
  }
  refreshCustomerState(db, customerId, at);
  return { inserted, updated };
}

/** 本人已有的客户：报备日期往前校正（只影响统计，不影响谁先报），预算按你的选择改用导入值 */
function updateExisting(ctx: WriteContext, row: PlannedRow, customerId: number, changes: CustomerChange[]): void {
  const { db, at } = ctx;
  const c = db.select().from(customers).where(eq(customers.id, customerId)).get();
  if (!c) return;
  const change: CustomerChange = { id: c.id, name: c.name, changes: {} };
  const set: Partial<typeof customers.$inferInsert> = {};
  const earliest = row.periods[0]?.periodStart;
  if (earliest && earliest < c.firstReportedOn) {
    set.firstReportedOn = earliest;
    change.changes.reportedOn = { from: c.firstReportedOn, to: earliest };
  }
  if (row.replaceBudget && row.budgetText) {
    const b = parseBudget(row.budgetText);
    if (b.amount !== c.budgetAmount || b.note !== c.budgetNote) {
      set.budgetAmount = b.amount;
      set.budgetNote = b.note;
      change.changes.budget = { from: { amount: c.budgetAmount, note: c.budgetNote }, to: b };
    }
  }
  if (Object.keys(set).length === 0) return;
  db.update(customers).set({ ...set, updatedAt: at }).where(eq(customers.id, customerId)).run();
  changes.push(change);
}

/** 同一份表里前面刚建的客户，按名字找到它 */
function ownCustomerByName(db: Db, name: string, salespersonId: number): number | null {
  const hit = findCandidates(db, name).find((c) => c.kind === 'exact' && c.ownerSalespersonId === salespersonId);
  return hit?.customerId ?? null;
}

export function applyImport(db: Db, now: Date, actor: AuthUser, plan: ImportPlan, options: ImportOptions): ApplyOutcome {
  if (!plan.preview.ready) {
    const pending = plan.rows.filter((r) => r.view.needsDecision).map((r) => r.view.rowNos[0]);
    throw badRequest(`还有 ${pending.length} 行需要你决定（第 ${pending.slice(0, 5).join('、')}${pending.length > 5 ? ' 等' : ''} 行）`);
  }
  const ctx: WriteContext = { db, now, at: now.toISOString(), today: beijingDate(now), actor };
  const source = plan.sheet.kind === 'weekly' ? 'weekly_import' : 'table_import';
  const results: ImportResult['rows'] = [];
  const customerChanges: CustomerChange[] = [];
  let aliasesSaved = 0;

  db.transaction(() => {
    for (const row of plan.rows) {
      const v = row.view;
      let outcome: ImportOutcome = v.outcome;
      let message = v.message;
      const sp = row.salespersonId;
      if (sp !== null && ['new', 'similar', 'conflict', 'renew'].includes(v.outcome)) {
        const res = submitClaim(
          db,
          now,
          actor,
          {
            customerName: row.parsed.customerName,
            ...(actor.role === 'sales' ? {} : { salespersonId: sp }),
            ...(row.reportedOn ? { reportedOn: row.reportedOn } : {}),
            budget: row.budgetText,
            notes: row.parsed.notes,
            ...(row.sameAs !== undefined ? { sameAsCustomerId: row.sameAs } : {}),
          },
          { source },
        );
        // 写入时的实际结果（和预览一致；万一期间有人改了数据，以实际为准）
        const actual: Record<string, ImportOutcome> = {
          created: 'new',
          created_similar: 'similar',
          pending: 'conflict',
          already_pending: 'already_pending',
          renewed: 'renew',
          confirm_same: 'confirm_same',
        };
        outcome = actual[res.outcome] ?? outcome;
        if (outcome !== v.outcome) message = res.message;
        if (res.customerId && (outcome === 'new' || outcome === 'similar') && plan.sheet.kind === 'weekly') {
          writeWeeks(ctx, res.customerId, sp, row.periods, row.statusKey);
        }
        if (outcome === 'renew' && res.customerId) updateExisting(ctx, row, res.customerId, customerChanges);
      } else if (sp !== null && v.outcome === 'existing') {
        const customerId = row.customerId ?? ownCustomerByName(db, row.parsed.customerName, sp);
        if (customerId === null) throw badRequest(`第 ${v.rowNos[0]} 行找不到要追加的客户，请重新预览`);
        writeWeeks(ctx, customerId, sp, row.periods, row.statusKey);
        updateExisting(ctx, row, customerId, customerChanges);
        // 并入名字相近的本人客户：表格里的写法存为曾用名（和报备一样，已经有了就不再加）
        if (row.sameAs) {
          const target = db.select().from(customers).where(eq(customers.id, row.sameAs)).get();
          if (target) addAliasIfNew(db, ctx.at, target.id, target.nameNorm, row.parsed.customerName);
        }
      }
      results.push({ key: v.key, rowNos: v.rowNos, customerName: v.customerName, outcome, message });
    }

    if (options.saveAliases && actor.role === 'super_admin') {
      const known = new Set(db.select({ alias: salespersonAliases.alias }).from(salespersonAliases).all().map((a) => a.alias));
      const names = new Set(db.select({ name: salespersons.name }).from(salespersons).all().map((s) => s.name));
      for (const row of plan.rows) {
        const a = row.aliasToSave;
        if (!a || known.has(a.alias) || names.has(a.alias)) continue;
        db.insert(salespersonAliases).values({ alias: a.alias, salespersonId: a.salespersonId, createdAt: ctx.at }).run();
        known.add(a.alias);
        aliasesSaved++;
      }
    }
  });

  for (const s of plan.sheet.skipped) {
    results.push({ key: `skipped-${s.rowNo}`, rowNos: [s.rowNo], customerName: s.customerName, outcome: 'skip', message: s.reason });
  }
  results.sort((a, b) => (a.rowNos[0] ?? 0) - (b.rowNos[0] ?? 0));
  const summary: ImportResult['summary'] = {};
  for (const r of results) summary[r.outcome] = (summary[r.outcome] ?? 0) + 1;
  return { summary, rows: results, ignored: plan.sheet.ignored, aliasesSaved, customerChanges };
}
