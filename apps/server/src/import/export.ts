/**
 * 导出（规则文档 12 节、D12）：都按当前账号能看到的范围（销售只导本人的），和客户列表共用筛选。
 * - 客户列表：当前筛选结果或勾选的记录，xlsx / csv
 * - 跟进明细：这些客户的全部跟进
 * - 导出周报：按现在周报的格式，每个客户一行、每周一列
 * CSV 带 BOM，用 Excel 直接打开不会乱码。
 */
import ExcelJS from 'exceljs';
import { asc, inArray } from 'drizzle-orm';
import {
  addDays,
  beijingDate,
  FOLLOWUP_KIND_LABEL,
  FOLLOWUP_SOURCE_LABEL,
  mondayOf,
  type CustomerListItem,
  type ExportQuery,
} from '@hc/shared';
import type { Db } from '../db/client';
import { customerAliases, customers, followups, followupStatuses } from '../db/schema';
import { listCustomers } from '../customers/customers';
import type { AuthUser } from '../http/types';

type Cell = string | number | null;

export interface ExportTable {
  sheetName: string;
  headers: string[];
  rows: Cell[][];
  widths: number[];
}

/** 当前筛选（或勾选）的客户，排序和列表一致 */
function exportItems(db: Db, now: Date, actor: AuthUser, query: ExportQuery): CustomerListItem[] {
  const { format: _format, ids, weeks: _weeks, ...filters } = query;
  const items = listCustomers(db, now, actor, { ...filters, page: 1, pageSize: 1_000_000 }).items;
  if (!ids) return items;
  const wanted = new Set(ids.split(',').map(Number));
  return items.filter((i) => wanted.has(i.id));
}

function reminderText(i: CustomerListItem): string {
  if (i.reminder.kind === 'over') return `超 ${i.reminder.weeks} 周`;
  if (i.reminder.kind === 'due') return '本周到期';
  return '';
}

export function customersTable(db: Db, now: Date, actor: AuthUser, query: ExportQuery): ExportTable {
  const items = exportItems(db, now, actor, query);
  const ids = items.map((i) => i.id);
  const extra = new Map(
    ids.length ? db.select({ id: customers.id, notes: customers.notes }).from(customers).where(inArray(customers.id, ids)).all().map((c) => [c.id, c]) : [],
  );
  const aliases = new Map<number, string[]>();
  if (ids.length) {
    for (const a of db.select().from(customerAliases).where(inArray(customerAliases.customerId, ids)).orderBy(asc(customerAliases.id)).all()) {
      aliases.set(a.customerId, [...(aliases.get(a.customerId) ?? []), a.alias]);
    }
  }
  const showOwner = actor.role !== 'sales';
  const headers = ['客户名称', ...(showOwner ? ['归属销售'] : []), '跟进状态', '报备日期', '预算（元）', '预算备注', '最近动向', '最近动向内容', '超期', '提醒周期（周）', '曾用名', '备注'];
  const rows = items.map((i) => [
    i.name,
    ...(showOwner ? [i.owner.name] : []),
    i.status?.label ?? '',
    i.firstReportedOn,
    i.budgetAmount,
    i.budgetNote,
    i.lastActivity ? i.lastActivity.label : '',
    i.lastActivity?.note ?? '',
    reminderText(i),
    i.effectiveThresholdWeeks,
    (aliases.get(i.id) ?? []).join('、'),
    extra.get(i.id)?.notes ?? '',
  ]);
  return { sheetName: '客户', headers, rows, widths: [26, ...(showOwner ? [10] : []), 10, 12, 12, 18, 12, 40, 10, 12, 20, 30] };
}

