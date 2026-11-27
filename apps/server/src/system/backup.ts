/**
 * 数据备份（规则文档 6.6、D20）：
 * - 主管理员在页面上下载一份完整的数据库；
 * - 服务器每两周自动备份一份到备份目录（星期一北京时间凌晨 3 点），保留一段时间（默认 30 天），过期的自动删除。
 * 都用 SQLite 的 VACUUM INTO 生成一致的快照：备份时别人照常使用，不会读到写了一半的数据。
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { desc, eq, sql } from 'drizzle-orm';
import type { BackupInfo } from '@hc/shared';
import type { Db } from '../db/client';
import { auditEvents } from '../db/schema';

const DAY_MS = 86_400_000;
const BEIJING_OFFSET_MS = 8 * 3_600_000;
/** 自动备份隔多久一次：两周 */
export const AUTO_BACKUP_EVERY_MS = 14 * DAY_MS;
/** 起算点：2026-11-30（星期一）北京时间凌晨 3 点。之后每隔两周一次，所以总是落在星期一凌晨 3 点 */
const AUTO_BACKUP_FIRST_MS = Date.UTC(2026, 10, 30, 3) - BEIJING_OFFSET_MS;
/** 自动备份的文件名：hc-crm-20261120-0300.db（北京时间）。只认这种名字，备份目录里别的文件一概不动 */
const AUTO_FILE = /^hc-crm-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})\.db$/;

function vacuumInto(db: Db, file: string): void {
  db.run(sql.raw(`VACUUM INTO '${file.replace(/'/g, "''")}'`));
}

export function backupDatabase(db: Db): Uint8Array {
  const file = path.join(tmpdir(), `hc-backup-${randomUUID()}.db`);
  try {
    vacuumInto(db, file);
    return new Uint8Array(readFileSync(file));
  } finally {
    rmSync(file, { force: true });
  }
}

/** 下一次自动备份的时间：now 之后最近的那个“隔周星期一凌晨 3 点”（正好在那个时刻，算下一次） */
export function nextAutoBackupAt(now: Date): Date {
  const passed = now.getTime() - AUTO_BACKUP_FIRST_MS;
  if (passed < 0) return new Date(AUTO_BACKUP_FIRST_MS);
  return new Date(AUTO_BACKUP_FIRST_MS + (Math.floor(passed / AUTO_BACKUP_EVERY_MS) + 1) * AUTO_BACKUP_EVERY_MS);
}

export interface AutoBackupFile {
  name: string;
  /** 备份时间（ISO） */
  at: string;
  bytes: number;
}

/** 备份目录里的自动备份，最新的在前；目录还没建就是空的 */
export function listAutoBackups(dir: string): AutoBackupFile[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const files: AutoBackupFile[] = [];
  for (const name of names) {
    const m = AUTO_FILE.exec(name);
    if (!m) continue;
    const [, y, mo, d, h, mi] = m.map(Number) as [number, number, number, number, number, number];
    const at = new Date(Date.UTC(y, mo - 1, d, h, mi) - BEIJING_OFFSET_MS).toISOString();
    files.push({ name, at, bytes: statSync(path.join(dir, name)).size });
  }
  return files.sort((a, b) => (a.at < b.at ? 1 : -1));
}

/**
 * 写一份自动备份到 dir：先写临时文件再改名，目录里不会留下写了一半的备份；
 * 然后删掉超过保留天数的旧自动备份（只删 hc-crm-*.db，手工放进去的文件不动）。
 */
export function runAutoBackup(db: Db, now: Date, dir: string, keepDays: number): { file: string; bytes: number; removed: number } {
  mkdirSync(dir, { recursive: true });
  const stamp = new Date(now.getTime() + BEIJING_OFFSET_MS).toISOString().slice(0, 16).replace(/-/g, '').replace('T', '-').replace(':', '');
  const name = `hc-crm-${stamp}.db`;
  const target = path.join(dir, name);
  const tmp = path.join(dir, `.${name}.tmp`);
  rmSync(tmp, { force: true });
  vacuumInto(db, tmp);
  renameSync(tmp, target);
  const cutoff = now.getTime() - keepDays * DAY_MS;
  let removed = 0;
  for (const f of listAutoBackups(dir)) {
    if (f.name !== name && new Date(f.at).getTime() < cutoff) {
      rmSync(path.join(dir, f.name), { force: true });
      removed += 1;
    }
  }
  return { file: name, bytes: statSync(target).size, removed };
}

export function backupInfo(db: Db, auto: { enabled: boolean; dir: string | null; keepDays: number }, now: Date): BackupInfo {
  const last = db
    .select({ at: auditEvents.at, username: auditEvents.username })
    .from(auditEvents)
    .where(eq(auditEvents.action, 'system.backup'))
    .orderBy(desc(auditEvents.at), desc(auditEvents.id))
    .get();
  const size = db.get<{ n: number }>(sql`select page_count * page_size as n from pragma_page_count(), pragma_page_size()`);
  const files = auto.dir ? listAutoBackups(auto.dir) : [];
  const latest = files[0];
  return {
    lastBackup: last ?? null,
    databaseBytes: Number(size?.n ?? 0),
    auto: {
      enabled: auto.enabled,
      keepDays: auto.keepDays,
      latest: latest ? { at: latest.at, bytes: latest.bytes } : null,
      count: files.length,
      next: nextAutoBackupAt(now).toISOString(),
    },
  };
}
