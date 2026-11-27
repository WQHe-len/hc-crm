/**
 * 表格识别和逐行解析（规则文档 5.1、5.3、5.6）。这里只看表格本身，不查库。
 *
 * - 表头：在前 12 行里找“销售”“客户（或项目）”这些词最多、周列最多的那一行。
 * - 有周列（表头是“6.27-7.3”这种区间）的是周报，没有的是简单表。
 * - 周报的“销售”列常用合并单元格：空着就沿用上一行的销售。
 * - 空值（“-、—、无、暂无、nan”）一律当空；“销售”写“讨论”、或“客户”写“应援”的行按规则忽略（D6），只计数。
 * - 同一份周报里同一个客户（同一位销售）占多行：合并成一个客户，各周动向合并。
 * - 简单表里同一个客户出现多行：只导入第一行，其余在预览里提示重复。
 */
import { isoDate, normalizeName, parseWeekHeader, type IsoDate } from '@hc/shared';
import { badRequest } from '../http/errors';
import type { CellValue } from './read';

const HEADER_SCAN_ROWS = 12;
const HEADER_KEYWORDS = ['销售', '客户', '项目', '推进', '状态', '预算', '价格', '本周', '进展', '报备', '日期', '备注'];
const EMPTY_TEXT = new Set(['-', '—', '–', '无', '暂无', 'nan', 'none', 'null', 'nan.0', 'n/a']);

export interface WeekColumnInfo {
  index: number;
  label: string;
  periodStart: IsoDate;
}

export interface ParsedPeriod {
  periodStart: IsoDate;
  label: string;
  note: string;
}

export interface ParsedRow {
  /** 第一行的行号（字符串），预览里的决定按它对应 */
  key: string;
  rowNos: number[];
  customerName: string;
  /** 表格里写的销售；简单表没有销售列或格子是空的时为空串 */
  salespersonText: string;
  statusRaw: string;
  budgetRaw: string;
  /** 简单表单独的“预算备注”列 */
  budgetNoteRaw: string;
  notes: string;
  /** 简单表的报备日期：解析出的日期，或者看不懂时的原文 */
  reportedOn: { date: IsoDate } | { invalid: string } | null;
  periods: ParsedPeriod[];
  /** 简单表里和前面某一行是同一个客户 */
  duplicateOf: number | null;
}

export interface SkippedRow {
  rowNo: number;
  customerName: string;
  reason: string;
}

export interface ParsedSheet {
  kind: 'weekly' | 'simple';
  headerRow: number;
  weeks: WeekColumnInfo[];
  /** 周列用的年份；简单表为 null */
  year: number | null;
  hasSalespersonColumn: boolean;
  rows: ParsedRow[];
  skipped: SkippedRow[];
  ignored: number;
}

function text(value: CellValue | undefined): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const s = String(value).trim();
  return EMPTY_TEXT.has(s.toLowerCase()) ? '' : s;
}

function headerText(value: CellValue | undefined): string {
  if (value === null || value === undefined) return '';
  return String(value).normalize('NFKC').replace(/\s+/g, ' ').trim();
}

/** 报备日期：2026-11-20、2026/11/20、2026.11.20、20261120、2026年11月20日，以及 Excel 的日期格子 */
export function parseDateCell(value: CellValue | undefined): { date: IsoDate } | { invalid: string } | null {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) return { date: value.toISOString().slice(0, 10) };
  if (typeof value === 'number') {
    // Excel 的日期序号：从 1899-12-30 起算的天数
    if (value > 20_000 && value < 80_000) {
      const d = new Date(Date.UTC(1899, 11, 30) + Math.round(value) * 86_400_000);
      return { date: d.toISOString().slice(0, 10) };
    }
    return { invalid: String(value) };
  }
  const s = String(value).normalize('NFKC').trim();
  if (!s || EMPTY_TEXT.has(s.toLowerCase())) return null;
  const m = /^(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?$/.exec(s) ?? /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  const date = m ? isoDate(Number(m[1]), Number(m[2]), Number(m[3])) : null;
  return date ? { date } : { invalid: s };
}

interface HeaderPick {
  index: number;
  headers: string[];
}

function findHeader(rows: CellValue[][], today: IsoDate, year?: number): HeaderPick | null {
  let best: HeaderPick | null = null;
  let bestScore = 0;
  for (let i = 0; i < Math.min(HEADER_SCAN_ROWS, rows.length); i++) {
    const headers = (rows[i] ?? []).map(headerText);
    const cells = headers.filter((h) => h !== '');
    if (cells.length < 2) continue;
    const hits = HEADER_KEYWORDS.filter((k) => cells.some((c) => c.includes(k))).length;
    const weeks = cells.filter((c) => parseWeekHeader(c, { today, ...(year ? { year } : {}) })).length;
    const score = hits + weeks * 3;
    if (score > bestScore) {
      bestScore = score;
      best = { index: i, headers };
    }
  }
  return best && bestScore >= 3 ? best : null;
}

function findColumn(headers: string[], words: string[], options: { exclude?: string[]; skip?: Set<number> } = {}): number | null {
  for (const word of words) {
    const i = headers.findIndex((h, idx) => !options.skip?.has(idx) && h.includes(word) && !(options.exclude ?? []).some((x) => h.includes(x)));
    if (i >= 0) return i;
  }
  return null;
}

