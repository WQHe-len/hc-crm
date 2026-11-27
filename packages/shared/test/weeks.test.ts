import { describe, expect, it } from 'vitest';
import { parseWeekHeader } from '../src';
import parity from './fixtures/v1-parity.json';

describe('周列表头：和旧系统逐项一致', () => {
  it.each(parity.weeks)('今天 $today，表头「$header」', ({ today, header, result }) => {
    const parsed = parseWeekHeader(header, { today });
    expect(parsed && { periodStart: parsed.periodStart, label: parsed.label }).toEqual(result);
  });
});

describe('周列表头：规则', () => {
  const today = '2026-11-20';

  it('区间取中点，归到那一周的周一', () => {
    expect(parseWeekHeader('6.27-7.3', { today })?.periodStart).toBe('2026-06-29');
  });

  it('表头里有换行或全角数字也能识别', () => {
    expect(parseWeekHeader('11.16-11.20\n本周进展', { today })?.periodStart).toBe('2026-11-16');
    expect(parseWeekHeader('（１１.１６-１１.２０）', { today })?.periodStart).toBe('2026-11-16');
  });

  it('手动指定年份时不再自动推断', () => {
    const parsed = parseWeekHeader('6.27-7.3', { today, year: 2025 });
    expect(parsed?.startYear).toBe(2025);
    expect(parsed?.periodStart).toBe('2025-06-30');
  });

  it('不是周区间的表头返回 null', () => {
    expect(parseWeekHeader('推进情况', { today })).toBeNull();
    expect(parseWeekHeader(null, { today })).toBeNull();
  });
});
