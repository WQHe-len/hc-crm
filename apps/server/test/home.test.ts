import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { claims, conflictCases } from '../src/db/schema';
import { DAY_MS, PW } from './helpers';
import { customerWorld, type World } from './customer-helpers';

let w: World;
beforeEach(async () => {
  w = await customerWorld();
});
afterEach(() => w.t.sqlite.close());

/** 测试里的“今天”是北京时间 2026-11-20（周五） */
async function create(client: World['chen'], customerName: string, extra: Record<string, unknown> = {}): Promise<number> {
  const res = await client.post('/api/claims', { customerName, ...extra });
  expect(['created', 'created_similar']).toContain(res.body.outcome);
  return res.body.customerId;
}

const home = async (client: World['chen']) => (await client.get('/api/home')).body;

describe('页头数字', () => {
  it('客户数、本月新增（上月 N）、本月预算；按查看人能看到的范围算', async () => {
    await create(w.chen, '星河传媒', { reportedOn: '2026-11-03', budget: '30万' });
    await create(w.chen, '云帆科技', { reportedOn: '2026-11-18', budget: '20-30万' });
    await create(w.chen, '青禾食品', { reportedOn: '2026-11-19', budget: '待定' });
    await create(w.chen, '远山贸易', { reportedOn: '2026-10-08', budget: '50万' });
    await create(w.zhou, '北辰文旅', { reportedOn: '2026-11-10', budget: '10万' });

    expect((await home(w.chen)).stats).toEqual({ customers: 4, newThisMonth: 3, newLastMonth: 1, budgetThisMonth: 500_000 });
    expect((await home(w.mgr)).stats).toEqual({ customers: 5, newThisMonth: 4, newLastMonth: 1, budgetThisMonth: 600_000 });
  });

  it('点数字打开的列表，条数和数字一致', async () => {
    await create(w.chen, '星河传媒', { reportedOn: '2026-11-03' });
    await create(w.chen, '远山贸易', { reportedOn: '2026-10-08' });
    await create(w.chen, '老客户', { reportedOn: '2026-08-08' });
    const stats = (await home(w.mgr)).stats;
    expect((await w.mgr.get('/api/customers')).body.total).toBe(stats.customers);
    expect((await w.mgr.get('/api/customers?reported=month')).body.total).toBe(stats.newThisMonth);
    expect((await w.mgr.get('/api/customers?reported=prev_month')).body.total).toBe(stats.newLastMonth);
  });

  it('续报不算本月新增；回收站里的客户不算', async () => {
    await create(w.chen, '星河传媒', { reportedOn: '2026-10-08' });
    const renew = await w.chen.post('/api/claims', { customerName: '星河传媒' });
    expect(renew.body.outcome).toBe('renewed');
    const trashed = await create(w.chen, '云帆科技');
    await w.chen.del(`/api/customers/${trashed}`);
    expect((await home(w.chen)).stats).toMatchObject({ customers: 1, newThisMonth: 0, newLastMonth: 1 });
  });
});

