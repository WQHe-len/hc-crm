/**
 * 密码哈希：Argon2id，参数和旧系统一致（64MB 内存、3 次迭代、2 并行度、32 字节输出）。
 * 旧系统迁移来的哈希直接能校验；更早的 scrypt 哈希也能校验，登录成功后升级成 Argon2id。
 */
import { scryptSync, timingSafeEqual } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';

const ARGON2 = { memoryCost: 65_536, timeCost: 3, parallelism: 2, outputLen: 32 } as const;
const CURRENT_PREFIX = `$argon2id$v=19$m=${ARGON2.memoryCost},t=${ARGON2.timeCost},p=${ARGON2.parallelism}$`;

export function hashPassword(password: string): Promise<string> {
  return hash(password, ARGON2);
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  if (stored.startsWith('$argon2')) {
    try {
      return await verify(stored, password);
    } catch {
      return false;
    }
  }
  if (stored.startsWith('scrypt$')) return verifyLegacyScrypt(password, stored);
  return false;
}

/** 旧系统更早的 scrypt 格式：scrypt$N$r$p$盐(hex)$哈希(hex) */
function verifyLegacyScrypt(password: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 6) return false;
  const [, n, r, p, saltHex, hashHex] = parts as [string, string, string, string, string, string];
  try {
    const expected = Buffer.from(hashHex, 'hex');
    if (expected.length === 0) return false;
    const actual = scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length, {
      N: Number(n),
      r: Number(r),
      p: Number(p),
      maxmem: 256 * 1024 * 1024,
    });
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

/** 不是当前参数的 Argon2id（比如旧的 scrypt），登录成功后要重算 */
export function needsRehash(stored: string): boolean {
  return !stored.startsWith(CURRENT_PREFIX);
}

let dummyHash: Promise<string> | null = null;

/** 账号不存在时也算一次哈希，让“账号不存在”和“密码错误”耗时差不多，避免被试出哪些账号存在 */
export async function burnVerifyTime(password: string): Promise<void> {
  dummyHash ??= hashPassword('dummy-password-for-timing');
  await verifyPassword(password, await dummyHash);
}
