/**
 * 客户名比对规则（规则文档 4.1），全系统只有这一套。
 *
 * 标准化：全角转半角（NFKC）→ 去掉空白和标点（括号去掉、括号里的字保留）→ 英文转小写。
 * 核心名：在标准化名上去掉“有限公司、集团、Co. Ltd”等后缀，只用于算相似度。
 * 相似度：沿用旧系统算法（difflib 比例；一个核心名包含另一个时按长度占比提高），0.6 及以上算疑似。
 */
import { sequenceRatio } from './sequence-matcher';

// 和 Python 的 \s（Unicode 空白）一致，再加上旧系统列出的标点。
// 空白字符用码点生成，源码里不放看不见的字符（U+2028 之类会把正则截断）。
const WHITESPACE_CODES = [
  0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0x1c, 0x1d, 0x1e, 0x1f, 0x85, 0xa0, 0x1680,
  0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a,
  0x2028, 0x2029, 0x202f, 0x205f, 0x3000,
];
const WHITESPACE_CLASS = WHITESPACE_CODES.map((c) => `\\u{${c.toString(16)}}`).join('');
const PUNCT_CLASS = String.raw`，。、；：（）()【】\[\]<>《》"'“”‘’.,;:\-_/\\|&*#@!！?？·—`;
const PUNCT_RE = new RegExp(`[${WHITESPACE_CLASS}${PUNCT_CLASS}]+`, 'gu');

const COMPANY_SUFFIXES = [
  '有限责任公司', '股份有限公司', '有限公司', '集团公司', '集团', '公司',
  'co ltd', 'coltd', 'ltd', 'inc', 'llc', 'corp', 'corporation', 'company', 'gmbh',
];

export const SIMILAR_THRESHOLD = 0.6;

/** 按 Unicode 码点计长度（和 Python 的 len 一致） */
function cpLength(s: string): number {
  return Array.from(s).length;
}

export function normalizeName(name: string | null | undefined): string {
  if (!name) return '';
  return String(name).normalize('NFKC').replace(PUNCT_RE, '').toLowerCase();
}

const SUFFIXES_NORM = COMPANY_SUFFIXES.map(normalizeName);

export function coreName(nameNorm: string): string {
  let s = nameNorm;
  let changed = true;
  while (changed && s) {
    changed = false;
    for (const suffix of SUFFIXES_NORM) {
      if (suffix && s.endsWith(suffix) && cpLength(s) > cpLength(suffix)) {
        s = s.slice(0, s.length - suffix.length);
        changed = true;
      }
    }
  }
  return s;
}

/** 两个标准化名的相似度（0~1），比的是核心名 */
export function similarity(aNorm: string, bNorm: string): number {
  const ca = coreName(aNorm);
  const cb = coreName(bNorm);
  if (!ca || !cb) return 0;
  let ratio = sequenceRatio(ca, cb);
  const [short, long] = cpLength(ca) <= cpLength(cb) ? [ca, cb] : [cb, ca];
  if (cpLength(short) >= 2 && long.includes(short)) {
    ratio = Math.max(ratio, cpLength(short) / cpLength(long));
  }
  return ratio;
}

export type NameMatch = 'exact' | 'similar' | null;

/**
 * 输入的名字（已标准化）和一个已有名字（已标准化）是什么关系。
 * 和旧系统一样：输入名的核心名不足 2 个字时，不提示疑似。
 */
export function matchNames(queryNorm: string, candidateNorm: string): NameMatch {
  if (!queryNorm || !candidateNorm) return null;
  if (queryNorm === candidateNorm) return 'exact';
  if (cpLength(coreName(queryNorm)) >= 2 && similarity(queryNorm, candidateNorm) >= SIMILAR_THRESHOLD) {
    return 'similar';
  }
  return null;
}