export function followupsTable(db: Db, now: Date, actor: AuthUser, query: ExportQuery): ExportTable {
  const items = exportItems(db, now, actor, query);
  const byId = new Map(items.map((i) => [i.id, i]));
  const statuses = new Map(db.select({ key: followupStatuses.key, label: followupStatuses.label }).from(followupStatuses).all().map((s) => [s.key, s.label]));
  const rowsRaw = items.length ? db.select().from(followups).where(inArray(followups.customerId, items.map((i) => i.id))).all() : [];
  const order = new Map(items.map((i, idx) => [i.id, idx]));
  rowsRaw.sort((a, b) => (order.get(a.customerId) ?? 0) - (order.get(b.customerId) ?? 0) || b.periodStart.localeCompare(a.periodStart) || b.id - a.id);
  const showOwner = actor.role !== 'sales';
  const headers = ['客户名称', ...(showOwner ? ['归属销售'] : []), '日期 / 周', '类型', '状态', '内容', '来源', '作者', '修改次数'];
  const rows = rowsRaw.map((f) => {
    const c = byId.get(f.customerId);
    return [
      c?.name ?? '',
      ...(showOwner ? [c?.owner.name ?? ''] : []),
      f.periodType === 'week' ? f.periodLabel || f.periodStart : f.periodStart,
      FOLLOWUP_KIND_LABEL[f.kind],
      f.statusKey ? (statuses.get(f.statusKey) ?? f.statusKey) : '',
      f.note,
      FOLLOWUP_SOURCE_LABEL[f.source],
      f.authorName,
      f.editCount,
    ];
  });
  return { sheetName: '跟进明细', headers, rows, widths: [26, ...(showOwner ? [10] : []), 14, 10, 10, 50, 10, 10, 8] };
}

/** 周的标签：周一到周五，比如“11.16-11.20”，和现在的周报一样 */
function weekLabel(monday: string): string {
  const fri = addDays(monday, 4);
  const md = (d: string) => `${Number(d.slice(5, 7))}.${Number(d.slice(8, 10))}`;
  return `${md(monday)}-${md(fri)}`;
}

export function weeklyTable(db: Db, now: Date, actor: AuthUser, query: ExportQuery): ExportTable {
  const items = exportItems(db, now, actor, query).sort(
    (a, b) => a.owner.name.localeCompare(b.owner.name, 'zh-CN') || a.name.localeCompare(b.name, 'zh-CN'),
  );
  const thisMonday = mondayOf(beijingDate(now));
  const mondays = Array.from({ length: query.weeks }, (_, k) => addDays(thisMonday, -7 * (query.weeks - 1 - k)));
  const notes = new Map<string, string[]>();
  if (items.length) {
    const rows = db.select().from(followups).where(inArray(followups.customerId, items.map((i) => i.id))).orderBy(asc(followups.periodStart), asc(followups.id)).all();
    for (const f of rows) {
      if (f.kind !== 'activity' || !f.note) continue;
      const key = `${f.customerId}|${mondayOf(f.periodStart)}`;
      notes.set(key, [...(notes.get(key) ?? []), f.note]);
    }
  }
  const budgetText = (i: CustomerListItem) => {
    if (i.budgetNote) return i.budgetNote;
    if (i.budgetAmount === null) return '';
    const wan = i.budgetAmount / 10_000;
    return Number.isInteger(wan) || wan >= 1 ? `${Number(wan.toFixed(2))}万` : `${i.budgetAmount}元`;
  };
  const headers = ['销售', '客户', '推进情况', '预算', ...mondays.map(weekLabel)];
  const rows = items.map((i) => [i.owner.name, i.name, i.status?.label ?? '', budgetText(i), ...mondays.map((m) => (notes.get(`${i.id}|${m}`) ?? []).join('\n'))]);
  return { sheetName: '周报', headers, rows, widths: [10, 26, 12, 14, ...mondays.map(() => 30)] };
}

export async function toXlsx(table: ExportTable): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = '桦澄传媒CRM系统';
  const sheet = workbook.addWorksheet(table.sheetName, { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.addRow(table.headers);
  sheet.getRow(1).font = { bold: true };
  for (const r of table.rows) sheet.addRow(r);
  table.widths.forEach((w, i) => {
    sheet.getColumn(i + 1).width = w;
  });
  sheet.eachRow((row, n) => {
    if (n > 1) row.alignment = { vertical: 'top', wrapText: true };
  });
  const buf = await workbook.xlsx.writeBuffer();
  return new Uint8Array(buf as ArrayBuffer);
}

export function toCsv(table: ExportTable): Uint8Array {
  const esc = (v: Cell) => {
    if (v === null) return '';
    const s = String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [table.headers, ...table.rows].map((r) => r.map(esc).join(','));
  return new TextEncoder().encode(`﻿${lines.join('\r\n')}\r\n`);
}

/** 简单表的导入模板（5.1），带一行虚构的示例 */
export async function templateXlsx(): Promise<Uint8Array> {
  return toXlsx({
    sheetName: '报备导入模板',
    headers: ['客户名称', '销售', '报备日期', '预算', '预算备注', '备注'],
    rows: [['示例客户（导入前删掉这一行）', '张三', '2026-11-20', '30万', '', '展会认识']],
    widths: [30, 10, 12, 12, 16, 30],
  });
}
