import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { eq } from 'drizzle-orm';
import { auditEvents, customers } from '../src/db/schema';
import { purgeOldViewEvents } from '../src/system/audit-log';
import { DAY_MS, FIXED_NOW, TestClient } from './helpers';
import { customerWorld, type World } from './customer-helpers';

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

const statuses = async () => (await w.admin.get('/api/admin/statuses')).body as Array<Record<string, any>>;
const statusOf = async (key: string) => (await statuses()).find((s) => s.key === key)!;

describe('只有主管理员能用', () => {
  it('管理层和销售一律 403', async () => {
    for (const client of [w.mgr, w.chen]) {
      expect((await client.get('/api/admin/statuses')).status).toBe(403);
      expect((await client.post('/api/admin/statuses', { label: '待签约' })).status).toBe(403);
      expect((await client.get('/api/admin/audit')).status).toBe(403);
      expect((await client.get('/api/admin/audit/export')).status).toBe(403);
      expect((await client.download('/api/admin/backup')).status).toBe(403);
    }
  });
});

describe('跟进状态与提醒', () => {
  it('列出全部状态，带“用过没有”和改默认周期会影响多少客户', async () => {
    await create(w.chen, '星河传媒');
    const other = await create(w.chen, '云帆科技');
    await w.admin.patch(`/api/customers/${other}/threshold`, { weeks: 6 });
    const list = await statuses();
    expect(list.map((s) => s.key)).toEqual(['new', 'pri', 'green', 'wait', 'deal', 'paused', 'lost']);
    expect(list[0]).toMatchObject({ key: 'new', builtin: true, defaultThresholdWeeks: 2, customerCount: 2, followingCount: 1, used: true });
    expect(list[1]).toMatchObject({ key: 'pri', customerCount: 0, used: false });
  });

  it('新增自定义状态（比如“待签约”）：排在终止状态前面，不能重名', async () => {
    const res = await w.admin.post('/api/admin/statuses', { label: '待签约', defaultThresholdWeeks: 3 });
    expect(res.status).toBe(201);
    const list = await statuses();
    expect(list.map((s) => s.label)).toEqual(['新增客户', '重点推进', '持续跟进', '等待反馈', '待签约', '已成交', '暂缓', '已流失']);
    expect(list[4]).toMatchObject({ key: 'c1', builtin: false, terminal: false, defaultThresholdWeeks: 3, tone: 'custom-1', used: false });
    const dup = await w.admin.post('/api/admin/statuses', { label: '待 签约' });
    expect(dup.status).toBe(409);
    expect(dup.body.fields.label).toBe('和已有的状态重名');
    // 终止状态排在最后，不用设周期
    await w.admin.post('/api/admin/statuses', { label: '已续约', terminal: true });
    expect((await statuses()).at(-1)).toMatchObject({ label: '已续约', terminal: true, defaultThresholdWeeks: null });
    // 全站的状态列表、看板马上有这一列
    expect((await w.chen.get('/api/statuses')).body.map((s: { label: string }) => s.label)).toContain('待签约');
    expect((await w.chen.get('/api/customers/board')).body.columns.map((c: { status: { label: string } }) => c.status.label)).toContain('待签约');
  });

  it('内置状态不能删、不能改名；用过的自定义状态不能删；没用过的可以删', async () => {
    await w.admin.post('/api/admin/statuses', { label: '待签约' });
    await w.admin.post('/api/admin/statuses', { label: '试用中' });
    const id = await create(w.chen, '星河传媒');
    await w.chen.post(`/api/customers/${id}/status`, { statusKey: 'c1' });

    expect((await w.admin.del('/api/admin/statuses/new')).body.error).toBe('内置状态不能删除');
    expect((await w.admin.patch('/api/admin/statuses/pri', { label: '重点' })).body.error).toBe('内置状态不能改名');
    const used = await w.admin.del('/api/admin/statuses/c1');
    expect(used.status).toBe(409);
    expect(used.body.error).toContain('不能删除');
    expect((await w.admin.del('/api/admin/statuses/c2')).status).toBe(200);
    expect((await statuses()).map((s) => s.key)).not.toContain('c2');
    // 自定义状态可以改名，审计记下改前改后
    await w.admin.patch('/api/admin/statuses/c1', { label: '待签合同' });
    expect((await statusOf('c1')).label).toBe('待签合同');
    const audit = w.t.db.select().from(auditEvents).where(eq(auditEvents.action, 'status.update')).get()!;
    expect(JSON.parse(audit.detail!)).toEqual({ label: { from: '待签约', to: '待签合同' } });
  });

  it('改默认提醒周期：没有单独设置周期的客户马上按新周期算；终止状态不用设周期', async () => {
    const id = await create(w.chen, '星河传媒', { reportedOn: '2026-11-03' });
    expect((await w.chen.get(`/api/customers/${id}`)).body.reminder.kind).toBe('over');
    expect((await w.admin.patch('/api/admin/statuses/new', { defaultThresholdWeeks: 3 })).status).toBe(200);
    expect((await w.chen.get(`/api/customers/${id}`)).body).toMatchObject({ effectiveThresholdWeeks: 3, reminder: { kind: 'ok' } });
    expect((await w.admin.patch('/api/admin/statuses/deal', { defaultThresholdWeeks: 2 })).body.error).toBe('终止状态不提醒，不用设提醒周期');
    expect((await w.admin.patch('/api/admin/statuses/new', { defaultThresholdWeeks: 60 })).body.fields.defaultThresholdWeeks).toBe('周数最多 52');
    const audit = w.t.db.select().from(auditEvents).where(eq(auditEvents.action, 'status.update')).get()!;
    expect(JSON.parse(audit.detail!)).toEqual({ defaultThresholdWeeks: { from: 2, to: 3 } });
  });

  it('调整顺序：按新顺序列出全部状态；列表变了就要刷新再调', async () => {
    const order = ['pri', 'new', 'green', 'wait', 'deal', 'paused', 'lost'];
    expect((await w.admin.request('PUT', '/api/admin/statuses/order', { keys: order })).status).toBe(200);
    expect((await w.chen.get('/api/statuses')).body.map((s: { key: string }) => s.key)).toEqual(order);
    const bad = await w.admin.request('PUT', '/api/admin/statuses/order', { keys: ['pri', 'new'] });
    expect(bad.body.error).toBe('状态列表有变化，请刷新页面后再调整');
    const audits = w.t.db.select().from(auditEvents).where(eq(auditEvents.action, 'status.reorder')).all();
    expect(audits).toHaveLength(1);
    // 记的是状态名，不是内部 key
    expect(JSON.parse(audits[0]!.detail!).to.slice(0, 2)).toEqual(['重点推进', '新增客户']);
  });
});

