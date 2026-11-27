/**
 * 账号管理（规则文档 2.4）。只有主管理员能用。
 * - 主管理员建管理层、销售账号，设初始密码；对方首次登录必须改密码，被重置后也一样。
 * - 停用、改角色、改绑销售身份、重置密码之后，这个账号的所有登录立即失效。
 * - 删除先进回收站，30 天内可恢复；到期或手动彻底删除。彻底删除不删审计记录，写过的跟进只留姓名。
 * - 主管理员账号受保护：不能停用、改角色、删除，只能在服务器上用命令行重置密码。
 */
import { and, asc, count, eq, isNotNull, isNull, lt, ne } from 'drizzle-orm';
import type { AccountRole, AccountRow, CreateUserInput, UpdateUserInput } from '@hc/shared';
import { passwordSchema, usernameSchema } from '@hc/shared';
import { hashPassword } from '../auth/passwords';
import { revokeUserSessions } from '../auth/sessions';
import type { Db } from '../db/client';
import { customers, salespersons, users } from '../db/schema';
import { badRequest, conflict, forbidden, notFound } from '../http/errors';

export const TRASH_DAYS = 30;
const DAY_MS = 86_400_000;
export const PROTECTED_MESSAGE = '主管理员账号受保护，只能在服务器上用命令行重置密码';

type UserRow = typeof users.$inferSelect;

function findUser(db: Db, id: number): UserRow | undefined {
  return db.select().from(users).where(eq(users.id, id)).get();
}

/** 能被主管理员修改的账号：存在、不是主管理员 */
function editableUser(db: Db, id: number): UserRow {
  const row = findUser(db, id);
  if (!row) throw notFound('账号不存在');
  if (row.role === 'super_admin') throw forbidden(PROTECTED_MESSAGE);
  return row;
}

export function salespersonName(db: Db, id: number | null): string | null {
  if (id === null) return null;
  return db.select({ name: salespersons.name }).from(salespersons).where(eq(salespersons.id, id)).get()?.name ?? null;
}

function ensureUsernameFree(db: Db, usernameNorm: string, exceptUserId?: number, message = '这个账号名已经有人用了'): void {
  const taken = db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.usernameNorm, usernameNorm), isNull(users.deletedAt), exceptUserId ? ne(users.id, exceptUserId) : undefined))
    .get();
  if (taken) throw conflict(message, { username: message });
}

/** 销售身份能不能绑给这个账号：存在、在职、没被别的在用账号绑定 */
function ensureSalespersonBindable(db: Db, salespersonId: number, exceptUserId?: number): void {
  const sp = db.select().from(salespersons).where(eq(salespersons.id, salespersonId)).get();
  if (!sp) throw badRequest('销售身份不存在', { salespersonId: '销售身份不存在' });
  if (!sp.active) throw badRequest('这位销售已离职，不能绑定', { salespersonId: '这位销售已离职，不能绑定' });
  const bound = db
    .select({ username: users.username })
    .from(users)
    .where(and(eq(users.salespersonId, salespersonId), isNull(users.deletedAt), exceptUserId ? ne(users.id, exceptUserId) : undefined))
    .get();
  if (bound) {
    const message = `这个销售身份已经绑定了账号 ${bound.username}`;
    throw conflict(message, { salespersonId: message });
  }
}

export function customerCountOf(db: Db, salespersonId: number): number {
  return (
    db
      .select({ n: count() })
      .from(customers)
      .where(and(eq(customers.ownerSalespersonId, salespersonId), isNull(customers.deletedAt)))
      .get()?.n ?? 0
  );
}

/** 停用或删除销售账号时，名下还有客户就提醒转移（客户记在销售身份上，账号停用不影响归属） */
function customerWarning(db: Db, row: UserRow): string | undefined {
  if (row.salespersonId === null) return undefined;
  const n = customerCountOf(db, row.salespersonId);
  if (n === 0) return undefined;
  return `${salespersonName(db, row.salespersonId)} 名下还有 ${n} 个客户，记得在客户页转给别人`;
}

