/**
 * 审计日志（规则文档第 11 节，只有主管理员能看）：
 * - 按人、操作类型、对象、时间筛选；也可以切换成“按使用段”分组，一次登录一组。
 * - 导出 CSV 不限条数。
 * - 查看和搜索记录保留 180 天，其余长期保留。系统不提供任何修改或删除日志的入口，删账号也不删日志。
 */
import { and, asc, count, desc, eq, gte, inArray, isNotNull, lt, max, min, or, sql, type SQL } from 'drizzle-orm';
import {
  AUDIT_ACTION_LABEL,
  ROLE_LABEL,
  addDays,
  describeAuditDetail,
  type AuditEventView,
  type AuditListResponse,
  type AuditQuery,
  type AuditSessionsResponse,
  type AuditUserOption,
} from '@hc/shared';
import { listStatuses } from '../customers/customers';
import type { Db } from '../db/client';
import { auditEvents } from '../db/schema';

export const VIEW_EVENT_KEEP_DAYS = 180;
const VIEW_ACTIONS = ['customer.view', 'customer.search', 'assistant.ask'];
const DAY_MS = 86_400_000;

/** 北京时间的日期 → 那一天开始的 UTC 时间 */
function beijingStart(date: string): string {
  return new Date(`${date}T00:00:00+08:00`).toISOString();
}

function whereOf(query: AuditQuery): SQL | undefined {
  const conditions: Array<SQL | undefined> = [
    query.userId ? eq(auditEvents.userId, query.userId) : undefined,
    query.action ? eq(auditEvents.action, query.action) : undefined,
    query.objectType ? eq(auditEvents.objectType, query.objectType) : undefined,
    query.success ? eq(auditEvents.success, query.success === '1') : undefined,
    query.sessionId ? eq(auditEvents.sessionId, query.sessionId) : undefined,
    query.from ? gte(auditEvents.at, beijingStart(query.from)) : undefined,
    query.to ? lt(auditEvents.at, beijingStart(addDays(query.to, 1))) : undefined,
    query.q
      ? or(
          sql`instr(coalesce(${auditEvents.objectName}, ''), ${query.q}) > 0`,
          sql`instr(coalesce(${auditEvents.username}, ''), ${query.q}) > 0`,
          sql`instr(coalesce(${auditEvents.detail}, ''), ${query.q}) > 0`,
        )
      : undefined,
  ];
  return and(...conditions);
}

function toView(e: typeof auditEvents.$inferSelect): AuditEventView {
  let detail: unknown = null;
  if (e.detail) {
    try {
      detail = JSON.parse(e.detail);
    } catch {
      detail = e.detail;
    }
  }
  return {
    id: e.id,
    at: e.at,
    userId: e.userId,
    username: e.username,
    role: e.role,
    sessionId: e.sessionId,
    action: e.action,
    objectType: e.objectType,
    objectId: e.objectId,
    objectName: e.objectName,
    detail,
    success: e.success,
    ip: e.ip,
  };
}

export function listAuditEvents(db: Db, query: AuditQuery): AuditListResponse {
  const where = whereOf(query);
  const pageSize = query.pageSize ?? 50;
  const total = db.select({ n: count() }).from(auditEvents).where(where).get()?.n ?? 0;
  const page = Math.min(query.page ?? 1, Math.max(1, Math.ceil(total / pageSize)));
  const items = db
    .select()
    .from(auditEvents)
    .where(where)
    .orderBy(desc(auditEvents.at), desc(auditEvents.id))
    .limit(pageSize)
    .offset((page - 1) * pageSize)
    .all()
    .map(toView);
  return { items, total, page, pageSize };
}

/** 筛选“操作人”用：日志里出现过的账号（包括已经删掉的账号） */
export function auditUsers(db: Db): AuditUserOption[] {
  return db
    .select({ userId: auditEvents.userId, username: max(auditEvents.username) })
    .from(auditEvents)
    .where(isNotNull(auditEvents.userId))
    .groupBy(auditEvents.userId)
    .all()
    .filter((r): r is { userId: number; username: string } => r.userId !== null && !!r.username)
    .sort((a, b) => a.username.localeCompare(b.username, 'zh-CN'));
}

