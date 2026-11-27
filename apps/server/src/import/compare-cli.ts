/**
 * 新旧系统周报解析对照（规则文档 15 节“导入对照”）。在你自己的电脑上运行，不连任何数据库、不写任何数据。
 *
 *   pnpm --filter @hc/server compare-import <周报.xlsx> [--old-repo <旧系统目录>] [--details]
 *
 * - 新系统：用和导入完全一样的识别规则解析（销售按表格原文比；状态用 7 个内置状态加“待签约”）。
 * - 旧系统：从旧仓库的 app/followups.py 里只抽出解析用的那几个函数执行（不启动旧系统、不碰旧数据库），需要本机有 python3、pandas、openpyxl。
 * - 默认只输出条数和差异类型，不输出客户名、销售名和单元格内容，可以放心发给别人看。
 * - 加 --details 会逐行列出差异（包含客户名），只在你自己的电脑上看，不要发出去。
 */
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { BUILTIN_STATUSES, beijingDate, normalizeName, parseBudget, type StatusRow } from '@hc/shared';
import { parseSheet, type ParsedRow } from './parse';
import { mapStatus } from './plan';
import { readSheet } from './read';

const CUSTOM_STATUS: StatusRow = { key: 'custom_daiqianyue', label: '待签约', terminal: false, defaultThresholdWeeks: 2, sortOrder: 50, tone: 'custom-1', builtin: false };
const STATUSES: StatusRow[] = [...BUILTIN_STATUSES.map((s) => ({ ...s })), CUSTOM_STATUS];

interface V1Row {
  customer: string;
  salesperson: string;
  status_key: string | null;
  amount: number | null;
  note: string;
  periods: Array<{ start: string; note: string }>;
  rowNo: number;
}

/** 只抽出旧系统解析周报的函数来执行：不 import 旧系统的模块，所以不需要它的依赖和数据库 */
const PYTHON = String.raw`
import ast, json, re, sys
from io import BytesIO
from datetime import date, timedelta
from typing import Optional

repo, xlsx_path, labels_json = sys.argv[1], sys.argv[2], sys.argv[3]
src = open(repo + "/app/followups.py", encoding="utf-8").read()
tree = ast.parse(src)
funcs = {"_normalize_name", "_clean_price", "_clean_budget_note", "_clean_cell", "_week_from_header", "_map_status", "_parse_excel"}
consts = {"_WEEK_COL_RE", "_EMPTY_NOTES"}
body = []
for node in tree.body:
    if isinstance(node, ast.FunctionDef) and node.name in funcs:
        body.append(node)
    elif isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id in consts for t in node.targets):
        body.append(node)

class HTTPException(Exception):
    def __init__(self, status_code, detail=""):
        super().__init__(detail)
        self.detail = detail

ns = {"re": re, "BytesIO": BytesIO, "date": date, "timedelta": timedelta, "Optional": Optional, "HTTPException": HTTPException}
exec(compile(ast.Module(body=body, type_ignores=[]), "v1_followups", "exec"), ns)
labels = json.loads(labels_json)
try:
    rows, week_cols = ns["_parse_excel"](open(xlsx_path, "rb").read(), labels, set(labels.values()))
except HTTPException as e:
    print(json.dumps({"error": e.detail}, ensure_ascii=False))
    sys.exit(0)
out = []
for r in rows:
    out.append({
        "customer": r["customer_name"],
        "salesperson": r["salesperson"],
        "status_key": r.get("status_key"),
        "amount": r.get("media_price"),
        "note": r.get("budget_note") or "",
        "periods": [{"start": p["period_start"], "note": p.get("note") or ""} for p in r.get("periods", []) if p.get("note")],
        "rowNo": int(r.get("row_no") or 0),
    })
print(json.dumps({"rows": out}, ensure_ascii=False))
`;

