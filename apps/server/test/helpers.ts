import { eq } from 'drizzle-orm';
import { createAccount, createSuperAdmin } from '../src/accounts/accounts';
import { createSalesperson } from '../src/accounts/salespersons';
import { createApp, type App } from '../src/app';
import type { AppDeps } from '../src/http/types';
import { RateLimiter } from '../src/auth/rate-limit';
import { SESSION_COOKIE } from '../src/auth/sessions';
import { openDatabase, type Db, type DatabaseHandle } from '../src/db/client';
import { ensureBuiltinStatuses, runMigrations } from '../src/db/migrate';
import { customers, users } from '../src/db/schema';

/** 测试用：内存数据库，已经跑完迁移、补齐内置状态 */
export function testDatabase(): DatabaseHandle {
  const handle = openDatabase(':memory:');
  runMigrations(handle.db);
  ensureBuiltinStatuses(handle.db);
  return handle;
}

/** 测试里的“现在”固定为北京时间 2026-11-20（周五）中午 */
export const FIXED_NOW = new Date('2026-11-20T04:00:00.000Z');

export const DAY_MS = 86_400_000;

/** 测试用的账号密码（只存在于测试里） */
export const PW = {
  admin: 'test-admin-pass-1',
  manager: 'test-manager-pass-1',
  sales: 'test-sales-pass-1',
  next: 'test-next-password-1',
} as const;

export function createTestApp(config: Partial<AppDeps['config']> = {}, extra: Pick<AppDeps, 'assistantModel' | 'assistantVisionModel'> = {}) {
  const handle = testDatabase();
  let current = FIXED_NOW.getTime();
  const clock = {
    now: () => new Date(current),
    advance: (ms: number) => {
      current += ms;
    },
  };
  const limiter = new RateLimiter(() => current);
  const app = createApp({
    db: handle.db,
    now: clock.now,
    config: { env: 'test', cookieSecure: false, allowedOrigins: [], trustProxy: false, ...config },
    limiter,
    ...extra,
  });
  return { ...handle, app, clock, limiter };
}

export interface TestResponse {
  status: number;
  headers: Headers;
  // 测试里直接读字段，不做类型收窄
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
  setCookie: string | null;
}

/** 带 Cookie 的测试客户端：像浏览器一样记住登录态 */
export class TestClient {
  private cookie = '';

  constructor(private readonly app: App) {}

  async request(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<TestResponse> {
    const res = await this.app.request(path, {
      method,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) {
      const pair = setCookie.split(';')[0] ?? '';
      const [name, value] = pair.split('=');
      if (name === SESSION_COOKIE) this.cookie = value ? `${name}=${value}` : '';
    }
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null, setCookie };
  }

  get(path: string) {
    return this.request('GET', path);
  }
  post(path: string, body?: unknown, headers?: Record<string, string>) {
    return this.request('POST', path, body ?? {}, headers);
  }
  patch(path: string, body: unknown) {
    return this.request('PATCH', path, body);
  }
  del(path: string) {
    return this.request('DELETE', path);
  }
  login(username: string, password: string) {
    return this.post('/api/auth/login', { username, password });
  }
  /** 上传文件（导入）：multipart，带上选项 */
  async upload(path: string, fileName: string, bytes: Uint8Array, options?: unknown): Promise<TestResponse> {
    const form = new FormData();
    form.append('file', new File([bytes as unknown as ArrayBuffer], fileName));
    if (options !== undefined) form.append('options', JSON.stringify(options));
    const res = await this.app.request(path, { method: 'POST', headers: this.cookie ? { cookie: this.cookie } : {}, body: form });
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null, setCookie: null };
  }
  /** 下载文件（导出）：拿到原始字节 */
  async download(path: string): Promise<{ status: number; headers: Headers; bytes: Uint8Array }> {
    const res = await this.app.request(path, { headers: this.cookie ? { cookie: this.cookie } : {} });
    return { status: res.status, headers: res.headers, bytes: new Uint8Array(await res.arrayBuffer()) };
  }
}

export async function seedSuperAdmin(db: Db, now = FIXED_NOW) {
  return createSuperAdmin(db, now, 'boss', PW.admin);
}

/** 建一个账号；默认已经改过初始密码，方便直接用 */
export async function seedAccount(
  db: Db,
  input: { username: string; role: 'manager' | 'sales'; salespersonId?: number; password?: string; mustChangePassword?: boolean },
  now = FIXED_NOW,
) {
  const created = await createAccount(db, now, {
    username: input.username,
    password: input.password ?? (input.role === 'manager' ? PW.manager : PW.sales),
    role: input.role,
    salespersonId: input.salespersonId ?? null,
  });
  db.update(users).set({ mustChangePassword: input.mustChangePassword ?? false }).where(eq(users.id, created.id)).run();
  return created;
}

export function seedSalesperson(db: Db, name: string, now = FIXED_NOW) {
  return createSalesperson(db, now, name);
}

export function seedCustomer(db: Db, name: string, ownerSalespersonId: number) {
  return db
    .insert(customers)
    .values({ name, nameNorm: name, ownerSalespersonId, firstReportedOn: '2026-11-20', currentStatusKey: 'new' })
    .returning()
    .get();
}
