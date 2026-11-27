/**
 * 准备账号（每次测试先跑这一步）：主管理员已经用命令行建好；这里通过接口建三位销售身份和三个账号，
 * 各自第一次登录改掉初始密码，再把登录状态存下来，后面的用例直接用，不用反复登录（登录有限速）。
 */
import { expect, request, test as setup } from '@playwright/test';
import { ADMIN, BASE_URL, SALESPERSONS, USERS, authFile } from './accounts';

setup('准备销售身份和账号', async () => {
  const admin = await request.newContext({ baseURL: BASE_URL });
  const login = await admin.post('/api/auth/login', { data: { username: ADMIN.username, password: ADMIN.password } });
  expect(login.ok(), await login.text()).toBeTruthy();

  const ids: Record<string, number> = {};
  for (const name of SALESPERSONS) {
    const res = await admin.post('/api/admin/salespersons', { data: { name } });
    expect(res.ok(), await res.text()).toBeTruthy();
    ids[name] = ((await res.json()) as { id: number }).id;
  }
  const alias = await admin.post(`/api/admin/salespersons/${ids['周航']}/aliases`, { data: { alias: '航哥' } });
  expect(alias.ok(), await alias.text()).toBeTruthy();

  for (const u of Object.values(USERS)) {
    const created = await admin.post('/api/admin/users', {
      data: { username: u.username, password: u.initial, role: u.role, ...(u.salesperson ? { salespersonId: ids[u.salesperson] } : {}) },
    });
    expect(created.ok(), await created.text()).toBeTruthy();

    const ctx = await request.newContext({ baseURL: BASE_URL });
    const first = await ctx.post('/api/auth/login', { data: { username: u.username, password: u.initial } });
    expect(first.ok(), await first.text()).toBeTruthy();
    const changed = await ctx.post('/api/me/password', { data: { currentPassword: u.initial, newPassword: u.password } });
    expect(changed.ok(), await changed.text()).toBeTruthy();
    await ctx.storageState({ path: authFile(u.key) });
    await ctx.dispose();
  }
  await admin.storageState({ path: authFile('admin') });
  await admin.dispose();
});
