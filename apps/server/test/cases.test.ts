import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { auditEvents, claims, conflictCases, customerAliases, customers, distinctPairs, followupEdits, followups } from '../src/db/schema';
import { DAY_MS } from './helpers';
import { customerByName, customerWorld, notificationsFor, type World } from './customer-helpers';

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

const pendingCase = (customerId: number) =>
  w.t.db.select().from(conflictCases).where(eq(conflictCases.status, 'pending')).all().find((c) => c.customerId === customerId || c.otherCustomerId === customerId)!;
const caseRow = (id: number) => w.t.db.select().from(conflictCases).where(eq(conflictCases.id, id)).get()!;
const claimsOf = (customerId: number) =>
  w.t.db.select().from(claims).where(eq(claims.customerId, customerId)).all().map((c) => [c.salespersonId, c.kind, c.status]);
const decide = (id: number, body: Record<string, unknown>) => w.admin.post(`/api/cases/${id}/decide`, { internalNote: '核实过', ...body });

/** 陈静名下“星河传媒”，周航又报了一次 → 同名单 */
async function sameNameCase(): Promise<{ customerId: number; caseId: number }> {
  const customerId = await create(w.chen, '星河传媒', { reportedOn: '2026-11-02', budget: '30万' });
  await w.zhou.post('/api/claims', { customerName: '星河传媒', reportedOn: '2026-11-18', budget: '20万', notes: '客户说下周要方案' });
  return { customerId, caseId: pendingCase(customerId).id };
}

/** 陈静名下“星河传媒”，周航报了名称相近的“星河传媒集团华东分公司” → 疑似单 */
async function similarCase(): Promise<{ existingId: number; newId: number; caseId: number }> {
  const existingId = await create(w.chen, '星河传媒', { reportedOn: '2026-11-02', budget: '30万' });
  w.t.clock.advance(60_000);
  const newId = await create(w.zhou, '星河传媒集团华东分公司', { reportedOn: '2026-11-15', notes: '展会认识' });
  return { existingId, newId, caseId: pendingCase(newId).id };
}

describe('谁能看、谁能裁', () => {
  it('列表、详情、裁定只有主管理员能用；管理层和销售一律不行', async () => {
    const { caseId } = await sameNameCase();
    for (const client of [w.mgr, w.chen, w.zhou]) {
      expect((await client.get('/api/cases')).status).toBe(403);
      expect((await client.get(`/api/cases/${caseId}`)).status).toBe(403);
      expect((await client.post(`/api/cases/${caseId}/decide`, { action: 'award', awardTo: 'holder', internalNote: 'x' })).status).toBe(403);
    }
    expect((await w.admin.get('/api/cases/summary')).body).toEqual({ pending: 1 });
  });

  it('待裁定按等待天数排，已裁定单独一个列表', async () => {
    const first = await sameNameCase();
    w.t.clock.advance(DAY_MS);
    await create(w.chen, '云帆科技');
    await w.zhou.post('/api/claims', { customerName: '云帆科技' });
    const pending = (await w.admin.get('/api/cases')).body;
    expect(pending.map((c: { customer: { name: string }; waitingDays: number }) => [c.customer.name, c.waitingDays])).toEqual([
      ['星河传媒', 1],
      ['云帆科技', 0],
    ]);
    expect(pending[0]).toMatchObject({ kind: 'same_name', holder: { name: '陈静' }, claimant: { name: '周航' } });

    await decide(first.caseId, { action: 'award', awardTo: 'holder' });
    expect((await w.admin.get('/api/cases?status=pending')).body).toHaveLength(1);
    const closed = (await w.admin.get('/api/cases?status=closed')).body;
    expect(closed).toEqual([expect.objectContaining({ id: first.caseId, status: 'decided', decision: 'keep_owner', awardedTo: { id: w.sp.chen.id, name: '陈静' } })]);
  });
});

