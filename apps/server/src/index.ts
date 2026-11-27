import { serve } from '@hono/node-server';
import { and, eq, isNull } from 'drizzle-orm';
import { purgeExpiredAccounts } from './accounts/accounts';
import { purgeOldConversations, recoverInterrupted } from './assistant/service';
import { purgeExpiredCustomers } from './customers/customers';
import { purgeOldNotifications, purgeOldSnoozes } from './followups/alerts';
import { purgeOldViewEvents } from './system/audit-log';
import { AUTO_BACKUP_EVERY_MS, listAutoBackups, nextAutoBackupAt, runAutoBackup } from './system/backup';
import { createApp } from './app';
import { RateLimiter } from './auth/rate-limit';
import { purgeStaleSessions } from './auth/sessions';
import { writeAudit } from './audit/audit';
import { loadConfig } from './config';
import { openDatabase } from './db/client';
import { ensureBuiltinStatuses, runMigrations } from './db/migrate';
import { users } from './db/schema';

const config = loadConfig();
const { sqlite, db } = openDatabase(config.dbPath);
runMigrations(db);
ensureBuiltinStatuses(db);

// 启动时的例行清理：过期会话、回收站里到期的账号和客户、90 天前的消息、以前日期的“不再提示”、
// 180 天前的查看和搜索记录（审计里其余的操作长期保留）、清宝 180 天没有新消息的对话
const now = new Date();
purgeStaleSessions(db, now);
purgeOldNotifications(db, now);
purgeOldSnoozes(db, now);
purgeOldViewEvents(db, now);
purgeOldConversations(db, now);
// 上次停服务器时清宝还没答完的问题，标成“没答完，请重新问”
recoverInterrupted(db, now);
for (const username of purgeExpiredAccounts(db, now)) {
  writeAudit(db, null, now, { action: 'account.purge', objectType: 'user', objectName: username, detail: { reason: '回收站到期' } });
}
for (const row of purgeExpiredCustomers(db, now)) {
  writeAudit(db, null, now, { action: 'customer.purge', objectType: 'customer', objectId: row.id, objectName: row.name, detail: { reason: '回收站到期' } });
}
const hasSuperAdmin = db
  .select({ id: users.id })
  .from(users)
  .where(and(eq(users.role, 'super_admin'), isNull(users.deletedAt)))
  .get();
if (!hasSuperAdmin) {
  console.warn('库里还没有主管理员。请运行：pnpm --filter @hc/server cli create-super-admin <账号>');
}

const app = createApp({
  db,
  now: () => new Date(),
  config,
  limiter: new RateLimiter(() => Date.now()),
});
const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`后端已启动：http://localhost:${info.port}（数据库 ${config.dbPath}）`);
  if (config.webDist) console.log(`网页：${config.webDist}`);
  console.log(config.assistant ? `清宝：已开通（模型 ${config.assistant.chatModel}）` : '清宝：没有开通（.env 里没有配置 ASSISTANT_API_KEY）');
});

// 每两周自动备份一次（星期一北京时间凌晨 3 点，规则文档 D20）；服务器那个时候没开着的话，启动时发现最近一份超过两周，先补一份
let backupTimer: NodeJS.Timeout | undefined;
function autoBackup() {
  const at = new Date();
  try {
    const res = runAutoBackup(db, at, config.backupDir, config.backupKeepDays);
    writeAudit(db, null, at, { action: 'system.auto_backup', objectType: 'system', objectName: res.file, detail: { bytes: res.bytes, removed: res.removed } });
    console.log(`自动备份完成：${res.file}`);
  } catch (err) {
    console.error('自动备份失败：', err);
    writeAudit(db, null, at, { action: 'system.auto_backup', objectType: 'system', success: false, detail: { error: (err as Error).message } });
  }
}
function scheduleAutoBackup() {
  backupTimer = setTimeout(() => {
    autoBackup();
    scheduleAutoBackup();
  }, nextAutoBackupAt(new Date()).getTime() - Date.now());
}
if (config.autoBackup) {
  const latest = listAutoBackups(config.backupDir)[0];
  if (!latest || Date.now() - new Date(latest.at).getTime() > AUTO_BACKUP_EVERY_MS) autoBackup();
  scheduleAutoBackup();
  const next = new Date(nextAutoBackupAt(new Date()).getTime() + 8 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ');
  console.log(`自动备份：每两周一次（星期一凌晨 3 点），下一次 ${next}，放在 ${config.backupDir}，保留 ${config.backupKeepDays} 天`);
}

function shutdown() {
  clearTimeout(backupTimer);
  server.close();
  sqlite.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
