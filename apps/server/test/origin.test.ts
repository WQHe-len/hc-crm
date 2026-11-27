import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, PW, seedSuperAdmin, TestClient } from './helpers';

const t = createTestApp();
beforeAll(async () => {
  await seedSuperAdmin(t.db);
});
afterAll(() => t.sqlite.close());

describe('防跨站请求', () => {
  const client = new TestClient(t.app);
  const login = { username: 'boss', password: PW.admin };

  it('别的网站发来的修改请求被拒绝', async () => {
    const res = await client.post('/api/auth/login', login, { origin: 'https://evil.example' });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('跨站请求被拒绝');
  });

  it('只有 Referer 时也检查', async () => {
    const res = await client.post('/api/auth/login', login, { referer: 'https://evil.example/page' });
    expect(res.status).toBe(403);
  });

  it('本站发来的请求放行', async () => {
    const res = await client.post('/api/auth/login', login, { origin: 'http://localhost' });
    expect(res.status).toBe(200);
  });

  it('不带 Origin 和 Referer 的请求（命令行、测试）放行', async () => {
    expect((await client.post('/api/auth/login', login)).status).toBe(200);
  });

  it('查询类请求不检查', async () => {
    const res = await client.request('GET', '/api/health', undefined, { origin: 'https://evil.example' });
    expect(res.status).toBe(200);
  });
});
