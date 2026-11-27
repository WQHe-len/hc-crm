/**
 * 管理层（规则文档第 15 节）：拖动看板卡片换状态、转移客户、处理提醒、导入导出周报；页面、接口和消息里都看不到冲突单。
 */
import { expect, test, type Page } from '@playwright/test';
import { authFile } from './accounts';
import {
  apiAs,
  beijingDate,
  bellButton,
  claimViaApi,
  csvFile,
  customerRow,
  mainNav,
  openAs,
  openBell,
  salespersonIds,
  subTabs,
  toast,
  weekHeader,
} from './helpers';

test.use({ storageState: authFile('manager') });

const ids: Record<string, number> = {};

test.beforeAll(async () => {
  const manager = await apiAs('manager');
  const people = await salespersonIds(manager);
  // 60 天前报备、之后没有动向：早就超期了
  const longAgo = beijingDate(-60);
  ids.laozhai = (await claimViaApi(manager, { customerName: '老宅民宿', salespersonId: people['周航'], reportedOn: longAgo })).customerId ?? 0;
  await claimViaApi(manager, { customerName: '云杉家居', salespersonId: people['陈静'], reportedOn: longAgo });
  await claimViaApi(manager, { customerName: '落日酒馆', salespersonId: people['周航'], reportedOn: longAgo });
  await claimViaApi(manager, { customerName: '松果科技', salespersonId: people['陈静'] });
});

const column = (page: Page, status: string) => page.getByRole('region', { name: new RegExp(`^${status}，`) });
const card = (page: Page, name: string) => page.getByRole('article', { name: `${name}，打开详情` });

test('拖动看板卡片换状态：不写说明超期提醒不消失，写了说明重新计时', async ({ page }) => {
  await page.goto('/customers/board');
  await expect(column(page, '新增客户').getByRole('article', { name: '老宅民宿，打开详情' })).toBeVisible();
  await expect(card(page, '老宅民宿').getByText(/超 \d+ 周/)).toBeVisible();

  // 不写说明：只改状态，超期照旧
  await card(page, '老宅民宿').dragTo(column(page, '持续跟进'));
  const first = page.getByRole('dialog', { name: '修改「老宅民宿」的状态' });
  await expect(first.getByText('不写只改状态，超期提醒照旧')).toBeVisible();
  await first.getByRole('button', { name: '确认修改' }).click();
  await expect(column(page, '持续跟进').getByRole('article', { name: '老宅民宿，打开详情' })).toBeVisible();
  await expect(card(page, '老宅民宿').getByText(/超 \d+ 周/)).toBeVisible();

  // 写了说明：算一次跟进，超期从今天重新计时
  await card(page, '老宅民宿').dragTo(column(page, '重点推进'));
  const second = page.getByRole('dialog', { name: '修改「老宅民宿」的状态' });
  await second.getByLabel('顺手写一句说明（选填）').fill('电话沟通，客户有合作意向');
  await second.getByRole('button', { name: '确认修改' }).click();
  await expect(column(page, '重点推进').getByRole('article', { name: '老宅民宿，打开详情' })).toBeVisible();
  await expect(card(page, '老宅民宿').getByText(/超 \d+ 周/)).toHaveCount(0);
});

test('转移客户：转给没有平台账号的销售，原归属人收到消息', async ({ page, browser }) => {
  await page.goto('/customers/list');
  await page.getByRole('button', { name: '选择', exact: true }).click();
  await page.getByLabel('选择 松果科技').check();
  await page.getByRole('button', { name: '批量转移' }).click();
  const dialog = page.getByRole('dialog', { name: '转移 1 个客户' });
  await dialog.getByLabel('转给').selectOption({ label: '林悦' });
  await dialog.getByRole('button', { name: '确认转移' }).click();
  await expect(toast(page)).toContainText('已转移 1 个客户');
  await expect(customerRow(page, '松果科技').getByText('林悦')).toBeVisible();

  // 林悦没有账号，客户照样挂在她名下
  await subTabs(page).getByRole('link', { name: '按销售' }).click();
  await expect(page.getByRole('region', { name: '林悦的客户' }).getByText('松果科技')).toBeVisible();

  const chen = await openAs(browser, 'chen');
  await chen.page.goto('/');
  await expect((await openBell(chen.page)).getByText('「松果科技」已转给别的同事')).toBeVisible();
  await chen.context.close();
});

