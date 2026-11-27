/**
 * Python difflib.SequenceMatcher(None, a, b).ratio() 的移植。
 *
 * 旧系统算客户名相似度用的就是它。这里照搬算法（不设 isjunk，保留 autojunk 规则），
 * 保证同一对名字在新旧系统里算出同样的分数；按 Unicode 码点比较，和 Python 字符串一致。
 * 对照数据见 test/fixtures/v1-parity.json。
 */

type Match = readonly [i: number, j: number, size: number];

export function sequenceRatio(a: string, b: string): number {
  const seqA = Array.from(a);
  const seqB = Array.from(b);
  const length = seqA.length + seqB.length;
  if (length === 0) return 1;
  return (2 * totalMatched(seqA, seqB)) / length;
}

function buildIndex(seqB: string[]): Map<string, number[]> {
  const b2j = new Map<string, number[]>();
  seqB.forEach((ch, j) => {
    const list = b2j.get(ch);
    if (list) list.push(j);
    else b2j.set(ch, [j]);
  });
  // autojunk：b 长度 ≥ 200 时，出现过于频繁的元素不参与匹配（客户名用不到，照搬以求一致）
  const n = seqB.length;
  if (n >= 200) {
    const ntest = Math.floor(n / 100) + 1;
    for (const [ch, idxs] of b2j) {
      if (idxs.length > ntest) b2j.delete(ch);
    }
  }
  return b2j;
}

function findLongestMatch(
  a: string[],
  b: string[],
  b2j: Map<string, number[]>,
  alo: number,
  ahi: number,
  blo: number,
  bhi: number,
): Match {
  let besti = alo;
  let bestj = blo;
  let bestsize = 0;
  let j2len = new Map<number, number>();
  for (let i = alo; i < ahi; i++) {
    const next = new Map<number, number>();
    for (const j of b2j.get(a[i] as string) ?? []) {
      if (j < blo) continue;
      if (j >= bhi) break;
      const k = (j2len.get(j - 1) ?? 0) + 1;
      next.set(j, k);
      if (k > bestsize) {
        besti = i - k + 1;
        bestj = j - k + 1;
        bestsize = k;
      }
    }
    j2len = next;
  }
  // 和 Python 一样，把匹配块向两边扩展到相等的元素（只在 autojunk 删过元素时才会发生）
  while (besti > alo && bestj > blo && a[besti - 1] === b[bestj - 1]) {
    besti -= 1;
    bestj -= 1;
    bestsize += 1;
  }
  while (besti + bestsize < ahi && bestj + bestsize < bhi && a[besti + bestsize] === b[bestj + bestsize]) {
    bestsize += 1;
  }
  return [besti, bestj, bestsize];
}

function totalMatched(a: string[], b: string[]): number {
  const b2j = buildIndex(b);
  const queue: Array<[number, number, number, number]> = [[0, a.length, 0, b.length]];
  let total = 0;
  while (queue.length > 0) {
    const [alo, ahi, blo, bhi] = queue.pop() as [number, number, number, number];
    const [i, j, k] = findLongestMatch(a, b, b2j, alo, ahi, blo, bhi);
    if (k > 0) {
      total += k;
      if (alo < i && blo < j) queue.push([alo, i, blo, j]);
      if (i + k < ahi && j + k < bhi) queue.push([i + k, ahi, j + k, bhi]);
    }
  }
  return total;
}
