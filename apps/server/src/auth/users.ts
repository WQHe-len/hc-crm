import { and, eq, isNull } from 'drizzle-orm';
import type { MeResponse } from '@hc/shared';
import type { Db } from '../db/client';
import { salespersons, users } from '../db/schema';
import type { AuthUser } from '../http/types';
import { burnVerifyTime, hashPassword, needsRehash, verifyPassword } from './passwords';

/** 校验账号和密码；失败一律返回 null，由调用方给出统一提示，不暴露账号是否存在、是否停用 */
export async function authenticate(db: Db, username: string, password: string, now: Date) {
  const row = db
    .select()
    .from(users)
    .where(and(eq(users.usernameNorm, username.trim().toLowerCase()), isNull(users.deletedAt)))
    .get();
  if (!row) {
    await burnVerifyTime(password);
    return null;
  }
  const ok = await verifyPassword(password, row.passwordHash);
  if (!ok || !row.active) return null;
  if (needsRehash(row.passwordHash)) {
    const passwordHash = await hashPassword(password);
    db.update(users).set({ passwordHash, updatedAt: now.toISOString() }).where(eq(users.id, row.id)).run();
  }
  return row;
}

export function loadAuthUser(db: Db, userId: number): AuthUser | null {
  const row = db
    .select({
      id: users.id,
      username: users.username,
      role: users.role,
      salespersonId: users.salespersonId,
      salespersonName: salespersons.name,
      mustChangePassword: users.mustChangePassword,
    })
    .from(users)
    .leftJoin(salespersons, eq(salespersons.id, users.salespersonId))
    .where(eq(users.id, userId))
    .get();
  return row ?? null;
}

export function toMe(user: AuthUser): MeResponse {
  return {
    id: user.id,
    username: user.username,
    role: user.role,
    salesperson:
      user.salespersonId !== null && user.salespersonName !== null
        ? { id: user.salespersonId, name: user.salespersonName }
        : null,
    mustChangePassword: user.mustChangePassword,
  };
}
