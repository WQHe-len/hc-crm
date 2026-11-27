/**
 * 超期提醒的计算（规则文档第 8 节）。
 *
 * 从起算日满 7×N 天算超 1 周，之后每满 7 天加 1 周；N 是提醒周期（周）。
 * 到本周日就会满 7×N 天的，算“本周到期”。终止状态不提醒；N 为 0 或没有设置时不提醒。
 * 起算日由调用方决定（最近一条动向、报备建档、最近一次转移里最晚的那个）；
 * 按周记录的动向用 activityClockDate 换算成那一周的周日。
 */
import { addDays, diffDays, weekday, type IsoDate } from './date';

export type ReminderState =
  | { kind: 'off' }
  | { kind: 'none' }
  | { kind: 'ok'; daysSince: number }
  | { kind: 'due'; daysSince: number }
  | { kind: 'over'; daysSince: number; weeks: number };

export interface ReminderInput {
  startOn: IsoDate | null;
  thresholdWeeks: number | null;
  terminal: boolean;
  today: IsoDate;
}

export function computeReminder({ startOn, thresholdWeeks, terminal, today }: ReminderInput): ReminderState {
  if (terminal) return { kind: 'off' };
  if (!thresholdWeeks || thresholdWeeks <= 0 || !startOn) return { kind: 'none' };
  const daysSince = Math.max(0, diffDays(today, startOn));
  const limit = 7 * thresholdWeeks;
  if (daysSince >= limit) {
    return { kind: 'over', daysSince, weeks: Math.floor(daysSince / 7) - thresholdWeeks + 1 };
  }
  const daysToSunday = 6 - weekday(today);
  if (daysSince + daysToSunday >= limit) return { kind: 'due', daysSince };
  return { kind: 'ok', daysSince };
}

/** 一条跟进从哪天开始计时：按周记录的取那一周的周日，按天记录的取当天 */
export function activityClockDate(periodStart: IsoDate, periodType: 'week' | 'day'): IsoDate {
  return periodType === 'week' ? addDays(periodStart, 6) : periodStart;
}
