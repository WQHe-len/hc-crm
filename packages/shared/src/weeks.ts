/**
 * 周报的周列表头 → 那一周的周一（规则文档 5.3）。
 *
 * 表头写的是区间，比如“6.27-7.3”“（7.4-7.10）”“10.14-10.18本周进展”。
 * 区间取中点，归到中点所在那一周的周一：6.27-7.3（周六到周五）→ 6 月 29 日那周。
 * 年份自动推断：默认今年；如果起始日比今天晚 60 天以上，算作去年（年初导入上一年的周报）。
 * 预览里可以手动指定年份，传 year 时不再自动推断。
 * 逻辑和旧系统 _week_from_header 一致，对照数据见 test/fixtures/v1-parity.json。
 */
import { addDays, diffDays, isoDate, weekday, type IsoDate } from './date';

export interface WeekColumn {
  /** 那一周的周一 */
  periodStart: IsoDate;
  /** 展示用标签，比如“6.27-7.3” */
  label: string;
  /** 区间起始日所在的年份 */
  startYear: number;
}

const WEEK_COL_RE = /^\s*[(]?\s*(\d{1,2})\s*[./]\s*(\d{1,2})\s*[-~～—–]\s*(\d{1,2})\s*[./]\s*(\d{1,2})\s*[)]?\s*(.*)$/u;

export function parseWeekHeader(header: unknown, options: { today: IsoDate; year?: number }): WeekColumn | null {
  if (header === null || header === undefined) return null;
  // 全角转半角，换行等空白合并成一个空格
  const text = String(header).normalize('NFKC').replace(/\s+/g, ' ').trim();
  const m = WEEK_COL_RE.exec(text);
  if (!m) return null;
  const tail = (m[5] ?? '').trim();
  if (tail.includes('/')) return null;

  const [m1, d1, m2, d2] = [m[1], m[2], m[3], m[4]].map(Number) as [number, number, number, number];
  const crossesYear = m2 < m1 || (m2 === m1 && d2 < d1);

  const build = (startYear: number): { start: IsoDate; end: IsoDate } | null => {
    const start = isoDate(startYear, m1, d1);
    const end = isoDate(startYear + (crossesYear ? 1 : 0), m2, d2);
    return start && end ? { start, end } : null;
  };

  let startYear = options.year ?? Number(options.today.slice(0, 4));
  let range = build(startYear);
  if (!range) return null;
  if (options.year === undefined && diffDays(range.start, options.today) > 60) {
    startYear -= 1;
    range = build(startYear);
    if (!range) return null;
  }

  const mid = addDays(range.start, Math.floor(diffDays(range.end, range.start) / 2));
  const monday = addDays(mid, -weekday(mid));
  return { periodStart: monday, label: `${m1}.${d1}-${m2}.${d2}`, startYear };
}
