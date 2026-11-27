/**
 * 业务日期工具。
 * - 业务日期一律用 'YYYY-MM-DD' 字符串表示，不带时区。
 * - 业务时区是北京时间（UTC+8，没有夏令时），“今天、本周、本月”都按它算。
 * - 一周从周一开始。
 */

export type IsoDate = string;

const DAY_MS = 86_400_000;
const BEIJING_OFFSET_MS = 8 * 3_600_000;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 年月日 → 'YYYY-MM-DD'；日期不存在（比如 2 月 30 日）时返回 null */
export function isoDate(year: number, month: number, day: number): IsoDate | null {
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
    return null;
  }
  return dt.toISOString().slice(0, 10);
}

export function isIsoDate(value: string): boolean {
  const m = ISO_DATE_RE.exec(value);
  return !!m && isoDate(Number(m[1]), Number(m[2]), Number(m[3])) === value;
}

function toUtcMs(date: IsoDate): number {
  const m = ISO_DATE_RE.exec(date);
  if (!m) throw new Error(`不是有效的日期：${date}`);
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

export function addDays(date: IsoDate, days: number): IsoDate {
  return new Date(toUtcMs(date) + days * DAY_MS).toISOString().slice(0, 10);
}

/** later 比 earlier 晚几天（可以是负数） */
export function diffDays(later: IsoDate, earlier: IsoDate): number {
  return Math.round((toUtcMs(later) - toUtcMs(earlier)) / DAY_MS);
}

/** 周一 = 0 … 周日 = 6，和 Python 的 date.weekday() 一致 */
export function weekday(date: IsoDate): number {
  return (new Date(toUtcMs(date)).getUTCDay() + 6) % 7;
}

export function mondayOf(date: IsoDate): IsoDate {
  return addDays(date, -weekday(date));
}

export function sundayOf(date: IsoDate): IsoDate {
  return addDays(mondayOf(date), 6);
}

export function monthStartOf(date: IsoDate): IsoDate {
  return `${date.slice(0, 7)}-01`;
}

/** 某个时刻在北京时间是哪一天 */
export function beijingDate(at: Date): IsoDate {
  return new Date(at.getTime() + BEIJING_OFFSET_MS).toISOString().slice(0, 10);
}
