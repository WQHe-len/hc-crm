/**
 * 跟进与提醒的接口：看板、按销售、新增和修改跟进、改状态、提醒、消息。
 * 看板和按销售的网址在 /api/customers/ 下面，要在客户接口（/api/customers/:id）之前注册。
 */
import type { Context, Hono } from 'hono';
import {
  changeStatusSchema,
  createFollowupSchema,
  customerListQuerySchema,
  markNotificationsReadSchema,
  updateFollowupSchema,
  type CreatedResult,
  type CustomerListQuery,
  type MutationResult,
} from '@hc/shared';
import { writeAudit } from '../audit/audit';
import { fromZodError } from '../http/errors';
import { currentAuth, requireRole } from '../http/middleware';
import type { AppDeps, AppEnv } from '../http/types';
import { idParam, readJson } from '../http/validate';
import { listNotifications, markNotificationsRead, reminders, snoozeToday } from './alerts';
import { changeStatus, createFollowup, updateFollowup } from './followups';
import { boardView, bySalesView } from './views';

const ok = (): MutationResult => ({ ok: true });

function filterQuery(c: Context<AppEnv>): CustomerListQuery {
  const parsed = customerListQuerySchema.safeParse(c.req.query());
  if (!parsed.success) throw fromZodError(parsed.error);
  return parsed.data;
}

export function registerFollowupRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const { db } = deps;
  const managers = requireRole('super_admin', 'manager');

  // ---------- 看板、按销售 ----------
  app.get('/api/customers/board', (c) => c.json(boardView(db, deps.now(), currentAuth(c).user, filterQuery(c))));
  app.get('/api/customers/by-sales', managers, (c) => c.json(bySalesView(db, deps.now(), currentAuth(c).user, filterQuery(c))));

  // ---------- 跟进 ----------
  app.post('/api/customers/:id/followups', async (c) => {
    const id = idParam(c);
    const input = await readJson(c, createFollowupSchema);
    const now = deps.now();
    const res = createFollowup(db, now, currentAuth(c).user, id, input);
    writeAudit(db, c, now, {
      action: 'followup.create',
      objectType: 'customer',
      objectId: id,
      objectName: res.customerName,
      detail: { followupId: res.id, statusKey: res.statusKey },
    });
    return c.json({ ok: true, id: res.id } satisfies CreatedResult, 201);
  });

  app.post('/api/customers/:id/status', async (c) => {
    const id = idParam(c);
    const input = await readJson(c, changeStatusSchema);
    const now = deps.now();
    const res = changeStatus(db, now, currentAuth(c).user, id, input);
    writeAudit(db, c, now, {
      action: 'customer.status',
      objectType: 'customer',
      objectId: id,
      objectName: res.customerName,
      detail: { from: res.from, to: res.to, withNote: res.withNote, followupId: res.followupId },
    });
    return c.json(ok());
  });

  app.patch('/api/followups/:id', async (c) => {
    const id = idParam(c);
    const input = await readJson(c, updateFollowupSchema);
    const now = deps.now();
    const res = updateFollowup(db, now, currentAuth(c).user, id, input);
    if (res.changes.length > 0) {
      writeAudit(db, c, now, {
        action: 'followup.update',
        objectType: 'customer',
        objectId: res.customerId,
        objectName: res.customerName,
        detail: { followupId: id, changes: res.changes },
      });
    }
    return c.json(ok());
  });

  // ---------- 铃铛：提醒和消息 ----------
  app.get('/api/reminders', (c) => c.json(reminders(db, deps.now(), currentAuth(c).user)));

  app.post('/api/reminders/snooze', (c) => {
    snoozeToday(db, deps.now(), currentAuth(c).user);
    return c.json(ok());
  });

  app.get('/api/notifications', (c) => c.json(listNotifications(db, deps.now(), currentAuth(c).user)));

  app.post('/api/notifications/read', async (c) => {
    const input = await readJson(c, markNotificationsReadSchema);
    markNotificationsRead(db, deps.now(), currentAuth(c).user, input.ids);
    return c.json(ok());
  });
}