export function parseSheet(rows: CellValue[][], options: { today: IsoDate; year?: number }): ParsedSheet {
  const header = findHeader(rows, options.today, options.year);
  if (!header) throw badRequest('没找到表头：前 12 行里要有“销售”“客户”这样的列名');
  const { headers } = header;

  const weeks: WeekColumnInfo[] = [];
  let year: number | null = null;
  headers.forEach((h, index) => {
    const w = parseWeekHeader(h, { today: options.today, ...(options.year ? { year: options.year } : {}) });
    if (w) {
      weeks.push({ index, label: w.label, periodStart: w.periodStart });
      year ??= w.startYear;
    }
  });
  const weekIdx = new Set(weeks.map((w) => w.index));
  const kind: ParsedSheet['kind'] = weeks.length > 0 ? 'weekly' : 'simple';

  const salesCol = findColumn(headers, ['销售'], { skip: weekIdx });
  const customerCol = findColumn(headers, ['客户', '项目'], { skip: weekIdx });
  if (customerCol === null) throw badRequest('没找到“客户”列：表头里要有“客户”“客户名称”或“项目”');
  if (kind === 'weekly' && salesCol === null) throw badRequest('周报里没找到“销售”列');
  const statusCol = findColumn(headers, ['推进', '状态'], { skip: weekIdx });
  const budgetCol = findColumn(headers, ['预算', '价格', '金额'], { exclude: ['备注'], skip: weekIdx });
  const budgetNoteCol = kind === 'simple' ? findColumn(headers, ['预算备注'], { skip: weekIdx }) : null;
  const dateCol = kind === 'simple' ? findColumn(headers, ['报备日期', '日期', '报备时间'], { skip: weekIdx }) : null;
  const notesCol = kind === 'simple' ? findColumn(headers, ['备注', '说明'], { exclude: ['预算'], skip: weekIdx }) : null;
  const usedCols = new Set([salesCol, customerCol, statusCol, budgetCol, budgetNoteCol, dateCol, notesCol, ...weekIdx].filter((c): c is number => c !== null));

  const parsed: ParsedRow[] = [];
  const skipped: SkippedRow[] = [];
  let ignored = 0;
  const merged = new Map<string, ParsedRow>();
  const seenSimple = new Map<string, number>();
  let currentSales = '';

  for (let i = header.index + 1; i < rows.length; i++) {
    const row = rows[i] ?? [];
    const rowNo = i + 1;
    const cell = (col: number | null) => (col === null ? '' : text(row[col]));
    const hasContent = row.some((v, idx) => usedCols.has(idx) && text(v) !== '');
    if (!hasContent) continue;

    const salesCell = cell(salesCol);
    if (kind === 'weekly' && salesCell) currentSales = salesCell;
    const salespersonText = kind === 'weekly' ? currentSales : salesCell;
    const customerName = cell(customerCol);

    if (salespersonText === '讨论' || customerName === '应援') {
      ignored++;
      continue;
    }
    if (!customerName) {
      skipped.push({ rowNo, customerName: '', reason: '没有客户名称' });
      continue;
    }
    if (kind === 'weekly' && !salespersonText) {
      skipped.push({ rowNo, customerName, reason: '没有销售' });
      continue;
    }

    const statusRaw = cell(statusCol);
    const budgetRaw = budgetCol === null ? '' : headerText(row[budgetCol]);
    const periods: ParsedPeriod[] = weeks
      .map((w) => ({ periodStart: w.periodStart, label: w.label, note: cell(w.index) }))
      .filter((p) => p.note !== '');

    if (kind === 'weekly') {
      if (periods.length === 0 && !statusRaw && !text(budgetRaw)) {
        skipped.push({ rowNo, customerName, reason: '这一行没有动向、推进情况和预算' });
        continue;
      }
      const key = `${normalizeName(customerName)}\u0000${salespersonText}`;
      const existing = merged.get(key);
      if (existing) {
        existing.rowNos.push(rowNo);
        const byWeek = new Map(existing.periods.map((p) => [p.periodStart, p]));
        for (const p of periods) byWeek.set(p.periodStart, p);
        existing.periods = [...byWeek.values()].sort((a, b) => a.periodStart.localeCompare(b.periodStart));
        if (!existing.statusRaw && statusRaw) existing.statusRaw = statusRaw;
        if (!text(existing.budgetRaw) && text(budgetRaw)) existing.budgetRaw = budgetRaw;
        continue;
      }
      const item: ParsedRow = {
        key: String(rowNo),
        rowNos: [rowNo],
        customerName,
        salespersonText,
        statusRaw,
        budgetRaw,
        budgetNoteRaw: '',
        notes: '',
        reportedOn: null,
        periods: periods.sort((a, b) => a.periodStart.localeCompare(b.periodStart)),
        duplicateOf: null,
      };
      merged.set(key, item);
      parsed.push(item);
      continue;
    }

    const norm = normalizeName(customerName);
    const first = seenSimple.get(norm);
    if (first === undefined) seenSimple.set(norm, rowNo);
    parsed.push({
      key: String(rowNo),
      rowNos: [rowNo],
      customerName,
      salespersonText,
      statusRaw,
      budgetRaw,
      budgetNoteRaw: budgetNoteCol === null ? '' : cell(budgetNoteCol),
      notes: notesCol === null ? '' : cell(notesCol),
      reportedOn: dateCol === null ? null : parseDateCell(row[dateCol]),
      periods: [],
      duplicateOf: first ?? null,
    });
  }

  if (parsed.length + skipped.length > 5000) throw badRequest('一次最多导入 5000 行，请分成几个文件');
  return {
    kind,
    headerRow: header.index + 1,
    weeks,
    year: kind === 'weekly' ? year : null,
    hasSalespersonColumn: salesCol !== null,
    rows: parsed,
    skipped,
    ignored,
  };
}