function runV1(oldRepo: string, file: string): V1Row[] {
  const labels = Object.fromEntries(STATUSES.map((s) => [s.label, s.key]));
  const res = spawnSync('python3', ['-', oldRepo, file, JSON.stringify(labels)], { input: PYTHON, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (res.error) throw new Error(`运行 python3 失败：${res.error.message}`);
  if (res.status !== 0) throw new Error(`旧系统解析出错：\n${res.stderr.trim().split('\n').slice(-3).join('\n')}`);
  const data = JSON.parse(res.stdout) as { rows?: V1Row[]; error?: string };
  if (data.error) throw new Error(`旧系统没能识别这份表：${data.error}`);
  return data.rows ?? [];
}

const keyOf = (customer: string, salesperson: string) => `${normalizeName(customer)}|${salesperson.trim()}`;

class Counter {
  private map = new Map<string, number>();
  add(label: string) {
    this.map.set(label, (this.map.get(label) ?? 0) + 1);
  }
  get total() {
    return [...this.map.values()].reduce((a, b) => a + b, 0);
  }
  lines(indent = '    ') {
    return [...this.map.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${indent}${k}：${v} 行`);
  }
}

function budgetCategory(raw: string, v1: number | null, v2: number | null): string {
  const s = raw.normalize('NFKC');
  if (/\d\s*[-~至—–]\s*\d/.test(s)) return '区间写法（旧版取上限，新版取下限并保留原文）';
  if (/[/／]\s*(周|月|年|天|期|次)/.test(s)) return '频率写法（如“/周”，新版取单次金额并保留原文）';
  if (v1 === null && v2 !== null) return '旧版没认出金额，新版认出来了';
  if (v1 !== null && v2 === null) return '旧版当成金额，新版不当金额（比如“Q4”“12月”）';
  return '其他写法';
}

async function main() {
  const args = process.argv.slice(2);
  const file = args.find((a) => !a.startsWith('--'));
  const details = args.includes('--details');
  const repoIdx = args.indexOf('--old-repo');
  const oldRepo = repoIdx >= 0 ? (args[repoIdx + 1] ?? '') : path.resolve(process.cwd(), '../../../客户工作台');
  if (!file) {
    console.log('用法：pnpm --filter @hc/server compare-import <周报.xlsx> [--old-repo <旧系统目录>] [--details]');
    process.exit(1);
  }
  const abs = path.resolve(process.cwd(), file);
  const today = beijingDate(new Date());

  const sheet = parseSheet(await readSheet(path.basename(abs), new Uint8Array(await readFile(abs))), { today });
  const v2 = new Map<string, ParsedRow>(sheet.rows.map((r) => [keyOf(r.customerName, r.salespersonText), r]));
  const v1Rows = runV1(path.resolve(oldRepo), abs);
  const v1 = new Map(v1Rows.map((r) => [keyOf(r.customer, r.salesperson), r]));

  const onlyV1 = [...v1.keys()].filter((k) => !v2.has(k));
  const onlyV2 = [...v2.keys()].filter((k) => !v1.has(k));
  const both = [...v2.keys()].filter((k) => v1.has(k));
  const status = new Counter();
  const amount = new Counter();
  const note = new Counter();
  const weekCount = new Counter();
  const weekDates = new Counter();
  const weekNotes = new Counter();
  const unrecognized = new Counter();
  const detailLines: string[] = [];

  for (const k of both) {
    const a = v1.get(k) as V1Row;
    const b = v2.get(k) as ParsedRow;
    const diffs: string[] = [];
    const st = b.statusRaw ? mapStatus(b.statusRaw, STATUSES) : null;
    if (b.statusRaw && !st) unrecognized.add(details ? `“${b.statusRaw}”` : '（加 --details 看具体写法）');
    if ((a.status_key ?? null) !== (st?.key ?? null)) {
      const label = (key: string | null) => (key ? (STATUSES.find((s) => s.key === key)?.label ?? key) : '没识别');
      status.add(`旧版：${label(a.status_key)} → 新版：${label(st?.key ?? null)}`);
      diffs.push(`状态 ${label(a.status_key)} → ${label(st?.key ?? null)}`);
    }
    const budget = parseBudget(b.budgetRaw);
    const v1Amount = a.amount === null ? null : Math.round(a.amount);
    if (v1Amount !== budget.amount) {
      amount.add(budgetCategory(b.budgetRaw, v1Amount, budget.amount));
      diffs.push(`预算金额 ${v1Amount ?? '空'} → ${budget.amount ?? '空'}`);
    }
    if (a.note !== budget.note) {
      note.add(
        budget.note === b.budgetRaw.normalize('NFKC').trim()
          ? '新版完整保留了原文（区间、频率、带说明的写法）'
          : budget.note === '' && v1Amount === budget.amount
            ? '旧版把金额本身也记进了备注，新版不重复记'
            : '其他',
      );
      diffs.push(`预算备注 “${a.note}” → “${budget.note}”`);
    }
    if (a.periods.length !== b.periods.length) {
      weekCount.add(a.periods.length > b.periods.length ? '旧版多' : '新版多');
      diffs.push(`周数 ${a.periods.length} → ${b.periods.length}`);
    }
    const aStarts = a.periods.map((p) => p.start).join(',');
    const bStarts = b.periods.map((p) => p.periodStart).join(',');
    if (aStarts !== bStarts) {
      weekDates.add('周一日期不一样');
      diffs.push(`周一 ${aStarts} → ${bStarts}`);
    }
    const aNotes = new Map(a.periods.map((p) => [p.start, p.note]));
    const changed = b.periods.filter((p) => aNotes.has(p.periodStart) && aNotes.get(p.periodStart) !== p.note).length;
    if (changed > 0) {
      weekNotes.add('同一周的动向文字不一样');
      diffs.push(`${changed} 周动向文字不一样`);
    }
    if (details && diffs.length > 0) detailLines.push(`  第 ${b.rowNos.join('、')} 行 ${b.customerName}（${b.salespersonText}）：${diffs.join('；')}`);
  }

  const out: string[] = [];
  out.push(`周报对照（${today}，只统计条数，不含客户信息）`);
  out.push(`  新版：表头在第 ${sheet.headerRow} 行，${sheet.weeks.length} 个周列（${sheet.year ?? '—'} 年），识别出 ${sheet.rows.length} 个客户行；按规则忽略 ${sheet.ignored} 行（讨论、应援）；跳过 ${sheet.skipped.length} 行`);
  for (const [reason, n] of Object.entries(sheet.skipped.reduce<Record<string, number>>((m, s) => ({ ...m, [s.reason]: (m[s.reason] ?? 0) + 1 }), {}))) {
    out.push(`    跳过原因“${reason}”：${n} 行`);
  }
  out.push(`  旧版：识别出 ${v1Rows.length} 个客户行`);
  out.push(`  两边都有：${both.length} 行；只在旧版：${onlyV1.length} 行；只在新版：${onlyV2.length} 行`);
  const section = (title: string, c: Counter) => {
    out.push(`  ${title}不一样：${c.total} 行`);
    out.push(...c.lines());
  };
  section('状态', status);
  section('预算金额', amount);
  section('预算备注', note);
  section('周数', weekCount);
  section('周一日期', weekDates);
  section('动向文字', weekNotes);
  out.push(`  推进情况对不上状态（新版照样导入，只是不写状态）：${unrecognized.total} 行`);
  if (details) out.push(...unrecognized.lines());
  if (details) {
    out.push('', '逐行差异（含客户名，只在本机查看，不要发出去）：', ...detailLines);
    if (onlyV1.length) out.push('  只在旧版：', ...onlyV1.map((k) => `    ${k}`));
    if (onlyV2.length) out.push('  只在新版：', ...onlyV2.map((k) => `    ${k}`));
  }
  console.log(out.join('\n'));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
