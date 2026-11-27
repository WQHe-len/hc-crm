import { describe, expect, it } from 'vitest';
import { describeAuditDetail } from '../src';

const statusLabel = (k: string) => ({ new: '新增客户', green: '持续跟进', c1: '待签约' })[k] ?? k;
const say = (action: string, detail: unknown) => describeAuditDetail(action, detail, { statusLabel });

describe('审计详情写成中文', () => {
  it('没有详情就是空的', () => {
    expect(say('auth.login', null)).toBe('');
  });

  it('改前改后写成“甲 → 乙”，长文字只说改过', () => {
    expect(say('customer.update', { name: { from: '星河', to: '星河传媒' }, notes: { from: 'a', to: 'b' } })).toBe('名称：星河 → 星河传媒；备注已修改');
    expect(say('customer.update', { budget: { from: { amount: null, note: '' }, to: { amount: 300000, note: '' } }, reason: '导入' })).toBe('预算：空 → ¥300,000（导入）');
    expect(say('status.update', { defaultThresholdWeeks: { from: 2, to: 0 }, tone: { from: 'custom-1', to: 'custom-2' } })).toBe('默认提醒周期：2 周 → 不提醒；颜色已修改');
    expect(say('account.update', { role: { from: 'sales', to: 'manager' }, active: { from: true, to: false } })).toBe('角色：销售 → 管理层；停用');
  });

  it('状态写状态名', () => {
    expect(say('customer.status', { from: 'new', to: 'green', withNote: true, followupId: 3 })).toBe('状态：新增客户 → 持续跟进，同时写了跟进');
    expect(say('followup.update', { followupId: 1, changes: [{ field: 'note', from: 'x', to: 'y' }, { field: 'status', from: 'green', to: 'c1' }] })).toBe('内容已修改；状态：持续跟进 → 待签约');
    expect(say('status.reorder', { from: ['新增客户', '持续跟进'], to: ['持续跟进', '新增客户'] })).toBe('新顺序：持续跟进、新增客户');
  });

  it('提醒周期：空是跟随状态，0 是不提醒', () => {
    expect(say('customer.threshold', { from: null, to: 0 })).toBe('提醒周期：跟随状态 → 不提醒');
  });

  it('报备、裁定、导入写成一句话', () => {
    expect(say('claim.create', { outcome: 'pending', salesperson: '陈晨' })).toBe('撞单，等主管理员裁定；代 陈晨 报备');
    expect(
      say('case.decide', {
        option: 'award_claimant',
        awardedTo: '周舟',
        internalNote: '周舟先联系的客户',
        publicNote: '',
        redecide: true,
        previous: { status: 'decided', decision: 'keep_owner', awardedTo: '陈晨' },
      }),
    ).toBe('改判：判给新报备人（上次：判给原归属人，归 陈晨）；客户归 周舟；理由：周舟先联系的客户');
    expect(say('import.commit', { kind: 'weekly', summary: { new: 3, existing: 5, skip: 1 }, ignored: 2, aliasesSaved: 0, rows: [] })).toBe(
      '周报：新客户 3、本人已有 5、跳过 1；按规则忽略 2 行',
    );
    expect(say('export.customers', { format: 'xlsx', rows: 12, filters: {} })).toBe('Excel，12 行');
  });

  it('认不出的操作也不会报错', () => {
    expect(say('something.new', { foo: { from: 1, to: 2 } })).toBe('foo：1 → 2');
    expect(say('something.new', { a: 1 })).toBe('{"a":1}');
  });
});
