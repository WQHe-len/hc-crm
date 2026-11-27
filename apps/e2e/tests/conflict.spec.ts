/**
 * 撞单的完整过程（规则文档第 15 节，三个角色一起）：
 * 销售报备别人名下的客户 → 双方收到开单消息 → 主管理员裁定 → 看板、按销售的统计、双方的消息随之变化。
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { apiAs, claimViaApi, customerRow, mainNav, openAs, openBell, startClaim, toast } from './helpers';

const activeCount = async (col: Locator) => Number(await col.locator('dt', { hasText: '活跃' }).locator('xpath=following-sibling::dd[1]').innerText());
const salesCol = (page: Page, name: string) => page.getByRole('region', { name: `${name}的客户` });

test('撞单 → 双方收到开单消息 → 主管理员裁定 → 看板、统计、双方消息随之变化', async ({ browser }) => {
  await claimViaApi(await apiAs('zhou'), { customerName: '蓝鲸科技' });
  const chen = await openAs(browser, 'chen');
  const zhou = await openAs(browser, 'zhou');
  const admin = await openAs(browser, 'admin');

  // 陈静报备周航名下的同名客户：页面提示存在冲突，提交后等主管理员裁定
  await chen.page.goto('/');
  const drawer = await startClaim(chen.page, '蓝鲸科技');
  await expect(drawer.getByText('存在冲突')).toBeVisible();
  await expect(drawer.getByText('周航')).toHaveCount(0);
  await drawer.getByRole('button', { name: '提交报备' }).click();
  await expect(toast(chen.page)).toContainText('已有人报备，已提交主管理员裁定');
  await chen.page.goto('/customers/claims');
  await expect(customerRow(chen.page, '蓝鲸科技').getByText('待裁定')).toBeVisible();

  // 双方都收到开单消息
  await expect((await openBell(chen.page)).getByText('你报备的「蓝鲸科技」已经有人报备，已提交主管理员裁定')).toBeVisible();
  await zhou.page.goto('/');
  await expect((await openBell(zhou.page)).getByText('有人报备了你名下的「蓝鲸科技」，已提交主管理员裁定')).toBeVisible();

  // 主管理员：裁定前记下按销售的统计
  await admin.page.goto('/customers/by-sales');
  await expect(salesCol(admin.page, '周航').getByText('蓝鲸科技')).toBeVisible();
  const chenBefore = await activeCount(salesCol(admin.page, '陈静'));
  const zhouBefore = await activeCount(salesCol(admin.page, '周航'));
  await expect(mainNav(admin.page).getByLabel(/张待裁定/)).toBeVisible();

  // 裁定：判给新报备人
  await admin.page.goto('/conflicts/pending');
  await admin.page.getByRole('row').filter({ hasText: '蓝鲸科技' }).click();
  await admin.page.getByRole('radiogroup', { name: '裁定结果' }).getByRole('radio', { name: /^判给 陈静（新报备人）/ }).check();
  await admin.page.getByLabel('裁定理由').fill('陈静先和客户签了意向书');
  await admin.page.getByLabel('销售可见说明（选填）').fill('以意向书日期为准');
  await admin.page.getByRole('button', { name: '确认裁定' }).click();
  await admin.page.getByRole('dialog', { name: /^裁定：/ }).getByRole('button', { name: '确认裁定' }).click();
  await expect(toast(admin.page)).toBeVisible();

  // 统计随之变化
  await admin.page.goto('/customers/by-sales');
  await expect(salesCol(admin.page, '陈静').getByText('蓝鲸科技')).toBeVisible();
  await expect(salesCol(admin.page, '周航').getByText('蓝鲸科技')).toHaveCount(0);
  expect(await activeCount(salesCol(admin.page, '陈静'))).toBe(chenBefore + 1);
  expect(await activeCount(salesCol(admin.page, '周航'))).toBe(zhouBefore - 1);

  // 看板上的卡片换了归属人
  await admin.page.goto('/customers/board');
  await expect(admin.page.getByRole('article', { name: '蓝鲸科技，打开详情' })).toContainText('陈静');

  // 双方收到裁定结果（写了给销售的说明，不写对方是谁）
  await chen.page.goto('/customers/list');
  await expect(customerRow(chen.page, '蓝鲸科技')).toBeVisible();
  await expect((await openBell(chen.page)).getByText('你报备的「蓝鲸科技」已判给你。说明：以意向书日期为准')).toBeVisible();
  await zhou.page.goto('/customers/list');
  await expect(customerRow(zhou.page, '蓝鲸科技')).toHaveCount(0);
  await expect((await openBell(zhou.page)).getByText('「蓝鲸科技」的撞单已裁定：客户已转给别的同事。说明：以意向书日期为准')).toBeVisible();

  await Promise.all([chen.context.close(), zhou.context.close(), admin.context.close()]);
});
