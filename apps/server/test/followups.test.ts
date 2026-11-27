import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { auditEvents, followups, notifications } from '../src/db/schema';
import { purgeOldNotifications } from '../src/followups/alerts';
import { DAY_MS, FIXED_NOW } from './helpers';
import { customerByName, customerWorld, notificationsFor, type World } from './customer-helpers';

let w: World;
beforeEach(async () => {
  w = await customerWorld();
});
afterEach(() => w.t.sqlite.close());

/** 测试里的“今天”是北京时间 2026-11-20（周五），本周一是 11-16 */
const THIRTY_DAYS_AGO = '2026-10-21';

async function create(client: World['chen'], customerName: string, extra: Record<string, unknown> = {}): Promise<number> {
  const res = await client.post('/api/claims', { customerName, ...extra });
  expect(['created', 'created_similar']).toContain(res.body.outcome);
  return res.body.customerId;
}

const detail = async (client: World['chen'], id: number) => (await client.get(`/api/customers/${id}`)).body;
const reminderOf = async (client: World['chen'], id: number) => (await detail(client, id)).reminder;

function auditCount(action: string): number {
  return w.t.db.select().from(auditEvents).where(eq(auditEvents.action, action)).all().length;
}

describe('新增跟进', () => {
  it('销售给本人客户写跟进：记在今天，作者记销售姓名，可以顺手改状态，超期从今天重新计时', async () => {
    const id = await create(w.chen, '星河传媒', { reportedOn: THIRTY_DAYS_AGO });
    expect((await reminderOf(w.chen, id)).kind).toBe('over');

    const res = await w.chen.post(`/api/customers/${id}/followups`, { note: '约了下周三看方案', statusKey: 'pri' });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ ok: true, id: expect.any(Number) });

    const d = await detail(w.chen, id);
    expect(d.status.key).toBe('pri');
    expect(d.reminder.kind).toBe('ok');
    expect(d.lastActivity).toMatchObject({ on: '2026-11-20', note: '约了下周三看方案' });
    expect(d.timeline[0]).toMatchObject({
      kind: 'activity',
      note: '约了下周三看方案',
      statusKey: 'pri',
      statusLabel: '重点推进',
      periodStart: '2026-11-20',
      periodType: 'day',
      source: 'manual',
      authorName: '陈静',
      canEdit: true,
      edits: [],
    });
    expect(auditCount('followup.create')).toBe(1);
  });

  it('不传状态就沿用当前状态；内容必填', async () => {
    const id = await create(w.chen, '星河传媒');
    const empty = await w.chen.post(`/api/customers/${id}/followups`, { note: '   ' });
    expect(empty.status).toBe(400);
    expect(empty.body.fields.note).toBe('请写跟进内容');
    await w.chen.post(`/api/customers/${id}/followups`, { note: '电话沟通' });
    const d = await detail(w.chen, id);
    expect(d.status.key).toBe('new');
    expect(d.timeline[0]).toMatchObject({ note: '电话沟通', statusKey: 'new' });
  });

  it('销售不能给别人的客户写跟进（当作不存在），回收站里的客户不能写；管理层可以给任何客户写', async () => {
    const id = await create(w.chen, '星河传媒');
    const peek = await w.zhou.post(`/api/customers/${id}/followups`, { note: '试试' });
    expect(peek.status).toBe(404);
    expect(peek.body.error).toBe('客户不存在');

    expect((await w.mgr.post(`/api/customers/${id}/followups`, { note: '经理回访' })).status).toBe(201);
    expect((await detail(w.chen, id)).timeline[0]).toMatchObject({ note: '经理回访', authorName: 'mgr', canEdit: false });

    await w.chen.del(`/api/customers/${id}`);
    const trashed = await w.chen.post(`/api/customers/${id}/followups`, { note: '删了还写' });
    expect(trashed.status).toBe(400);
  });

  it('状态不存在时报错', async () => {
    const id = await create(w.chen, '星河传媒');
    const res = await w.chen.post(`/api/customers/${id}/followups`, { note: '沟通', statusKey: 'nope' });
    expect(res.status).toBe(400);
    expect(res.body.fields.statusKey).toBe('没有这个状态');
  });
});

