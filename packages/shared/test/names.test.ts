import { describe, expect, it } from 'vitest';
import { coreName, matchNames, normalizeName, sequenceRatio, similarity, SIMILAR_THRESHOLD } from '../src';
import parity from './fixtures/v1-parity.json';

describe('客户名比对：和旧系统逐项一致（查重对照）', () => {
  it.each(parity.names)('标准化和核心名：$name', ({ name, norm, core }) => {
    expect(normalizeName(name)).toBe(norm);
    expect(coreName(normalizeName(name))).toBe(core);
  });

  it(`${parity.pairs.length} 对名字的相似度和旧系统完全相同`, () => {
    const mismatches = parity.pairs.filter(
      ({ a, b, similarity: expected }) => similarity(normalizeName(a), normalizeName(b)) !== expected,
    );
    expect(mismatches).toEqual([]);
  });
});

describe('客户名比对：规则', () => {
  it('括号去掉、括号里的字保留', () => {
    expect(normalizeName('星辰传媒（北京）')).toBe('星辰传媒北京');
  });

  it('全角转半角、英文转小写、去掉空白和标点', () => {
    expect(normalizeName('ＡＢＣ　Ｍｅｄｉａ')).toBe('abcmedia');
    expect(normalizeName('  星河·传媒  ')).toBe('星河传媒');
  });

  it('空值返回空串', () => {
    expect(normalizeName('')).toBe('');
    expect(normalizeName(null)).toBe('');
    expect(normalizeName(undefined)).toBe('');
  });

  it('核心名去掉公司后缀，但不会把整个名字去光', () => {
    expect(coreName(normalizeName('蓝鲸文化传播有限公司'))).toBe('蓝鲸文化传播');
    expect(coreName(normalizeName('海岳集团公司'))).toBe('海岳');
    expect(coreName(normalizeName('公司'))).toBe('公司');
  });

  it('同名、疑似、无关三种结果', () => {
    expect(matchNames(normalizeName('星辰传媒（北京）'), normalizeName('星辰传媒北京'))).toBe('exact');
    expect(matchNames(normalizeName('蓝鲸文化'), normalizeName('蓝鲸文化传播有限公司'))).toBe('similar');
    expect(matchNames(normalizeName('青禾食品'), normalizeName('明川汽车'))).toBeNull();
  });

  it('输入名的核心名不足 2 个字时不提示疑似', () => {
    expect(matchNames(normalizeName('星'), normalizeName('星辰传媒'))).toBeNull();
  });

  it('阈值是 0.6', () => {
    expect(SIMILAR_THRESHOLD).toBe(0.6);
  });

  it('sequenceRatio 的基本性质和 difflib 一致', () => {
    expect(sequenceRatio('', '')).toBe(1);
    expect(sequenceRatio('abcd', 'abcd')).toBe(1);
    expect(sequenceRatio('abcd', 'wxyz')).toBe(0);
    expect(sequenceRatio('abcd', 'bcde')).toBe(0.75);
  });
});
