import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { claims, customerAliases, customers, distinctPairs, salespersons } from '../src/db/schema';
import { casesOf, customerByName, customerWorld, notificationsFor, type World } from './customer-helpers';

let w: World;
beforeEach(async () => {
  w = await customerWorld();
});
afterEach(() => w.t.sqlite.close());

const report = (client: World['chen'], customerName: string, extra: Record<string, unknown> = {}) =>
  client.post('/api/claims', { customerName, ...extra });

describe('新建报备：规则文档 4.2 的六种情况', () => {
  it('没有同名也没有疑似：新建客户，归属报备人，时间线记“报备建档”，状态“新增客户”', async () => {
    const res = await report(w.chen, '星河传媒', { budget: '30万' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ outcome: 'created', message: '已保存' });
    const detail = (await w.chen.get(`/api/customers/${res.body.customerId}`)).body;
    expect(detail).toMatchObject({ name: '星河传媒', owner: { name: '陈静' }, status: { key: 'new', label: '新增客户' }, budgetAmount: 300_000 });
    expect(detail.timeline.map((e: { kind: string }) => e.kind)).toEqual(['created']);
  });

  it('同名、归属人就是自己：不新建客户，记一次续报', async () => {
    const first = await report(w.chen, '星河传媒');
    const again = await report(w.chen, '星河传媒（ ）');
    expect(again.body).toEqual({ outcome: 'renewed', message: '这是你已有的客户，已记一次续报', customerId: first.body.customerId });
    expect(w.t.db.select().from(customers).all()).toHaveLength(1);
    const kinds = w.t.db.select().from(claims).all().map((c) => c.kind);
    expect(kinds).toEqual(['first', 'renew']);
  });

  it('同名、归属别人：报备进入“待裁定”，开同名冲突单，客户仍归原归属人', async () => {
    const first = await report(w.chen, '星河传媒');
    const res = await report(w.zhou, '星河传媒');
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ outcome: 'pending', message: '已有人报备，已提交主管理员裁定' });
    expect(customerByName(w, '星河传媒')?.ownerSalespersonId).toBe(w.sp.chen.id);
    const [caseRow] = casesOf(w, first.body.customerId);
    expect(caseRow).toMatchObject({ kind: 'same_name', status: 'pending' });
    const pending = w.t.db.select().from(claims).where(eq(claims.status, 'pending')).get();
    expect(pending).toMatchObject({ salespersonId: w.sp.zhou.id, kind: 'conflict', caseId: caseRow?.id });
  });

  it('同一个人重复撞单，不再开新的冲突单', async () => {
    const first = await report(w.chen, '星河传媒');
    await report(w.zhou, '星河传媒');
    const again = await report(w.zhou, '星河传媒');
    expect(again.body.outcome).toBe('already_pending');
    expect(casesOf(w, first.body.customerId)).toHaveLength(1);
  });

  it('疑似、相近的是自己的客户：先问是不是同一家；选“是”记续报并存曾用名', async () => {
    const first = await report(w.chen, '星河传媒');
    const ask = await report(w.chen, '星河传媒集团');
    expect(ask.status).toBe(200);
    expect(ask.body).toEqual({
      outcome: 'confirm_same',
      message: '可能是你已有的「星河传媒」，是同一家吗？',
      candidate: { id: first.body.customerId, name: '星河传媒' },
    });
    expect(w.t.db.select().from(customers).all()).toHaveLength(1);
    const same = await report(w.chen, '星河传媒集团', { sameAsCustomerId: first.body.customerId });
    expect(same.body.outcome).toBe('renewed');
    const aliases = w.t.db.select().from(customerAliases).all().map((a) => a.alias);
    expect(aliases).toEqual(['星河传媒集团']);
  });

  it('疑似、相近的是自己的客户：选“不是”就新建，以后不再互相提示疑似', async () => {
    const first = await report(w.chen, '星河传媒');
    const res = await report(w.chen, '星河影视传媒', { sameAsCustomerId: null });
    expect(res.body.outcome).toBe('created');
    const pair = w.t.db.select().from(distinctPairs).get();
    expect([pair?.customerAId, pair?.customerBId].sort()).toEqual([first.body.customerId, res.body.customerId].sort());
  });

  it('疑似、相近的是别人的客户：新建客户，报备有效，同时开疑似冲突单', async () => {
    const first = await report(w.chen, '星河传媒');
    const res = await report(w.zhou, '星河传媒有限公司');
    expect(res.body).toMatchObject({ outcome: 'created_similar', message: '已保存。发现名称相近的记录，主管理员会确认' });
    const [caseRow] = casesOf(w, res.body.customerId);
    expect(caseRow).toMatchObject({ kind: 'similar', status: 'pending', otherCustomerId: first.body.customerId });
    expect(customerByName(w, '星河传媒有限公司')?.ownerSalespersonId).toBe(w.sp.zhou.id);
  });
});

