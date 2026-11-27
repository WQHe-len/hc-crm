import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { auditEvents, claims, conflictCases, customers, followups, salespersons } from '../src/db/schema';
import { DAY_MS } from './helpers';
import { casesOf, customerByName, customerWorld, notificationsFor, type World } from './customer-helpers';

let w: World;
beforeEach(async () => {
  w = await customerWorld();
});
afterEach(() => w.t.sqlite.close());

async function create(client: World['chen'], customerName: string, extra: Record<string, unknown> = {}): Promise<number> {
  const res = await client.post('/api/claims', { customerName, ...extra });
  expect(['created', 'created_similar']).toContain(res.body.outcome);
  return res.body.customerId;
}

const list = async (client: World['chen'], query = '') => (await client.get(`/api/customers${query ? `?${query}` : ''}`)).body;
const names = (body: { items: Array<{ name: string }> }) => body.items.map((i) => i.name);

describe('按角色取数据', () => {
  it('销售只看到本人名下的客户；打开别人的客户一律“不存在”', async () => {
    const chenId = await create(w.chen, '星河传媒');
    await create(w.zhou, '云帆科技');
    expect(names(await list(w.chen))).toEqual(['星河传媒']);
    expect(names(await list(w.mgr)).sort()).toEqual(['云帆科技', '星河传媒']);
    const peek = await w.zhou.get(`/api/customers/${chenId}`);
    expect(peek.status).toBe(404);
    expect(peek.body.error).toBe('客户不存在');
    expect((await w.zhou.patch(`/api/customers/${chenId}`, { notes: 'x' })).status).toBe(404);
    expect((await w.zhou.del(`/api/customers/${chenId}`)).status).toBe(404);
  });

  it('报备和冲突单只给主管理员看，管理层只看最终结果（D3）', async () => {
    const id = await create(w.chen, '星河传媒');
    await w.zhou.post('/api/claims', { customerName: '星河传媒' });
    const asAdmin = (await w.admin.get(`/api/customers/${id}`)).body;
    expect(asAdmin.claims.map((c: { status: string }) => c.status)).toEqual(['valid', 'pending']);
    expect(asAdmin.cases).toEqual([expect.objectContaining({ kind: 'same_name', status: 'pending' })]);
    const asManager = (await w.mgr.get(`/api/customers/${id}`)).body;
    expect(asManager.claims).toBeUndefined();
    expect(asManager.cases).toBeUndefined();
    expect(asManager.conflictPending).toBe(false);
    expect((await w.chen.get(`/api/customers/${id}`)).body.conflictPending).toBe(true);
  });
});

