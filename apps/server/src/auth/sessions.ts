/**
 * 登录会话：保存在服务端，可以随时吊销，7 天过期（沿用旧系统）。
 * 浏览器里只放一个随机令牌（HttpOnly Cookie），库里存的是令牌的 SHA-256。
 */
import { createHash, randomBytes } from 'node:crypto';
import { and, eq, isNull, lt, ne, or } from 'drizzle-orm';
import type { Db } from '../db/client';
import { salespersons, sessions, users } from '../db/schema';
import type { AuthState } from '../http/types';

export const SESSION_COOKIE = 'hc_session';
export const SESSION_TTL_MS = 7 * 24 * 3600 * 1000;
const TOUCH_INTERVAL_MS = 5 * 60 * 1000;

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function createSession(
  db: Db,
  userId: number,
  now: Date,
  meta: { ip: string; userAgent: string },
): { token: string; id: string } {
  const token = randomBytes(32).toString('base64url');
  const id = hashToken(token);
  db.insert(sessions)
    .values({
      id,
      userId,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + SESSION_TTL_MS).toISOString(),
      lastSeenAt: now.toISOString(),
      ip: meta.ip,
      userAgent: meta.userAgent.slice(0, 300),
    })
    .run();
  return { token, id };
}

/** 按令牌找到有效会话：没吊销、没过期、账号在用 */
export function loadSession(db: Db, token: string, now: Date): AuthState | null {
  const id = hashToken(token);
  const row = db
    .select({
      sessionId: sessions.id,
      expiresAt: sessions.expiresAt,
      revokedAt: sessions.revokedAt,
      lastSeenAt: sessions.lastSeenAt,
      userId: users.id,
      username: users.username,
      role: users.role,
      active: users.active,
      deletedAt: users.deletedAt,
      salespersonId: users.salespersonId,
      salespersonName: salespersons.name,
      mustChangePassword: users.mustChangePassword,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .leftJoin(salespersons, eq(salespersons.id, users.salespersonId))
    .where(eq(sessions.id, id))
    .get();
  const nowIso = now.toISOString();
  if (!row || row.revokedAt || row.expiresAt <= nowIso || row.deletedAt || !row.active) return null;

  if (now.getTime() - new Date(row.lastSeenAt).getTime() > TOUCH_INTERVAL_MS) {
    db.update(sessions).set({ lastSeenAt: nowIso }).where(eq(sessions.id, id)).run();
  }
  return {
    sessionId: row.sessionId,
    user: {
      id: row.userId,
      username: row.username,
      role: row.role,
      salespersonId: row.salespersonId,
      salespersonName: row.salespersonName,
      mustChangePassword: row.mustChangePassword,
    },
  };
}

export function revokeSession(db: Db, sessionId: string, now: Date): void {
  db.update(sessions)
    .set({ revokedAt: now.toISOString() })
    .where(and(eq(sessions.id, sessionId), isNull(sessions.revokedAt)))
    .run();
}

/** 吊销某个账号的全部会话（可以留下当前这个） */
export function revokeUserSessions(db: Db, userId: number, now: Date, exceptSessionId?: string): void {
  const conditions = [eq(sessions.userId, userId), isNull(sessions.revokedAt)];
  if (exceptSessionId) conditions.push(ne(sessions.id, exceptSessionId));
  db.update(sessions).set({ revokedAt: now.toISOString() }).where(and(...conditions)).run();
}

/** 清掉已经过期或吊销超过一天的会话（审计里只记会话编号，不受影响） */
export function purgeStaleSessions(db: Db, now: Date): number {
  const cutoff = new Date(now.getTime() - 24 * 3600 * 1000).toISOString();
  return db
    .delete(sessions)
    .where(or(lt(sessions.expiresAt, now.toISOString()), lt(sessions.revokedAt, cutoff)))
    .run().changes;
}