describe('裁定页', () => {
  it('并排显示双方的报备（录入时间、报备日期、预算、备注）、谁先报、原归属人最近 3 条跟进', async () => {
    const { customerId, caseId } = await sameNameCase();
    for (const note of ['电话', '拜访', '送样', '出方案']) await w.chen.post(`/api/customers/${customerId}/followups`, { note });
    const d = (await w.admin.get(`/api/cases/${caseId}`)).body;
    expect(d.holderSide).toMatchObject({
      role: 'holder',
      salesperson: { name: '陈静' },
      customer: { id: customerId, name: '星河传媒', ownerName: '陈静' },
      claim: { reportedOn: '2026-11-02', budgetAmount: 300_000, status: 'valid' },
      first: true,
    });
    expect(d.holderSide.recentFollowups.map((f: { note: string }) => f.note)).toEqual(['出方案', '送样', '拜访']);
    expect(d.claimantSide).toMatchObject({
      role: 'claimant',
      salesperson: { name: '周航' },
      claim: { reportedOn: '2026-11-18', budgetAmount: 200_000, notes: '客户说下周要方案', status: 'pending' },
      first: false,
      recentFollowups: [],
    });
    expect(d.options).toEqual(['award_holder', 'award_claimant', 'split']);
  });

  it('疑似单两边各是一个客户，各自显示跟进', async () => {
    const { existingId, newId, caseId } = await similarCase();
    await w.zhou.post(`/api/customers/${newId}/followups`, { note: '加了微信' });
    const d = (await w.admin.get(`/api/cases/${caseId}`)).body;
    expect(d.holderSide.customer).toMatchObject({ id: existingId, name: '星河传媒' });
    expect(d.claimantSide.customer).toMatchObject({ id: newId, name: '星河传媒集团华东分公司' });
    expect(d.claimantSide.recentFollowups[0].note).toBe('加了微信');
    expect(d.options).toEqual(['merge_holder', 'merge_claimant', 'distinct']);
  });
});

