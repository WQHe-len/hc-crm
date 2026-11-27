import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { auditEvents, users } from '../src/db/schema';
import { needsRehash } from '../src/auth/passwords';
import v1 from './fixtures-v1-hashes.json';
import { createTestApp, DAY_MS, PW, seedAccount, seedSuperAdmin, TestClient } from './helpers';

let t: ReturnType<typeof createTestApp>;
let client: TestClient;

beforeEach(async () => {
  t = createTestApp();
  client = new TestClient(t.app);
  await seedSuperAdmin(t.db);
});
afterEach(() => t.sqlite.close());

function auditActions() {
  return t.db.select().from(auditEvents).all();
}

describe('登录', () => {
  it('成功：返回当前账号，设置 HttpOnly、SameSite=Lax、7 天的 Cookie', async () => {
    const res = await client.login('boss', PW.admin);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ username: 'boss', role: 'super_admin', salesperson: null, mustChangePassword: false });
    expect(res.setCookie).toMatch(/^hc_session=[\w-]+;/);
    expect(res.setCookie).toMatch(/HttpOnly/);
    expect(res.setCookie).toMatch(/SameSite=Lax/);
    expect(res.setCookie).toMatch(/Max-Age=604800/);
    expect(res.setCookie).not.toMatch(/Secure/);
    expect((await client.get('/api/me')).body.username).toBe('boss');
  });

  it('账号不区分大小写', async () => {
    expect((await client.login('BOSS', PW.admin)).status).toBe(200);
  });

  it('密码错误和账号不存在给同一个提示', async () => {
    const wrong = await client.login('boss', 'not-the-password');
    const missing = await client.login('nobody', 'not-the-password');
    expect(wrong.status).toBe(401);
    expect(missing.status).toBe(401);
    expect(wrong.body.error).toBe('账号或密码错误');
    expect(missing.body.error).toBe('账号或密码错误');
  });

  it('同一账号 5 分钟内错 5 次后锁住，5 分钟后恢复', async () => {
    for (let i = 0; i < 5; i++) expect((await client.login('boss', 'wrong-password')).status).toBe(401);
    const blocked = await client.login('boss', PW.admin);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toBe('尝试过于频繁，请稍后再试');
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
    t.clock.advance(5 * 60 * 1000);
    expect((await client.login('boss', PW.admin)).status).toBe(200);
  });

  it('登录成功后清零这个账号的错误次数', async () => {
    for (let i = 0; i < 4; i++) await client.login('boss', 'wrong-password');
    expect((await client.login('boss', PW.admin)).status).toBe(200);
    for (let i = 0; i < 4; i++) expect((await client.login('boss', 'wrong-password')).status).toBe(401);
  });

  it('停用的账号不能登录，已有的登录立即失效', async () => {
    const created = await seedAccount(t.db, { username: 'mgr', role: 'manager' });
    const mgr = new TestClient(t.app);
    expect((await mgr.login('mgr', PW.manager)).status).toBe(200);
    await client.login('boss', PW.admin);
    expect((await client.patch(`/api/admin/users/${created.id}`, { active: false })).status).toBe(200);
    expect((await mgr.get('/api/me')).status).toBe(401);
    expect((await mgr.login('mgr', PW.manager)).status).toBe(401);
  });

  it('旧系统的 scrypt 密码能登录，登录后自动升级成 Argon2id', async () => {
    const created = await seedAccount(t.db, { username: 'legacy', role: 'manager' });
    t.db.update(users).set({ passwordHash: v1.scrypt }).where(eq(users.id, created.id)).run();
    expect((await client.login('legacy', v1.password)).status).toBe(200);
    const row = t.db.select().from(users).where(eq(users.id, created.id)).get();
    expect(needsRehash(row?.passwordHash ?? '')).toBe(false);
  });

  it('写审计：登录成功、登录失败（记下尝试的账号名）', async () => {
    await client.login('boss', 'wrong-password');
    await client.login('boss', PW.admin);
    const [failed, ok] = auditActions();
    expect(failed).toMatchObject({ action: 'auth.login_failed', userId: null, username: 'boss', success: false });
    expect(ok).toMatchObject({ action: 'auth.login', username: 'boss', role: 'super_admin', success: true });
    expect(ok?.sessionId).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('会话', () => {
  it('退出后会话失效，并写审计', async () => {
    await client.login('boss', PW.admin);
    const res = await client.post('/api/auth/logout');
    expect(res.status).toBe(200);
    expect(res.setCookie).toMatch(/hc_session=;/);
    expect((await client.get('/api/me')).status).toBe(401);
    expect(auditActions().map((a) => a.action)).toContain('auth.logout');
  });

  it('7 天后过期', async () => {
    await client.login('boss', PW.admin);
    t.clock.advance(7 * DAY_MS - 1000);
    expect((await client.get('/api/me')).status).toBe(200);
    t.clock.advance(2000);
    expect((await client.get('/api/me')).status).toBe(401);
  });

  it('库里只存令牌的哈希', async () => {
    const res = await client.login('boss', PW.admin);
    const token = (res.setCookie ?? '').split(';')[0]?.split('=')[1] ?? '';
    const stored = t.sqlite.prepare('select id from sessions').all() as Array<{ id: string }>;
    expect(stored.map((s) => s.id)).not.toContain(token);
  });
});

describe('首次登录必须改密码', () => {
  it('没改初始密码时，除了改密码和退出，其他接口都挡住', async () => {
    await seedAccount(t.db, { username: 'newbie', role: 'manager', mustChangePassword: true });
    const res = await client.login('newbie', PW.manager);
    expect(res.body.mustChangePassword).toBe(true);
    const blocked = await client.get('/api/admin/users');
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('MUST_CHANGE_PASSWORD');
    expect((await client.get('/api/me')).status).toBe(200);
  });
});

describe('修改密码', () => {
  beforeEach(async () => {
    await seedAccount(t.db, { username: 'mgr', role: 'manager', mustChangePassword: true });
  });

  it('当前密码不对、新旧相同、太短，都给出字段提示', async () => {
    await client.login('mgr', PW.manager);
    const wrong = await client.post('/api/me/password', { currentPassword: 'nope-nope-nope', newPassword: PW.next });
    expect(wrong.status).toBe(400);
    expect(wrong.body.fields).toEqual({ currentPassword: '当前密码不对' });
    const same = await client.post('/api/me/password', { currentPassword: PW.manager, newPassword: PW.manager });
    expect(same.body.fields).toEqual({ newPassword: '新密码不能和当前密码相同' });
    const short = await client.post('/api/me/password', { currentPassword: PW.manager, newPassword: 'short' });
    expect(short.body.fields).toEqual({ newPassword: '至少 8 位，需要同时包含字母和数字' });
    const noDigit = await client.post('/api/me/password', { currentPassword: PW.manager, newPassword: 'only-letters-here' });
    expect(noDigit.body.fields).toEqual({ newPassword: '至少 8 位，需要同时包含字母和数字' });
    const noLetter = await client.post('/api/me/password', { currentPassword: PW.manager, newPassword: '1234567890' });
    expect(noLetter.body.fields).toEqual({ newPassword: '至少 8 位，需要同时包含字母和数字' });
  });

  it('改完后解除限制；其他设备的登录失效，当前这个保留', async () => {
    const other = new TestClient(t.app);
    await other.login('mgr', PW.manager);
    await client.login('mgr', PW.manager);
    const res = await client.post('/api/me/password', { currentPassword: PW.manager, newPassword: PW.next });
    expect(res.status).toBe(200);
    expect((await client.get('/api/me')).body.mustChangePassword).toBe(false);
    expect((await other.get('/api/me')).status).toBe(401);
    expect((await new TestClient(t.app).login('mgr', PW.next)).status).toBe(200);
    const audit = t.db.select().from(auditEvents).where(and(eq(auditEvents.action, 'auth.password_change'))).all();
    expect(audit).toHaveLength(1);
  });
});
