/**
 * 审计：每个操作一条，实时写入（规则文档第 11 节）。
 * 操作人记账号编号和用户名、角色的快照；账号删掉以后记录照样在。
 */
import type { Context } from 'hono';
import type { AuditAction } from '@hc/shared';
import type { Db } from '../db/client';
import { auditEvents } from '../db/schema';
import type { AppEnv } from '../http/types';

export interface AuditActor {
  id: number | null;
  username: string | null;
  role: string | null;
}

export interface AuditInput {
  action: AuditAction;
  objectType?: string;
  objectId?: string | number;
  objectName?: string;
  detail?: unknown;
  success?: boolean;
  /** 不传时用当前登录的人；登录、登录失败这类请求还没有登录态，要自己传 */
  actor?: AuditActor | null;
  /** 不传时用当前会话 */
  sessionId?: string | null;
  /** 不传时用当前请求的；请求结束以后在后台写审计（比如清宝答完一个问题）时由调用方带进来 */
  requestId?: string | null;
  ip?: string | null;
}

export function writeAudit(db: Db, c: Context<AppEnv> | null, now: Date, input: AuditInput): void {
  const auth = c?.get('auth') ?? null;
  const actor: AuditActor | null =
    input.actor !== undefined
      ? input.actor
      : auth
        ? { id: auth.user.id, username: auth.user.username, role: auth.user.role }
        : null;
  db.insert(auditEvents)
    .values({
      at: now.toISOString(),
      userId: actor?.id ?? null,
      username: actor?.username ?? null,
      role: actor?.role ?? null,
      sessionId: input.sessionId !== undefined ? input.sessionId : (auth?.sessionId ?? null),
      action: input.action,
      objectType: input.objectType ?? null,
      objectId: input.objectId !== undefined ? String(input.objectId) : null,
      objectName: input.objectName ?? null,
      detail: input.detail === undefined ? null : JSON.stringify(input.detail),
      success: input.success ?? true,
      requestId: input.requestId !== undefined ? input.requestId : (c?.get('requestId') ?? null),
      ip: input.ip !== undefined ? input.ip : (c?.get('ip') ?? null),
    })
    .run();
}