export function listAccounts(db: Db, now: Date, trash: boolean): AccountRow[] {
  const rows = db
    .select({ user: users, salespersonName: salespersons.name })
    .from(users)
    .leftJoin(salespersons, eq(salespersons.id, users.salespersonId))
    .where(trash ? isNotNull(users.deletedAt) : isNull(users.deletedAt))
    .orderBy(asc(users.id))
    .all();
  return rows
    .map(({ user, salespersonName: spName }) => ({
      id: user.id,
      username: user.username,
      role: user.role,
      active: user.active,
      salesperson: user.salespersonId !== null && spName !== null ? { id: user.salespersonId, name: spName } : null,
      mustChangePassword: user.mustChangePassword,
      lastLoginAt: user.lastLoginAt,
      createdAt: user.createdAt,
      deletedAt: user.deletedAt,
      protected: user.role === 'super_admin',
      daysLeft: user.deletedAt
        ? Math.max(0, TRASH_DAYS - Math.floor((now.getTime() - Date.parse(user.deletedAt)) / DAY_MS))
        : null,
    }))
    .sort((a, b) => Number(b.protected) - Number(a.protected));
}

export async function createAccount(db: Db, now: Date, input: CreateUserInput): Promise<{ id: number; username: string }> {
  const username = input.username.trim();
  const usernameNorm = username.toLowerCase();
  if (input.role === 'manager' && input.salespersonId) {
    throw badRequest('管理层账号不绑定销售身份', { salespersonId: '管理层账号不绑定销售身份' });
  }
  const salespersonId = input.role === 'sales' ? (input.salespersonId ?? null) : null;
  ensureUsernameFree(db, usernameNorm);
  if (salespersonId !== null) ensureSalespersonBindable(db, salespersonId);

  const passwordHash = await hashPassword(input.password);
  const nowIso = now.toISOString();
  return db
    .insert(users)
    .values({
      username,
      usernameNorm,
      passwordHash,
      role: input.role,
      salespersonId,
      mustChangePassword: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    })
    .returning({ id: users.id, username: users.username })
    .get();
}

export interface UpdateResult {
  username: string;
  changes: Record<string, { from: unknown; to: unknown }>;
  warning?: string;
}

export function updateAccount(db: Db, now: Date, id: number, input: UpdateUserInput): UpdateResult {
  const row = editableUser(db, id);
  if (row.deletedAt) throw badRequest('账号在回收站里，先恢复再修改');

  const role = (input.role ?? row.role) as AccountRole;
  let salespersonId = input.salespersonId !== undefined ? input.salespersonId : row.salespersonId;
  if (role === 'manager') {
    if (input.salespersonId) throw badRequest('管理层账号不绑定销售身份', { salespersonId: '管理层账号不绑定销售身份' });
    salespersonId = null;
  }
  if (role === 'sales' && !salespersonId) {
    throw badRequest('销售账号要绑定一个销售身份', { salespersonId: '销售账号要绑定一个销售身份' });
  }
  if (salespersonId !== null && salespersonId !== row.salespersonId) ensureSalespersonBindable(db, salespersonId, id);
  const active = input.active ?? row.active;

  const changes: UpdateResult['changes'] = {};
  if (role !== row.role) changes.role = { from: row.role, to: role };
  if (salespersonId !== row.salespersonId) {
    changes.salesperson = { from: salespersonName(db, row.salespersonId), to: salespersonName(db, salespersonId) };
  }
  if (active !== row.active) changes.active = { from: row.active, to: active };
  if (Object.keys(changes).length === 0) return { username: row.username, changes };

  db.transaction(() => {
    db.update(users).set({ role, salespersonId, active, updatedAt: now.toISOString() }).where(eq(users.id, id)).run();
    revokeUserSessions(db, id, now);
  });
  const warning = row.active && !active ? customerWarning(db, row) : undefined;
  return warning ? { username: row.username, changes, warning } : { username: row.username, changes };
}

export async function resetAccountPassword(db: Db, now: Date, id: number, password: string): Promise<{ username: string }> {
  const row = editableUser(db, id);
  if (row.deletedAt) throw badRequest('账号在回收站里，先恢复再重置密码');
  const passwordHash = await hashPassword(password);
  db.transaction(() => {
    db.update(users)
      .set({ passwordHash, mustChangePassword: true, updatedAt: now.toISOString() })
      .where(eq(users.id, id))
      .run();
    revokeUserSessions(db, id, now);
  });
  return { username: row.username };
}

