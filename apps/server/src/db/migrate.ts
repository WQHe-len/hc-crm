import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { BUILTIN_STATUSES } from '@hc/shared';
import type { Db } from './client';
import { followupStatuses } from './schema';

const here = path.dirname(fileURLToPath(import.meta.url));

/** drizzle-kit 生成的迁移文件目录（apps/server/drizzle） */
export const MIGRATIONS_DIR = path.resolve(here, '../../drizzle');

export function runMigrations(db: Db): void {
  migrate(db, { migrationsFolder: MIGRATIONS_DIR });
}

/** 补齐 7 个内置跟进状态；已经存在的不动（迁移来的旧数据保留原样） */
export function ensureBuiltinStatuses(db: Db): void {
  db.insert(followupStatuses)
    .values(
      BUILTIN_STATUSES.map((s) => ({
        key: s.key,
        label: s.label,
        terminal: s.terminal,
        defaultThresholdWeeks: s.defaultThresholdWeeks,
        sortOrder: s.sortOrder,
        builtin: true,
        tone: s.tone,
      })),
    )
    .onConflictDoNothing()
    .run();
}