describe('同名单', () => {
  it('判给原归属人：新报备“未通过”，双方各收到结果（不写对方是谁），说明附在后面，写审计', async () => {
    const { customerId, caseId } = await sameNameCase();
    const res = await decide(caseId, { action: 'award', awardTo: 'holder', publicNote: '陈静先联系的客户' });
    expect(res.status).toBe(200);
    expect(caseRow(caseId)).toMatchObject({ status: 'decided', decision: 'keep_owner', awardedSalespersonId: w.sp.chen.id, internalNote: '核实过', publicNote: '陈静先联系的客户' });
    expect(claimsOf(customerId)).toEqual([
      [w.sp.chen.id, 'first', 'valid'],
      [w.sp.zhou.id, 'conflict', 'rejected'],
    ]);
    const zhouMsg = notificationsFor(w, 'zhou').find((n) => n.kind === 'case_decided')!;
    expect(zhouMsg.body).toBe('你报备的「星河传媒」未通过。说明：陈静先联系的客户');
    const chenMsg = notificationsFor(w, 'chen').find((n) => n.kind === 'case_decided')!;
    expect(chenMsg.body).toBe('「星河传媒」的撞单已裁定：客户仍归你。说明：陈静先联系的客户');
    expect(notificationsFor(w, 'mgr')).toEqual([]);
    expect(w.t.db.select().from(auditEvents).where(eq(auditEvents.action, 'case.decide')).all()).toHaveLength(1);
    // 销售在“报备记录”里看到结果和说明
    const mine = (await w.zhou.get('/api/claims/mine')).body;
    expect(mine[0]).toMatchObject({ status: 'rejected', publicNote: '陈静先联系的客户', canWithdraw: false, caseId: null });
  });

  it('判给新报备人：客户转给他，原归属人的报备“已转出”，时间线记“归属变更”，提醒重新计时', async () => {
    const id = await create(w.chen, '星河传媒', { reportedOn: '2026-10-01' });
    await w.zhou.post('/api/claims', { customerName: '星河传媒' });
    expect((await w.chen.get(`/api/customers/${id}`)).body.reminder.kind).toBe('over');

    await decide(pendingCase(id).id, { action: 'award', awardTo: 'claimant' });
    expect(customerByName(w, '星河传媒')?.ownerSalespersonId).toBe(w.sp.zhou.id);
    expect(claimsOf(id)).toEqual([
      [w.sp.chen.id, 'first', 'transferred'],
      [w.sp.zhou.id, 'conflict', 'valid'],
    ]);
    const asZhou = (await w.zhou.get(`/api/customers/${id}`)).body;
    expect(asZhou.timeline[0]).toMatchObject({ kind: 'transferred', note: '冲突裁定：由 陈静 转给 周航' });
    expect(asZhou.reminder.kind).toBe('ok');
    expect(asZhou.history[0]).toMatchObject({ action: 'customer.transfer', detail: { from: '陈静', to: '周航', reason: '冲突裁定' } });
    // 没拿到客户的一方看不到这个客户了
    expect((await w.chen.get(`/api/customers/${id}`)).status).toBe(404);
    expect(notificationsFor(w, 'zhou').find((n) => n.kind === 'case_decided')?.body).toBe('你报备的「星河传媒」已判给你');
    expect(notificationsFor(w, 'chen').find((n) => n.kind === 'case_decided')?.body).toBe('「星河传媒」的撞单已裁定：客户已转给别的同事');
  });

  it('改判：已判给新报备人的，重新判回原归属人，报备状态跟着恢复，消息标明“改判”', async () => {
    const { customerId, caseId } = await sameNameCase();
    await decide(caseId, { action: 'award', awardTo: 'claimant' });
    const re = await decide(caseId, { action: 'award', awardTo: 'holder', internalNote: '客户补充了证据，改判' });
    expect(re.status).toBe(200);
    expect(customerByName(w, '星河传媒')?.ownerSalespersonId).toBe(w.sp.chen.id);
    expect(claimsOf(customerId)).toEqual([
      [w.sp.chen.id, 'first', 'valid'],
      [w.sp.zhou.id, 'conflict', 'rejected'],
    ]);
    expect(caseRow(caseId)).toMatchObject({ decision: 'keep_owner', internalNote: '客户补充了证据，改判' });
    expect(notificationsFor(w, 'zhou').filter((n) => n.kind === 'case_decided').map((n) => n.body)).toContain('改判：你报备的「星河传媒」未通过');
    const history = (await w.admin.get(`/api/cases/${caseId}`)).body.history;
    expect(history.map((h: { detail: { option: string; redecide: boolean } }) => [h.detail.option, h.detail.redecide])).toEqual([
      ['award_claimant', false],
      ['award_holder', true],
    ]);
  });

  it('同名但不是同一家：给新报备人另建客户（名字要能区分开），两个客户记入已确认不同', async () => {
    const { customerId, caseId } = await sameNameCase();
    const clash = await decide(caseId, { action: 'split', newName: '星河传媒' });
    expect(clash.status).toBe(409);
    expect(clash.body.fields.newName).toBe('和已有客户重名');
    expect((await decide(caseId, { action: 'split' })).status).toBe(400);

    expect((await decide(caseId, { action: 'split', newName: '星河传媒（华东）' })).status).toBe(200);
    const created = customerByName(w, '星河传媒（华东）')!;
    expect(created).toMatchObject({ ownerSalespersonId: w.sp.zhou.id, firstReportedOn: '2026-11-18', budgetAmount: 200_000, notes: '客户说下周要方案' });
    expect(claimsOf(created.id)).toEqual([[w.sp.zhou.id, 'conflict', 'valid']]);
    expect(claimsOf(customerId)).toEqual([[w.sp.chen.id, 'first', 'valid']]);
    expect(caseRow(caseId)).toMatchObject({ status: 'dismissed', decision: 'distinct' });
    const [a, b] = [customerId, created.id].sort((x, y) => x - y);
    expect(w.t.db.select().from(distinctPairs).where(and(eq(distinctPairs.customerAId, a!), eq(distinctPairs.customerBId, b!))).get()).toBeTruthy();
    // 另建以后不再改判
    expect((await decide(caseId, { action: 'award', awardTo: 'holder' })).body.error).toBe('这张冲突单已经另建客户，不能改判');
    expect((await w.zhou.get(`/api/customers/${created.id}`)).status).toBe(200);
  });
});

