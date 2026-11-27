/**
 * 演示周报（规则文档 13 节：演示库用虚构的演示周报一键生成）。里面的客户、销售、动向全是编的。
 *
 *   pnpm --filter @hc/server demo:weekly
 *
 * 在数据库同一个目录（data/）下生成“演示周报.xlsx”。版式照现在的周报：开头一行标题、一行空行，
 * 表头是“销售 / 客户/项目 / 推进情况 / 预算”，后面每周一列；销售列是合并单元格；
 * 还特意放了几种要处理的情况：简称（航哥）、对不上的销售、撞单、名字相近、按规则忽略的“讨论”“应援”、各种预算写法。
 */
import path from 'node:path';
import { writeFile } from 'node:fs/promises';
import ExcelJS from 'exceljs';
import { addDays, beijingDate, mondayOf, type IsoDate } from '@hc/shared';

interface DemoRow {
  customer: string;
  status: string;
  budget: string;
  /** 第几周之前（0 是本周）→ 动向 */
  notes: Record<number, string>;
}

const GROUPS: Array<{ sales: string; rows: DemoRow[] }> = [
  {
    sales: '陈静',
    rows: [
      { customer: '星河文旅集团有限公司', status: '持续跟进中', budget: '30万', notes: { 0: '方案定稿，等客户签字', 2: '第二轮报价' } },
      { customer: '澜山咖啡', status: '重点跟进', budget: '30-50万', notes: { 0: '约了下周三提案', 1: '确认了预算范围', 3: '第一次拜访' } },
      { customer: '白鹭文创', status: '等待回复', budget: '8万', notes: { 1: '发了案例集' } },
    ],
  },
  {
    sales: '航哥',
    rows: [
      { customer: '云帆传媒科技有限公司', status: '已签约', budget: '20万', notes: { 0: '合同已回签' } },
      { customer: '青禾教育', status: '持续跟进', budget: '待定', notes: { 0: '对接了市场部' } },
      { customer: '晨光户外运动', status: '看情况', budget: 'Q4', notes: { 2: '展会上加了微信' } },
    ],
  },
  {
    sales: '林悦',
    rows: [
      { customer: '远山贸易', status: '持续跟进', budget: '2.4万/周', notes: { 0: '寄了样刊', 4: '电话沟通' } },
      { customer: '白鹭文创工作室', status: '', budget: '-', notes: { 1: '朋友介绍' } },
    ],
  },
  { sales: '王磊', rows: [{ customer: '新桥置业', status: '重点推进', budget: '¥5000', notes: { 0: '初次接触' } }] },
  { sales: '讨论', rows: [{ customer: '某品牌联合活动', status: '', budget: '', notes: { 0: '待分配' } }] },
  { sales: '陈静', rows: [{ customer: '应援', status: '', budget: '', notes: { 0: '演唱会应援' } }] },
];

const WEEKS = 6;

/** 周列的表头：周一到周五，最后一列带“本周进展”，比如“11.16-11.20本周进展” */
function weekHeader(monday: IsoDate, isThisWeek: boolean): string {
  const md = (d: IsoDate) => `${Number(d.slice(5, 7))}.${Number(d.slice(8, 10))}`;
  return `${md(monday)}-${md(addDays(monday, 4))}${isThisWeek ? '本周进展' : ''}`;
}

/** 生成表格的每一行（合并单元格的销售只写在第一行） */
export function demoWeeklyRows(today: IsoDate): Array<Array<string | null>> {
  const thisMonday = mondayOf(today);
  const mondays = Array.from({ length: WEEKS }, (_, k) => addDays(thisMonday, -7 * (WEEKS - 1 - k)));
  const rows: Array<Array<string | null>> = [
    ['桦澄传媒 销售周报（演示数据，全部虚构）'],
    [],
    ['销售', '客户/项目', '推进情况', '预算', ...mondays.map((m, i) => weekHeader(m, i === WEEKS - 1))],
  ];
  for (const g of GROUPS) {
    g.rows.forEach((r, i) => {
      rows.push([i === 0 ? g.sales : null, r.customer, r.status || null, r.budget || null, ...mondays.map((_, k) => r.notes[WEEKS - 1 - k] ?? null)]);
    });
  }
  return rows;
}

export async function demoWeeklyXlsx(today: IsoDate): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('周报');
  const rows = demoWeeklyRows(today);
  rows.forEach((r) => sheet.addRow(r));
  // 销售列合并单元格（和真实周报一样）
  let row = 4;
  for (const g of GROUPS) {
    if (g.rows.length > 1) sheet.mergeCells(row, 1, row + g.rows.length - 1, 1);
    row += g.rows.length;
  }
  sheet.getRow(3).font = { bold: true };
  sheet.columns.forEach((c, i) => {
    c.width = i === 1 ? 24 : i < 4 ? 12 : 22;
  });
  return new Uint8Array((await workbook.xlsx.writeBuffer()) as ArrayBuffer);
}

async function main() {
  const { loadConfig } = await import('../config');
  const config = loadConfig();
  if (config.env === 'production') throw new Error('生产环境不生成演示周报');
  const file = path.join(path.dirname(config.dbPath), '演示周报.xlsx');
  await writeFile(file, await demoWeeklyXlsx(beijingDate(new Date())));
  console.log(`演示周报已生成：${file}`);
}

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