describe('客户列表', () => {
  it('搜索按标准化名比对：搜“北京”能找到“星辰传媒（北京）有限公司”，也能搜曾用名、备注', async () => {
    await create(w.chen, '星辰传媒（北京）有限公司');
    const id = await create(w.chen, '青禾食品', { notes: '老板关注' });
    await w.chen.patch(`/api/customers/${id}`, { name: '青禾食品集团' });
    expect(names(await list(w.chen, `q=${encodeURIComponent('北京')}`))).toEqual(['星辰传媒（北京）有限公司']);
    expect(names(await list(w.chen, `q=${encodeURIComponent('青禾食品')}`))).toEqual(['青禾食品集团']);
    expect(names(await list(w.chen, `q=${encodeURIComponent('老板')}`))).toEqual(['青禾食品集团']);
  });

  it('管理层可以按归属销售搜索和筛选', async () => {
    await create(w.chen, '星河传媒');
    await create(w.zhou, '云帆科技');
    expect(names(await list(w.mgr, `q=${encodeURIComponent('周航')}`))).toEqual(['云帆科技']);
    expect(names(await list(w.mgr, `salespersonId=${w.sp.chen.id}`))).toEqual(['星河传媒']);
  });

  it('按报备日期筛选：本月、上月、近 30 天、自定义', async () => {
    // 名字故意取得互不相近，免得触发“是不是同一家”的确认
    await create(w.chen, '明川汽车', { reportedOn: '2026-11-02' });
    await create(w.chen, '青禾食品', { reportedOn: '2026-10-25' });
    await create(w.chen, '远山贸易', { reportedOn: '2026-08-01' });
    expect(names(await list(w.chen, 'reported=month'))).toEqual(['明川汽车']);
    expect(names(await list(w.chen, 'reported=prev_month'))).toEqual(['青禾食品']);
    expect(names(await list(w.chen, 'reported=30d'))).toEqual(['明川汽车', '青禾食品']);
    expect(names(await list(w.chen, 'reported=custom&from=2026-08-01&to=2026-08-31'))).toEqual(['远山贸易']);
  });

  it('超期：新客户按“新增客户”的 2 周算，从报备建档那天起', async () => {
    await create(w.chen, '刚报的', { reportedOn: '2026-11-19' });
    await create(w.chen, '报了很久', { reportedOn: '2026-10-30' });
    const body = await list(w.chen);
    const stale = body.items.find((i: { name: string }) => i.name === '报了很久');
    expect(stale.reminder).toEqual({ kind: 'over', daysSince: 21, weeks: 2 });
    expect(stale.effectiveThresholdWeeks).toBe(2);
    expect(names(await list(w.chen, 'overdue=1'))).toEqual(['报了很久']);
  });

  it('排序和分页', async () => {
    await create(w.chen, '甲公司', { budget: '10万', reportedOn: '2026-11-01' });
    await create(w.chen, '乙公司', { budget: '50万', reportedOn: '2026-11-03' });
    await create(w.chen, '丙公司', { reportedOn: '2026-11-02' });
    expect(names(await list(w.chen))).toEqual(['乙公司', '丙公司', '甲公司']);
    expect(names(await list(w.chen, 'sort=budget&order=desc'))).toEqual(['乙公司', '甲公司', '丙公司']);
    const page2 = await list(w.chen, 'pageSize=2&page=2');
    expect(page2).toMatchObject({ total: 3, page: 2, pageSize: 2 });
    expect(names(page2)).toEqual(['甲公司']);
  });
});

describe('修改客户和改名', () => {
  it('改名后旧名字存为曾用名，修改记录里有改前改后', async () => {
    const id = await create(w.chen, '星河传媒');
    const res = await w.chen.patch(`/api/customers/${id}`, { name: '星河文化传媒', budget: '30-50万' });
    expect(res.body).toEqual({ ok: true });
    const detail = (await w.chen.get(`/api/customers/${id}`)).body;
    expect(detail).toMatchObject({ name: '星河文化传媒', aliases: ['星河传媒'], budgetAmount: 300_000, budgetNote: '30-50万' });
    expect(detail.history[0]).toMatchObject({ action: 'customer.update', username: 'chen' });
    expect(detail.history[0].detail.name).toEqual({ from: '星河传媒', to: '星河文化传媒' });
  });

  it('改成别人客户的名字不行；管理层看得到归属，销售看不到', async () => {
    await create(w.zhou, '云帆科技');
    const id = await create(w.chen, '星河传媒');
    const bySales = await w.chen.patch(`/api/customers/${id}`, { name: '云帆科技' });
    expect(bySales.status).toBe(409);
    expect(bySales.body.error).toBe('已经有同名客户，不能改成这个名字');
    const byManager = await w.mgr.patch(`/api/customers/${id}`, { name: '云帆科技' });
    expect(byManager.body.error).toBe('已经有同名客户「云帆科技」（归 周航），不能改成这个名字；如果是同一家，请联系主管理员合并');
  });

  it('改名后和别人的客户名称相近，就开疑似冲突单——改名洗不掉冲突（4.4）', async () => {
    const other = await create(w.zhou, '云帆科技');
    const id = await create(w.chen, '星河传媒');
    const res = await w.chen.patch(`/api/customers/${id}`, { name: '云帆科技集团' });
    expect(res.body).toEqual({ ok: true, warning: '改名后和已有客户名称相近，已提交主管理员确认' });
    expect(casesOf(w, id)).toEqual([expect.objectContaining({ kind: 'similar', otherCustomerId: other, status: 'pending' })]);
    expect(notificationsFor(w, 'zhou').at(-1)?.body).toBe('有客户改名后和你名下的「云帆科技」名称相近，主管理员会确认');
  });

  it('报备日期不能晚于今天', async () => {
    const id = await create(w.chen, '星河传媒');
    expect((await w.chen.patch(`/api/customers/${id}`, { reportedOn: '2026-12-01' })).body.fields).toEqual({ reportedOn: '报备日期不能晚于今天' });
  });
});

