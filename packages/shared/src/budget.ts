/**
 * 预算单元格解析（规则文档 5.3）。
 *
 * - 只是一个金额（“108万”“¥5000”“1,200,000元”）：取金额，备注留空。
 * - 带区间或频率（“30-50万”“2.4万/周”），或者金额旁边还有别的字：
 *   金额取区间下限或单次金额，原文完整保留在备注里。
 * - 没有金额（“待定”“无预算”“Q4”“T1T2”“12月”）：金额为空，原文进备注。
 *   只有带单位（万、千、w、k、元）或 ¥ 的数字才算金额，所以“Q4”“12月”里的数字不会被当成预算。
 * - 空值（“-”“—”“无”“暂无”“nan”）：金额和备注都为空。
 */

export interface ParsedBudget {
  /** 金额，单位元，取整；没有金额时为 null */
  amount: number | null;
  note: string;
}

const EMPTY_VALUES = new Set(['', '-', '—', '–', '无', '暂无', 'nan', 'none', 'null']);
const UNIT_FACTOR: Record<string, number> = { '万': 10_000, w: 10_000, '千': 1_000, k: 1_000, '元': 1 };

const NUM = String.raw`(\d+(?:,\d{3})*(?:\.\d+)?)`;
const UNIT = String.raw`(万|w|千|k|元)`;
const DASH = String.raw`[-~至—–]`;

const PLAIN_RE = new RegExp(String.raw`^(¥)?\s*${NUM}\s*${UNIT}?$`, 'i');
const RANGE_RE = new RegExp(String.raw`(¥)?\s*${NUM}\s*${UNIT}?\s*${DASH}\s*¥?\s*${NUM}\s*${UNIT}?`, 'i');
const SINGLE_RE = new RegExp(String.raw`(¥)?\s*${NUM}\s*${UNIT}?`, 'gi');

function toYuan(num: string, unit: string | undefined): number {
  const factor = unit ? (UNIT_FACTOR[unit.toLowerCase()] ?? 1) : 1;
  return Math.round(Number(num.replace(/,/g, '')) * factor);
}

export function parseBudget(raw: unknown): ParsedBudget {
  if (raw === null || raw === undefined) return { amount: null, note: '' };
  const original = String(raw).trim();
  // NFKC：全角数字、全角 ¥、全角括号统一成半角，方便识别
  const s = original.normalize('NFKC').trim();
  if (EMPTY_VALUES.has(s.toLowerCase())) return { amount: null, note: '' };

  const plain = PLAIN_RE.exec(s);
  if (plain && (plain[1] || plain[3] || /^\d/.test(s))) {
    return { amount: toYuan(plain[2] as string, plain[3]), note: '' };
  }

  const range = RANGE_RE.exec(s);
  if (range) {
    const unit = range[3] ?? range[5] ?? (range[1] ? '元' : undefined);
    if (unit) return { amount: toYuan(range[2] as string, unit), note: original };
  }

  for (const m of s.matchAll(SINGLE_RE)) {
    const unit = m[3] ?? (m[1] ? '元' : undefined);
    if (unit) return { amount: toYuan(m[2] as string, unit), note: original };
  }

  return { amount: null, note: original };
}

function trimZeros(n: number, digits: number): string {
  return n.toFixed(digits).replace(/\.?0+$/, '');
}

/** 列表和卡片里的写法：“30 万”“1.2 万”“0.5 万” */
export function formatBudgetShort(amount: number | null): string {
  if (amount === null) return '—';
  return `${trimZeros(amount / 10_000, 2)} 万`;
}

/** 详情里的写法：“¥300,000” */
export function formatBudgetFull(amount: number | null): string {
  if (amount === null) return '—';
  return `¥${amount.toLocaleString('en-US')}`;
}
