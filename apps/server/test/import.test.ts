import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { and, eq } from 'drizzle-orm';
import { auditEvents, claims, conflictCases, customerAliases, customers, followups, salespersonAliases } from '../src/db/schema';
import { demoWeeklyRows, demoWeeklyXlsx } from '../src/dev/demo-weekly';
import { parseSheet } from '../src/import/parse';
import { customerByName, customerWorld, type World } from './customer-helpers';

let w: World;
beforeEach(async () => {
  w = await customerWorld();
});
afterEach(() => w.t.sqlite.close());

/** 测试里的“今天”是 2026-11-20（周五），本周一是 11-16 */
const TODAY = '2026-11-20';
const WEEK_HEADERS = ['11.2-11.6', '11.9-11.13', '11.16-11.20本周进展'];

type Row = Array<string | number | null>;
function csv(rows: Row[]): Uint8Array {
  const esc = (v: string | number | null) => {
    if (v === null) return '';
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return new TextEncoder().encode(rows.map((r) => r.map(esc).join(',')).join('\n'));
}

async function create(client: World['chen'], customerName: string, extra: Record<string, unknown> = {}): Promise<number> {
  const res = await client.post('/api/claims', { customerName, ...extra });
  expect(['created', 'created_similar']).toContain(res.body.outcome);
  return res.body.customerId;
}

const preview = (client: World['chen'], file: Uint8Array, name = '周报.csv', options?: unknown) => client.upload('/api/import/preview', name, file, options);
const commit = (client: World['chen'], file: Uint8Array, name = '周报.csv', options?: unknown) => client.upload('/api/import/commit', name, file, options);
const rowOf = (body: { rows: Array<{ customerName: string }> }, name: string) => body.rows.find((r) => r.customerName === name) as Record<string, any>;

describe('识别表格', () => {
  it('前面有标题行也能找到表头；周列换算成周一；销售列空着沿用上一行；“讨论”“应援”只计数', () => {
    const sheet = parseSheet(
      [
        ['桦澄传媒 销售周报'],
        [],
        ['销售', '客户/项目', '推进情况', '预算', ...WEEK_HEADERS],
        ['陈静', '星河传媒', '持续跟进', '30万', '-', '寄样刊', '出方案'],
        [null, '澜山咖啡', null, '暂无', '首次拜访', null, null],
        ['讨论', '联合活动', null, null, null, null, '待分配'],
        ['陈静', '应援', null, null, null, null, '演唱会'],
        [null, null, '重点跟进', null, null, null, null],
        [null, '星河传媒', null, null, null, null, '补充：客户要报价'],
      ],
      { today: TODAY },
    );
    expect(sheet.kind).toBe('weekly');
    expect(sheet.headerRow).toBe(3);
    expect(sheet.weeks.map((x) => [x.label, x.periodStart])).toEqual([
      ['11.2-11.6', '2026-11-02'],
      ['11.9-11.13', '2026-11-09'],
      ['11.16-11.20', '2026-11-16'],
    ]);
    expect(sheet.year).toBe(2026);
    expect(sheet.ignored).toBe(2);
    expect(sheet.skipped).toEqual([{ rowNo: 8, customerName: '', reason: '没有客户名称' }]);
    // 同一客户占两行：合并成一个，后面的同一周覆盖前面的
    expect(sheet.rows.map((r) => [r.customerName, r.salespersonText, r.rowNos])).toEqual([
      ['星河传媒', '陈静', [4, 9]],
      ['澜山咖啡', '陈静', [5]],
    ]);
    expect(sheet.rows[0]?.periods.map((p) => [p.periodStart, p.note])).toEqual([
      ['2026-11-09', '寄样刊'],
      ['2026-11-16', '补充：客户要报价'],
    ]);
    expect(sheet.rows[1]?.budgetRaw).toBe('暂无');
  });

  it('没有周列就是简单表；可以指定周列年份（导入去年的周报）', () => {
    const simple = parseSheet([['客户名称', '销售', '报备日期', '预算'], ['星河传媒', '陈静', '2026年11月3日', '30万']], { today: TODAY });
    expect(simple.kind).toBe('simple');
    expect(simple.rows[0]?.reportedOn).toEqual({ date: '2026-11-03' });
    const lastYear = parseSheet([['销售', '客户', '12.29-1.2'], ['陈静', '星河传媒', '年底回访']], { today: TODAY, year: 2025 });
    expect(lastYear.weeks[0]?.periodStart).toBe('2025-12-29');
  });

  it('找不到表头、不是 xlsx 或 csv，都给出能看懂的提示', async () => {
    expect((await preview(w.mgr, csv([['随便写写'], ['没有表头']]))).body.error).toContain('没找到表头');
    expect((await preview(w.mgr, new Uint8Array([1, 2, 3]), '周报.xls')).body.error).toContain('.xls');
    expect((await preview(w.mgr, new Uint8Array([1, 2, 3]), '周报.pdf')).body.error).toBe('只能导入 .xlsx 或 .csv 文件');
  });
});

describe('周报预览和导入', () => {
  /** 库里已有：陈静的星河传媒、周航的云帆科技和晨光户外、林悦的青禾教育、陈静的白鹭文创；周航有简称“航哥” */
  async function setup() {
    const ids = {
      xinghe: await create(w.chen, '星河传媒', { reportedOn: '2026-11-10', budget: '20万' }),
      yunfan: await create(w.zhou, '云帆科技'),
      chenguang: await create(w.zhou, '晨光户外'),
      qinghe: await create(w.mgr, '青禾教育', { salespersonId: w.sp.lin.id }),
      bailu: await create(w.chen, '白鹭文创'),
    };
    w.t.db.insert(salespersonAliases).values({ alias: '航哥', salespersonId: w.sp.zhou.id }).run();
    return ids;
  }

  const sheet = csv([
    ['销售', '客户/项目', '推进情况', '预算', ...WEEK_HEADERS, '11.23-11.27'],
    ['陈静', '星河传媒', '持续跟进中', '30万', '电话沟通', '寄样刊', '出方案', null],
    [null, '澜山咖啡', '重点跟进', '30-50万', null, '确认预算', '约了提案', '下周提案'],
    ['航哥', '云帆科技', '已签约', '20万', null, null, '合同回签', null],
    [null, '青禾教育', '跟进中', '待定', null, null, '对接市场部', null],
    [null, '晨光户外运动', '看情况', 'Q4', null, '展会加微信', null, null],
    ['林悦', '白鹭文创工作室', null, '-', null, '朋友介绍', null, null],
    ['王磊', '新桥置业', '重点推进', '¥5000', null, null, '初次接触', null],
    ['陈静华东', '海湾酒店', null, null, null, null, '拜访', null],
    ['讨论', '联合活动', null, null, null, null, '待分配', null],
  ]);

  it('逐行显示将要做什么，以及哪些行要你决定', async () => {
    const ids = await setup();
    const res = await preview(w.mgr, sheet);
    expect(res.status).toBe(200);
    const p = res.body;
    expect(p).toMatchObject({ kind: 'weekly', headerRow: 1, year: 2026, ignored: 1, ready: false, hasSalespersonColumn: true, canSaveAliases: false });
    expect(p.summary).toEqual({ existing: 2, new: 1, conflict: 1, confirm_same: 1, similar: 1, needs_salesperson: 2 });

    expect(rowOf(p, '星河传媒')).toMatchObject({
      outcome: 'existing',
      salespersonMatch: 'exact',
      customer: { id: ids.xinghe, name: '星河传媒' },
      weekNotes: 3,
      newWeeks: 3,
      changedWeeks: 0,
      status: { raw: '持续跟进中', key: 'green', label: '持续跟进' },
      budget: { amount: 300_000, note: '' },
      budgetDiffers: { existing: { amount: 200_000, note: '' } },
      reportedOnFix: { from: '2026-11-10', to: '2026-11-02' },
    });
    // 晚于今天的周不导入
    expect(rowOf(p, '澜山咖啡')).toMatchObject({ outcome: 'new', weekNotes: 2, reportedOn: '2026-11-09', status: { key: 'pri' }, budget: { amount: 300_000, note: '30-50万' } });
    expect(rowOf(p, '澜山咖啡').message).toContain('有 1 周晚于今天，不导入');
    expect(rowOf(p, '云帆科技')).toMatchObject({ outcome: 'existing', salespersonMatch: 'alias', salesperson: { name: '周航' }, status: { key: 'deal' } });
    expect(rowOf(p, '青禾教育')).toMatchObject({ outcome: 'conflict' });
    expect(rowOf(p, '青禾教育').message).toContain('林悦');
    expect(rowOf(p, '晨光户外运动')).toMatchObject({ outcome: 'confirm_same', needsDecision: true, candidate: { id: ids.chenguang, name: '晨光户外' }, status: { raw: '看情况', key: null } });
    expect(rowOf(p, '白鹭文创工作室')).toMatchObject({ outcome: 'similar' });
    expect(rowOf(p, '新桥置业')).toMatchObject({ outcome: 'needs_salesperson', salespersonMatch: 'unknown', needsDecision: true });
    expect(rowOf(p, '海湾酒店')).toMatchObject({ outcome: 'needs_salesperson', salespersonMatch: 'suggested', suggestion: { name: '陈静' } });
    // 预览不写库
    expect(customerByName(w, '澜山咖啡')).toBeUndefined();
  });

  it('确认导入：新客户、追加动向、撞单、并入相近客户、存简称，一次写完；再导一次结果不变', async () => {
    const ids = await setup();
    const options = {
      decisions: {
        '6': { sameAs: ids.chenguang },
        '8': { skip: true },
        '9': { salespersonId: w.sp.chen.id },
        '2': { budget: 'replace' },
      },
      saveAliases: true,
    };
    // 还有要决定的行时不能导入
    expect((await commit(w.admin, sheet, '周报.csv', {})).status).toBe(400);
    const res = await commit(w.admin, sheet, '周报.csv', options);
    expect(res.status).toBe(200);
    expect(res.body.summary).toEqual({ existing: 3, new: 2, conflict: 1, similar: 1, skip: 1 });
    expect(res.body.aliasesSaved).toBe(1);

    // 新客户：报备日期 = 最早一条动向所在周的周一，“报备建档”也记在这一天；最新一周写状态
    const lanshan = customerByName(w, '澜山咖啡')!;
    expect(lanshan).toMatchObject({ ownerSalespersonId: w.sp.chen.id, firstReportedOn: '2026-11-09', currentStatusKey: 'pri', budgetAmount: 300_000, budgetNote: '30-50万' });
    const lsFollowups = w.t.db.select().from(followups).where(eq(followups.customerId, lanshan.id)).all();
    expect(lsFollowups.map((f) => [f.kind, f.periodStart, f.periodType, f.periodLabel, f.statusKey, f.source]).sort()).toEqual([
      ['activity', '2026-11-09', 'week', '11.9-11.13', null, 'weekly_import'],
      ['activity', '2026-11-16', 'week', '11.16-11.20', 'pri', 'weekly_import'],
      ['created', '2026-11-09', 'day', '', 'new', 'system'],
    ]);
    expect(w.t.db.select().from(claims).where(eq(claims.customerId, lanshan.id)).get()).toMatchObject({ kind: 'first', source: 'weekly_import', reportedOn: '2026-11-09' });

    // 本人已有的客户：追加三周动向，报备日期往前校正，预算按选择改用导入值，写“修改客户”审计
    const xinghe = w.t.db.select().from(customers).where(eq(customers.id, ids.xinghe)).get()!;
    expect(xinghe).toMatchObject({ firstReportedOn: '2026-11-02', currentStatusKey: 'green', budgetAmount: 300_000 });
    expect(w.t.db.select().from(followups).where(and(eq(followups.customerId, ids.xinghe), eq(followups.source, 'weekly_import'))).all()).toHaveLength(3);
    const update = w.t.db.select().from(auditEvents).where(and(eq(auditEvents.action, 'customer.update'), eq(auditEvents.objectId, String(ids.xinghe)))).get()!;
    expect(JSON.parse(update.detail!)).toMatchObject({ reportedOn: { from: '2026-11-10', to: '2026-11-02' }, reason: '导入' });

    // 撞单：只生成待裁定的报备，动向先不写入
    expect(w.t.db.select().from(claims).where(and(eq(claims.customerId, ids.qinghe), eq(claims.status, 'pending'))).get()).toMatchObject({
      salespersonId: w.sp.zhou.id,
      source: 'weekly_import',
    });
    expect(w.t.db.select().from(followups).where(and(eq(followups.customerId, ids.qinghe), eq(followups.source, 'weekly_import'))).all()).toHaveLength(0);
    // 并入本人相近的客户：动向写到晨光户外，表格里的写法存为曾用名
    expect(w.t.db.select().from(followups).where(and(eq(followups.customerId, ids.chenguang), eq(followups.source, 'weekly_import'))).all()).toHaveLength(1);
    expect(w.t.db.select().from(customerAliases).where(eq(customerAliases.customerId, ids.chenguang)).all().map((a) => a.alias)).toEqual(['晨光户外运动']);
    // 疑似：照样建档，开疑似单
    const bailuStudio = customerByName(w, '白鹭文创工作室')!;
    expect(w.t.db.select().from(conflictCases).where(eq(conflictCases.customerId, bailuStudio.id)).get()).toMatchObject({ kind: 'similar', otherCustomerId: ids.bailu });
    // 跳过的行没建档；选定销售的行建在陈静名下，写法存进简称表
    expect(customerByName(w, '新桥置业')).toBeUndefined();
    expect(customerByName(w, '海湾酒店')?.ownerSalespersonId).toBe(w.sp.chen.id);
    expect(w.t.db.select().from(salespersonAliases).where(eq(salespersonAliases.alias, '陈静华东')).get()?.salespersonId).toBe(w.sp.chen.id);
    // 审计带逐行结果
    const audit = w.t.db.select().from(auditEvents).where(eq(auditEvents.action, 'import.commit')).get()!;
    expect(JSON.parse(audit.detail!).rows).toHaveLength(8);

    // 同一份表导两次，结果和导一次一样
    const before = w.t.db.select().from(followups).all().length;
    const again = await commit(w.admin, sheet, '周报.csv', options);
    expect(again.status).toBe(200);
    expect(w.t.db.select().from(followups).all()).toHaveLength(before);
    expect(rowOf(again.body, '青禾教育').outcome).toBe('already_pending');
    const second = (await preview(w.admin, sheet, '周报.csv', options)).body;
    expect(rowOf(second, '澜山咖啡')).toMatchObject({ outcome: 'existing', newWeeks: 0, changedWeeks: 0 });
  });

  it('已有的那一周只更新内容，并留修改记录', async () => {
    await setup();
    await commit(w.mgr, csv([['销售', '客户', ...WEEK_HEADERS], ['陈静', '星河传媒', null, '寄样刊', '出方案']]));
    await commit(w.mgr, csv([['销售', '客户', ...WEEK_HEADERS], ['陈静', '星河传媒', null, '寄样刊', '出方案，客户要报价']]));
    const week = w.t.db
      .select()
      .from(followups)
      .where(and(eq(followups.source, 'weekly_import'), eq(followups.periodStart, '2026-11-16')))
      .get()!;
    expect(week).toMatchObject({ note: '出方案，客户要报价', editCount: 1 });
    const detail = (await w.chen.get(`/api/customers/${week.customerId}`)).body;
    expect(detail.timeline[0].edits).toEqual([expect.objectContaining({ field: 'note', from: '出方案', to: '出方案，客户要报价' })]);
  });

  it('销售只导本人的行：别人的行只显示“非本人的行，已跳过”，不带出库里的任何数据', async () => {
    await setup();
    const p = (await preview(w.chen, sheet)).body;
    expect(rowOf(p, '星河传媒')).toMatchObject({ outcome: 'existing', salespersonMatch: 'self' });
    expect(rowOf(p, '澜山咖啡').outcome).toBe('new');
    for (const name of ['云帆科技', '青禾教育', '晨光户外运动', '白鹭文创工作室', '新桥置业', '海湾酒店']) {
      expect(rowOf(p, name)).toMatchObject({ outcome: 'not_own', message: '非本人的行，已跳过', customer: null, candidate: null });
    }
    expect(p.ready).toBe(true);
    expect(p.canSaveAliases).toBe(false);
    const res = await commit(w.chen, sheet);
    expect(res.body.summary).toEqual({ existing: 1, new: 1, not_own: 6 });
  });

  it('销售导入撞单时，提示里看不到对方是谁', async () => {
    await create(w.zhou, '远山贸易');
    const p = (await preview(w.chen, csv([['销售', '客户', '11.16-11.20'], ['陈静', '远山贸易', '电话']]))).body;
    expect(rowOf(p, '远山贸易')).toMatchObject({ outcome: 'conflict', customer: null });
    expect(rowOf(p, '远山贸易').message).not.toContain('周航');
  });

  it('演示周报（xlsx，合并单元格）能完整识别', async () => {
    const file = await demoWeeklyXlsx(TODAY);
    const p = (await preview(w.mgr, file, '演示周报.xlsx')).body;
    expect(p.kind).toBe('weekly');
    expect(p.headerRow).toBe(3);
    expect(p.ignored).toBe(2);
    // 合并单元格里的销售顺延到下面几行
    const expected = demoWeeklyRows(TODAY).slice(3).filter((r) => r[1] !== '应援' && r[0] !== '讨论').length;
    expect(p.rows).toHaveLength(expected);
    expect(rowOf(p, '青禾教育').salespersonText).toBe('航哥');
  });
});

describe('简单表', () => {
  const header = ['客户名称', '销售', '报备日期', '预算', '预算备注', '备注'];

  it('报备日期多种写法；重复的只导入第一行；日期看不懂或晚于今天的跳过并写明原因', async () => {
    await create(w.chen, '星河传媒');
    const file = csv([
      header,
      ['澜山咖啡', '陈静', '2026/11/03', '30万', 'Q4 确认', '展会认识'],
      ['星河传媒', '陈静', '2026-11-05', null, null, null],
      ['澜山咖啡', '陈静', '2026-11-04', null, null, null],
      ['远山贸易', '周航', '十一月', null, null, null],
      ['白鹭文创', '周航', '2026-12-01', null, null, null],
      ['海湾酒店', '林悦', null, '待定', null, null],
    ]);
    const p = (await preview(w.mgr, file)).body;
    expect(p.kind).toBe('simple');
    expect(rowOf(p, '澜山咖啡')).toMatchObject({ outcome: 'new', reportedOn: '2026-11-03', budget: { amount: 300_000, note: '30万 Q4 确认' } });
    expect(p.rows.filter((r: { customerName: string }) => r.customerName === '澜山咖啡')[1]).toMatchObject({ outcome: 'skip', message: '和第 2 行是同一个客户，只导入第一行' });
    expect(rowOf(p, '星河传媒')).toMatchObject({ outcome: 'renew' });
    expect(rowOf(p, '远山贸易').message).toContain('报备日期看不懂');
    expect(rowOf(p, '白鹭文创').message).toBe('报备日期 2026-12-01 晚于今天');
    expect(rowOf(p, '海湾酒店')).toMatchObject({ outcome: 'new', reportedOn: TODAY });

    const res = await commit(w.mgr, file);
    expect(res.body.summary).toEqual({ new: 2, renew: 1, skip: 3 });
    expect(w.t.db.select().from(claims).where(eq(claims.customerId, customerByName(w, '澜山咖啡')!.id)).get()).toMatchObject({
      source: 'table_import',
      kind: 'first',
      reportedOn: '2026-11-03',
      notes: '展会认识',
    });
    expect(w.t.db.select().from(claims).where(and(eq(claims.customerId, customerByName(w, '星河传媒')!.id), eq(claims.kind, 'renew'))).get()?.source).toBe('table_import');
  });

  it('没有销售列：销售导入全算本人的；管理层要选这批记在谁名下', async () => {
    const file = csv([['客户名称', '报备日期'], ['澜山咖啡', '2026-11-03']]);
    expect(rowOf((await preview(w.chen, file)).body, '澜山咖啡')).toMatchObject({ outcome: 'new', salespersonMatch: 'self' });
    const asManager = (await preview(w.mgr, file)).body;
    expect(asManager).toMatchObject({ hasSalespersonColumn: false, ready: false });
    expect(rowOf(asManager, '澜山咖啡')).toMatchObject({ outcome: 'needs_salesperson', message: '没写销售：选定销售，或者跳过这一行' });
    const chosen = (await preview(w.mgr, file, '报备.csv', { defaultSalespersonId: w.sp.zhou.id })).body;
    expect(rowOf(chosen, '澜山咖啡')).toMatchObject({ outcome: 'new', salespersonMatch: 'default', salesperson: { name: '周航' } });
  });

  it('提供导入模板下载', async () => {
    const res = await w.chen.download('/api/import/template');
    expect(res.status).toBe(200);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(Buffer.from(res.bytes) as unknown as ArrayBuffer);
    expect(book.worksheets[0]?.getRow(1).values).toEqual([undefined, '客户名称', '销售', '报备日期', '预算', '预算备注', '备注']);
  });
});

describe('导出', () => {
  async function load(bytes: Uint8Array) {
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(Buffer.from(bytes) as unknown as ArrayBuffer);
    const sheet = book.worksheets[0]!;
    const rows: unknown[][] = [];
    sheet.eachRow((r) => rows.push((r.values as unknown[]).slice(1)));
    return rows;
  }

  it('客户列表按当前筛选导出 xlsx / csv；销售只导本人的；写审计', async () => {
    await create(w.chen, '星河传媒', { budget: '30万', notes: '老客户' });
    await create(w.chen, '澜山咖啡');
    await create(w.zhou, '云帆科技');

    const all = await w.mgr.download('/api/export/customers');
    expect(all.status).toBe(200);
    expect(all.headers.get('content-disposition')).toContain(encodeURIComponent('客户列表-2026-11-20.xlsx'));
    const rows = await load(all.bytes);
    expect(rows[0]).toEqual(['客户名称', '归属销售', '跟进状态', '报备日期', '预算（元）', '预算备注', '最近动向', '最近动向内容', '超期', '提醒周期（周）', '曾用名', '备注']);
    expect(rows).toHaveLength(4);

    const mine = await load((await w.chen.download('/api/export/customers')).bytes);
    expect(mine[0]).not.toContain('归属销售');
    expect(mine.slice(1).map((r) => r[0]).sort()).toEqual(['星河传媒', '澜山咖啡']);

    const filtered = await load((await w.mgr.download(`/api/export/customers?q=${encodeURIComponent('星河')}`)).bytes);
    expect(filtered.slice(1)).toEqual([['星河传媒', '陈静', '新增客户', '2026-11-20', 300000, '', '', '', '', 2, '', '老客户']]);

    // CSV 开头带 BOM，用 Excel 直接打开不乱码
    const csvFile = await w.mgr.download('/api/export/customers?format=csv');
    expect([...csvFile.bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = new TextDecoder().decode(csvFile.bytes);
    expect(text.split('\r\n')[0]).toContain('客户名称');
    expect(text.split('\r\n')).toHaveLength(5);

    const audits = w.t.db.select().from(auditEvents).where(eq(auditEvents.action, 'export.customers')).all();
    expect(audits).toHaveLength(4);
    expect(JSON.parse(audits[2]!.detail!)).toMatchObject({ format: 'xlsx', rows: 1, filters: { q: '星河' } });
  });

  it('导出所选：只导勾选的记录', async () => {
    const a = await create(w.chen, '星河传媒');
    await create(w.chen, '澜山咖啡');
    const rows = await load((await w.mgr.download(`/api/export/customers?ids=${a}`)).bytes);
    expect(rows.slice(1).map((r) => r[0])).toEqual(['星河传媒']);
  });

  it('跟进明细和导出周报（每个客户一行、每周一列）', async () => {
    const id = await create(w.chen, '星河传媒');
    await w.chen.post(`/api/customers/${id}/followups`, { note: '电话沟通', statusKey: 'pri' });
    await commit(w.mgr, csv([['销售', '客户', ...WEEK_HEADERS], ['陈静', '星河传媒', '寄样刊', null, '出方案']]));

    const detail = await load((await w.mgr.download('/api/export/followups')).bytes);
    expect(detail[0]).toEqual(['客户名称', '归属销售', '日期 / 周', '类型', '状态', '内容', '来源', '作者', '修改次数']);
    expect(detail.slice(1).map((r) => r[5])).toEqual(expect.arrayContaining(['电话沟通', '寄样刊', '出方案', '报备建档']));

    const weekly = await load((await w.mgr.download('/api/export/weekly?weeks=3')).bytes);
    expect(weekly[0]).toEqual(['销售', '客户', '推进情况', '预算', '11.2-11.6', '11.9-11.13', '11.16-11.20']);
    // 同一周里的周报动向和手工跟进按日期先后拼在一格里
    expect(weekly[1]).toEqual(['陈静', '星河传媒', '重点推进', '', '寄样刊', '', '出方案\n电话沟通']);
  });
});
