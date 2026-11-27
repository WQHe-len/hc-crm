/**
 * 智能助手“清宝”（规则文档第 16 节）。模型用的是假的（scripts/fake-model.mjs），不连外网，每次结果一样。
 */
import { expect, test } from '@playwright/test';
import { apiAs, claimViaApi, csvFile, mainNav, openAs, salespersonIds, weekHeader } from './helpers';

const CUSTOMER = '清宝测试传媒';

test('主管理员：问清宝，点回答里的客户名打开详情，对话不关；刷新后对话还在；改名、删除', async ({ browser }) => {
  const admin = await apiAs('admin');
  const ids = await salespersonIds(admin);
  await claimViaApi(admin, { customerName: CUSTOMER, salespersonId: ids['林悦'] });

  const { context, page } = await openAs(browser, 'admin');
  await page.goto('/');
  await mainNav(page).getByRole('link', { name: '清宝' }).click();
  await expect(page.getByRole('heading', { name: '交给清宝，超人空中歇一歇' })).toBeVisible();
  await expect(page.getByText('还没有对话')).toBeVisible();

  const input = page.getByLabel('问清宝');
  await input.fill(`${CUSTOMER}最近怎么样`);
  await input.press('Enter');
  await expect(page.getByText(`${CUSTOMER}归林悦`)).toBeVisible();
  await expect(page.getByRole('link', { name: '看明细' })).toHaveAttribute('href', /^\/customers\/list\?q=/);
  await page.getByText('用了哪些查询（1）').click();
  await expect(page.getByText(`查客户：关键词“${CUSTOMER}”`)).toBeVisible();

  // 客户名点开详情抽屉，对话还在
  await page.getByRole('button', { name: CUSTOMER, exact: true }).click();
  const drawer = page.getByRole('dialog', { name: new RegExp(CUSTOMER) });
  await expect(drawer).toBeVisible();
  // 归属销售和报备记录里都有“林悦”，看到一处就行
  await expect(drawer.getByText('林悦').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
  await expect(page.getByText(`${CUSTOMER}归林悦`)).toBeVisible();

  // 刷新以后对话还在（D18）
  await page.reload();
  await expect(page.getByText(`${CUSTOMER}归林悦`)).toBeVisible();
  const list = page.getByRole('complementary', { name: '对话列表' });
  await expect(list.getByRole('button', { name: new RegExp(`^${CUSTOMER}最近怎么样`) })).toBeVisible();

  // 改名
  await list.getByRole('button', { name: /的更多操作$/ }).click();
  await page.getByRole('menuitem', { name: '改名' }).click();
  const title = list.getByLabel('对话标题');
  await title.fill('测试改名');
  await title.press('Enter');
  await expect(list.getByRole('button', { name: /^测试改名/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: '测试改名' })).toBeVisible();

  // 删除：危险确认框，删了回到新对话
  await list.getByRole('button', { name: '“测试改名”的更多操作' }).click();
  await page.getByRole('menuitem', { name: '删除' }).click();
  await page.getByRole('dialog', { name: '删除对话' }).getByRole('button', { name: '删除对话' }).click();
  await expect(list.getByText('还没有对话')).toBeVisible();
  await expect(page.getByRole('heading', { name: '交给清宝，超人空中歇一歇' })).toBeVisible();
  await context.close();
});

/** 按名字查一个客户（主管理员的接口） */
async function customerNamed(name: string) {
  const admin = await apiAs('admin');
  const res = await admin.get(`/api/customers?q=${encodeURIComponent(name)}`);
  expect(res.ok()).toBeTruthy();
  const { items } = (await res.json()) as { items: Array<{ name: string; owner: { name: string }; budgetAmount: number | null; budgetNote: string; status: { label: string } | null; lastActivity: { note: string } | null }> };
  return items.find((c) => c.name === name);
}

/** 一张很小的 png（1×1 像素）：假模型不看内容，只看有没有附图 */
const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

test('一句话写跟进：清宝出草稿，确认后写入跟进和预算', async ({ browser }) => {
  const admin = await apiAs('admin');
  const ids = await salespersonIds(admin);
  await claimViaApi(admin, { customerName: '清宝跟进传媒', salespersonId: ids['周航'], budget: '20万' });

  const { context, page } = await openAs(browser, 'admin');
  await page.goto('/assistant');
  const input = page.getByLabel('问清宝');
  await input.fill('今天跟清宝跟进传媒聊了，预算加到 35 万，下周二给方案');
  await input.press('Enter');

  const card = page.getByRole('region', { name: '新增跟进草稿' });
  await expect(card.getByText('待确认')).toBeVisible();
  await expect(card.getByLabel('跟进（记在今天）')).toHaveValue('今天跟清宝跟进传媒聊了，预算加到 35 万，下周二给方案');
  await expect(card.getByLabel(/改预算/)).toBeChecked();
  await expect(card.getByLabel('新的预算')).toHaveValue('35万');
  await card.getByRole('button', { name: '确认写入' }).click();
  await expect(card.getByText('已写入', { exact: true })).toBeVisible();
  await expect(card.getByText('预算已改成“35万”')).toBeVisible();
  await expect(card.getByRole('button', { name: '确认写入' })).toHaveCount(0);

  const c = await customerNamed('清宝跟进传媒');
  expect(c?.budgetAmount).toBe(350_000);
  expect(c?.lastActivity?.note).toContain('下周二给方案');
  await context.close();
});

test('一句话新建报备：清宝出报备草稿，“小林”对上林悦，确认后按新建报备写入；销售对不上时提示在卡片上选', async ({ browser }) => {
  const ids = await salespersonIds(await apiAs('admin'));
  const { context, page } = await openAs(browser, 'admin');
  await page.goto('/assistant');
  // 快捷入口“一句话报备”先把开头填进输入框
  await page.getByRole('group', { name: '快捷入口' }).getByRole('button', { name: '一句话报备' }).click();
  const input = page.getByLabel('问清宝');
  await expect(input).toHaveValue('帮我报个新客户：');
  await input.fill('帮我报个新客户：一句话报备演示社，归小林，预算 30 万');
  await input.press('Enter');

  const card = page.getByRole('region', { name: '新建报备草稿' });
  await expect(card.getByText('待确认')).toBeVisible();
  await expect(card.getByLabel('客户名称')).toHaveValue('一句话报备演示社');
  await expect(card.getByLabel('归属销售')).toHaveValue(String(ids['林悦']));
  await expect(card.getByLabel('预算')).toHaveValue('30万');
  await expect(card.getByText('无冲突')).toBeVisible();
  await card.getByRole('button', { name: '确认写入' }).click();
  await expect(card.getByText('已写入', { exact: true })).toBeVisible();
  expect(await customerNamed('一句话报备演示社')).toMatchObject({ owner: { name: '林悦' }, budgetAmount: 300_000 });

  // 销售对不上名单：归属销售空着，写明原话，不选就确认不了
  await input.fill('帮我报个新客户：清宝报备二号，归老王');
  await input.press('Enter');
  const second = page.getByRole('region', { name: '新建报备草稿' }).last();
  await expect(second.getByText('你说的“老王”没在在职销售名单里对上，请选一位')).toBeVisible();
  await expect(second.getByLabel('归属销售')).toHaveValue('');
  await expect(second.getByRole('button', { name: '确认写入' })).toBeDisabled();
  expect(await customerNamed('清宝报备二号')).toBeUndefined();
  await context.close();
});

test('截图录入：没答上来点重试会连截图一起再发；确认后按新建报备写入', async ({ browser }) => {
  const { context, page } = await openAs(browser, 'admin');
  await page.goto('/assistant');
  await page.locator('input[type=file]').setInputFiles({ name: '名片.png', mimeType: 'image/png', buffer: TINY_PNG });
  await expect(page.getByText('名片.png，发送后清宝认出客户、出报备草稿；截图本身不保存')).toBeVisible();
  const input = page.getByLabel('问清宝');
  await input.fill('帮林悦报一下，先失败一次');
  await input.press('Enter');
  await expect(page.getByText('截图（未保存）')).toBeVisible();
  // 假模型第一次故意失败；重试时截图还在这个页面里，一起再发
  await expect(page.getByText('模型服务的密钥不对或已经失效')).toBeVisible();
  await page.getByRole('button', { name: '重试' }).click();

  const card = page.getByRole('region', { name: '新建报备草稿' });
  await expect(page.getByText('从截图里认出一个客户：截图测试文化。')).toBeVisible();
  await expect(card.getByLabel('客户名称')).toHaveValue('截图测试文化');
  await expect(card.getByLabel('归属销售')).toHaveValue(String((await salespersonIds(await apiAs('admin')))['林悦']));
  await expect(card.getByLabel('预算')).toHaveValue('20-30万');
  // 联系人、电话默认不写入，勾了才放进备注
  await card.getByLabel(/联系人：品牌部 林小雨/).check();
  await card.getByRole('button', { name: '确认写入' }).click();
  await expect(card.getByText('已写入', { exact: true })).toBeVisible();

  const c = await customerNamed('截图测试文化');
  expect(c).toMatchObject({ owner: { name: '林悦' }, budgetAmount: 200_000, budgetNote: '20-30万' });
  await context.close();
});

test('周报导入兜底：表格拖进对话框打开导入框，让清宝看看，采纳建议后预览跟着变', async ({ browser }) => {
  const { context, page } = await openAs(browser, 'admin');
  await page.goto('/assistant');
  const file = csvFile('清宝周报.csv', [
    ['销售', '客户/项目', '推进情况', '预算', weekHeader(1), weekHeader(0)],
    ['小林', '清宝导入咖啡', '快签了', '三四十万吧', '聊了方案', '等报价'],
  ]);
  await page.locator('input[type=file]').setInputFiles(file);
  const dialog = page.getByRole('dialog', { name: '导入' });
  await expect(dialog.getByText('有 1 行的销售、推进情况或预算写法对不上')).toBeVisible();
  await dialog.getByRole('button', { name: '让清宝看看' }).click();
  await expect(dialog.getByText('清宝建议')).toBeVisible();
  await expect(dialog.getByText('销售：林悦；状态：重点推进；预算写成“30-40万”（按 30 万记）')).toBeVisible();
  await dialog.getByRole('button', { name: '采纳' }).click();
  await expect(dialog.getByText('已改用：状态“重点推进”，预算写法“30-40万”')).toBeVisible();
  await dialog.getByRole('button', { name: /^确认导入/ }).click();
  await expect(dialog.getByText(/导入完成/)).toBeVisible();

  const c = await customerNamed('清宝导入咖啡');
  expect(c).toMatchObject({ owner: { name: '林悦' }, budgetAmount: 300_000, status: { label: '重点推进' } });
  await context.close();
});

test('管理层、销售看不到清宝：左侧栏没有这一项，直接打开网址回到首页，接口返回 403（D14）', async ({ browser }) => {
  for (const role of ['manager', 'chen'] as const) {
    const { context, page } = await openAs(browser, role);
    await page.goto('/');
    await expect(mainNav(page).getByRole('link', { name: '首页' })).toBeVisible();
    await expect(mainNav(page).getByRole('link', { name: '清宝' })).toHaveCount(0);
    await page.goto('/assistant');
    await expect(page).toHaveURL(/\/$/);
    const api = await apiAs(role);
    expect((await api.get('/api/assistant/status')).status()).toBe(403);
    expect((await api.post('/api/assistant/conversations', { data: { question: '你好' } })).status()).toBe(403);
    await context.close();
  }
});
