/**
 * 服务器上的命令行工具。主管理员只能这样创建和重置密码（规则文档 2.1）。
 *
 *   pnpm --filter @hc/server cli create-super-admin <账号>
 *   pnpm --filter @hc/server cli reset-super-admin-password
 *
 * 密码从环境变量 HC_PASSWORD 读取；没有设置就在终端里输入两次（不显示）。
 */
import readline from 'node:readline';
import { PASSWORD_RULE_TEXT } from '@hc/shared';
import { createSuperAdmin, resetSuperAdminPassword } from './accounts/accounts';
import { loadConfig } from './config';
import { openDatabase } from './db/client';
import { ensureBuiltinStatuses, runMigrations } from './db/migrate';

function promptHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const writer = rl as unknown as { _writeToOutput: (s: string) => void };
    const original = writer._writeToOutput.bind(rl);
    writer._writeToOutput = (s: string) => {
      if (s.includes(question)) original(s);
    };
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer);
    });
  });
}

async function readPassword(): Promise<string> {
  if (process.env.HC_PASSWORD) return process.env.HC_PASSWORD;
  if (!process.stdin.isTTY) throw new Error('请用环境变量 HC_PASSWORD 传入密码');
  const first = await promptHidden(`新密码（${PASSWORD_RULE_TEXT}）：`);
  const second = await promptHidden('再输入一次：');
  if (first !== second) throw new Error('两次输入的密码不一样');
  return first;
}

async function main() {
  const [command, arg] = process.argv.slice(2);
  const config = loadConfig();
  const { sqlite, db } = openDatabase(config.dbPath);
  runMigrations(db);
  ensureBuiltinStatuses(db);
  try {
    if (command === 'create-super-admin') {
      if (!arg) throw new Error('用法：cli create-super-admin <账号>');
      const created = await createSuperAdmin(db, new Date(), arg, await readPassword());
      console.log(`主管理员已创建：${created.username}`);
    } else if (command === 'reset-super-admin-password') {
      const res = await resetSuperAdminPassword(db, new Date(), await readPassword());
      console.log(`主管理员 ${res.username} 的密码已重置，原有登录全部失效`);
    } else {
      console.log('可用命令：create-super-admin <账号>、reset-super-admin-password');
      process.exitCode = 1;
    }
  } catch (err) {
    console.error((err as Error).message);
    process.exitCode = 1;
  } finally {
    sqlite.close();
  }
}

void main();
