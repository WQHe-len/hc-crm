import { describe, expect, it } from 'vitest';
import { hashPassword, needsRehash, verifyPassword } from '../src/auth/passwords';
import v1 from './fixtures-v1-hashes.json';

describe('密码哈希', () => {
  it('Argon2id 加密后能校验，错误密码不通过', async () => {
    const hash = await hashPassword('correct-password');
    expect(hash.startsWith('$argon2id$v=19$m=65536,t=3,p=2$')).toBe(true);
    expect(await verifyPassword('correct-password', hash)).toBe(true);
    expect(await verifyPassword('wrong-password', hash)).toBe(false);
    expect(needsRehash(hash)).toBe(false);
  });

  it('旧系统的 Argon2id 哈希可以直接校验，不需要重算', async () => {
    expect(await verifyPassword(v1.password, v1.argon2)).toBe(true);
    expect(await verifyPassword('wrong-password', v1.argon2)).toBe(false);
    expect(needsRehash(v1.argon2)).toBe(false);
  });

  it('旧系统更早的 scrypt 哈希也能校验，登录后要升级', async () => {
    expect(await verifyPassword(v1.password, v1.scrypt)).toBe(true);
    expect(await verifyPassword('wrong-password', v1.scrypt)).toBe(false);
    expect(needsRehash(v1.scrypt)).toBe(true);
  });

  it('格式不对的哈希一律不通过，不抛错', async () => {
    expect(await verifyPassword('x', '')).toBe(false);
    expect(await verifyPassword('x', 'plain-text')).toBe(false);
    expect(await verifyPassword('x', 'scrypt$bad')).toBe(false);
  });
});
