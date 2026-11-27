/**
 * 读上传的表格（规则文档 5.1）：只收 .xlsx 和 .csv，单个文件不超过 10MB、5000 行。
 * 读成“行 × 列”的单元格值；合并单元格、公式、富文本都换成普通的值。
 * CSV 先按 UTF-8 读，读不通再按 GB18030（Excel 在中文系统里另存的 CSV 常是这种编码）。
 */
import ExcelJS from 'exceljs';
import { badRequest } from '../http/errors';

export type CellValue = string | number | Date | boolean | null;

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_DATA_ROWS = 5000;

function extOf(fileName: string): string {
  const m = /\.([^.]+)$/.exec(fileName.toLowerCase());
  return m?.[1] ?? '';
}

function decodeText(bytes: Uint8Array): string {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    text = new TextDecoder('gb18030').decode(bytes);
  }
  return text.replace(/^﻿/, '');
}

/** RFC 4180：逗号分隔，双引号包住的字段里可以有逗号、换行，两个双引号表示一个双引号 */
export function parseCsv(text: string): CellValue[][] {
  const rows: CellValue[][] = [];
  let row: CellValue[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field === '') {
      quoted = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.map((r) => r.map((v) => (v === '' ? null : v)));
}

type ExcelValue = ExcelJS.CellValue;

function plainValue(value: ExcelValue): CellValue {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Date) return value;
  if (typeof value === 'object') {
    if ('richText' in value && Array.isArray(value.richText)) return value.richText.map((t) => t.text).join('');
    if ('result' in value) return plainValue((value as { result?: ExcelValue }).result ?? null);
    if ('text' in value && typeof (value as { text?: unknown }).text === 'string') return (value as { text: string }).text;
    if ('error' in value) return null;
  }
  return String(value);
}

async function readXlsx(bytes: Uint8Array): Promise<CellValue[][]> {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(Buffer.from(bytes) as unknown as ArrayBuffer);
  } catch {
    throw badRequest('这个文件打不开，确认是不是 .xlsx 格式的 Excel 文件');
  }
  const sheet = workbook.worksheets[0];
  if (!sheet) throw badRequest('表格里没有工作表');
  const rows: CellValue[][] = [];
  sheet.eachRow({ includeEmpty: true }, (row, rowNumber) => {
    const cells: CellValue[] = [];
    row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      // 合并单元格只有左上角那一格有值，其余格子按空处理（和旧系统读法一致，销售列靠向下顺延补齐）
      const value = cell.isMerged && cell.master !== cell ? null : plainValue(cell.value);
      cells[colNumber - 1] = value;
    });
    rows[rowNumber - 1] = Array.from(cells, (v) => v ?? null);
  });
  return Array.from(rows, (r) => r ?? []);
}

export async function readSheet(fileName: string, bytes: Uint8Array): Promise<CellValue[][]> {
  if (bytes.byteLength === 0) throw badRequest('文件是空的');
  if (bytes.byteLength > MAX_FILE_BYTES) throw badRequest('文件太大了，单个文件不能超过 10MB');
  const ext = extOf(fileName);
  let rows: CellValue[][];
  if (ext === 'csv') rows = parseCsv(decodeText(bytes));
  else if (ext === 'xlsx') rows = await readXlsx(bytes);
  else if (ext === 'xls') throw badRequest('不支持旧版 .xls 格式，请在 Excel 里另存为 .xlsx 再导入');
  else throw badRequest('只能导入 .xlsx 或 .csv 文件');
  if (rows.length > MAX_DATA_ROWS + 12) throw badRequest(`一次最多导入 ${MAX_DATA_ROWS} 行，请分成几个文件`);
  return rows;
}