describe('修改跟进', () => {
  async function withFollowup(client: World['chen'], id: number, note: string): Promise<number> {
    return (await client.post(`/api/customers/${id}/followups`, { note })).body.id;
  }

  it('销售改自己写的跟进：记改前改后、修改次数加一、写审计', async () => {
    const id = await create(w.chen, '星河传媒');
    const fid = await withFollowup(w.chen, id, '电话沟通');
    const res = await w.chen.patch(`/api/followups/${fid}`, { note: '电话沟通，客户想要报价' });
    expect(res.status).toBe(200);
    const entry = (await detail(w.chen, id)).timeline[0];
    expect(entry).toMatchObject({ note: '电话沟通，客户想要报价', editCount: 1 });
    expect(entry.edits).toEqual([
      { field: 'note', from: '电话沟通', to: '电话沟通，客户想要报价', editorName: '陈静', at: FIXED_NOW.toISOString() },
    ]);
    expect(auditCount('followup.update')).toBe(1);
  });

  it('改了最新一条的状态，客户的当前状态跟着变；改前改后写状态的中文名', async () => {
    const id = await create(w.chen, '星河传媒');
    const fid = await withFollowup(w.chen, id, '电话沟通');
    await w.chen.patch(`/api/followups/${fid}`, { statusKey: 'wait' });
    const d = await detail(w.chen, id);
    expect(d.status.key).toBe('wait');
    expect(d.timeline[0].edits[0]).toMatchObject({ field: 'status', from: '新增客户', to: '等待反馈' });
  });

  it('销售不能改别人写的跟进，可以改本人客户上周报导入的；系统自动记的谁都不能改', async () => {
    const id = await create(w.chen, '星河传媒');
    const byManager = await withFollowup(w.mgr, id, '经理回访');
    const denied = await w.chen.patch(`/api/followups/${byManager}`, { note: '改一下' });
    expect(denied.status).toBe(403);
    expect(denied.body.error).toBe('只能修改自己写的跟进，或周报导入的跟进');

    const imported = w.t.db
      .insert(followups)
      .values({
        customerId: id,
        kind: 'activity',
        statusKey: 'green',
        note: '周报：寄送样刊',
        periodStart: '2026-11-09',
        periodType: 'week',
        periodLabel: '11.09-11.13',
        source: 'weekly_import',
        authorName: '陈静',
        salespersonId: w.sp.chen.id,
      })
      .returning({ id: followups.id })
      .get().id;
    expect((await w.chen.patch(`/api/followups/${imported}`, { note: '周报：寄送样刊和报价' })).status).toBe(200);

    const created = (await detail(w.chen, id)).timeline.find((e: { kind: string }) => e.kind === 'created');
    expect(created.canEdit).toBe(false);
    const system = await w.admin.patch(`/api/followups/${created.id}`, { note: '改系统记录' });
    expect(system.status).toBe(403);
    expect(system.body.error).toBe('系统自动记的这一条不能修改');

    // 管理层可以改任何人写的
    expect((await w.mgr.patch(`/api/followups/${imported}`, { note: '经理补充' })).status).toBe(200);
  });

  it('别的销售改不了，也不知道这条跟进存在', async () => {
    const id = await create(w.chen, '星河传媒');
    const fid = await withFollowup(w.chen, id, '电话沟通');
    const res = await w.zhou.patch(`/api/followups/${fid}`, { note: '偷改' });
    expect(res.status).toBe(404);
    expect(res.body.error).toBe('跟进不存在');
  });
});