describe('疑似单', () => {
  it('是同一家、归原归属人：留下建档早的客户，跟进、报备、曾用名并过去，新报备“未通过”', async () => {
    const { existingId, newId, caseId } = await similarCase();
    await w.zhou.post(`/api/customers/${newId}/followups`, { note: '加了微信' });
    expect((await decide(caseId, { action: 'merge', awardTo: 'holder', publicNote: '同一家客户' })).status).toBe(200);

    expect(w.t.db.select().from(customers).where(eq(customers.id, newId)).get()).toBeUndefined();
    const kept = w.t.db.select().from(customers).where(eq(customers.id, existingId)).get()!;
    expect(kept).toMatchObject({ name: '星河传媒', ownerSalespersonId: w.sp.chen.id, firstReportedOn: '2026-11-02', notes: '展会认识' });
    expect(w.t.db.select().from(customerAliases).where(eq(customerAliases.customerId, existingId)).all().map((a) => a.alias)).toEqual(['星河传媒集团华东分公司']);
    expect(claimsOf(existingId)).toEqual([
      [w.sp.chen.id, 'first', 'valid'],
      [w.sp.zhou.id, 'first', 'rejected'],
    ]);
    const timeline = (await w.chen.get(`/api/customers/${existingId}`)).body.timeline.map((e: { note: string }) => e.note);
    expect(timeline).toContain('加了微信');
    expect(caseRow(caseId)).toMatchObject({ status: 'decided', decision: 'merge', customerId: existingId, otherCustomerId: null });
    expect((await w.chen.get(`/api/customers/${existingId}`)).body.history[0]).toMatchObject({ action: 'customer.merge', detail: { merged: '星河传媒集团华东分公司' } });
    expect(notificationsFor(w, 'zhou').find((n) => n.kind === 'case_decided')?.body).toBe('你名下的「星河传媒集团华东分公司」和已有客户是同一家，已合并，客户归别的同事。说明：同一家客户');
    // 用曾用名报备，现在按同名处理
    expect((await w.zhou.post('/api/claims', { customerName: '星河传媒集团华东分公司' })).body.outcome).toBe('pending');
  });

  it('是同一家、归新报备人：合并后客户转给他，原归属人的报备“已转出”', async () => {
    const { existingId, caseId } = await similarCase();
    await decide(caseId, { action: 'merge', awardTo: 'claimant' });
    expect(customerByName(w, '星河传媒')?.ownerSalespersonId).toBe(w.sp.zhou.id);
    expect(claimsOf(existingId)).toEqual([
      [w.sp.chen.id, 'first', 'transferred'],
      [w.sp.zhou.id, 'first', 'valid'],
    ]);
    expect(notificationsFor(w, 'zhou').find((n) => n.kind === 'case_decided')?.body).toBe(
      '「星河传媒集团华东分公司」和已有客户是同一家，已合并到你名下（合并后叫「星河传媒」）',
    );
    // 合并以后只能改归属
    expect((await w.admin.get(`/api/cases/${caseId}`)).body.options).toEqual(['award_holder', 'award_claimant']);
    await decide(caseId, { action: 'award', awardTo: 'holder', internalNote: '改判' });
    expect(customerByName(w, '星河传媒')?.ownerSalespersonId).toBe(w.sp.chen.id);
    expect(caseRow(caseId)).toMatchObject({ decision: 'merge', awardedSalespersonId: w.sp.chen.id });
  });

  it('合并时同一周两边各有一条周报导入的动向，合并成一条并留修改记录', async () => {
    const { existingId, newId, caseId } = await similarCase();
    const week = { kind: 'activity' as const, statusKey: 'green', periodStart: '2026-11-09', periodType: 'week' as const, periodLabel: '11.09-11.13', source: 'weekly_import' as const };
    w.t.db.insert(followups).values({ ...week, customerId: existingId, note: '寄样刊', authorName: '陈静', salespersonId: w.sp.chen.id }).run();
    w.t.db.insert(followups).values({ ...week, customerId: newId, note: '约了面谈', authorName: '周航', salespersonId: w.sp.zhou.id }).run();
    await decide(caseId, { action: 'merge', awardTo: 'holder' });
    const rows = w.t.db.select().from(followups).where(and(eq(followups.customerId, existingId), eq(followups.source, 'weekly_import'))).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ note: '寄样刊\n约了面谈', editCount: 1 });
    expect(w.t.db.select().from(followupEdits).where(eq(followupEdits.followupId, rows[0]!.id)).get()).toMatchObject({ oldValue: '寄样刊', newValue: '寄样刊\n约了面谈' });
  });

  it('不是同一家：关闭，记入已确认不同，以后这两个名字不再互相提示', async () => {
    const { existingId, newId, caseId } = await similarCase();
    await decide(caseId, { action: 'distinct' });
    expect(caseRow(caseId)).toMatchObject({ status: 'dismissed', decision: 'distinct' });
    expect(w.t.db.select().from(customers).where(eq(customers.id, newId)).get()).toBeTruthy();
    expect(w.t.db.select().from(distinctPairs).all()).toEqual([expect.objectContaining({ customerAId: existingId, customerBId: newId, caseId })]);
    // 改名再触发相近，也不会再开单
    await w.zhou.patch(`/api/customers/${newId}`, { name: '星河传媒华东分公司' });
    expect(w.t.db.select().from(conflictCases).where(eq(conflictCases.status, 'pending')).all()).toHaveLength(0);
    expect(notificationsFor(w, 'chen').find((n) => n.kind === 'case_decided')?.body).toBe('有客户和你名下的「星河传媒」名称相近，已确认不是同一家');
    // 确认不同以后可以改判为同一家
    expect((await w.admin.get(`/api/cases/${caseId}`)).body.options).toEqual(['merge_holder', 'merge_claimant']);
  });

  it('同名单用不了合并，疑似单用不了另建；理由必填；撤回的单不能裁定', async () => {
    const same = await sameNameCase();
    expect((await decide(same.caseId, { action: 'merge', awardTo: 'holder' })).body.error).toBe('同名单只能选定归属人，或者另建客户');
    expect((await w.admin.post(`/api/cases/${same.caseId}/decide`, { action: 'award', awardTo: 'holder', internalNote: ' ' })).body.fields.internalNote).toBe('请写裁定理由');
    expect((await decide(same.caseId, { action: 'award' })).body.fields.awardTo).toBe('请选择判给谁');

    const claimId = w.t.db.select().from(claims).where(eq(claims.caseId, same.caseId)).get()!.id;
    await w.zhou.post(`/api/claims/${claimId}/withdraw`, {});
    expect((await decide(same.caseId, { action: 'award', awardTo: 'holder' })).body.error).toBe('报备人已经撤回，这张冲突单已经关闭');
  });
});

