/**
 * 冲突裁定的接口（规则文档 4.3、6.5）：列表、详情、裁定只有主管理员能用（D3）；
 * 说明当事销售也能写（只看得到自己写的），管理层一概不能碰。
 */
import type { Hono } from 'hono';
import { caseListQuerySchema, caseNoteSchema, decideCaseSchema, type MutationResult } from '@hc/shared';
import { writeAudit } from '../audit/audit';
import { fromZodError } from '../http/errors';
import { currentAuth, requireRole } from '../http/middleware';
import type { AppDeps, AppEnv } from '../http/types';
import { idParam, readJson } from '../http/validate';
import { addCaseNote, caseNotesFor, casesSummary, decideCase, getCase, listCases } from './cases';

const ok = (): MutationResult => ({ ok: true });

export function registerCaseRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const { db } = deps;
  const admin = requireRole('super_admin');
  const parties = requireRole('super_admin', 'sales');

  app.get('/api/cases', admin, (c) => {
    const parsed = caseListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) throw fromZodError(parsed.error);
    return c.json(listCases(db, deps.now(), parsed.data.status));
  });

  app.get('/api/cases/summary', admin, (c) => c.json(casesSummary(db)));

  app.get('/api/cases/:id', admin, (c) => c.json(getCase(db, deps.now(), currentAuth(c).user, idParam(c))));

  app.post('/api/cases/:id/decide', admin, async (c) => {
    const id = idParam(c);
    const input = await readJson(c, decideCaseSchema);
    const now = deps.now();
    const res = decideCase(db, now, currentAuth(c).user, id, input);
    writeAudit(db, c, now, {
      action: 'case.decide',
      objectType: 'case',
      objectId: id,
      objectName: res.customerName,
      detail: {
        option: res.option,
        awardedTo: res.awardedTo,
        internalNote: input.internalNote,
        publicNote: input.publicNote ?? '',
        redecide: res.redecide,
        previous: res.previous,
        ...(res.newCustomer ? { newCustomer: res.newCustomer.name } : {}),
        ...(res.merged ? { merged: res.merged.removedName, kept: res.merged.keptName } : {}),
      },
    });
    for (const t of res.transfers) {
      writeAudit(db, c, now, {
        action: 'customer.transfer',
        objectType: 'customer',
        objectId: t.id,
        objectName: t.name,
        detail: { from: t.from, to: t.to, reason: '冲突裁定' },
      });
    }
    if (res.merged) {
      writeAudit(db, c, now, {
        action: 'customer.merge',
        objectType: 'customer',
        objectId: res.merged.keptId,
        objectName: res.merged.keptName,
        detail: { merged: res.merged.removedName, caseId: id },
      });
    }
    return c.json(ok());
  });

  app.get('/api/cases/:id/notes', parties, (c) => c.json(caseNotesFor(db, currentAuth(c).user, idParam(c))));

  app.post('/api/cases/:id/notes', parties, async (c) => {
    const id = idParam(c);
    const input = await readJson(c, caseNoteSchema);
    const now = deps.now();
    const res = addCaseNote(db, now, currentAuth(c).user, id, input.body);
    writeAudit(db, c, now, { action: 'case.note', objectType: 'case', objectId: id, objectName: res.customerName });
    return c.json(ok(), 201);
  });
}