describe('改状态（看板拖动、卡片菜单）', () => {
  it('不写说明：只改状态，时间线记“状态变更”，超期提醒照旧——拖过去再拖回来清不掉提醒', async () => {
    const id = await create(w.chen, '星河传媒', { reportedOn: THIRTY_DAYS_AGO });
    const before = await reminderOf(w.chen, id);
    expect(before.kind).toBe('over');

    expect((await w.chen.post(`/api/customers/${id}/status`, { statusKey: 'green' })).status).toBe(200);
    await w.chen.post(`/api/customers/${id}/status`, { statusKey: 'new' });

    const d = await detail(w.chen, id);
    expect(d.status.key).toBe('new');
    expect(d.reminder).toEqual(before);
    expect(d.lastActivity).toBeNull();
    expect(d.timeline.slice(0, 2).map((e: { kind: string; note: string; source: string }) => [e.kind, e.note, e.source])).toEqual([
      ['status_changed', '从「持续跟进」改为「新增客户」', 'system'],
      ['status_changed', '从「新增客户」改为「持续跟进」', 'system'],
    ]);
    expect(auditCount('customer.status')).toBe(2);
  });

  it('写了说明：记一条动向，超期重新计时', async () => {
    const id = await create(w.chen, '星河传媒', { reportedOn: THIRTY_DAYS_AGO });
    await w.chen.post(`/api/customers/${id}/status`, { statusKey: 'wait', note: '方案已发，等客户内部讨论' });
    const d = await detail(w.chen, id);
    expect(d.status.key).toBe('wait');
    expect(d.reminder.kind).toBe('ok');
    expect(d.timeline[0]).toMatchObject({ kind: 'activity', source: 'manual', note: '方案已发，等客户内部讨论', canEdit: true });
  });

  it('改成同一个状态会提示；改到终止状态后不再提醒', async () => {
    const id = await create(w.chen, '星河传媒', { reportedOn: THIRTY_DAYS_AGO });
    const same = await w.chen.post(`/api/customers/${id}/status`, { statusKey: 'new' });
    expect(same.status).toBe(400);
    expect(same.body.error).toBe('已经是这个状态了');
    await w.chen.post(`/api/customers/${id}/status`, { statusKey: 'deal' });
    expect((await reminderOf(w.chen, id)).kind).toBe('off');
  });

  it('终止状态的客户再报备（续报）：回到“新增客户”，这一条记在今天，提醒从今天重新计时（4.5）', async () => {
    const id = await create(w.chen, '星河传媒', { reportedOn: THIRTY_DAYS_AGO });
    await w.chen.post(`/api/customers/${id}/status`, { statusKey: 'lost' });
    const renew = await w.chen.post('/api/claims', { customerName: '星河传媒', reportedOn: '2026-11-02' });
    expect(renew.body.outcome).toBe('renewed');
    const d = await detail(w.chen, id);
    expect(d.status.key).toBe('new');
    expect(d.reminder.kind).toBe('ok');
    expect(d.timeline[0]).toMatchObject({ kind: 'renewed', statusKey: 'new', periodStart: '2026-11-20' });
  });

  it('销售不能改别人客户的状态', async () => {
    const id = await create(w.chen, '星河传媒');
    expect((await w.zhou.post(`/api/customers/${id}/status`, { statusKey: 'pri' })).status).toBe(404);
  });
});

describe('看板', () => {
  it('每个状态一列（包括终止状态），没有“未设置”列；销售只看到本人的客户', async () => {
    const a = await create(w.chen, '星河传媒');
    const b = await create(w.chen, '云帆科技');
    const c = await create(w.chen, '青禾食品');
    await create(w.zhou, '远山贸易');
    await w.chen.post(`/api/customers/${b}/status`, { statusKey: 'pri' });
    await w.chen.post(`/api/customers/${c}/status`, { statusKey: 'deal' });

    const board = (await w.chen.get('/api/customers/board')).body;
    expect(board.columns.map((col: { status: { key: string } }) => col.status.key)).toEqual(['new', 'pri', 'green', 'wait', 'deal', 'paused', 'lost']);
    const ids = (key: string) =>
      board.columns.find((col: { status: { key: string } }) => col.status.key === key).items.map((i: { id: number }) => i.id);
    expect(ids('new')).toEqual([a]);
    expect(ids('pri')).toEqual([b]);
    expect(ids('deal')).toEqual([c]);
    expect(board.total).toBe(3);

    const all = (await w.mgr.get('/api/customers/board')).body;
    expect(all.total).toBe(4);
  });

  it('和列表共用筛选；列内超期最久的在上面', async () => {
    await create(w.chen, '星河传媒', { reportedOn: '2026-11-10' });
    await create(w.chen, '云帆科技', { reportedOn: THIRTY_DAYS_AGO });
    await create(w.chen, '青禾食品', { reportedOn: '2026-09-01' });
    await create(w.zhou, '远山贸易', { reportedOn: THIRTY_DAYS_AGO });

    const board = (await w.mgr.get(`/api/customers/board?salespersonId=${w.sp.chen.id}`)).body;
    const newCol = board.columns.find((col: { status: { key: string } }) => col.status.key === 'new');
    expect(newCol.items.map((i: { name: string }) => i.name)).toEqual(['青禾食品', '云帆科技', '星河传媒']);

    const overdue = (await w.mgr.get('/api/customers/board?overdue=1')).body;
    expect(overdue.total).toBe(3);
    const search = (await w.mgr.get(`/api/customers/board?q=${encodeURIComponent('远山')}`)).body;
    expect(search.total).toBe(1);
  });
});