test('处理提醒：从铃铛点开超期客户直接写跟进，提醒消失；今天不再提示', async ({ page }) => {
  await page.goto('/');
  let bell = await openBell(page);
  await bell.getByRole('button', { name: /云杉家居/ }).click();
  const detail = page.getByRole('dialog', { name: /云杉家居/ });
  await detail.getByLabel('跟进内容').fill('上门拜访，约了下周看方案');
  await detail.getByRole('button', { name: '保存跟进' }).click();
  await expect(toast(page)).toContainText('已保存跟进');
  await detail.getByRole('button', { name: '关闭' }).click();

  bell = await openBell(page);
  await expect(bell.getByRole('button', { name: /云杉家居/ })).toHaveCount(0);
  await expect(bell.getByRole('button', { name: /落日酒馆/ })).toBeVisible();

  // 今天不再提示：按账号记，刷新页面也还在
  await bell.getByRole('button', { name: '今天不再提示' }).click();
  await expect(bell.getByText('今天不再提示')).toBeVisible();
  await page.reload();
  await expect(bellButton(page)).toHaveAccessibleName('提醒和消息');
});

test('导入周报：对不上的销售要选定或跳过，并提示去哪里加人；导出周报', async ({ page }) => {
  const file = csvFile('全员周报.csv', [
    ['销售', '客户', '推进情况', '预算', weekHeader(2), weekHeader(1)],
    ['陈静', '海风传媒', '持续跟进', '', '方案沟通', '等反馈'],
    ['航哥', '金穗农业', '重点推进', '50万', '拜访', '签约前确认'],
    ['王五', '白塔书店', '持续跟进', '', '', '初次接触'],
  ]);
  await page.goto('/customers/list');
  await page.getByRole('button', { name: '导入', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '导入' });
  await dialog.getByLabel('选择要导入的文件').setInputFiles(file);

  await expect(dialog.getByText('“王五”对不上任何销售：选定销售，或者跳过这一行')).toBeVisible();
  await expect(dialog.getByText('名单里没有的人，要先由主管理员在“系统管理 → 销售身份与简称”里添加', { exact: false })).toBeVisible();
  await expect(dialog.getByRole('button', { name: '还有 1 行要决定' })).toBeDisabled();

  await dialog.getByLabel(/第 \d+ 行的销售/).selectOption({ label: '林悦' });
  await dialog.getByRole('button', { name: '确认导入 3 行' }).click();
  await expect(dialog.getByText(/导入完成/)).toBeVisible();
  await dialog.getByRole('button', { name: '完成' }).click();

  // 简称“航哥”认成周航；王五那行记到选定的林悦名下
  await expect(customerRow(page, '金穗农业').getByText('周航')).toBeVisible();
  await expect(customerRow(page, '白塔书店').getByText('林悦')).toBeVisible();

  await page.getByRole('button', { name: '导出' }).click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: '导出周报（近 8 周）' }).click()]);
  expect(download.suggestedFilename()).toMatch(/^周报-\d{4}-\d{2}-\d{2}\.xlsx$/);
});

test('看不到冲突单：页面、接口、消息里都没有', async ({ page }) => {
  // 先造一张待裁定的冲突单：陈静报备周航名下的“老宅民宿”
  expect((await claimViaApi(await apiAs('chen'), { customerName: '老宅民宿' })).outcome).toBe('pending');

  await page.goto('/');
  await expect(mainNav(page).getByRole('link', { name: '冲突裁定' })).toHaveCount(0);
  await page.goto('/conflicts/pending');
  await expect(page).toHaveURL(/\/$/);

  await page.goto('/customers/list');
  await expect(customerRow(page, '老宅民宿')).toBeVisible();
  await expect(customerRow(page, '老宅民宿').getByText('冲突待裁定')).toHaveCount(0);
  await customerRow(page, '老宅民宿').getByText('老宅民宿', { exact: true }).click();
  const detail = page.getByRole('dialog', { name: /老宅民宿/ });
  await expect(detail.getByText('跟进时间线')).toBeVisible();
  await expect(detail.getByText('冲突待裁定')).toHaveCount(0);
  await expect(detail.getByText('报备与冲突单')).toHaveCount(0);
  await detail.getByRole('button', { name: '关闭' }).click();

  // 铃铛里没有“消息”这一栏
  const bell = await openBell(page);
  await expect(bell.getByText('消息', { exact: true })).toHaveCount(0);

  const manager = await apiAs('manager');
  expect((await manager.get('/api/cases')).status()).toBe(403);
  const detailJson = (await (await manager.get(`/api/customers/${ids.laozhai}`)).json()) as { conflictPending: boolean; cases?: unknown };
  expect(detailJson.conflictPending).toBe(false);
  expect(detailJson.cases).toBeUndefined();
  const notes = (await (await manager.get('/api/notifications')).json()) as { items: Array<{ body: string }> };
  expect(notes.items.filter((n) => n.body.includes('冲突'))).toHaveLength(0);
});
