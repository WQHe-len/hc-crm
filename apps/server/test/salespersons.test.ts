import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, PW, seedAccount, seedCustomer, seedSuperAdmin, TestClient } from './helpers';

let t: ReturnType<typeof createTestApp>;
let admin: TestClient;

beforeEach(async () => {
  t = createTestApp();
  await seedSuperAdmin(t.db);
  admin = new TestClient(t.app);
  await admin.login('boss', PW.admin);
});
afterEach(() => t.sqlite.close());

async function add(name: string): Promise<number> {
  const res = await admin.post('/api/admin/salespersons', { name });
  expect(res.status).toBe(201);
  return res.body.id;
}

describe('销售身份', () => {
  it('新增、重名提示、改名', async () => {
    const id = await add('陈静');
    const dup = await admin.post('/api/admin/salespersons', { name: '陈静' });
    expect(dup.status).toBe(409);
    expect(dup.body.error).toBe('已经有这位销售了');
    expect((await admin.patch(`/api/admin/salespersons/${id}`, { name: '陈静怡' })).status).toBe(200);
    expect((await admin.get('/api/admin/salespersons')).body[0].name).toBe('陈静怡');
  });

  it('列表带简称、名下客户数和绑定的账号', async () => {
    const id = await add('陈静');
    await admin.post(`/api/admin/salespersons/${id}/aliases`, { alias: '静姐' });
    seedCustomer(t.db, '星河传媒', id);
    await seedAccount(t.db, { username: 'chen', role: 'sales', salespersonId: id });
    const [row] = (await admin.get('/api/admin/salespersons')).body;
    expect(row).toMatchObject({ name: '陈静', active: true, customerCount: 1, account: { username: 'chen' } });
    expect(row.aliases.map((a: { alias: string }) => a.alias)).toEqual(['静姐']);
  });

  it('名下还有客户时不能设为离职；转走后可以，并提醒停用绑定的账号', async () => {
    const id = await add('陈静');
    const customer = seedCustomer(t.db, '星河传媒', id);
    const blocked = await admin.patch(`/api/admin/salespersons/${id}`, { active: false });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toBe('陈静 名下还有 1 个客户，先在客户页把客户转给别人，再设为离职');

    const other = await add('周航');
    t.sqlite.prepare('update customers set owner_salesperson_id = ? where id = ?').run(other, customer.id);
    await seedAccount(t.db, { username: 'chen', role: 'sales', salespersonId: id });
    const ok = await admin.patch(`/api/admin/salespersons/${id}`, { active: false });
    expect(ok.body).toEqual({ ok: true, warning: '绑定的账号 chen 还能登录，需要的话到“账号”里停用' });
  });

  it('离职的销售不能再绑定新账号', async () => {
    const id = await add('林悦');
    await admin.patch(`/api/admin/salespersons/${id}`, { active: false });
    const res = await admin.post('/api/admin/users', { username: 'lin', password: PW.sales, role: 'sales', salespersonId: id });
    expect(res.body.fields).toEqual({ salespersonId: '这位销售已离职，不能绑定' });
  });
});

describe('简称', () => {
  it('新增和删除', async () => {
    const id = await add('周航');
    const created = await admin.post(`/api/admin/salespersons/${id}/aliases`, { alias: '航哥' });
    expect(created.status).toBe(201);
    expect((await admin.del(`/api/admin/salespersons/${id}/aliases/${created.body.id}`)).status).toBe(200);
    expect((await admin.get('/api/admin/salespersons')).body[0].aliases).toEqual([]);
  });

  it('简称全库唯一，不能和别人的姓名重复，也不用和自己的姓名一样', async () => {
    const zhou = await add('周航');
    const chen = await add('陈静');
    await admin.post(`/api/admin/salespersons/${zhou}/aliases`, { alias: '小周' });
    const taken = await admin.post(`/api/admin/salespersons/${chen}/aliases`, { alias: '小周' });
    expect(taken.status).toBe(409);
    expect(taken.body.error).toBe('简称“小周”已经对应了 周航');
    const otherName = await admin.post(`/api/admin/salespersons/${chen}/aliases`, { alias: '周航' });
    expect(otherName.status).toBe(409);
    const ownName = await admin.post(`/api/admin/salespersons/${chen}/aliases`, { alias: '陈静' });
    expect(ownName.status).toBe(400);
  });

  it('新销售的姓名不能和已有的简称重复', async () => {
    const zhou = await add('周航');
    await admin.post(`/api/admin/salespersons/${zhou}/aliases`, { alias: '海潮' });
    const res = await admin.post('/api/admin/salespersons', { name: '海潮' });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('“海潮”已经是 周航 的简称');
  });
});
