/**
 * 导入预览（规则文档 5.3、5.4、5.6）：逐行算出“将要做什么”，以及哪些行要你决定。
 * 查重全部用 findCandidates，和手工新建报备是同一套规则；确认导入时（apply.ts）再按同样的结果写入。
 *
 * 隐私（2.3）：销售导入时，非本人的行只显示“非本人的行，已跳过”；撞单和疑似也不带出对方是谁。
 */
import { and, eq } from 'drizzle-orm';
import {
  beijingDate,
  formatBudgetShort,
  normalizeName,
  parseBudget,
  STATUS_ALIASES,
  type ImportOptions,
  type ImportOutcome,
  type ImportPreview,
  type ImportRowView,
  type IsoDate,
  type SalespersonMatch,
  type SalespersonRef,
  type StatusRow,
} from '@hc/shared';
import type { Db } from '../db/client';
import { claims, customers, followups, salespersonAliases, salespersons } from '../db/schema';
import { listStatuses } from '../customers/customers';
import { findCandidates } from '../customers/matching';
import type { AuthUser } from '../http/types';
import type { ParsedPeriod, ParsedRow, ParsedSheet } from './parse';

interface Person {
  id: number;
  name: string;
  active: boolean;
}

export interface PlannedRow {
  view: ImportRowView;
  parsed: ParsedRow;
  salespersonId: number | null;
  statusKey: string | null;
  /** 交给报备用的预算原文（预算列和预算备注列拼在一起，解析规则和手工报备一致） */
  budgetText: string;
  replaceBudget: boolean;
  /** 追加到哪个本人已有的客户；同一份表里前面新建的客户还没有编号，按名字在写入时找 */
  customerId: number | null;
  /** 名字和本人已有的客户相近时的选择：客户编号（同一家）、null（不是）、undefined（没有这种情况） */
  sameAs: number | null | undefined;
  reportedOn: IsoDate | null;
  /** 只保留不晚于今天的周 */
  periods: ParsedPeriod[];
  /** 预览里确认过的“表格写法 → 销售”，可以存进简称表 */
  aliasToSave: { alias: string; salespersonId: number } | null;
}

export interface ImportPlan {
  sheet: ParsedSheet;
  rows: PlannedRow[];
  preview: ImportPreview;
}

const cleanName = (s: string) => s.normalize('NFKC').replace(/\s+/g, '');

/** 推进情况 → 状态：先精确匹配状态名和别名，再看唯一包含关系；对不上返回 null */
export function mapStatus(raw: string, statuses: StatusRow[]): StatusRow | null {
  const s = cleanName(raw);
  if (!s) return null;
  const exact = statuses.find((st) => cleanName(st.label) === s || (STATUS_ALIASES[st.key] ?? []).some((a) => cleanName(a) === s));
  if (exact) return exact;
  const words = (st: StatusRow) => [st.label, ...(STATUS_ALIASES[st.key] ?? [])].map(cleanName).filter((w) => w.length >= 2);
  const loose = statuses.filter((st) => words(st).some((w) => s.includes(w) || w.includes(s)));
  return loose.length === 1 ? (loose[0] ?? null) : null;
}

