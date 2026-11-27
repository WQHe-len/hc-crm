import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

/** 仓库根目录 */
export const ROOT_DIR = path.resolve(here, '../../..');

export type AppEnv = 'development' | 'production' | 'test';

/** 智能助手“清宝”连接的模型服务（规则文档 16.5）。没配密钥时为 null，清宝不显示（16.3） */
export interface AssistantConfig {
  /** 兼容 OpenAI 对话补全格式的接口地址，比如智谱 https://open.bigmodel.cn/api/paas/v4 */
  baseUrl: string;
  apiKey: string;
  /** 对话用的模型；看截图用的模型（16.5：可以分开配，不填就和对话用同一个） */
  chatModel: string;
  visionModel: string;
  /** 单价（元 / 百万 tokens），用来估算本月花费；不填就不估 */
  priceInput: number | null;
  priceOutput: number | null;
}

export interface Config {
  env: AppEnv;
  port: number;
  dbPath: string;
  /** Cookie 只走 HTTPS：生产环境默认开启，也可以用 APP_COOKIE_SECURE=1 强制开启 */
  cookieSecure: boolean;
  /** 除了本站以外，还允许哪些来源发起修改请求（逗号分隔），一般不用配 */
  allowedOrigins: string[];
  /** 部署在反向代理（Nginx）后面时开启，按 X-Forwarded-For 里代理补上的最后一个地址取访问者 IP */
  trustProxy: boolean;
  /** 打包好的网页目录：正式环境由后端直接提供（一个程序、一个端口）；开发时网页由 Vite 提供，这里是 null */
  webDist: string | null;
  /** 自动备份放在哪个目录（默认是数据库旁边的 backups） */
  backupDir: string;
  /** 自动备份保留几天 */
  backupKeepDays: number;
  /** 每两周自动备份一次（星期一北京时间凌晨 3 点）：正式环境默认开启，开发和测试默认关闭 */
  autoBackup: boolean;
  assistant: AssistantConfig | null;
}

const truthy = (v: string | undefined) => ['1', 'true', 'yes'].includes((v ?? '').toLowerCase());

function intIn(v: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

function priceOf(v: string | undefined): number | null {
  const n = Number(v);
  return v !== undefined && v.trim() !== '' && Number.isFinite(n) && n >= 0 ? n : null;
}

export function assistantConfigOf(env: NodeJS.ProcessEnv): AssistantConfig | null {
  const apiKey = env.ASSISTANT_API_KEY?.trim();
  const baseUrl = env.ASSISTANT_BASE_URL?.trim();
  const chatModel = env.ASSISTANT_CHAT_MODEL?.trim();
  if (!apiKey || !baseUrl || !chatModel) return null;
  return {
    baseUrl: baseUrl.replace(/\/+$/, ''),
    apiKey,
    chatModel,
    visionModel: env.ASSISTANT_VISION_MODEL?.trim() || chatModel,
    priceInput: priceOf(env.ASSISTANT_PRICE_INPUT),
    priceOutput: priceOf(env.ASSISTANT_PRICE_OUTPUT),
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const appEnv: AppEnv = env.NODE_ENV === 'production' ? 'production' : env.NODE_ENV === 'test' ? 'test' : 'development';
  const dbPath = env.DB_PATH ?? path.join(ROOT_DIR, 'data', 'app.db');
  const builtWeb = path.join(ROOT_DIR, 'apps', 'web', 'dist');
  return {
    env: appEnv,
    port: Number(env.PORT ?? 8787),
    dbPath,
    cookieSecure: appEnv === 'production' || truthy(env.APP_COOKIE_SECURE),
    allowedOrigins: (env.APP_ALLOWED_ORIGINS ?? '')
      .split(',')
      .map((o) => o.trim().replace(/\/$/, ''))
      .filter(Boolean),
    trustProxy: truthy(env.TRUST_PROXY),
    webDist: env.WEB_DIST ? path.resolve(env.WEB_DIST) : appEnv === 'production' && existsSync(path.join(builtWeb, 'index.html')) ? builtWeb : null,
    backupDir: env.BACKUP_DIR ? path.resolve(env.BACKUP_DIR) : path.join(path.dirname(path.resolve(dbPath)), 'backups'),
    backupKeepDays: intIn(env.BACKUP_KEEP_DAYS, 30, 1, 3650),
    autoBackup: env.AUTO_BACKUP !== undefined ? truthy(env.AUTO_BACKUP) : appEnv === 'production',
    assistant: assistantConfigOf(env),
  };
}
