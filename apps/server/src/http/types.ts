import type { Role } from '@hc/shared';
import type { Config } from '../config';
import type { Db } from '../db/client';
import type { RateLimiter } from '../auth/rate-limit';
import type { ChatModel } from '../assistant/model';

export interface AuthUser {
  id: number;
  username: string;
  role: Role;
  salespersonId: number | null;
  salespersonName: string | null;
  mustChangePassword: boolean;
}

export interface AuthState {
  user: AuthUser;
  sessionId: string;
}

export interface AppEnv {
  Variables: {
    requestId: string;
    ip: string;
    auth: AuthState | null;
  };
}

export interface AppDeps {
  db: Db;
  /** 当前时间；测试里固定下来，不受运行时刻影响 */
  now: () => Date;
  config: Pick<Config, 'env' | 'cookieSecure' | 'allowedOrigins' | 'trustProxy'> &
    Partial<Pick<Config, 'webDist' | 'backupDir' | 'backupKeepDays' | 'autoBackup' | 'assistant'>>;
  limiter: RateLimiter;
  /** 清宝用的模型。不传时按 config.assistant 连接真实的模型服务；测试里传一个假的 */
  assistantModel?: ChatModel | null;
  /** 清宝看截图用的模型；不传时按 config.assistant.visionModel 连接，测试里传一个假的 */
  assistantVisionModel?: ChatModel | null;
}
