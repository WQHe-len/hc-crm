/**
 * 登录、退出、当前账号、改密码。
 * 登录接口不需要登录态，要在 requireAuth 之前注册；其余接口注册在它之后。
 */
import type { Hono } from 'hono';
import { deleteCookie, setCookie } from 'hono/cookie';
import { eq } from 'drizzle-orm';
import { changePasswordSchema, loginSchema } from '@hc/shared';
import { writeAudit } from '../audit/audit';
import { users } from '../db/schema';
import { badRequest, HttpError, tooManyRequests } from '../http/errors';
import { currentAuth } from '../http/middleware';
import type { AppDeps, AppEnv } from '../http/types';
import { readJson } from '../http/validate';
import { hashPassword, verifyPassword } from './passwords';
import { LIMITS } from './rate-limit';
import { createSession, revokeSession, revokeUserSessions, SESSION_COOKIE, SESSION_TTL_MS } from './sessions';
import { authenticate, loadAuthUser, toMe } from './users';

export function registerLoginRoute(app: Hono<AppEnv>, deps: AppDeps): void {
  app.post('/api/auth/login', async (c) => {
    const input = await readJson(c, loginSchema);
    const now = deps.now();
    const ip = c.get('ip');
    const username = input.username.trim();

    const userKey = `login:user:${ip}:${username.toLowerCase()}`;
    const byUser = deps.limiter.hit(userKey, LIMITS.loginPerUser.windowSeconds, LIMITS.loginPerUser.limit);
    const byIp = deps.limiter.hit(`login:ip:${ip}`, LIMITS.loginPerIp.windowSeconds, LIMITS.loginPerIp.limit);
    if (byUser.blocked || byIp.blocked) throw tooManyRequests(Math.max(byUser.retryAfter, byIp.retryAfter));

    const user = await authenticate(deps.db, username, input.password, now);
    if (!user) {
      writeAudit(deps.db, c, now, {
        action: 'auth.login_failed',
        success: false,
        actor: { id: null, username: username.slice(0, 50), role: null },
        sessionId: null,
      });
      throw new HttpError(401, '账号或密码错误');
    }

    deps.limiter.reset(userKey);
    const session = createSession(deps.db, user.id, now, { ip, userAgent: c.req.header('user-agent') ?? '' });
    deps.db.update(users).set({ lastLoginAt: now.toISOString() }).where(eq(users.id, user.id)).run();
    setCookie(c, SESSION_COOKIE, session.token, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: deps.config.cookieSecure,
      path: '/',
      maxAge: SESSION_TTL_MS / 1000,
    });
    writeAudit(deps.db, c, now, {
      action: 'auth.login',
      actor: { id: user.id, username: user.username, role: user.role },
      sessionId: session.id,
      objectType: 'user',
      objectId: user.id,
      objectName: user.username,
    });
    const me = loadAuthUser(deps.db, user.id);
    if (!me) throw new HttpError(500, '账号读取失败');
    return c.json(toMe(me));
  });
}

export function registerSessionRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  app.post('/api/auth/logout', (c) => {
    const auth = currentAuth(c);
    const now = deps.now();
    revokeSession(deps.db, auth.sessionId, now);
    deleteCookie(c, SESSION_COOKIE, { path: '/', secure: deps.config.cookieSecure });
    writeAudit(deps.db, c, now, { action: 'auth.logout', objectType: 'user', objectId: auth.user.id, objectName: auth.user.username });
    return c.json({ ok: true });
  });

  app.get('/api/me', (c) => c.json(toMe(currentAuth(c).user)));

  app.post('/api/me/password', async (c) => {
    const auth = currentAuth(c);
    const now = deps.now();
    const limited = deps.limiter.hit(`self_pwd:${auth.user.id}`, LIMITS.selfPassword.windowSeconds, LIMITS.selfPassword.limit);
    if (limited.blocked) throw tooManyRequests(limited.retryAfter, '操作过于频繁，请稍后再试');

    const input = await readJson(c, changePasswordSchema);
    const row = deps.db.select({ passwordHash: users.passwordHash }).from(users).where(eq(users.id, auth.user.id)).get();
    if (!row || !(await verifyPassword(input.currentPassword, row.passwordHash))) {
      throw badRequest('当前密码不对', { currentPassword: '当前密码不对' });
    }
    const passwordHash = await hashPassword(input.newPassword);
    deps.db.transaction(() => {
      deps.db
        .update(users)
        .set({ passwordHash, mustChangePassword: false, updatedAt: now.toISOString() })
        .where(eq(users.id, auth.user.id))
        .run();
      // 改密码后，其他设备上的登录全部失效，当前这个保留
      revokeUserSessions(deps.db, auth.user.id, now, auth.sessionId);
    });
    writeAudit(deps.db, c, now, {
      action: 'auth.password_change',
      objectType: 'user',
      objectId: auth.user.id,
      objectName: auth.user.username,
    });
    return c.json({ ok: true });
  });
}
