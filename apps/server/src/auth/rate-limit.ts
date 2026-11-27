/**
 * 进程内限速（沿用旧系统做法：单进程部署，不需要外部存储）。
 * 滑动窗口：窗口内次数到达上限后，再来的请求被拒绝，直到最早一次滑出窗口。
 */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(private readonly nowMs: () => number) {}

  /** 记一次请求；超限时返回 blocked 和需要等待的秒数（被拒的这次不计数） */
  hit(key: string, windowSeconds: number, limit: number): { blocked: boolean; retryAfter: number } {
    const now = this.nowMs();
    const windowMs = windowSeconds * 1000;
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < windowMs);
    if (recent.length >= limit) {
      this.hits.set(key, recent);
      const oldest = recent[0] ?? now;
      return { blocked: true, retryAfter: Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000)) };
    }
    recent.push(now);
    this.hits.set(key, recent);
    return { blocked: false, retryAfter: 0 };
  }

  reset(key: string): void {
    this.hits.delete(key);
  }
}

/** 各处的限速参数，和旧系统一致 */
export const LIMITS = {
  /** 同一 IP + 账号：5 分钟 5 次 */
  loginPerUser: { windowSeconds: 300, limit: 5 },
  /** 同一 IP：5 分钟 20 次 */
  loginPerIp: { windowSeconds: 300, limit: 20 },
  /** 自己改密码：5 分钟 8 次 */
  selfPassword: { windowSeconds: 300, limit: 8 },
  /** 主管理员给同一个账号重置密码：5 分钟 10 次 */
  adminReset: { windowSeconds: 300, limit: 10 },
} as const;
