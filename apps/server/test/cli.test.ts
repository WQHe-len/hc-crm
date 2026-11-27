import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSuperAdmin, resetSuperAdminPassword } from '../src/accounts/accounts';
import { createTestApp, FIXED_NOW, PW, TestClient } from './helpers';

let t: ReturnType<typeof createTestApp>;
beforeEach(() => {
  t = createTestApp();
});
afterEach(() => t.sqlite.close());

describe('命令行：主管理员', () => {
  it('全库只能创建一个主管理员', async () => {
    await createSuperAdmin(t.db, FIXED_NOW, 'boss', PW.admin);
    await expect(createSuperAdmin(t.db, FIXED_NOW, 'boss2', PW.admin)).rejects.toThrow('已经有主管理员了：boss');
  });

  it('账号和密码格式不对时报错', async () => {
    await expect(createSuperAdmin(t.db, FIXED_NOW, 'ab', PW.admin)).rejects.toThrow('账号至少 3 位');
    await expect(createSuperAdmin(t.db, FIXED_NOW, 'boss', 'short')).rejects.toThrow('至少 8 位，需要同时包含字母和数字');
    await expect(createSuperAdmin(t.db, FIXED_NOW, 'boss', 'no-digits-here')).rejects.toThrow('需要同时包含字母和数字');
  });

  it('重置密码后原有登录失效，新密码可以登录', async () => {
    await createSuperAdmin(t.db, FIXED_NOW, 'boss', PW.admin);
    const client = new TestClient(t.app);
    await client.login('boss', PW.admin);
    await resetSuperAdminPassword(t.db, FIXED_NOW, PW.next);
    expect((await client.get('/api/me')).status).toBe(401);
    expect((await client.login('boss', PW.next)).status).toBe(200);
  });

  it('还没有主管理员时不能重置', async () => {
    await expect(resetSuperAdminPassword(t.db, FIXED_NOW, PW.next)).rejects.toThrow('还没有主管理员');
  });
});
