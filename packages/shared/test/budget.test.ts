import { describe, expect, it } from 'vitest';
import { formatBudgetFull, formatBudgetShort, parseBudget } from '../src';

describe('预算解析（规则文档 5.3）', () => {
  it.each([
    ['108万', 1_080_000],
    ['¥5000', 5_000],
    ['￥5000', 5_000],
    ['1,200,000元', 1_200_000],
    ['5000', 5_000],
    ['1.2W', 12_000],
    ['8千', 8_000],
  ])('只是金额：%s → %i，备注留空', (raw, amount) => {
    expect(parseBudget(raw)).toEqual({ amount, note: '' });
  });

  it.each([
    ['30-50万', 300_000],
    ['80—100万', 800_000],
    ['50万-80万', 500_000],
    ['2.4万/周', 24_000],
    ['50万（Q4 确认）', 500_000],
    ['预计 20 万', 200_000],
  ])('带区间、频率或说明：%s → 取 %i，原文进备注', (raw, amount) => {
    expect(parseBudget(raw)).toEqual({ amount, note: raw });
  });

  it.each(['待定', '无预算', 'Q4', 'T1T2', '12月'])('没有金额：%s → 只进备注', (raw) => {
    expect(parseBudget(raw)).toEqual({ amount: null, note: raw });
  });

  it.each(['', '-', '—', '无', '暂无', 'nan', null, undefined])('空值：%s', (raw) => {
    expect(parseBudget(raw)).toEqual({ amount: null, note: '' });
  });

  it('Excel 里的数字单元格', () => {
    expect(parseBudget(300000)).toEqual({ amount: 300_000, note: '' });
  });
});

describe('金额显示', () => {
  it('列表写“万”，详情写完整金额', () => {
    expect(formatBudgetShort(300_000)).toBe('30 万');
    expect(formatBudgetShort(12_000)).toBe('1.2 万');
    expect(formatBudgetShort(5_000)).toBe('0.5 万');
    expect(formatBudgetShort(null)).toBe('—');
    expect(formatBudgetFull(300_000)).toBe('¥300,000');
  });
});