export function planImport(db: Db, now: Date, actor: AuthUser, sheet: ParsedSheet, options: ImportOptions, fileName: string): ImportPlan {
  const today = beijingDate(now);
  const isSales = actor.role === 'sales';
  const statuses = listStatuses(db);
  const people: Person[] = db.select({ id: salespersons.id, name: salespersons.name, active: salespersons.active }).from(salespersons).all();
  const byName = new Map(people.map((p) => [cleanName(p.name), p]));
  const aliasMap = new Map(
    db
      .select({ alias: salespersonAliases.alias, spId: salespersonAliases.salespersonId })
      .from(salespersonAliases)
      .all()
      .map((a) => [cleanName(a.alias), people.find((p) => p.id === a.spId)]),
  );
  const ref = (p: Person | undefined | null): SalespersonRef | null => (p ? { id: p.id, name: p.name } : null);
  const self = people.find((p) => p.id === actor.salespersonId);
  const plannedNew = new Map<string, number>();
  const rows: PlannedRow[] = [];

  const resolve = (textRaw: string): { match: SalespersonMatch; sp: Person | null; suggestion: Person | null } => {
    const t = cleanName(textRaw);
    if (!t) return { match: 'missing', sp: null, suggestion: null };
    const exact = byName.get(t);
    if (exact) return { match: exact.active ? 'exact' : 'inactive', sp: exact, suggestion: null };
    const alias = aliasMap.get(t);
    if (alias) return { match: alias.active ? 'alias' : 'inactive', sp: alias, suggestion: null };
    // 只靠“名字包含”猜出来的，只当作建议，必须在预览里确认（5.3）
    const contains = people.filter((p) => p.active && (t.includes(cleanName(p.name)) || cleanName(p.name).includes(t)));
    return { match: contains.length === 1 ? 'suggested' : 'unknown', sp: null, suggestion: contains.length === 1 ? (contains[0] ?? null) : null };
  };

  for (const parsed of sheet.rows) {
    const decision = options.decisions[parsed.key] ?? {};
    const view: ImportRowView = {
      key: parsed.key,
      rowNos: parsed.rowNos,
      customerName: parsed.customerName,
      salespersonText: parsed.salespersonText,
      salesperson: null,
      salespersonMatch: 'missing',
      suggestion: null,
      outcome: 'skip',
      message: '',
      customer: null,
      candidate: null,
      weekNotes: 0,
      newWeeks: 0,
      changedWeeks: 0,
      status: null,
      budget: null,
      budgetDiffers: null,
      reportedOn: null,
      reportedOnFix: null,
      needsDecision: false,
    };
    const planned: PlannedRow = {
      view,
      parsed,
      salespersonId: null,
      statusKey: null,
      budgetText: [parsed.budgetRaw, parsed.budgetNoteRaw].filter((s) => s.trim() !== '').join(' '),
      replaceBudget: decision.budget === 'replace',
      customerId: null,
      sameAs: undefined,
      reportedOn: null,
      periods: parsed.periods.filter((p) => p.periodStart <= today),
      aliasToSave: null,
    };
    rows.push(planned);
    const finish = (outcome: ImportOutcome, message: string, needsDecision = false) => {
      view.outcome = outcome;
      view.message = message;
      view.needsDecision = needsDecision;
    };

    if (parsed.duplicateOf !== null) {
      finish('skip', `和第 ${parsed.duplicateOf} 行是同一个客户，只导入第一行`);
      continue;
    }

    // ---------- 销售 ----------
    const found = resolve(parsed.salespersonText);
    view.salespersonMatch = found.match;
    view.suggestion = ref(found.suggestion);
    let sp: Person | null = null;
    if (isSales) {
      // 销售只导本人的行（D5）；简单表没有销售列（或没写）时，全部算本人的
      if (found.match === 'missing' || found.sp?.id === actor.salespersonId) {
        sp = self ?? null;
        view.salespersonMatch = 'self';
      } else {
        finish('not_own', '非本人的行，已跳过');
        continue;
      }
    } else if (decision.skip) {
      finish('skip', '你选了跳过这一行');
      continue;
    } else if (decision.salespersonId) {
      const chosen = people.find((p) => p.id === decision.salespersonId);
      if (!chosen?.active) {
        finish('needs_salesperson', '选的销售不在职，请重新选', true);
        continue;
      }
      sp = chosen;
      view.salespersonMatch = 'chosen';
      const t = parsed.salespersonText.trim();
      if (t && (found.match === 'suggested' || found.match === 'unknown')) planned.aliasToSave = { alias: t, salespersonId: chosen.id };
    } else if (found.match === 'missing' && options.defaultSalespersonId) {
      const chosen = people.find((p) => p.id === options.defaultSalespersonId);
      if (chosen?.active) {
        sp = chosen;
        view.salespersonMatch = 'default';
      }
    } else if (found.match === 'exact' || found.match === 'alias') {
      sp = found.sp;
    }
    // ---------- 推进情况、预算（和销售无关；还没定销售的行也先解析，清宝看的时候能一起给建议） ----------
    if (sheet.kind === 'weekly' && parsed.statusRaw) {
      // 推进情况对不上时，可以在预览里选定一个状态（比如采纳清宝的建议，16.2）
      const chosen = decision.statusKey ? statuses.find((s) => s.key === decision.statusKey) : undefined;
      const st = chosen ?? mapStatus(parsed.statusRaw, statuses);
      planned.statusKey = st?.key ?? null;
      view.status = { raw: parsed.statusRaw, key: st?.key ?? null, label: st?.label ?? null };
    }
    // 预算写法看不懂时，可以改用另一种写法（比如采纳清宝的建议），照样按同一套规则解析（5.3）
    if (decision.budgetText) planned.budgetText = decision.budgetText;
    const budget = planned.budgetText ? parseBudget(planned.budgetText) : null;
    view.budget = budget && (budget.amount !== null || budget.note) ? budget : null;
    if (!sp) {
      const t = parsed.salespersonText;
      const message =
        found.match === 'suggested'
          ? `表格里写的是“${t}”，可能是 ${found.suggestion?.name ?? ''}，请确认`
          : found.match === 'inactive'
            ? `${found.sp?.name ?? t} 已离职，选一位在职的销售，或者跳过这一行`
            : found.match === 'missing'
              ? '没写销售：选定销售，或者跳过这一行'
              : `“${t}”对不上任何销售：选定销售，或者跳过这一行`;
      finish('needs_salesperson', message, true);
      continue;
    }
    planned.salespersonId = sp.id;
    view.salesperson = ref(sp);

    // ---------- 客户名、日期 ----------
    const name = parsed.customerName.trim();
    const norm = normalizeName(name);
    if (!norm) {
      finish('skip', '客户名称只有标点和空格');
      continue;
    }
    view.weekNotes = planned.periods.length;
    const futureWeeks = parsed.periods.length - planned.periods.length;

    let reportedOn: IsoDate;
    if (sheet.kind === 'weekly') {
      reportedOn = planned.periods[0]?.periodStart ?? today;
    } else if (parsed.reportedOn && 'invalid' in parsed.reportedOn) {
      finish('skip', `报备日期看不懂：“${parsed.reportedOn.invalid}”，可以写成 2026-11-20`);
      continue;
    } else {
      reportedOn = parsed.reportedOn?.date ?? today;
      if (reportedOn > today) {
        finish('skip', `报备日期 ${reportedOn} 晚于今天`);
        continue;
      }
    }
    planned.reportedOn = reportedOn;
    const statusText = view.status?.label ? `，推进情况记为「${view.status.label}」` : view.status ? '，推进情况对不上状态，不写状态' : '';
    const futureText = futureWeeks > 0 ? `；有 ${futureWeeks} 周晚于今天，不导入` : '';

    // ---------- 查重（和手工报备同一套规则） ----------
    const candidates = findCandidates(db, name);
    const exact = candidates.find((c) => c.kind === 'exact');
    const inFile = plannedNew.get(norm);

    const appendTo = (customerId: number | null, customerName: string, viaSimilar: boolean) => {
      planned.customerId = customerId;
      view.customer = customerId !== null ? { id: customerId, name: customerName } : null;
      if (sheet.kind === 'simple') {
        finish('renew', viaSimilar ? `并入本人已有的「${customerName}」，记一次续报，表格里的写法存为曾用名` : '本人已有的客户：记一次续报');
      } else {
        // 同一份表里前面要新建的客户：各周都是新的
        if (customerId !== null) compareWeeks(db, planned, customerId);
        else view.newWeeks = planned.periods.length;
        const weeksText =
          view.newWeeks + view.changedWeeks > 0
            ? `新增 ${view.newWeeks} 周、更新 ${view.changedWeeks} 周动向`
            : view.weekNotes > 0
              ? '已有的动向和表格一致'
              : '没有新的动向';
        finish('existing', `${viaSimilar ? `并入本人已有的「${customerName}」：` : '本人已有的客户：'}${weeksText}${statusText}${futureText}`);
      }
      if (customerId !== null) checkExistingCustomer(db, planned, customerId, budget);
    };

    if (exact && exact.ownerSalespersonId === sp.id) {
      appendTo(exact.customerId, exact.name, false);
    } else if (exact) {
      const pending = db
        .select({ id: claims.id })
        .from(claims)
        .where(and(eq(claims.customerId, exact.customerId), eq(claims.salespersonId, sp.id), eq(claims.status, 'pending')))
        .get();
      if (pending) finish('already_pending', '已经报备过这个客户，正在等主管理员裁定');
      else
        finish(
          'conflict',
          isSales
            ? '已有人报备：只提交一条待裁定的报备，这一行的动向等裁定通过后重新导入补上'
            : `撞单：客户已归 ${exact.ownerName}，只提交一条待裁定的报备，动向等裁定后重新导入补上`,
        );
    } else if (inFile !== undefined) {
      // 同一份表里前面已经要新建这个客户
      if (inFile === sp.id) appendTo(null, name, false);
      else finish('conflict', isSales ? '已有人报备：只提交一条待裁定的报备' : '撞单：表格里前面已有别的销售报了这个客户，只提交一条待裁定的报备');
    } else {
      const similar = candidates.filter((c) => c.kind === 'similar');
      const own = similar.find((c) => c.ownerSalespersonId === sp.id);
      const other = similar.find((c) => c.ownerSalespersonId !== sp.id);
      if (own && decision.sameAs === undefined) {
        view.candidate = { id: own.customerId, name: own.name };
        finish('confirm_same', `可能是本人已有的「${own.name}」：选是不是同一家`, true);
        continue;
      }
      if (own && decision.sameAs === own.customerId) {
        planned.sameAs = own.customerId;
        view.candidate = { id: own.customerId, name: own.name };
        appendTo(own.customerId, own.name, true);
        continue;
      }
      if (own) planned.sameAs = null;
      plannedNew.set(norm, sp.id);
      view.reportedOn = reportedOn;
      const createText =
        sheet.kind === 'weekly' ? `建档，写 ${view.weekNotes} 周动向${statusText}${futureText}` : `建档，报备日期 ${reportedOn}`;
      if (other) {
        finish(
          'similar',
          isSales
            ? `名称和已有客户相近：照样${createText}，主管理员会确认是不是同一家`
            : `名称和「${other.name}」（归 ${other.ownerName}）相近：照样${createText}，主管理员会确认`,
        );
      } else {
        finish('new', `新客户：${createText}`);
      }
    }
  }

  const summary: ImportPreview['summary'] = {};
  for (const r of rows) summary[r.view.outcome] = (summary[r.view.outcome] ?? 0) + 1;
  for (const s of sheet.skipped) summary.skip = (summary.skip ?? 0) + 1;
  const skippedViews: ImportRowView[] = sheet.skipped.map((s) => ({
    key: `skipped-${s.rowNo}`,
    rowNos: [s.rowNo],
    customerName: s.customerName,
    salespersonText: '',
    salesperson: null,
    salespersonMatch: 'missing',
    suggestion: null,
    outcome: 'skip',
    message: s.reason,
    customer: null,
    candidate: null,
    weekNotes: 0,
    newWeeks: 0,
    changedWeeks: 0,
    status: null,
    budget: null,
    budgetDiffers: null,
    reportedOn: null,
    reportedOnFix: null,
    needsDecision: false,
  }));
  const allViews = [...rows.map((r) => r.view), ...skippedViews].sort((a, b) => (a.rowNos[0] ?? 0) - (b.rowNos[0] ?? 0));
  return {
    sheet,
    rows,
    preview: {
      kind: sheet.kind,
      fileName,
      headerRow: sheet.headerRow,
      weeks: sheet.weeks.map((w) => ({ label: w.label, periodStart: w.periodStart })),
      year: sheet.year,
      hasSalespersonColumn: sheet.hasSalespersonColumn,
      ignored: sheet.ignored,
      rows: allViews,
      summary,
      canSaveAliases: actor.role === 'super_admin',
      ready: rows.every((r) => !r.view.needsDecision),
    },
  };
}

