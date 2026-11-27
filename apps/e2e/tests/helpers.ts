/** 端到端测试的公用小工具：按角色开窗口、直接调接口准备数据、算北京时间的日期、生成导入用的表格 */
import { expect, request, type APIRequestContext, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { BASE_URL, authFile, type RoleKey } from './accounts';

const DAY_MS = 86_400_000;

/** 北京时间的日期“2026-11-20”；offsetDays 为负数表示往前推几天 */
export function beijingDate(offsetDays = 0): string {
  return new Date(Date.now() + 8 * 3_600_000 + offsetDays * DAY_MS).toISOString().slice(0, 10);
}

/** 北京时间本周一往前推 weeksAgo 周的那个周一，和周五；周报表头写成“11.9-11.13”这样 */
export function weekHeader(weeksAgo: number): string {
  const today = new Date(`${beijingDate()}T00:00:00Z`);
  const monday = new Date(today.getTime() - ((today.getUTCDay() + 6) % 7) * DAY_MS - weeksAgo * 7 * DAY_MS);
  const friday = new Date(monday.getTime() + 4 * DAY_MS);
  const md = (d: Date) => `${d.getUTCMonth() + 1}.${d.getUTCDate()}`;
  return `${md(monday)}-${md(friday)}`;
}

/** 以某个角色的身份直接调接口：准备前置数据、核对接口层面的权限 */
export async function apiAs(role: RoleKey): Promise<APIRequestContext> {
  return request.newContext({ baseURL: BASE_URL, storageState: authFile(role) });
}

/** 新开一个浏览器窗口，以某个角色登录（用来同时看几个人的页面） */
export async function openAs(browser: Browser, role: RoleKey): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ baseURL: BASE_URL, storageState: authFile(role) });
  return { context, page: await context.newPage() };
}

/** 销售身份名 → 编号（管理层、主管理员可以查） */
export async function salespersonIds(api: APIRequestContext): Promise<Record<string, number>> {
  const res = await api.get('/api/salespersons');
  expect(res.ok()).toBeTruthy();
  const list = (await res.json()) as Array<{ id: number; name: string }>;
  return Object.fromEntries(list.map((p) => [p.name, p.id]));
}

/** 通过接口报备一个客户（准备数据用）；返回接口结果 */
export async function claimViaApi(
  api: APIRequestContext,
  input: { customerName: string; salespersonId?: number; reportedOn?: string; budget?: string },
): Promise<{ outcome: string; customerId?: number }> {
  const res = await api.post('/api/claims', { data: input });
  expect(res.ok(), await res.text()).toBeTruthy();
  return (await res.json()) as { outcome: string; customerId?: number };
}

/** 生成一份导入用的 CSV（UTF-8 带 BOM，和 Excel 另存的一样） */
export function csvFile(name: string, rows: string[][]): { name: string; mimeType: string; buffer: Buffer } {
  const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const text = rows.map((r) => r.map(esc).join(',')).join('\r\n');
  return { name, mimeType: 'text/csv', buffer: Buffer.from(`﻿${text}\r\n`, 'utf8') };
}

// ---------- 页面上的常用位置 ----------

export const mainNav = (page: Page) => page.getByRole('navigation', { name: '主导航' });
export const subTabs = (page: Page) => page.getByRole('navigation', { name: /的子功能/ });
export const toast = (page: Page) => page.getByRole('status');
export const bellButton = (page: Page) => page.getByRole('button', { name: /^提醒和消息/ });

/** 打开铃铛，返回面板 */
export async function openBell(page: Page): Promise<Locator> {
  const panel = page.getByRole('dialog', { name: '提醒和消息' });
  if (!(await panel.isVisible())) await bellButton(page).click();
  await expect(panel).toBeVisible();
  return panel;
}

/** 客户列表里某个客户的那一行 */
export const customerRow = (page: Page, name: string) => page.getByRole('row').filter({ has: page.getByText(name, { exact: true }) });

/** 打开新建报备，填好客户名称，等查重结果出来 */
export async function startClaim(page: Page, customerName: string): Promise<Locator> {
  await page.getByRole('button', { name: '新建报备' }).click();
  const drawer = page.getByRole('dialog', { name: '新建报备' });
  await drawer.getByLabel('客户名称').fill(customerName);
  return drawer;
}
