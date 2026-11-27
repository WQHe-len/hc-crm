/**
 * 跟进时间线和“谁能改哪条跟进”（规则文档 2.2、第 7 节）。
 * 这里不依赖客户模块，客户详情和跟进接口都从这里取，规则只写一处。
 */
import { asc, inArray } from 'drizzle-orm';
import type { FollowupEditView, StatusRow, TimelineEntry } from '@hc/shared';
import type { Db } from '../db/client';
import { followupEdits, type followups } from '../db/schema';
import type { AuthUser } from '../http/types';

type FollowupRow = typeof followups.$inferSelect;

/** 跟进的作者名：销售记销售姓名，其他账号记用户名 */
export function authorNameOf(actor: AuthUser): string {
  return actor.salespersonName ?? actor.username;
}

/**
 * 编辑跟进（2.2）：主管理员、管理层全部可以改；销售只能改本人客户上自己写的，或周报导入的。
 * 系统自动记的“报备建档、续报、归属变更、状态变更”谁都不能改；回收站里的客户也不能改。
 */
export function canEditFollowup(
  actor: AuthUser,
  f: Pick<FollowupRow, 'kind' | 'source' | 'authorUserId'>,
  customer: { ownerSalespersonId: number; deletedAt: string | null },
): boolean {
  if (customer.deletedAt || f.kind !== 'activity') return false;
  if (actor.role === 'super_admin' || actor.role === 'manager') return true;
  if (customer.ownerSalespersonId !== actor.salespersonId) return false;
  return f.authorUserId === actor.id || f.source === 'weekly_import';
}

/** 时间线：最新的在上面（按周期，同一天按写入先后），每条带改前改后 */
export function timelineOf(
  db: Db,
  actor: AuthUser,
  customer: { ownerSalespersonId: number; deletedAt: string | null },
  rows: FollowupRow[],
  statuses: Map<string, StatusRow>,
): TimelineEntry[] {
  const label = (key: string | null) => (key ? (statuses.get(key)?.label ?? key) : '无');
  const editsByFollowup = new Map<number, FollowupEditView[]>();
  const ids = rows.filter((f) => f.editCount > 0).map((f) => f.id);
  if (ids.length > 0) {
    for (const e of db.select().from(followupEdits).where(inArray(followupEdits.followupId, ids)).orderBy(asc(followupEdits.id)).all()) {
      const field = e.field === 'status' ? 'status' : 'note';
      const view: FollowupEditView = {
        field,
        from: field === 'status' ? label(e.oldValue) : (e.oldValue ?? ''),
        to: field === 'status' ? label(e.newValue) : (e.newValue ?? ''),
        editorName: e.editorName,
        at: e.editedAt,
      };
      editsByFollowup.set(e.followupId, [...(editsByFollowup.get(e.followupId) ?? []), view]);
    }
  }
  return rows
    .slice()
    .sort((a, b) => b.periodStart.localeCompare(a.periodStart) || b.id - a.id)
    .map((f) => ({
      id: f.id,
      kind: f.kind,
      statusKey: f.statusKey,
      statusLabel: f.statusKey ? label(f.statusKey) : null,
      note: f.note,
      periodStart: f.periodStart,
      periodType: f.periodType,
      periodLabel: f.periodLabel,
      source: f.source,
      authorName: f.authorName,
      editCount: f.editCount,
      createdAt: f.createdAt,
      canEdit: canEditFollowup(actor, f, customer),
      edits: editsByFollowup.get(f.id) ?? [],
    }));
}