describe('按销售', () => {
  it('只有管理层和主管理员能看', async () => {
    expect((await w.chen.get('/api/customers/by-sales')).status).toBe(403);
    expect((await w.mgr.get('/api/customers/by-sales')).status).toBe(200);
    expect((await w.admin.get('/api/customers/by-sales')).status).toBe(200);
  });

  it('每位在职销售一栏：活跃数不算终止状态，本周已更新只算手工跟进和周报导入，客户按超期周数排', async () => {
    const a = await create(w.chen, '星河传媒', { reportedOn: THIRTY_DAYS_AGO });
    const b = await create(w.chen, '云帆科技', { reportedOn: '2026-09-01' });
    const c = await create(w.chen, '青禾食品');
    await create(w.zhou, '远山贸易');
    await w.chen.post(`/api/customers/${a}/followups`, { note: '本周拜访' });
    await w.chen.post(`/api/customers/${c}/status`, { statusKey: 'deal' });

    const body = (await w.mgr.get('/api/customers/by-sales')).body;
    expect(body.groups.map((g: { salesperson: { name: string } }) => g.salesperson.name)).toEqual(['陈静', '周航', '林悦']);
    const chen = body.groups[0];
    expect(chen).toMatchObject({ activeCount: 2, overdueCount: 1, dueCount: 0, updatedThisWeek: 1 });
    expect(chen.items.map((i: { id: number }) => i.id)).toEqual([b, a, c]);
    // 周航的客户今天刚报备：“报备建档”是系统记的，不算本周已更新
    expect(body.groups[1]).toMatchObject({ activeCount: 1, updatedThisWeek: 0 });
    // 林悦名下没有客户，也列出来
    expect(body.groups[2]).toMatchObject({ activeCount: 0, items: [] });

    const filtered = (await w.mgr.get(`/api/customers/by-sales?salespersonId=${w.sp.zhou.id}`)).body;
    expect(filtered.groups.map((g: { salesperson: { name: string } }) => g.salesperson.name)).toEqual(['周航']);
  });
});

describe('提醒', () => {
  it('销售只收到本人的，管理层收到全部；按超期周数排，本周到期的排在后面', async () => {
    await create(w.chen, '星河传媒', { reportedOn: THIRTY_DAYS_AGO });
    await create(w.chen, '云帆科技', { reportedOn: '2026-09-01' });
    // 11-08 报备，2 周周期，到本周日（11-22）满 14 天：本周到期
    await create(w.chen, '青禾食品', { reportedOn: '2026-11-08' });
    await create(w.chen, '刚报备的客户');
    await create(w.zhou, '远山贸易', { reportedOn: THIRTY_DAYS_AGO });

    const mine = (await w.chen.get('/api/reminders')).body;
    expect(mine.items.map((i: { name: string; reminder: { kind: string } }) => [i.name, i.reminder.kind])).toEqual([
      ['云帆科技', 'over'],
      ['星河传媒', 'over'],
      ['青禾食品', 'due'],
    ]);
    expect(mine.snoozedToday).toBe(false);
    expect((await w.mgr.get('/api/reminders')).body.items).toHaveLength(4);
  });

  it('写完跟进，这个客户就从提醒里消失', async () => {
    const id = await create(w.chen, '星河传媒', { reportedOn: THIRTY_DAYS_AGO });
    expect((await w.chen.get('/api/reminders')).body.items).toHaveLength(1);
    await w.chen.post(`/api/customers/${id}/followups`, { note: '已联系' });
    expect((await w.chen.get('/api/reminders')).body.items).toHaveLength(0);
  });

  it('今天不再提示：按账号保存，只影响自己，第二天自动恢复；列表照常返回', async () => {
    await create(w.chen, '星河传媒', { reportedOn: THIRTY_DAYS_AGO });
    expect((await w.chen.post('/api/reminders/snooze', {})).status).toBe(200);
    const today = (await w.chen.get('/api/reminders')).body;
    expect(today.snoozedToday).toBe(true);
    expect(today.items).toHaveLength(1);
    expect((await w.mgr.get('/api/reminders')).body.snoozedToday).toBe(false);

    w.t.clock.advance(DAY_MS);
    expect((await w.chen.get('/api/reminders')).body.snoozedToday).toBe(false);
  });
});

