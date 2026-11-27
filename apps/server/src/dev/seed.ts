/**
 * 开发用的演示账号（只在开发环境用，生产环境拒绝运行）。数据全部是虚构的。
 *
 *   pnpm --filter @hc/server seed:dev
 *
 * 库里还没有账号时写入下面三个账号和三位销售；已经写过的话，把这三个演示账号的密码重置成下面的值。
 * 账号和密码就写在这里，仅供本机开发：
 *   主管理员  dev-admin    / dev-admin-pass-1
 *   管理层    dev-manager  / dev-manager-pass-1
 *   销售      dev-sales    / dev-sales-pass-1（绑定销售身份“陈静”）
 */
import { and, count, eq, isNull } from 'drizzle-orm';
import { createAccount, createSuperAdmin } from '../accounts/accounts';
import { addAlias, createSalesperson } from '../accounts/salespersons';
import { hashPassword } from '../auth/passwords';
import { revokeUserSessions } from '../auth/sessions';
import { loadConfig } from '../config';
import { openDatabase } from '../db/client';
import { ensureBuiltinStatuses, runMigrations } from '../db/migrate';
import { users } from '../db/schema';

const DEMO_ACCOUNTS = [
  { username: 'dev-admin', password: 'dev-admin-pass-1' },
  { username: 'dev-manager', password: 'dev-manager-pass-1' },
  { username: 'dev-sales', password: 'dev-sales-pass-1' },
] as const;

async function main() {
  const config = loadConfig();
  if (config.env === 'production') throw new Error('生产环境不能写入演示账号');
  const { sqlite, db } = openDatabase(config.dbPath);
  runMigrations(db);
  ensureBuiltinStatuses(db);
  try {
    const now = new Date();
    if ((db.select({ n: count() }).from(users).get()?.n ?? 0) > 0) {
      // 已经有账号：只把演示账号的密码重置成上面写的值，别的账号一概不动
      for (const demo of DEMO_ACCOUNTS) {
        const row = db
          .select({ id: users.id })
          .from(users)
          .where(and(eq(users.usernameNorm, demo.username), isNull(users.deletedAt)))
          .get();
        if (!row) continue;
        const passwordHash = await hashPassword(demo.password);
        db.update(users).set({ passwordHash, mustChangePassword: false }).where(eq(users.id, row.id)).run();
        revokeUserSessions(db, row.id, now);
      }
      console.log('库里已经有账号了：只把演示账号的密码重置成 src/dev/seed.ts 里写的值');
      return;
    }
    const [admin, manager, sales] = DEMO_ACCOUNTS;
    await createSuperAdmin(db, now, admin.username, admin.password);
    const chen = createSalesperson(db, now, '陈静');
    const zhou = createSalesperson(db, now, '周航');
    createSalesperson(db, now, '林悦');
    addAlias(db, now, zhou.id, '航哥');
    await createAccount(db, now, { username: manager.username, password: manager.password, role: 'manager' });
    await createAccount(db, now, { username: sales.username, password: sales.password, role: 'sales', salespersonId: chen.id });
    // 演示账号不强制改密码，方便反复登录
    db.update(users).set({ mustChangePassword: false }).run();
    console.log(`演示账号已写入：${config.dbPath}（账号和密码见 src/dev/seed.ts 开头）`);
  } finally {
    sqlite.close();
  }
}

main().catch((err: unknown) => {
  console.error((err as Error).message);
  process.exitCode = 1;
});