/** 本人已有的客户：比一比哪些周是新的、哪些周的内容或状态变了 */
function compareWeeks(db: Db, planned: PlannedRow, customerId: number): void {
  const existing = new Map(
    db
      .select()
      .from(followups)
      .where(and(eq(followups.customerId, customerId), eq(followups.source, 'weekly_import'), eq(followups.kind, 'activity')))
      .all()
      .map((f) => [f.periodStart, f]),
  );
  const latest = planned.periods.at(-1)?.periodStart;
  for (const p of planned.periods) {
    const ex = existing.get(p.periodStart);
    if (!ex) planned.view.newWeeks++;
    else {
      const status = p.periodStart === latest ? planned.statusKey : null;
      if (ex.note !== p.note || (status !== null && ex.statusKey !== status)) planned.view.changedWeeks++;
    }
  }
}

/** 本人已有的客户：出现更早的周就把报备日期往前校正；预算和现有的不一样，让你选保留还是改用导入值 */
function checkExistingCustomer(db: Db, planned: PlannedRow, customerId: number, budget: { amount: number | null; note: string } | null): void {
  const c = db.select().from(customers).where(eq(customers.id, customerId)).get();
  if (!c) return;
  const earliest = planned.periods[0]?.periodStart;
  if (earliest && earliest < c.firstReportedOn) planned.view.reportedOnFix = { from: c.firstReportedOn, to: earliest };
  if (!budget || (budget.amount === null && !budget.note)) return;
  const hasExisting = c.budgetAmount !== null || c.budgetNote !== '';
  if (!hasExisting) {
    // 现在没有预算：直接用导入值
    planned.replaceBudget = true;
    return;
  }
  if (c.budgetAmount !== budget.amount || c.budgetNote !== budget.note) {
    planned.view.budgetDiffers = { existing: { amount: c.budgetAmount, note: c.budgetNote } };
  }
}

/** 预算写成一句话（预览、结果里用） */
export function budgetLabel(b: { amount: number | null; note: string } | null): string {
  if (!b) return '';
  if (b.amount === null) return b.note;
  return b.note ? `${formatBudgetShort(b.amount)}（${b.note}）` : formatBudgetShort(b.amount);
}
