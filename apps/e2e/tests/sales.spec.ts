/**
 * 销售（规则文档第 15 节）：新建报备（无冲突 / 疑似）、删除后自己恢复、导入自己的周报、看不到别人的任何数据。
 * 撞单、收到开单和裁定结果的消息在 conflict.spec.ts 里，和主管理员裁定一起测。
 */
import { expect, test } from '@playwright/test';
import { authFile } from './accounts';
import { apiAs, claimViaApi, csvFile, customerRow, mainNav, openBell, startClaim, subTabs, toast, weekHeader } from './helpers';

test.use({ storageState: authFile('chen') });

test('新建报备：无冲突，提交后直接打开客户详情', async ({ page }) => {
  await page.goto('/');
  const drawer = await startClaim(page, '晨曦文化传播');
  await expect(drawer.getByText('无冲突')).toBeVisible();
  // 销售只能报到本人名下
  await expect(drawer.getByLabel('销售')).toHaveValue('陈静');
  await drawer.getByRole('button', { name: '提交报备' }).click();
  await expect(toast(page)).toContainText('已保存');
  await expect(page.getByRole('dialog', { name: /晨曦文化传播/ })).toBeVisible();
  await page.getByRole('dialog', { name: /晨曦文化传播/ }).getByRole('button', { name: '关闭' }).click();
  await expect(customerRow(page, '晨曦文化传播')).toBeVisible();
});

test('新建报备：疑似，照样建客户，并收到“主管理员会确认”的消息', async ({ page }) => {
  const zhou = await apiAs('zhou');
  await claimViaApi(zhou, { customerName: '星河文旅' });

  await page.goto('/');
  const drawer = await startClaim(page, '星河文旅集团');
  await expect(drawer.getByText('疑似冲突')).toBeVisible();
  // 销售看不到相近的是谁的客户
  await expect(drawer.getByText('周航')).toHaveCount(0);
  await drawer.getByRole('button', { name: '提交报备' }).click();
  await expect(toast(page)).toContainText('主管理员会确认');
  const detail = page.getByRole('dialog', { name: /星河文旅集团/ });
  await expect(detail.getByText('冲突待裁定')).toBeVisible();
  await detail.getByRole('button', { name: '关闭' }).click();

  const bell = await openBell(page);
  await expect(bell.getByText('你报备的「星河文旅集团」和已有客户名称相近，主管理员会确认')).toBeVisible();
});

test('删除自己的客户，到回收站自己恢复', async ({ page }) => {
  await claimViaApi(await apiAs('chen'), { customerName: '旧城咖啡' });

  await page.goto('/customers/list');
  await customerRow(page, '旧城咖啡').getByText('旧城咖啡', { exact: true }).click();
  const detail = page.getByRole('dialog', { name: /旧城咖啡/ });
  await detail.getByRole('button', { name: '删除' }).click();
  await page.getByRole('dialog', { name: '删除客户「旧城咖啡」？' }).getByRole('button', { name: '删除' }).click();
  await expect(toast(page)).toContainText('「旧城咖啡」已移到回收站');
  await expect(customerRow(page, '旧城咖啡')).toHaveCount(0);

  await subTabs(page).getByRole('link', { name: '回收站' }).click();
  await customerRow(page, '旧城咖啡').getByRole('button', { name: '恢复' }).click();
  await expect(toast(page)).toContainText('「旧城咖啡」已恢复');

  await subTabs(page).getByRole('link', { name: '列表' }).click();
  await expect(customerRow(page, '旧城咖啡')).toBeVisible();
});

test('导入自己的周报：别人的行跳过，自己的行建客户、写每周动向', async ({ page }) => {
  const w1 = weekHeader(2);
  const w2 = weekHeader(1);
  const file = csvFile('陈静周报.csv', [
    ['销售', '客户', '推进情况', '预算', w1, w2],
    ['陈静', '山海户外', '重点推进', '20万', '见了市场部', '报价中'],
    ['陈静', '青柠教育', '持续跟进', '', '', '初次沟通'],
    ['周航', '海港物流', '持续跟进', '', '', '这是别人的行'],
  ]);

  await page.goto('/customers/list');
  await page.getByRole('button', { name: '导入', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '导入' });
  await dialog.getByLabel('选择要导入的文件').setInputFiles(file);
  await expect(dialog.getByText('周报，2 个周列')).toBeVisible();
  await expect(dialog.getByText('非本人的行，已跳过')).toBeVisible();
  await dialog.getByRole('button', { name: '确认导入 2 行' }).click();
  await expect(dialog.getByText(/导入完成/)).toBeVisible();
  await dialog.getByRole('button', { name: '完成' }).click();

  await expect(customerRow(page, '山海户外')).toBeVisible();
  await expect(customerRow(page, '青柠教育')).toBeVisible();
  await expect(customerRow(page, '海港物流')).toHaveCount(0);

  // 每周动向写进了时间线
  await customerRow(page, '山海户外').getByText('山海户外', { exact: true }).click();
  const detail = page.getByRole('dialog', { name: /山海户外/ });
  await expect(detail.getByText('报价中')).toBeVisible();
  await expect(detail.getByText('见了市场部')).toBeVisible();
});

test('看不到别人的任何数据：列表、看板、搜索、详情、接口、管理页面', async ({ page }) => {
  const zhou = await apiAs('zhou');
  const { customerId } = await claimViaApi(zhou, { customerName: '北辰仓储' });
  expect(customerId).toBeTruthy();

  await page.goto('/customers/list');
  await expect(page.getByRole('table')).toBeVisible();
  await expect(customerRow(page, '北辰仓储')).toHaveCount(0);

  await subTabs(page).getByRole('link', { name: '看板' }).click();
  await expect(page.getByRole('region', { name: '看板' }).or(page.locator('.hc-board'))).toBeVisible();
  await expect(page.getByText('北辰仓储')).toHaveCount(0);

  // 顶部搜索搜不到
  await page.getByRole('combobox', { name: '搜索客户' }).fill('北辰');
  await expect(page.getByText(/没有匹配的客户/)).toBeVisible();

  // 直接打开别人客户的详情：当作不存在
  await page.goto(`/customers/list?c=${customerId}`);
  await expect(page.getByText('客户不存在')).toBeVisible();

  // 接口层面也一样
  const chen = await apiAs('chen');
  expect((await chen.get(`/api/customers/${customerId}`)).status()).toBe(404);
  const list = (await (await chen.get('/api/customers?q=北辰')).json()) as { total: number };
  expect(list.total).toBe(0);
  expect((await chen.get('/api/cases')).status()).toBe(403);
  expect((await chen.get('/api/admin/users')).status()).toBe(403);

  // 侧栏没有冲突裁定和系统管理，直接输网址也会被送回首页
  await expect(mainNav(page).getByRole('link', { name: '冲突裁定' })).toHaveCount(0);
  await expect(mainNav(page).getByRole('link', { name: '系统管理' })).toHaveCount(0);
  await page.goto('/admin/accounts');
  await expect(page).toHaveURL(/\/$/);
  await page.goto('/conflicts/pending');
  await expect(page).toHaveURL(/\/$/);
});
