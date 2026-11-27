/**
 * 系统管理剩下的三页（规则文档 6.6，只有主管理员）：跟进状态与提醒、审计日志、数据备份。
 * 状态配置的改动、导出审计日志、下载备份都写审计。
 */
import { Hono, type Context } from 'hono';
import {
  auditQuerySchema,
  beijingDate,
  createStatusSchema,
  reorderStatusesSchema,
  updateStatusSchema,
  type AuditQuery,
  type MutationResult,
} from '@hc/shared';
import { writeAudit } from '../audit/audit';
import { fromZodError } from '../http/errors';
import { requireRole } from '../http/middleware';
import type { AppDeps, AppEnv } from '../http/types';
import { readJson } from '../http/validate';
import { auditCsv, auditUsers, listAuditEvents, listAuditSessions } from './audit-log';
import { backupDatabase, backupInfo } from './backup';
import { createStatus, deleteStatus, listAdminStatuses, reorderStatuses, updateStatus } from './statuses';

const ok = (): MutationResult => ({ ok: true });

function auditQuery(c: Context<AppEnv>): AuditQuery {
  const parsed = auditQuerySchema.safeParse(c.req.query());
  if (!parsed.success) throw fromZodError(parsed.error);
  return parsed.data;
}

function download(c: Context<AppEnv>, bytes: Uint8Array, fileName: string, type: string) {
  return c.body(bytes as unknown as ArrayBuffer, 200, {
    'Content-Type': type,
    'Content-Disposition': `attachment; filename="download"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    'Cache-Control': 'no-store',
  });
}

export function registerSystemRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const sys = new Hono<AppEnv>();
  sys.use('*', requireRole('super_admin'));
  const { db } = deps;

  // ---------- 跟进状态与提醒 ----------
  sys.get('/statuses', (c) => c.json(listAdminStatuses(db)));

  sys.post('/statuses', async (c) => {
    const input = await readJson(c, createStatusSchema);
    const now = deps.now();
    const res = createStatus(db, now, input);
    writeAudit(db, c, now, {
      action: 'status.create',
      objectType: 'status',
      objectId: res.key,
      objectName: res.label,
      detail: { terminal: input.terminal, defaultThresholdWeeks: input.terminal ? null : (input.defaultThresholdWeeks ?? 2) },
    });
    return c.json(ok(), 201);
  });

  sys.put('/statuses/order', async (c) => {
    const input = await readJson(c, reorderStatusesSchema);
    const now = deps.now();
    const res = reorderStatuses(db, now, input.keys);
    writeAudit(db, c, now, { action: 'status.reorder', objectType: 'status', detail: res });
    return c.json(ok());
  });

  sys.patch('/statuses/:key', async (c) => {
    const key = c.req.param('key');
    const input = await readJson(c, updateStatusSchema);
    const now = deps.now();
    const res = updateStatus(db, now, key, input);
    if (Object.keys(res.changes).length > 0) {
      writeAudit(db, c, now, { action: 'status.update', objectType: 'status', objectId: key, objectName: res.label, detail: res.changes });
    }
    return c.json(ok());
  });

  sys.delete('/statuses/:key', (c) => {
    const key = c.req.param('key');
    const now = deps.now();
    const res = deleteStatus(db, key);
    writeAudit(db, c, now, { action: 'status.delete', objectType: 'status', objectId: key, objectName: res.label });
    return c.json(ok());
  });

  // ---------- 审计日志 ----------
  sys.get('/audit', (c) => c.json(listAuditEvents(db, auditQuery(c))));
  sys.get('/audit/users', (c) => c.json(auditUsers(db)));
  sys.get('/audit/sessions', (c) => c.json(listAuditSessions(db, auditQuery(c))));

  sys.get('/audit/export', (c) => {
    const query = auditQuery(c);
    const now = deps.now();
    const res = auditCsv(db, query);
    const { page: _p, pageSize: _ps, ...filters } = query;
    writeAudit(db, c, now, { action: 'audit.export', objectType: 'export', objectName: '审计日志', detail: { rows: res.rows, filters } });
    return download(c, res.bytes, `审计日志-${beijingDate(now)}.csv`, 'text/csv; charset=utf-8');
  });

  // ---------- 数据备份 ----------
  sys.get('/backup/info', (c) =>
    c.json(
      backupInfo(db, { enabled: deps.config.autoBackup ?? false, dir: deps.config.backupDir ?? null, keepDays: deps.config.backupKeepDays ?? 30 }, deps.now()),
    ),
  );

  sys.get('/backup', (c) => {
    const now = deps.now();
    const bytes = backupDatabase(db);
    writeAudit(db, c, now, { action: 'system.backup', objectType: 'system', objectName: '数据库备份', detail: { bytes: bytes.byteLength } });
    const stamp = new Date(now.getTime() + 8 * 3_600_000).toISOString().slice(0, 16).replace(/[-:T]/g, '');
    return download(c, bytes, `桦澄CRM备份-${stamp}.db`, 'application/octet-stream');
  });

  app.route('/api/admin', sys);
}