describe('回收站（第 10 节）', () => {
  it('有待裁定冲突单的客户不能删除；管理层看到的提示不带冲突单内容', async () => {
    const id = await create(w.chen, '星河传媒');
    await w.zhou.post('/api/claims', { customerName: '星河传媒' });
    expect((await w.chen.del(`/api/customers/${id}`)).body.error).toBe('这个客户有待裁定的冲突单，裁定后才能删除');
    expect((await w.mgr.del(`/api/customers/${id}`)).body.error).toBe('正在由主管理员处理，暂不能删除');
  });

  it('销售能删除和恢复自己的客户，但不能彻底删除；同名客户已经存在时不能恢复', async () => {
    const id = await create(w.chen, '星河传媒');
    expect((await w.chen.del(`/api/customers/${id}`)).status).toBe(200);
    const trash = await list(w.chen, 'trash=1');
    expect(trash.items).toEqual([expect.objectContaining({ name: '星河传媒', daysLeft: 30 })]);
    expect(names(await list(w.chen))).toEqual([]);
    expect((await w.chen.del(`/api/customers/${id}/purge`)).status).toBe(403);
    await create(w.chen, '星河传媒');
    expect((await w.chen.post(`/api/customers/${id}/restore`)).body.error).toBe('已经有同名客户，不能恢复');
  });

  it('彻底删除连同报备和跟进一起删掉，审计记录保留', async () => {
    const id = await create(w.chen, '星河传媒');
    await w.chen.del(`/api/customers/${id}`);
    expect((await w.mgr.del(`/api/customers/${id}/purge`)).status).toBe(200);
    expect(w.t.db.select().from(claims).all()).toEqual([]);
    expect(w.t.db.select().from(followups).all()).toEqual([]);
    const actions = w.t.db.select().from(auditEvents).where(eq(auditEvents.objectId, String(id))).all().map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['claim.create', 'customer.delete', 'customer.purge']));
  });

  it('回收站里超过 30 天的客户自动彻底删除', async () => {
    const id = await create(w.chen, '星河传媒');
    await w.chen.del(`/api/customers/${id}`);
    w.t.clock.advance(31 * DAY_MS);
    await w.mgr.login('mgr', 'test-manager-pass-1');
    expect((await list(w.mgr, 'trash=1')).items).toEqual([]);
    expect(w.t.db.select().from(customers).all()).toEqual([]);
  });
});

