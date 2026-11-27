/**
 * 主管理员（规则文档第 15 节）：建账号 → 首次登录改密码 → 停用 → 删除，全程在审计里查得到；
 * 系统管理的跟进状态、审计日志导出、数据备份。裁定冲突在 conflict.spec.ts。
 */
import { expect, test } from '@playwright/test';
import { BASE_URL, authFile } from './accounts';
import { customerRow, mainNav, subTabs, toast } from './helpers';

test.use({ storageState: authFile('admin') });

const TEMP = { username: 'e2e-temp', initial: 'Temp-init-123', password: 'Temp-new-456' };

test('建账号 → 首次登录改密码 → 停用 → 删除，全程在审计里查得到', async ({ page, browser }) => {
  // 名单里没有的销售，先在“销售身份与简称”里加
  await page.goto('/admin/salespersons');
  await page.getByRole('button', { name: '新增销售' }).click();
  const add = page.getByRole('dialog', { name: '新增销售' });
  await add.getByLabel('姓名').fill('赵磊');
  await add.getByRole('button', { name: '新增' }).click();
  await expect(toast(page)).toContainText('已新增销售 赵磊');

  // 建账号，绑定刚加的销售身份
  await subTabs(page).getByRole('link', { name: '账号' }).click();
  await page.getByRole('button', { name: '新建账号' }).click();
  const create = page.getByRole('dialog', { name: '新建账号' });
  await create.getByRole('textbox', { name: '账号', exact: true }).fill(TEMP.username);
  await create.getByRole('group', { name: '角色' }).getByRole('button', { name: '销售' }).click();
  await create.getByLabel('销售身份').selectOption({ label: '赵磊' });
  await create.getByRole('textbox', { name: '初始密码', exact: true }).fill(TEMP.initial);
  await create.getByRole('button', { name: '创建账号' }).click();
  await expect(customerRow(page, TEMP.username)).toBeVisible();

  // 新账号第一次登录，必须先改密码
  const ctx = await browser.newContext({ baseURL: BASE_URL, storageState: { cookies: [], origins: [] } });
  const temp = await ctx.newPage();
  await temp.goto('/');
  await temp.getByRole('textbox', { name: '账号', exact: true }).fill(TEMP.username);
  await temp.getByRole('textbox', { name: '密码', exact: true }).fill(TEMP.initial);
  await temp.getByRole('button', { name: '登录' }).click();
  await temp.getByRole('textbox', { name: '当前密码', exact: true }).fill(TEMP.initial);
  await temp.getByRole('textbox', { name: '新密码', exact: true }).fill(TEMP.password);
  await temp.getByRole('textbox', { name: '再输一次新密码', exact: true }).fill(TEMP.password);
  await temp.getByRole('button', { name: '保存新密码' }).click();
  await expect(mainNav(temp).getByRole('link', { name: '首页' })).toBeVisible();

  // 停用：正在用的登录马上失效，也登录不了
  await customerRow(page, TEMP.username).getByRole('button', { name: '停用' }).click();
  await page.getByRole('dialog', { name: `停用账号 ${TEMP.username}？` }).getByRole('button', { name: '停用' }).click();
  await expect(customerRow(page, TEMP.username).getByText('已停用')).toBeVisible();
  await temp.reload();
  await expect(temp.getByRole('button', { name: '登录' })).toBeVisible();
  await temp.getByRole('textbox', { name: '账号', exact: true }).fill(TEMP.username);
  await temp.getByRole('textbox', { name: '密码', exact: true }).fill(TEMP.password);
  await temp.getByRole('button', { name: '登录' }).click();
  await expect(temp.getByText('账号或密码错误')).toBeVisible();
  await ctx.close();

  // 删除：移到账号回收站
  await customerRow(page, TEMP.username).getByRole('button', { name: '删除' }).click();
  await page.getByRole('dialog', { name: `删除账号 ${TEMP.username}？` }).getByRole('button', { name: '删除' }).click();
  await expect(customerRow(page, TEMP.username)).toHaveCount(0);
  await page.getByRole('button', { name: /账号回收站/ }).click();
  await expect(customerRow(page, TEMP.username)).toBeVisible();

  // 审计日志里全程查得到
  await subTabs(page).getByRole('link', { name: '审计日志' }).click();
  await page.getByLabel('关键词').fill(TEMP.username);
  const table = page.locator('.app-audit-table');
  await expect(page.getByText(/^共 \d+ 条$/)).toBeVisible();
  for (const action of ['新建账号', '登录', '修改密码', '修改账号', '登录失败', '删除账号']) {
    await expect(table.getByRole('cell', { name: action, exact: true }).first()).toBeVisible();
  }
  await expect(table.getByRole('cell', { name: '停用', exact: true })).toBeVisible();
});

test('系统管理：改默认提醒周期要确认、审计日志导出、下载数据备份', async ({ page }) => {
  await page.goto('/admin/statuses');
  const row = page.getByRole('row').filter({ hasText: '等待反馈' });
  await row.getByLabel('等待反馈的默认提醒周期（周）').fill('6');
  await row.getByRole('button', { name: '保存' }).click();
  const confirm = page.getByRole('dialog', { name: '把「等待反馈」的默认提醒周期改成 6 周？' });
  await confirm.getByRole('button', { name: '保存' }).click();
  await expect(toast(page)).toContainText('「等待反馈」的默认提醒周期已改为 6 周');
  await page.reload();
  await expect(page.getByLabel('等待反馈的默认提醒周期（周）')).toHaveValue('6');

  await subTabs(page).getByRole('link', { name: '审计日志' }).click();
  const [csv] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '按当前筛选导出 CSV' }).click()]);
  expect(csv.suggestedFilename()).toMatch(/^审计日志-\d{4}-\d{2}-\d{2}\.csv$/);

  await subTabs(page).getByRole('link', { name: '数据备份' }).click();
  await expect(page.getByText('还没有下载过备份')).toBeVisible();
  const [backup] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '下载备份' }).click()]);
  expect(backup.suggestedFilename()).toMatch(/^桦澄CRM备份-\d{12}\.db$/);
  await expect(page.getByText('还没有下载过备份')).toHaveCount(0);
});
