/**
 * 正式环境才用到的几件事：后端直接提供网页、在 Nginx 后面取访问者 IP、每两周自动备份。
 */
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { auditEvents } from '../src/db/schema';
import { listAutoBackups, nextAutoBackupAt, runAutoBackup } from '../src/system/backup';
import { DAY_MS, FIXED_NOW, PW, TestClient, createTestApp, seedSuperAdmin } from './helpers';

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'hc-test-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('后端直接提供网页', () => {
  function webDist(): string {
    const root = tempDir();
    mkdirSync(path.join(root, 'assets'));
    writeFileSync(path.join(root, 'index.html'), '<!doctype html><div id="root"></div>');
    writeFileSync(path.join(root, 'assets', 'index-abc123.js'), 'console.log(1)');
    writeFileSync(path.join(root, 'hc-logo.png'), 'png');
    return root;
  }

  it('首页和前端路由都返回 index.html，不缓存；带指纹的文件长期缓存', async () => {
    const { app } = createTestApp({ webDist: webDist() });
    for (const url of ['/', '/customers/list', '/admin/audit?view=sessions']) {
      const res = await app.request(url);
      expect(res.status).toBe(200);
      expect(await res.text()).toContain('<div id="root">');
      expect(res.headers.get('cache-control')).toBe('no-cache');
    }
    const js = await app.request('/assets/index-abc123.js');
    expect(js.status).toBe(200);
    expect(js.headers.get('cache-control')).toContain('immutable');
    expect((await app.request('/hc-logo.png')).status).toBe(200);
  });

  it('不存在的文件是 404；接口地址不会被当成页面返回 index.html', async () => {
    const { app } = createTestApp({ webDist: webDist() });
    expect((await app.request('/assets/missing.js')).status).toBe(404);
    // 没登录时接口一律 401（和不提供网页时一样），返回的是 JSON，不是网页
    const api = await app.request('/api/nope');
    expect(api.status).toBe(401);
    expect(api.headers.get('content-type')).toContain('application/json');
    expect((await app.request('/api/health')).status).toBe(200);
  });

  it('网页只许加载本站资源（内容安全策略）', async () => {
    const { app } = createTestApp({ webDist: webDist() });
    const csp = (await app.request('/')).headers.get('content-security-policy') ?? '';
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
  });

  it('开发时（没有打包好的网页）后端只管接口', async () => {
    const { app } = createTestApp();
    expect((await app.request('/')).status).toBe(404);
  });
});

describe('在 Nginx 后面取访问者 IP', () => {
  async function failedLoginIp(trustProxy: boolean, forwarded: string): Promise<string | null> {
    const t = createTestApp({ trustProxy });
    await seedSuperAdmin(t.db);
    const client = new TestClient(t.app);
    await client.post('/api/auth/login', { username: 'boss', password: `${PW.admin}x` }, { 'x-forwarded-for': forwarded });
    return t.db.select().from(auditEvents).where(eq(auditEvents.action, 'auth.login_failed')).get()?.ip ?? null;
  }

  it('取 Nginx 补上的最后一个地址；访问者自己填的前面几个不算', async () => {
    expect(await failedLoginIp(true, '1.2.3.4, 203.0.113.9')).toBe('203.0.113.9');
    expect(await failedLoginIp(true, '203.0.113.9')).toBe('203.0.113.9');
  });

  it('没开 TRUST_PROXY 时不看这个请求头', async () => {
    expect(await failedLoginIp(false, '1.2.3.4')).not.toBe('1.2.3.4');
  });
});

describe('每两周自动备份（规则文档 D20）', () => {
  it('星期一北京时间凌晨 3 点，从 2026-11-30 算起每隔两周一次', () => {
    // FIXED_NOW 是北京时间 11-20 12:00（星期五）：第一次是 11-30（星期一）凌晨 3 点
    expect(nextAutoBackupAt(FIXED_NOW).toISOString()).toBe('2026-11-29T19:00:00.000Z');
    // 差一分钟到点：就是这一次；正好到点和刚过：下一次在两周以后，中间那个星期一不备份
    expect(nextAutoBackupAt(new Date('2026-11-29T18:59:00.000Z')).toISOString()).toBe('2026-11-29T19:00:00.000Z');
    expect(nextAutoBackupAt(new Date('2026-11-29T19:00:00.000Z')).toISOString()).toBe('2026-12-13T19:00:00.000Z');
    expect(nextAutoBackupAt(new Date('2026-12-06T19:00:00.000Z')).toISOString()).toBe('2026-12-13T19:00:00.000Z');
    // 一直往后数，每一次都落在北京时间星期一凌晨 3 点，两次之间正好隔 14 天
    let at = nextAutoBackupAt(FIXED_NOW);
    for (let i = 0; i < 60; i += 1) {
      const beijing = new Date(at.getTime() + 8 * 3_600_000);
      expect([beijing.getUTCDay(), beijing.getUTCHours(), beijing.getUTCMinutes()]).toEqual([1, 3, 0]);
      const following = nextAutoBackupAt(at);
      expect(following.getTime() - at.getTime()).toBe(14 * DAY_MS);
      at = following;
    }
  });

  it('写一份能打开的完整备份，删掉超过保留天数的旧自动备份，别的文件不动', () => {
    const t = createTestApp();
    const dir = tempDir();
    writeFileSync(path.join(dir, 'hc-crm-20261001-0300.db'), 'old');
    writeFileSync(path.join(dir, 'hc-crm-20261115-0300.db'), 'recent');
    writeFileSync(path.join(dir, '手工放的.db'), 'keep');

    const res = runAutoBackup(t.db, FIXED_NOW, dir, 30);
    expect(res.file).toBe('hc-crm-20261120-1200.db');
    expect(res.removed).toBe(1);
    expect(readdirSync(dir).sort()).toEqual(['hc-crm-20261115-0300.db', 'hc-crm-20261120-1200.db', '手工放的.db']);
    expect(listAutoBackups(dir).map((f) => f.name)).toEqual(['hc-crm-20261120-1200.db', 'hc-crm-20261115-0300.db']);

    const copy = new Database(path.join(dir, res.file), { readonly: true });
    expect(copy.prepare("select count(*) as n from followup_statuses where builtin = 1").get()).toEqual({ n: 7 });
    copy.close();
  });

  it('备份页显示自动备份的情况', async () => {
    const dir = tempDir();
    const t = createTestApp({ autoBackup: true, backupDir: dir, backupKeepDays: 30 });
    await seedSuperAdmin(t.db);
    const admin = new TestClient(t.app);
    expect((await admin.post('/api/auth/login', { username: 'boss', password: PW.admin })).status).toBe(200);
    expect((await admin.get('/api/admin/backup/info')).body.auto).toEqual({ enabled: true, keepDays: 30, latest: null, count: 0, next: '2026-11-29T19:00:00.000Z' });
    runAutoBackup(t.db, new Date(FIXED_NOW.getTime() - DAY_MS), dir, 30);
    const info = (await admin.get('/api/admin/backup/info')).body.auto;
    expect(info).toMatchObject({ enabled: true, count: 1, latest: { at: '2026-11-19T04:00:00.000Z' }, next: '2026-11-29T19:00:00.000Z' });
  });
});
