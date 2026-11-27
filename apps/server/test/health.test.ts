import { afterAll, describe, expect, it } from 'vitest';
import { createTestApp, TestClient } from './helpers';

const t = createTestApp();
afterAll(() => t.sqlite.close());

describe('服务入口', () => {
  const client = new TestClient(t.app);

  it('健康检查不用登录，返回北京时间的今天', async () => {
    const res = await client.get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, today: '2026-11-20' });
  });

  it('其他接口没登录时返回 401', async () => {
    const res = await client.get('/api/me');
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: '请先登录', code: 'UNAUTHENTICATED' });
  });

  it('响应带安全响应头和请求编号', async () => {
    const res = await client.get('/api/health');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
  });
});