describe('消息：冲突开单发给主管理员和当事双方，管理层不收（D3）', () => {
  it('同名撞单', async () => {
    await report(w.chen, '星河传媒');
    await report(w.zhou, '星河传媒');
    expect(notificationsFor(w, 'boss').map((n) => n.body)).toEqual(['新的冲突单：「星河传媒」同名撞单']);
    expect(notificationsFor(w, 'zhou').map((n) => n.body)).toEqual(['你报备的「星河传媒」已经有人报备，已提交主管理员裁定']);
    expect(notificationsFor(w, 'chen').map((n) => n.body)).toEqual(['有人报备了你名下的「星河传媒」，已提交主管理员裁定']);
    expect(notificationsFor(w, 'mgr')).toEqual([]);
  });

  it('消息里不写对方销售的姓名', async () => {
    await report(w.chen, '星河传媒');
    await report(w.zhou, '星河传媒有限公司');
    for (const n of [...notificationsFor(w, 'chen'), ...notificationsFor(w, 'zhou')]) {
      expect(n.body).not.toMatch(/陈静|周航/);
    }
  });
});

describe('谁能报到谁名下', () => {
  it('销售一律记在本人名下，传别人的编号也没用', async () => {
    const res = await report(w.chen, '云帆科技', { salespersonId: w.sp.zhou.id });
    expect(customerByName(w, '云帆科技')?.ownerSalespersonId).toBe(w.sp.chen.id);
    expect(res.body.outcome).toBe('created');
  });

  it('管理层代报必须从名单里选销售，离职的不能选', async () => {
    const missing = await report(w.mgr, '云帆科技');
    expect(missing.body.fields).toEqual({ salespersonId: '请选择销售' });
    w.t.db.update(salespersons).set({ active: false }).where(eq(salespersons.id, w.sp.lin.id)).run();
    const inactive = await report(w.mgr, '云帆科技', { salespersonId: w.sp.lin.id });
    expect(inactive.body.fields).toEqual({ salespersonId: '这位销售已离职' });
    const ok = await report(w.mgr, '云帆科技', { salespersonId: w.sp.zhou.id });
    expect(ok.body.outcome).toBe('created');
    expect(customerByName(w, '云帆科技')?.ownerSalespersonId).toBe(w.sp.zhou.id);
  });

  it('管理层代报撞单时，提示语和销售一样，不带冲突单内容', async () => {
    await report(w.chen, '星河传媒');
    const res = await report(w.mgr, '星河传媒', { salespersonId: w.sp.zhou.id });
    expect(res.body).toEqual({ outcome: 'pending', message: '已有人报备，已提交主管理员裁定' });
  });

  it('报备日期不能晚于今天；客户名称不能只有标点', async () => {
    expect((await report(w.chen, '云帆科技', { reportedOn: '2026-11-21' })).body.fields).toEqual({ reportedOn: '报备日期不能晚于今天' });
    expect((await report(w.chen, '（）——')).body.fields).toEqual({ customerName: '客户名称不能只有标点和空格' });
  });
});

describe('实时查重', () => {
  beforeEach(async () => {
    await report(w.chen, '星河传媒');
  });

  it('销售只看到三种状态，看不到对方是谁', async () => {
    const own = await w.chen.get(`/api/customers/check?name=${encodeURIComponent('星河传媒')}`);
    expect(own.body).toEqual({ level: 'none', own: { id: expect.any(Number), name: '星河传媒', kind: 'exact' } });
    const other = await w.zhou.get(`/api/customers/check?name=${encodeURIComponent('星河传媒')}`);
    expect(other.body).toEqual({ level: 'conflict', own: null });
    const similar = await w.zhou.get(`/api/customers/check?name=${encodeURIComponent('星河传媒集团')}`);
    expect(similar.body).toEqual({ level: 'similar', own: null });
    const none = await w.zhou.get(`/api/customers/check?name=${encodeURIComponent('明川汽车')}`);
    expect(none.body).toEqual({ level: 'none', own: null });
  });

  it('管理层看到候选客户和归属人', async () => {
    const res = await w.mgr.get(`/api/customers/check?name=${encodeURIComponent('星河传媒集团')}`);
    expect(res.body.level).toBe('similar');
    expect(res.body.candidates).toEqual([
      { customerId: expect.any(Number), name: '星河传媒', matchedName: '星河传媒', ownerName: '陈静', kind: 'similar' },
    ]);
  });
});

describe('撤回和报备记录', () => {
  it('销售能撤回自己待裁定的报备，冲突单随之关闭；别人的报备撤不了；管理层不能撤', async () => {
    const first = await report(w.chen, '星河传媒');
    await report(w.zhou, '星河传媒');
    const mine = (await w.zhou.get('/api/claims/mine')).body;
    expect(mine).toEqual([
      expect.objectContaining({ customerName: '星河传媒', kind: 'conflict', status: 'pending', canWithdraw: true, publicNote: '' }),
    ]);
    const claimId = mine[0].id;
    expect((await w.chen.post(`/api/claims/${claimId}/withdraw`)).status).toBe(404);
    expect((await w.mgr.post(`/api/claims/${claimId}/withdraw`)).status).toBe(403);
    expect((await w.zhou.post(`/api/claims/${claimId}/withdraw`)).status).toBe(200);
    expect(casesOf(w, first.body.customerId)[0]?.status).toBe('withdrawn');
    expect((await w.zhou.get('/api/claims/mine')).body[0]).toMatchObject({ status: 'withdrawn', canWithdraw: false });
    expect((await w.zhou.post(`/api/claims/${claimId}/withdraw`)).body.error).toBe('只有待裁定的报备可以撤回');
  });

  it('报备记录只有销售有', async () => {
    expect((await w.mgr.get('/api/claims/mine')).status).toBe(403);
  });
});