describe('审计日志', () => {
  it('最新的在前；可以按人、操作、关键词、时间、失败筛选', async () => {
    await create(w.chen, '星河传媒');
    await create(w.zhou, '云帆科技');
    const wrong = new TestClient(w.t.app);
    await wrong.login('chen', 'wrong-pass-1');

    const all = (await w.admin.get('/api/admin/audit')).body;
    expect(all.total).toBeGreaterThan(5);
    expect(all.items[0].at >= all.items.at(-1).at).toBe(true);

    const claimsOnly = (await w.admin.get('/api/admin/audit?action=claim.create')).body;
    expect(claimsOnly.items.map((e: { objectName: string }) => e.objectName).sort()).toEqual(['云帆科技', '星河传媒']);

    const users = (await w.admin.get('/api/admin/audit/users')).body;
    const chenId = users.find((u: { username: string }) => u.username === 'chen').userId;
    const byChen = (await w.admin.get(`/api/admin/audit?userId=${chenId}&action=claim.create`)).body;
    expect(byChen.items.map((e: { objectName: string }) => e.objectName)).toEqual(['星河传媒']);

    expect((await w.admin.get(`/api/admin/audit?q=${encodeURIComponent('云帆')}`)).body.items.every((e: { objectName: string }) => e.objectName === '云帆科技')).toBe(true);
    const failed = (await w.admin.get('/api/admin/audit?success=0')).body;
    expect(failed.items).toEqual([expect.objectContaining({ action: 'auth.login_failed', success: false })]);
    // 时间按北京时间的日期筛：今天是 2026-11-20
    expect((await w.admin.get('/api/admin/audit?from=2026-11-20&to=2026-11-20')).body.total).toBe(all.total);
    expect((await w.admin.get('/api/admin/audit?from=2026-11-21')).body.total).toBe(0);
  });

  it('按使用段分组：一次登录一组，带这一段做得最多的操作', async () => {
    await create(w.chen, '星河传媒');
    await create(w.chen, '云帆科技');
    const sessions = (await w.admin.get('/api/admin/audit/sessions')).body;
    const chen = sessions.items.find((s: { username: string }) => s.username === 'chen');
    expect(chen).toMatchObject({ count: expect.any(Number), topActions: expect.arrayContaining([{ action: 'claim.create', count: 2 }]) });
    const events = (await w.admin.get(`/api/admin/audit?sessionId=${chen.sessionId}`)).body;
    expect(events.items.every((e: { sessionId: string }) => e.sessionId === chen.sessionId)).toBe(true);
    expect(events.total).toBe(chen.count);
  });

  it('导出 CSV 不限条数，导出本身也记一条审计', async () => {
    await create(w.chen, '星河传媒');
    const res = await w.admin.download('/api/admin/audit/export?action=claim.create');
    expect(res.status).toBe(200);
    expect([...res.bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const lines = new TextDecoder().decode(res.bytes).trim().split('\r\n');
    expect(lines[0]).toContain('时间（北京）');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('新建报备');
    // 角色和详情写成中文，原始数据另放一列
    expect(lines[1]).toContain(',销售,');
    expect(lines[1]).toContain(',新建客户,');
    expect(lines[1]).toContain('""outcome"":""created""');
    const audit = w.t.db.select().from(auditEvents).where(eq(auditEvents.action, 'audit.export')).get()!;
    expect(JSON.parse(audit.detail!)).toMatchObject({ rows: 1, filters: { action: 'claim.create' } });
  });

  it('查看和搜索记录保留 180 天，其余操作长期保留', async () => {
    const old = new Date(FIXED_NOW.getTime() - 200 * DAY_MS).toISOString();
    w.t.db.insert(auditEvents).values([
      { at: old, action: 'customer.view', objectName: '很久以前看过的客户' },
      { at: old, action: 'customer.search', detail: '{"q":"x"}' },
      { at: old, action: 'customer.update', objectName: '很久以前改过的客户' },
    ]).run();
    expect(purgeOldViewEvents(w.t.db, FIXED_NOW)).toBe(2);
    const left = w.t.db.select().from(auditEvents).all().filter((e) => e.at === old);
    expect(left.map((e) => e.action)).toEqual(['customer.update']);
  });

  it('删掉的账号，日志照样在，还能按这个人筛', async () => {
    await create(w.zhou, '云帆科技');
    const zhouId = (await w.admin.get('/api/admin/audit/users')).body.find((u: { username: string }) => u.username === 'zhou').userId;
    await w.admin.del(`/api/admin/users/${zhouId}`);
    expect((await w.admin.get(`/api/admin/audit?userId=${zhouId}&action=claim.create`)).body.total).toBe(1);
  });
});

describe('数据备份', () => {
  it('下载一份完整的数据库，能直接打开；记审计，页面上显示上次备份', async () => {
    await create(w.chen, '星河传媒');
    expect((await w.admin.get('/api/admin/backup/info')).body).toMatchObject({ lastBackup: null, databaseBytes: expect.any(Number) });
    const res = await w.admin.download('/api/admin/backup');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toContain(encodeURIComponent('桦澄CRM备份-'));
    expect(new TextDecoder().decode(res.bytes.slice(0, 15))).toBe('SQLite format 3');
    const copy = new Database(Buffer.from(res.bytes));
    expect(copy.prepare('select name from customers').all()).toEqual([{ name: '星河传媒' }]);
    copy.close();
    expect((await w.admin.get('/api/admin/backup/info')).body.lastBackup).toMatchObject({ username: 'boss' });
    // 备份不影响正在用的库
    expect(w.t.db.select().from(customers).all()).toHaveLength(1);
  });
});
