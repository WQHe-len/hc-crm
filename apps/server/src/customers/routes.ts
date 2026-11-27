/** 客户与报备的接口。可见范围和权限：规则文档 2.2、2.3 */
import type { Hono } from 'hono';
import { asc } from 'drizzle-orm';
import {
  createClaimSchema,
  customerListQuerySchema,
  searchLogSchema,
  thresholdSchema,
  transferSchema,
  updateCustomerSchema,
  type MutationResult,
  type SalespersonOption,
  type TransferResult,
} from '@hc/shared';
import { salespersonName } from '../accounts/accounts';
import { writeAudit } from '../audit/audit';
import { salespersons } from '../db/schema';
import { fromZodError } from '../http/errors';
import { currentAuth, requireRole } from '../http/middleware';
import type { AppDeps, AppEnv } from '../http/types';
import { idParam, readJson } from '../http/validate';
import { checkName, myClaims, submitClaim, withdrawClaim } from './claims';
import {
  deleteCustomer,
  getCustomerDetail,
  listCustomers,
  listStatuses,
  purgeCustomer,
  purgeExpiredCustomers,
  restoreCustomer,
  setThreshold,
  transferCustomers,
  updateCustomer,
} from './customers';

const ok = (warning?: string): MutationResult => (warning ? { ok: true, warning } : { ok: true });

export function registerCustomerRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const { db } = deps;
  const managers = requireRole('super_admin', 'manager');

  app.get('/api/statuses', (c) => c.json(listStatuses(db)));

  /** 管理层、主管理员代报和筛选时用的销售名单 */
  app.get('/api/salespersons', managers, (c) =>
    c.json(
      db
        .select({ id: salespersons.id, name: salespersons.name, active: salespersons.active })
        .from(salespersons)
        .orderBy(asc(salespersons.id))
        .all() satisfies SalespersonOption[],
    ),
  );

  // ---------- 报备 ----------
  app.get('/api/customers/check', (c) => {
    const name = c.req.query('name') ?? '';
    const sp = Number(c.req.query('salespersonId'));
    return c.json(checkName(db, currentAuth(c).user, name, Number.isInteger(sp) && sp > 0 ? sp : undefined));
  });

  app.post('/api/claims', async (c) => {
    const input = await readJson(c, createClaimSchema);
    const now = deps.now();
    const result = submitClaim(db, now, currentAuth(c).user, input);
    if (result.outcome !== 'confirm_same' && result.outcome !== 'already_pending') {
      writeAudit(db, c, now, {
        action: 'claim.create',
        objectType: 'customer',
        ...(result.customerId !== undefined ? { objectId: result.customerId } : {}),
        objectName: input.customerName.trim(),
        detail: { outcome: result.outcome, ...(input.salespersonId !== undefined ? { salesperson: salespersonName(db, input.salespersonId) } : {}) },
      });
    }
    return c.json(result, result.outcome === 'confirm_same' ? 200 : 201);
  });

  app.get('/api/claims/mine', requireRole('sales'), (c) => c.json(myClaims(db, currentAuth(c).user)));

  app.post('/api/claims/:id/withdraw', requireRole('sales', 'super_admin'), (c) => {
    const id = idParam(c);
    const now = deps.now();
    const res = withdrawClaim(db, now, currentAuth(c).user, id);
    writeAudit(db, c, now, { action: 'claim.withdraw', objectType: 'claim', objectId: id, objectName: res.customerName });
    return c.json(ok());
  });

  // ---------- 客户 ----------
  app.get('/api/customers', (c) => {
    const parsed = customerListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) throw fromZodError(parsed.error);
    const now = deps.now();
    if (parsed.data.trash === '1') {
      for (const row of purgeExpiredCustomers(db, now)) {
        writeAudit(db, c, now, { action: 'customer.purge', objectType: 'customer', objectId: row.id, objectName: row.name, detail: { reason: '回收站到期' } });
      }
    }
    return c.json(listCustomers(db, now, currentAuth(c).user, parsed.data));
  });

  /** 搜索记录：连续输入只记最后一次，由前端在按回车或离开搜索框时调用（11 节） */
  app.post('/api/customers/search-log', async (c) => {
    const input = await readJson(c, searchLogSchema);
    writeAudit(db, c, deps.now(), { action: 'customer.search', detail: { q: input.q } });
    return c.json(ok());
  });

  app.post('/api/customers/transfer', managers, async (c) => {
    const input = await readJson(c, transferSchema);
    const now = deps.now();
    const res = transferCustomers(db, now, currentAuth(c).user, input.customerIds, input.toSalespersonId);
    for (const m of res.moved) {
      writeAudit(db, c, now, { action: 'customer.transfer', objectType: 'customer', objectId: m.id, objectName: m.name, detail: { from: m.from, to: m.to } });
    }
    return c.json({ transferred: res.transferred, skipped: res.skipped } satisfies TransferResult);
  });

  app.get('/api/customers/:id', (c) => {
    const id = idParam(c);
    const now = deps.now();
    const detail = getCustomerDetail(db, now, currentAuth(c).user, id);
    writeAudit(db, c, now, { action: 'customer.view', objectType: 'customer', objectId: id, objectName: detail.name });
    return c.json(detail);
  });

  app.patch('/api/customers/:id', async (c) => {
    const id = idParam(c);
    const input = await readJson(c, updateCustomerSchema);
    const now = deps.now();
    const res = updateCustomer(db, now, currentAuth(c).user, id, input);
    if (Object.keys(res.changes).length > 0) {
      writeAudit(db, c, now, { action: 'customer.update', objectType: 'customer', objectId: id, objectName: res.name, detail: res.changes });
    }
    if (res.caseId !== undefined) {
      writeAudit(db, c, now, { action: 'case.open', objectType: 'case', objectId: res.caseId, objectName: res.name, detail: { reason: '改名后名称相近' } });
    }
    return c.json(ok(res.caseId !== undefined ? '改名后和已有客户名称相近，已提交主管理员确认' : undefined));
  });

  app.patch('/api/customers/:id/threshold', managers, async (c) => {
    const id = idParam(c);
    const input = await readJson(c, thresholdSchema);
    const now = deps.now();
    const res = setThreshold(db, now, id, input.weeks);
    writeAudit(db, c, now, { action: 'customer.threshold', objectType: 'customer', objectId: id, objectName: res.name, detail: { from: res.from, to: res.to } });
    return c.json(ok());
  });

  app.delete('/api/customers/:id', (c) => {
    const id = idParam(c);
    const now = deps.now();
    const res = deleteCustomer(db, now, currentAuth(c).user, id);
    writeAudit(db, c, now, { action: 'customer.delete', objectType: 'customer', objectId: id, objectName: res.name });
    return c.json(ok());
  });

  app.post('/api/customers/:id/restore', (c) => {
    const id = idParam(c);
    const now = deps.now();
    const res = restoreCustomer(db, now, currentAuth(c).user, id);
    writeAudit(db, c, now, { action: 'customer.restore', objectType: 'customer', objectId: id, objectName: res.name });
    return c.json(ok());
  });

  app.delete('/api/customers/:id/purge', managers, (c) => {
    const id = idParam(c);
    const now = deps.now();
    const res = purgeCustomer(db, currentAuth(c).user, id);
    writeAudit(db, c, now, { action: 'customer.purge', objectType: 'customer', objectId: id, objectName: res.name });
    return c.json(ok());
  });
}
