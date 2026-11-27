import { describe, expect, it } from 'vitest';
import { activityClockDate, addDays, computeReminder } from '../src';

// 2026-11-20 是周五
const today = '2026-11-20';
const base = { thresholdWeeks: 4, terminal: false, today };

describe('超期计算（规则文档第 8 节）', () => {
  it('4 周周期：满 28 天算超 1 周，27 天还没超', () => {
    expect(computeReminder({ ...base, startOn: addDays(today, -28) })).toEqual({ kind: 'over', daysSince: 28, weeks: 1 });
    expect(computeReminder({ ...base, startOn: addDays(today, -27) }).kind).not.toBe('over');
  });

  it('之后每满 7 天加 1 周', () => {
    expect(computeReminder({ ...base, startOn: addDays(today, -35) })).toMatchObject({ kind: 'over', weeks: 2 });
    expect(computeReminder({ ...base, startOn: addDays(today, -41) })).toMatchObject({ kind: 'over', weeks: 2 });
    expect(computeReminder({ ...base, startOn: addDays(today, -42) })).toMatchObject({ kind: 'over', weeks: 3 });
  });

  it('到本周日会超期的算“本周到期”', () => {
    // 今天周五，离周日还有 2 天：26 天 + 2 = 28，周日到期
    expect(computeReminder({ ...base, startOn: addDays(today, -26) }).kind).toBe('due');
    expect(computeReminder({ ...base, startOn: addDays(today, -25) }).kind).toBe('ok');
  });

  it('终止状态不提醒，周期为 0 或没有设置不提醒', () => {
    expect(computeReminder({ ...base, startOn: '2020-01-01', terminal: true }).kind).toBe('off');
    expect(computeReminder({ ...base, startOn: '2020-01-01', thresholdWeeks: 0 }).kind).toBe('none');
    expect(computeReminder({ ...base, startOn: '2020-01-01', thresholdWeeks: null }).kind).toBe('none');
  });

  it('起算日在今天之后按 0 天算', () => {
    expect(computeReminder({ ...base, startOn: addDays(today, 3) })).toEqual({ kind: 'ok', daysSince: 0 });
  });

  it('按周记录的动向从那一周的周日开始算，按天记录的从当天算', () => {
    expect(activityClockDate('2026-11-02', 'week')).toBe('2026-11-08');
    expect(activityClockDate('2026-11-05', 'day')).toBe('2026-11-05');
  });
});
