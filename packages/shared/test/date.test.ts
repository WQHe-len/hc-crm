import { describe, expect, it } from 'vitest';
import { addDays, beijingDate, diffDays, isIsoDate, isoDate, mondayOf, monthStartOf, sundayOf, weekday } from '../src';

describe('业务日期', () => {
  it('北京时间跨天：UTC 16:00 已经是北京的第二天', () => {
    expect(beijingDate(new Date('2026-11-19T15:59:59Z'))).toBe('2026-11-19');
    expect(beijingDate(new Date('2026-11-19T16:00:00Z'))).toBe('2026-11-20');
  });

  it('不存在的日期返回 null', () => {
    expect(isoDate(2026, 2, 29)).toBeNull();
    expect(isoDate(2028, 2, 29)).toBe('2028-02-29');
    expect(isIsoDate('2026-02-30')).toBe(false);
    expect(isIsoDate('2026-11-20')).toBe(true);
  });

  it('周一开始的一周', () => {
    expect(weekday('2026-11-16')).toBe(0);
    expect(weekday('2026-11-22')).toBe(6);
    expect(mondayOf('2026-11-20')).toBe('2026-11-16');
    expect(sundayOf('2026-11-20')).toBe('2026-11-22');
  });

  it('加减天数、跨月跨年', () => {
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
    expect(diffDays('2027-01-02', '2026-12-30')).toBe(3);
    expect(monthStartOf('2026-11-20')).toBe('2026-11-01');
  });
});