describe('待我处理', () => {
  it('主管理员：待裁定的冲突单，写出当事销售和等待天数；管理层和销售没有这一块', async () => {
    const id = await create(w.chen, '星河传媒');
    await w.zhou.post('/api/claims', { customerName: '星河传媒' });

    const admin = await home(w.admin);
    expect(admin.pendingCases).toEqual([
      expect.objectContaining({ kind: 'same_name', customer: { id, name: '星河传媒' }, otherCustomer: null, parties: ['陈静', '周航'], waitingDays: 0 }),
    ]);
    expect((await home(w.mgr)).pendingCases).toBeUndefined();
    expect((await home(w.chen)).pendingCases).toBeUndefined();

    w.t.clock.advance(3 * DAY_MS);
    expect((await home(w.admin)).pendingCases[0].waitingDays).toBe(3);
  });

  it('疑似单写出两边的归属销售；等得最久的排在前面', async () => {
    await create(w.chen, '星河传媒');
    w.t.clock.advance(DAY_MS);
    await create(w.zhou, '星河传媒集团华东分公司');
    await create(w.chen, '云帆科技');
    w.t.clock.advance(DAY_MS);
    await w.zhou.post('/api/claims', { customerName: '云帆科技' });

    const cases = (await home(w.admin)).pendingCases;
    expect(cases.map((c: { kind: string; parties: string[]; waitingDays: number }) => [c.kind, c.parties, c.waitingDays])).toEqual([
      ['similar', ['周航', '陈静'], 1],
      ['same_name', ['陈静', '周航'], 0],
    ]);
  });

  it('销售：本人待裁定的报备，撤回后就不显示了；管理层没有这一块', async () => {
    await create(w.chen, '星河传媒');
    await w.zhou.post('/api/claims', { customerName: '星河传媒', reportedOn: '2026-11-19' });
    const mine = (await home(w.zhou)).myClaims;
    expect(mine).toEqual([
      { id: expect.any(Number), customerName: '星河传媒', result: 'pending', reportedOn: '2026-11-19', resultAt: null, publicNote: '' },
    ]);
    expect((await home(w.chen)).myClaims).toEqual([]);
    expect((await home(w.mgr)).myClaims).toBeUndefined();

    await w.zhou.post(`/api/claims/${mine[0].id}/withdraw`, {});
    expect((await home(w.zhou)).myClaims).toEqual([]);
  });

  it('销售：7 天内出了结果的报备（已转出、未通过、判给你）带主管理员的说明，过了 7 天不再显示', async () => {
    const id = await create(w.chen, '星河传媒');
    await w.mgr.post('/api/customers/transfer', { customerIds: [id], toSalespersonId: w.sp.zhou.id });
    expect((await home(w.chen)).myClaims).toEqual([expect.objectContaining({ customerName: '星河传媒', result: 'transferred', resultAt: expect.any(String) })]);

    // 云帆科技：判给原归属人陈静，周航的报备未通过
    await create(w.chen, '云帆科技');
    await w.zhou.post('/api/claims', { customerName: '云帆科技' });
    const caseOf = (customerId: number) =>
      w.t.db.select().from(conflictCases).where(eq(conflictCases.customerId, customerId)).all().find((c) => c.status === 'pending');
    const yunfan = caseOf(w.t.db.select().from(claims).where(eq(claims.status, 'pending')).get()!.customerId)!;
    await w.admin.post(`/api/cases/${yunfan.id}/decide`, {
      action: 'award',
      awardTo: 'holder',
      internalNote: '陈静的录入时间早',
      publicNote: '客户确认先联系的是另一位同事',
    });

    // 青禾食品：判给新报备人陈静，周航的报备显示已转出
    const qinghe = await create(w.zhou, '青禾食品');
    await w.chen.post('/api/claims', { customerName: '青禾食品' });
    await w.admin.post(`/api/cases/${caseOf(qinghe)!.id}/decide`, {
      action: 'award',
      awardTo: 'claimant',
      internalNote: '客户指定陈静对接',
      publicNote: '客户指定由你对接',
    });

    const zhou = (await home(w.zhou)).myClaims;
    expect(zhou.map((c: { customerName: string; result: string; publicNote: string }) => [c.customerName, c.result, c.publicNote]).sort()).toEqual([
      ['云帆科技', 'rejected', '客户确认先联系的是另一位同事'],
      ['青禾食品', 'transferred', ''],
    ]);
    const chen = (await home(w.chen)).myClaims;
    expect(chen.map((c: { customerName: string; result: string; publicNote: string }) => [c.customerName, c.result, c.publicNote]).sort()).toEqual([
      ['星河传媒', 'transferred', ''],
      ['青禾食品', 'awarded', '客户指定由你对接'],
    ]);

    w.t.clock.advance(8 * DAY_MS);
    // 会话 7 天过期，重新登录
    await w.chen.login('chen', PW.sales);
    expect((await home(w.chen)).myClaims).toEqual([]);
  });
});

describe('本周跟进', () => {
  it('每位销售一行“本周已更新 X / Y”：只算非终止状态的客户，只算手工跟进和周报导入；销售只看到自己这一行', async () => {
    const a = await create(w.chen, '星河传媒');
    const b = await create(w.chen, '云帆科技');
    const c = await create(w.chen, '青禾食品');
    await create(w.zhou, '远山贸易');
    await w.chen.post(`/api/customers/${a}/followups`, { note: '拜访' });
    await w.chen.post(`/api/customers/${b}/status`, { statusKey: 'pri' });
    await w.chen.post(`/api/customers/${c}/status`, { statusKey: 'deal' });

    const all = (await home(w.mgr)).weekly;
    expect(all.map((r: { salesperson: { name: string }; activeCount: number; updatedThisWeek: number }) => [r.salesperson.name, r.updatedThisWeek, r.activeCount])).toEqual([
      ['陈静', 1, 2],
      ['周航', 0, 1],
      ['林悦', 0, 0],
    ]);
    const mine = (await home(w.chen)).weekly;
    expect(mine).toEqual([{ salesperson: { id: w.sp.chen.id, name: '陈静', active: true }, activeCount: 2, updatedThisWeek: 1 }]);
  });
});