export function deleteAccount(db: Db, now: Date, id: number): { username: string; warning?: string } {
  const row = editableUser(db, id);
  if (row.deletedAt) throw badRequest('账号已经在回收站里了');
  db.transaction(() => {
    db.update(users).set({ deletedAt: now.toISOString(), updatedAt: now.toISOString() }).where(eq(users.id, id)).run();
    revokeUserSessions(db, id, now);
  });
  const warning = customerWarning(db, row);
  return warning ? { username: row.username, warning } : { username: row.username };
}

export function restoreAccount(db: Db, now: Date, id: number): { username: string } {
  const row = findUser(db, id);
  if (!row?.deletedAt) throw notFound('回收站里没有这个账号');
  ensureUsernameFree(db, row.usernameNorm, id, `账号名 ${row.username} 已经被别的账号占用，不能恢复`);
  if (row.salespersonId !== null) {
    const bound = db
      .select({ username: users.username })
      .from(users)
      .where(and(eq(users.salespersonId, row.salespersonId), isNull(users.deletedAt), ne(users.id, id)))
      .get();
    if (bound) throw conflict(`这个销售身份已经绑定了账号 ${bound.username}，不能恢复`);
  }
  db.update(users).set({ deletedAt: null, updatedAt: now.toISOString() }).where(eq(users.id, id)).run();
  return { username: row.username };
}

export function purgeAccount(db: Db, id: number): { username: string } {
  const row = findUser(db, id);
  if (!row) throw notFound('账号不存在');
  if (!row.deletedAt) throw badRequest('只能彻底删除回收站里的账号');
  // 会话随账号删除；跟进、报备里的作者编号置空（姓名快照保留）；审计记录不动
  db.delete(users).where(eq(users.id, id)).run();
  return { username: row.username };
}

/** 回收站里超过 30 天的账号自动彻底删除，返回被删的账号名 */
export function purgeExpiredAccounts(db: Db, now: Date): string[] {
  const cutoff = new Date(now.getTime() - TRASH_DAYS * DAY_MS).toISOString();
  const expired = db
    .select({ id: users.id, username: users.username })
    .from(users)
    .where(and(isNotNull(users.deletedAt), lt(users.deletedAt, cutoff)))
    .all();
  for (const row of expired) db.delete(users).where(eq(users.id, row.id)).run();
  return expired.map((r) => r.username);
}

function validateOrThrow<T>(result: { success: true; data: T } | { success: false; error: { issues: Array<{ message: string }> } }): T {
  if (!result.success) throw new Error(result.error.issues[0]?.message ?? '格式不对');
  return result.data;
}

/** 命令行：创建主管理员（全库只能有一个） */
export async function createSuperAdmin(db: Db, now: Date, usernameInput: string, password: string): Promise<{ id: number; username: string }> {
  const username = validateOrThrow(usernameSchema.safeParse(usernameInput));
  validateOrThrow(passwordSchema.safeParse(password));
  const existing = db
    .select({ username: users.username })
    .from(users)
    .where(and(eq(users.role, 'super_admin'), isNull(users.deletedAt)))
    .get();
  if (existing) throw new Error(`已经有主管理员了：${existing.username}。要改密码请用 reset-super-admin-password`);
  const usernameNorm = username.toLowerCase();
  const taken = db.select({ id: users.id }).from(users).where(and(eq(users.usernameNorm, usernameNorm), isNull(users.deletedAt))).get();
  if (taken) throw new Error('这个账号名已经有人用了');
  const nowIso = now.toISOString();
  return db
    .insert(users)
    .values({
      username,
      usernameNorm,
      passwordHash: await hashPassword(password),
      role: 'super_admin',
      mustChangePassword: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    })
    .returning({ id: users.id, username: users.username })
    .get();
}

/** 命令行：重置主管理员密码，原有登录全部失效 */
export async function resetSuperAdminPassword(db: Db, now: Date, password: string): Promise<{ username: string }> {
  validateOrThrow(passwordSchema.safeParse(password));
  const admin = db
    .select({ id: users.id, username: users.username })
    .from(users)
    .where(and(eq(users.role, 'super_admin'), isNull(users.deletedAt)))
    .get();
  if (!admin) throw new Error('还没有主管理员，请先用 create-super-admin 创建');
  const passwordHash = await hashPassword(password);
  db.transaction(() => {
    db.update(users)
      .set({ passwordHash, mustChangePassword: false, updatedAt: now.toISOString() })
      .where(eq(users.id, admin.id))
      .run();
    revokeUserSessions(db, admin.id, now);
  });
  return { username: admin.username };
}
