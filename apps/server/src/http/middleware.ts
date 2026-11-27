import type { Context, MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import { getConnInfo } from '@hono/node-server/conninfo';
import { ERROR_CODES, type Role } from '@hc/shared';
import { loadSession, SESSION_COOKIE } from '../auth/sessions';
import { forbidden, HttpError, unauthorized } from './errors';
import type { AppDeps, AppEnv, AuthState } from './types';

/**
 * 访问者 IP。在 Nginx 后面时取 X-Forwarded-For 的最后一个地址：那是 Nginx 自己补上的真实来源；
 * 前面的地址访问者可以随便填，信了就能伪造 IP、绕过登录限速。
 */
export function clientIp(c: Context<AppEnv>, trustProxy: boolean): string {
  if (trustProxy) {
    const forwarded = c.req.header('x-forwarded-for');
    const last = forwarded?.split(',').at(-1)?.trim();
    if (last) return last;
  }
  try {
    return getConnInfo(c).remote.address ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

/** 每个请求：生成请求编号、取访问者 IP、按 Cookie 找登录会话 */
export function requestContext(deps: AppDeps): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const requestId = crypto.randomUUID();
    c.set('requestId', requestId);
    c.set('ip', clientIp(c, deps.config.trustProxy));
    const token = getCookie(c, SESSION_COOKIE);
    c.set('auth', token ? loadSession(deps.db, token, deps.now()) : null);
    c.header('X-Request-Id', requestId);
    await next();
  };
}

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * 防跨站请求伪造（沿用旧系统）：修改类请求带了 Origin 或 Referer，就必须是本站。
 * 都不带的请求（命令行、测试）放行，它们本来也不会带浏览器的 Cookie。
 */
export function originGuard(deps: AppDeps): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (UNSAFE_METHODS.has(c.req.method)) {
      const host = c.req.header('host') ?? new URL(c.req.url).host;
      const allowed = new Set([`http://${host}`, `https://${host}`, ...deps.config.allowedOrigins]);
      const origin = c.req.header('origin')?.replace(/\/$/, '');
      const referer = c.req.header('referer');
      if (origin) {
        if (!allowed.has(origin)) throw forbidden('跨站请求被拒绝');
      } else if (referer && ![...allowed].some((o) => referer === o || referer.startsWith(`${o}/`))) {
        throw forbidden('跨站请求被拒绝');
      }
    }
    await next();
  };
}

/** 必须改初始密码时，只放行这几个接口 */
const PASSWORD_GATE_ALLOW = new Set(['GET /api/me', 'POST /api/me/password', 'POST /api/auth/logout']);

/** 要求已登录；账号还没改初始密码时，除了改密码和退出，其他接口都挡住 */
export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const auth = c.get('auth');
  if (!auth) throw unauthorized();
  if (auth.user.mustChangePassword && !PASSWORD_GATE_ALLOW.has(`${c.req.method} ${c.req.path}`)) {
    throw new HttpError(403, '请先修改初始密码', ERROR_CODES.MUST_CHANGE_PASSWORD);
  }
  await next();
};

export function requireRole(...roles: Role[]): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const auth = c.get('auth');
    if (!auth) throw unauthorized();
    if (!roles.includes(auth.user.role)) throw forbidden();
    await next();
  };
}

export function currentAuth(c: Context<AppEnv>): AuthState {
  const auth = c.get('auth');
  if (!auth) throw unauthorized();
  return auth;
}