/** 按使用段分组：同一次登录（同一个会话）的操作算一组，最近的在前 */
export function listAuditSessions(db: Db, query: AuditQuery): AuditSessionsResponse {
  const where = and(whereOf({ ...query, sessionId: undefined }), isNotNull(auditEvents.sessionId));
  const pageSize = query.pageSize ?? 20;
  const total = db.select({ n: sql<number>`count(distinct ${auditEvents.sessionId})` }).from(auditEvents).where(where).get()?.n ?? 0;
  const page = Math.min(query.page ?? 1, Math.max(1, Math.ceil(total / pageSize)));
  const groups = db
    .select({
      sessionId: auditEvents.sessionId,
      userId: max(auditEvents.userId),
      username: max(auditEvents.username),
      role: max(auditEvents.role),
      ip: max(auditEvents.ip),
      startedAt: min(auditEvents.at),
      endedAt: max(auditEvents.at),
      count: count(),
    })
    .from(auditEvents)
    .where(where)
    .groupBy(auditEvents.sessionId)
    .orderBy(desc(min(auditEvents.at)))
    .limit(pageSize)
    .offset((page - 1) * pageSize)
    .all();
  const ids = groups.map((g) => g.sessionId).filter((id): id is string => id !== null);
  const top = new Map<string, Array<{ action: string; count: number }>>();
  if (ids.length > 0) {
    for (const r of db
      .select({ sessionId: auditEvents.sessionId, action: auditEvents.action, n: count() })
      .from(auditEvents)
      .where(and(where, inArray(auditEvents.sessionId, ids)))
      .groupBy(auditEvents.sessionId, auditEvents.action)
      .orderBy(asc(auditEvents.sessionId), desc(count()))
      .all()) {
      if (!r.sessionId) continue;
      const list = top.get(r.sessionId) ?? [];
      if (list.length < 4) list.push({ action: r.action, count: r.n });
      top.set(r.sessionId, list);
    }
  }
  return {
    items: groups.map((g) => ({
      sessionId: g.sessionId as string,
      userId: g.userId,
      username: g.username,
      role: g.role,
      ip: g.ip,
      startedAt: g.startedAt ?? '',
      endedAt: g.endedAt ?? '',
      count: g.count,
      topActions: top.get(g.sessionId as string) ?? [],
    })),
    total,
    page,
    pageSize,
  };
}

/** 导出 CSV：当前筛选的全部记录，不限条数；时间写北京时间 */
export function auditCsv(db: Db, query: AuditQuery): { bytes: Uint8Array; rows: number } {
  const rows = db.select().from(auditEvents).where(whereOf(query)).orderBy(desc(auditEvents.at), desc(auditEvents.id)).all();
  const esc = (v: unknown) => {
    if (v === null || v === undefined) return '';
    const s = String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const beijing = (iso: string) => new Date(new Date(iso).getTime() + 8 * 3_600_000).toISOString().slice(0, 19).replace('T', ' ');
  const statusLabel = new Map(listStatuses(db).map((s) => [s.key, s.label]));
  const readable = (action: string, raw: string | null) => {
    if (!raw) return '';
    try {
      return describeAuditDetail(action, JSON.parse(raw) as unknown, { statusLabel: (k) => statusLabel.get(k) ?? k });
    } catch {
      return raw;
    }
  };
  // “详情”是写成中文的一句话；“原始数据”留着原样，方便技术人员核对
  const header = ['时间（北京）', '用户名', '角色', '操作', '对象名称', '详情', '结果', 'IP', '会话', '操作代码', '对象类型', '对象编号', '原始数据'];
  const lines = [header.join(',')];
  for (const e of rows) {
    lines.push(
      [
        beijing(e.at),
        e.username,
        e.role ? (ROLE_LABEL[e.role as keyof typeof ROLE_LABEL] ?? e.role) : '',
        AUDIT_ACTION_LABEL[e.action as keyof typeof AUDIT_ACTION_LABEL] ?? e.action,
        e.objectName,
        readable(e.action, e.detail),
        e.success ? '成功' : '失败',
        e.ip,
        e.sessionId ? e.sessionId.slice(0, 8) : '',
        e.action,
        e.objectType,
        e.objectId,
        e.detail,
      ]
        .map(esc)
        .join(','),
    );
  }
  return { bytes: new TextEncoder().encode(`﻿${lines.join('\r\n')}\r\n`), rows: rows.length };
}

/** 查看和搜索记录保留 180 天（其余操作长期保留） */
export function purgeOldViewEvents(db: Db, now: Date): number {
  const cutoff = new Date(now.getTime() - VIEW_EVENT_KEEP_DAYS * DAY_MS).toISOString();
  return db.delete(auditEvents).where(and(inArray(auditEvents.action, VIEW_ACTIONS), lt(auditEvents.at, cutoff))).run().changes;
}