describe('离职交接：批量转移（第 10 节）', () => {
  it('转给另一位销售：原归属人的报备“已转出”，时间线记“归属变更”，双方各收到消息', async () => {
    const id = await create(w.chen, '星河传媒');
    const res = await w.mgr.post('/api/customers/transfer', { customerIds: [id], toSalespersonId: w.sp.zhou.id });
    expect(res.body).toEqual({ transferred: 1, skipped: [] });
    expect(customerByName(w, '星河传媒')?.ownerSalespersonId).toBe(w.sp.zhou.id);
    expect((await w.chen.get('/api/claims/mine')).body[0]).toMatchObject({ customerName: '星河传媒', status: 'transferred' });
    const detail = (await w.zhou.get(`/api/customers/${id}`)).body;
    expect(detail.timeline[0]).toMatchObject({ kind: 'transferred', note: '由 陈静 转给 周航' });
    expect(notificationsFor(w, 'chen').at(-1)?.body).toBe('「星河传媒」已转给别的同事');
    expect(notificationsFor(w, 'zhou').at(-1)?.body).toBe('「星河传媒」已转到你名下');
    expect((await w.chen.get(`/api/customers/${id}`)).status).toBe(404);
  });

  it('有待裁定冲突单的客户跳过，并说明原因；不能转给离职的销售；销售不能转', async () => {
    const pending = await create(w.chen, '星河传媒');
    await w.zhou.post('/api/claims', { customerName: '星河传媒' });
    const free = await create(w.chen, '青禾食品');
    const res = await w.mgr.post('/api/customers/transfer', { customerIds: [pending, free], toSalespersonId: w.sp.lin.id });
    expect(res.body).toEqual({ transferred: 1, skipped: [{ id: pending, name: '星河传媒', reason: '有待裁定的冲突单，裁定后再转' }] });
    w.t.db.update(salespersons).set({ active: false }).where(eq(salespersons.id, w.sp.zhou.id)).run();
    const inactive = await w.mgr.post('/api/customers/transfer', { customerIds: [free], toSalespersonId: w.sp.zhou.id });
    expect(inactive.body.fields).toEqual({ toSalespersonId: '这位销售已离职' });
    expect((await w.chen.post('/api/customers/transfer', { customerIds: [free], toSalespersonId: w.sp.lin.id })).status).toBe(403);
  });
});

describe('单个客户的提醒周期（D8）', () => {
  it('管理层能改、能恢复跟随状态；销售不能改', async () => {
    const id = await create(w.chen, '星河传媒');
    expect((await w.chen.patch(`/api/customers/${id}/threshold`, { weeks: 6 })).status).toBe(403);
    await w.mgr.patch(`/api/customers/${id}/threshold`, { weeks: 6 });
    expect((await w.chen.get(`/api/customers/${id}`)).body).toMatchObject({ thresholdWeeks: 6, effectiveThresholdWeeks: 6 });
    await w.mgr.patch(`/api/customers/${id}/threshold`, { weeks: null });
    expect((await w.chen.get(`/api/customers/${id}`)).body).toMatchObject({ thresholdWeeks: null, effectiveThresholdWeeks: 2 });
  });
});

describe('审计：查看和搜索也要记', () => {
  it('打开客户详情记一条；搜索由前端提交最后一次输入', async () => {
    const id = await create(w.chen, '星河传媒');
    await w.chen.get(`/api/customers/${id}`);
    await w.chen.post('/api/customers/search-log', { q: '星河' });
    const rows = w.t.db.select().from(auditEvents).where(and(eq(auditEvents.username, 'chen'))).all();
    expect(rows.map((r) => r.action)).toEqual(expect.arrayContaining(['customer.view', 'customer.search']));
    const search = rows.find((r) => r.action === 'customer.search');
    expect(JSON.parse(search?.detail ?? '{}')).toEqual({ q: '星河' });
  });
});

describe('状态和销售名单', () => {
  it('所有人都能读跟进状态；销售名单只给管理层和主管理员', async () => {
    const statuses = (await w.chen.get('/api/statuses')).body;
    expect(statuses.map((s: { key: string }) => s.key)).toEqual(['new', 'pri', 'green', 'wait', 'deal', 'paused', 'lost']);
    expect((await w.chen.get('/api/salespersons')).status).toBe(403);
    expect((await w.mgr.get('/api/salespersons')).body.map((s: { name: string }) => s.name)).toEqual(['陈静', '周航', '林悦']);
  });

  it('冲突单状态里有“已撤回”', async () => {
    const id = await create(w.chen, '星河传媒');
    await w.zhou.post('/api/claims', { customerName: '星河传媒' });
    const claimId = (await w.zhou.get('/api/claims/mine')).body[0].id;
    await w.zhou.post(`/api/claims/${claimId}/withdraw`);
    expect(w.t.db.select().from(conflictCases).where(eq(conflictCases.customerId, id)).get()?.status).toBe('withdrawn');
  });
});
