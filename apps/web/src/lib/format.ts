/** 时间显示一律按北京时间（规则文档 3.3、样式规范的格式约定） */
import { beijingDate } from '@hc/shared';

const BEIJING_OFFSET_MS = 8 * 3_600_000;

function beijingParts(iso: string): { date: string; time: string } {
  const shifted = new Date(new Date(iso).getTime() + BEIJING_OFFSET_MS).toISOString();
  return { date: shifted.slice(0, 10), time: shifted.slice(11, 16) };
}

/** 同一年写“11-20 14:32”，跨年写“2025-11-20 14:32” */
export function formatDateTime(iso: string | null, now = new Date()): string {
  if (!iso) return '—';
  const { date, time } = beijingParts(iso);
  const sameYear = date.slice(0, 4) === beijingDate(now).slice(0, 4);
  return `${sameYear ? date.slice(5) : date} ${time}`;
}

/** 完整日期“2026-11-20” */
export function formatDate(iso: string | null): string {
  if (!iso) return '—';
  return beijingParts(iso).date;
}

/** 业务日期（YYYY-MM-DD）：同一年写“11-20”，跨年写完整日期 */
export function formatBizDate(date: string | null, now = new Date()): string {
  if (!date) return '—';
  return date.slice(0, 4) === beijingDate(now).slice(0, 4) ? date.slice(5) : date;
}
