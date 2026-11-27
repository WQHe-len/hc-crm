/** 系统管理：账号、销售身份与简称。只有主管理员能用。 */
import { Hono } from 'hono';
import {
  createAliasSchema,
  createSalespersonSchema,
  createUserSchema,
  resetPasswordSchema,
  updateSalespersonSchema,
  updateUserSchema,
  type MutationResult,
} from '@hc/shared';
import { writeAudit } from '../audit/audit';
import { LIMITS } from '../auth/rate-limit';
import { tooManyRequests } from '../http/errors';
import { requireRole } from '../http/middleware';
import type { AppDeps, AppEnv } from '../http/types';
import { idParam, readJson } from '../http/validate';
import {
  createAccount,
  deleteAccount,
  listAccounts,
  purgeAccount,
  purgeExpiredAccounts,
  resetAccountPassword,
  restoreAccount,
  salespersonName,
  updateAccount,
} from './accounts';
import { addAlias, createSalesperson, listSalespersons, removeAlias, updateSalesperson } from './salespersons';

function result(warning?: string): MutationResult {
  return warning ? { ok: true, warning } : { ok: true };
}

export function registerAdminRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const admin = new Hono<AppEnv>();
  admin.use('*', requireRole('super_admin'));
  const { db } = deps;

  // ---------- 账号 ----------
  admin.get('/users', (c) => {
    const now = deps.now();
    const trash = c.req.query('trash') === '1';
    if (trash) {
      for (const username of purgeExpiredAccounts(db, now)) {
        writeAudit(db, c, now, { action: 'account.purge', objectType: 'user', objectName: username, detail: { reason: '回收站到期' } });
      }
    }
    return c.json(listAccounts(db, now, trash));
  });

  admin.post('/users', async (c) => {
    const input = await readJson(c, createUserSchema);
    const now = deps.now();
    const created = await createAccount(db, now, input);
    writeAudit(db, c, now, {
      action: 'account.create',
      objectType: 'user',
      objectId: created.id,
      objectName: created.username,
      detail: { role: input.role, salesperson: salespersonName(db, input.salespersonId ?? null) },
    });
    return c.json({ ok: true, id: created.id }, 201);
  });

  admin.patch('/users/:id', async (c) => {
    const id = idParam(c);
    const input = await readJson(c, updateUserSchema);
    const now = deps.now();
    const res = updateAccount(db, now, id, input);
    if (Object.keys(res.changes).length > 0) {
      writeAudit(db, c, now, { action: 'account.update', objectType: 'user', objectId: id, objectName: res.username, detail: res.changes });
    }
    return c.json(result(res.warning));
  });

  admin.post('/users/:id/reset-password', async (c) => {
    const id = idParam(c);
    const limited = deps.limiter.hit(`admin_reset:${id}`, LIMITS.adminReset.windowSeconds, LIMITS.adminReset.limit);
    if (limited.blocked) throw tooManyRequests(limited.retryAfter, '操作过于频繁，请稍后再试');
    const input = await readJson(c, resetPasswordSchema);
    const now = deps.now();
    const res = await resetAccountPassword(db, now, id, input.password);
    writeAudit(db, c, now, { action: 'account.reset_password', objectType: 'user', objectId: id, objectName: res.username });
    return c.json(result());
  });

  admin.delete('/users/:id', (c) => {
    const id = idParam(c);
    const now = deps.now();
    const res = deleteAccount(db, now, id);
    writeAudit(db, c, now, { action: 'account.delete', objectType: 'user', objectId: id, objectName: res.username });
    return c.json(result(res.warning));
  });

  admin.post('/users/:id/restore', (c) => {
    const id = idParam(c);
    const now = deps.now();
    const res = restoreAccount(db, now, id);
    writeAudit(db, c, now, { action: 'account.restore', objectType: 'user', objectId: id, objectName: res.username });
    return c.json(result());
  });

  admin.delete('/users/:id/purge', (c) => {
    const id = idParam(c);
    const now = deps.now();
    const res = purgeAccount(db, id);
    writeAudit(db, c, now, { action: 'account.purge', objectType: 'user', objectId: id, objectName: res.username });
    return c.json(result());
  });

  // ---------- 销售身份与简称 ----------
  admin.get('/salespersons', (c) => c.json(listSalespersons(db)));

  admin.post('/salespersons', async (c) => {
    const input = await readJson(c, createSalespersonSchema);
    const now = deps.now();
    const created = createSalesperson(db, now, input.name);
    writeAudit(db, c, now, { action: 'salesperson.create', objectType: 'salesperson', objectId: created.id, objectName: created.name });
    return c.json({ ok: true, id: created.id }, 201);
  });

  admin.patch('/salespersons/:id', async (c) => {
    const id = idParam(c);
    const input = await readJson(c, updateSalespersonSchema);
    const now = deps.now();
    const res = updateSalesperson(db, now, id, input);
    if (Object.keys(res.changes).length > 0) {
      writeAudit(db, c, now, { action: 'salesperson.update', objectType: 'salesperson', objectId: id, objectName: res.name, detail: res.changes });
    }
    return c.json(result(res.warning));
  });

  admin.post('/salespersons/:id/aliases', async (c) => {
    const id = idParam(c);
    const input = await readJson(c, createAliasSchema);
    const now = deps.now();
    const res = addAlias(db, now, id, input.alias);
    writeAudit(db, c, now, {
      action: 'salesperson.alias_add',
      objectType: 'salesperson',
      objectId: id,
      objectName: res.owner,
      detail: { alias: res.alias },
    });
    return c.json({ ok: true, id: res.id }, 201);
  });

  admin.delete('/salespersons/:id/aliases/:aliasId', (c) => {
    const id = idParam(c);
    const aliasId = idParam(c, 'aliasId');
    const now = deps.now();
    const res = removeAlias(db, id, aliasId);
    writeAudit(db, c, now, {
      action: 'salesperson.alias_remove',
      objectType: 'salesperson',
      objectId: id,
      objectName: res.owner,
      detail: { alias: res.alias },
    });
    return c.json(result());
  });

  app.route('/api/admin', admin);
}