describe('冲突单里的说明', () => {
  it('当事销售在待裁定期间可以写，只看得到自己写的；主管理员看全部；别的人当作不存在', async () => {
    const { customerId, caseId } = await sameNameCase();
    expect((await w.zhou.post(`/api/cases/${caseId}/notes`, { body: '客户 11-15 就联系过我' })).status).toBe(201);
    expect((await w.chen.post(`/api/cases/${caseId}/notes`, { body: '这个客户我跟了两个月' })).status).toBe(201);
    expect((await w.admin.post(`/api/cases/${caseId}/notes`, { body: '已电话核实' })).status).toBe(201);

    const zhou = (await w.zhou.get(`/api/cases/${caseId}/notes`)).body;
    expect(zhou).toEqual({ notes: [expect.objectContaining({ authorName: '周航', body: '客户 11-15 就联系过我', mine: true })], canWrite: true });
    const admin = (await w.admin.get(`/api/cases/${caseId}`)).body.notes;
    expect(admin.map((n: { authorName: string }) => n.authorName)).toEqual(['周航', '陈静', 'boss']);

    // 原归属人从客户详情里拿到冲突单编号；没有冲突时是 null
    expect((await w.chen.get(`/api/customers/${customerId}`)).body.noteCaseId).toBe(caseId);
    expect((await w.zhou.get('/api/claims/mine')).body[0].caseId).toBe(caseId);

    // 管理层不能碰冲突单
    expect((await w.mgr.post(`/api/cases/${caseId}/notes`, { body: '经理' })).status).toBe(403);

    await decide(caseId, { action: 'award', awardTo: 'holder' });
    const after = await w.zhou.post(`/api/cases/${caseId}/notes`, { body: '补充' });
    expect(after.status).toBe(400);
    expect((await w.zhou.get(`/api/cases/${caseId}/notes`)).body.canWrite).toBe(false);
    expect((await w.chen.get(`/api/customers/${customerId}`)).body.noteCaseId).toBeNull();
  });
});