describe('消息', () => {
  it('撞单后当事双方都收到消息；客户还能打开的才带客户编号，看不到对方是谁', async () => {
    const id = await create(w.chen, '星河传媒');
    await w.zhou.post('/api/claims', { customerName: '星河传媒' });

    const chen = (await w.chen.get('/api/notifications')).body;
    expect(chen.unread).toBe(1);
    expect(chen.items[0]).toMatchObject({ kind: 'case_opened', customerId: id, readAt: null });
    expect(chen.items[0].body).not.toContain('周航');

    const zhou = (await w.zhou.get('/api/notifications')).body;
    expect(zhou.items[0]).toMatchObject({ kind: 'case_opened', customerId: null });
    expect(zhou.items[0].body).not.toContain('陈静');

    expect((await w.mgr.get('/api/notifications')).body).toEqual({ items: [], unread: 0 });
  });

  it('标为已读：可以标指定的或全部，只能标自己的', async () => {
    await create(w.chen, '星河传媒');
    await create(w.chen, '云帆科技');
    await w.zhou.post('/api/claims', { customerName: '星河传媒' });
    await w.zhou.post('/api/claims', { customerName: '云帆科技' });
    const chenItems = (await w.chen.get('/api/notifications')).body.items;
    expect(chenItems).toHaveLength(2);

    // 周航拿陈静的消息编号去标，没有效果
    await w.zhou.post('/api/notifications/read', { ids: chenItems.map((n: { id: number }) => n.id) });
    expect((await w.chen.get('/api/notifications')).body.unread).toBe(2);

    await w.chen.post('/api/notifications/read', { ids: [chenItems[0].id] });
    expect((await w.chen.get('/api/notifications')).body.unread).toBe(1);
    await w.chen.post('/api/notifications/read', {});
    const after = (await w.chen.get('/api/notifications')).body;
    expect(after.unread).toBe(0);
    expect(after.items.every((n: { readAt: string | null }) => n.readAt !== null)).toBe(true);
  });

  it('消息保留 90 天', async () => {
    await create(w.chen, '星河传媒');
    await w.zhou.post('/api/claims', { customerName: '星河传媒' });
    const before = notificationsFor(w, 'chen').length;
    expect(before).toBe(1);
    expect(purgeOldNotifications(w.t.db, new Date(FIXED_NOW.getTime() + 89 * DAY_MS))).toBe(0);
    expect(purgeOldNotifications(w.t.db, new Date(FIXED_NOW.getTime() + 91 * DAY_MS))).toBeGreaterThan(0);
    expect(notificationsFor(w, 'chen')).toHaveLength(0);
    expect(w.t.db.select().from(notifications).all()).toHaveLength(0);
  });

  it('转移客户后，转出的销售打开消息时不再带客户编号', async () => {
    const id = await create(w.chen, '星河传媒');
    await w.mgr.post('/api/customers/transfer', { customerIds: [id], toSalespersonId: w.sp.zhou.id });
    const chen = (await w.chen.get('/api/notifications')).body.items;
    expect(chen[0]).toMatchObject({ kind: 'customer_out', customerId: null });
    const zhou = (await w.zhou.get('/api/notifications')).body.items;
    expect(zhou[0]).toMatchObject({ kind: 'customer_in', customerId: id });
  });
});

describe('作者姓名', () => {
  it('销售报备时系统记的“报备建档”也记销售姓名，不记账号名', async () => {
    const id = await create(w.chen, '星河传媒');
    const row = w.t.db.select().from(followups).where(and(eq(followups.customerId, id), eq(followups.kind, 'created'))).get();
    expect(row?.authorName).toBe('陈静');
    expect(customerByName(w, '星河传媒')?.currentStatusKey).toBe('new');
  });
});
