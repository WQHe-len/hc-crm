/**
 * 导入和导出的接口（规则文档第 5 节、12 节）。
 * 导入分两步：预览（不写库）→ 确认（重新解析同一个文件，带上预览里的决定，一次性写入）。
 * 文件不在服务器上暂存，两步都上传同一个文件，服务器重启也不影响。
 */
import type { Context, Hono } from 'hono';
import { beijingDate, exportQuerySchema, importOptionsSchema, type ExportKind, type ImportOptions, type ImportOutcome } from '@hc/shared';
import { writeAudit } from '../audit/audit';
import { badRequest, fromZodError } from '../http/errors';
import { currentAuth } from '../http/middleware';
import type { AppDeps, AppEnv } from '../http/types';
import { applyImport } from './apply';
import { customersTable, followupsTable, templateXlsx, toCsv, toXlsx, weeklyTable } from './export';
import { parseSheet } from './parse';
import { planImport } from './plan';
import { MAX_FILE_BYTES, readSheet } from './read';

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
/** 真的写进库里的几种结果（新建、追加动向、续报、开冲突单、新建并开疑似单） */
const WRITTEN: ReadonlySet<ImportOutcome> = new Set(['new', 'existing', 'renew', 'conflict', 'similar']);

async function readUpload(c: Context<AppEnv>): Promise<{ fileName: string; bytes: Uint8Array; options: ImportOptions }> {
  let body: Record<string, unknown>;
  try {
    body = await c.req.parseBody();
  } catch {
    throw badRequest('上传的内容不对，请重新选择文件');
  }
  const file = body.file;
  if (!(file instanceof File)) throw badRequest('请选择要导入的文件');
  if (file.size > MAX_FILE_BYTES) throw badRequest('文件太大了，单个文件不能超过 10MB');
  let raw: unknown = {};
  if (typeof body.options === 'string' && body.options.trim()) {
    try {
      raw = JSON.parse(body.options);
    } catch {
      throw badRequest('导入选项的格式不对');
    }
  }
  const parsed = importOptionsSchema.safeParse(raw);
  if (!parsed.success) throw fromZodError(parsed.error);
  return { fileName: file.name, bytes: new Uint8Array(await file.arrayBuffer()), options: parsed.data };
}

function download(c: Context<AppEnv>, bytes: Uint8Array, fileName: string, type: string) {
  return c.body(bytes as unknown as ArrayBuffer, 200, {
    'Content-Type': type,
    'Content-Disposition': `attachment; filename="export"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    'Cache-Control': 'no-store',
  });
}

const EXPORT_NAMES: Record<ExportKind, string> = { customers: '客户列表', followups: '跟进明细', weekly: '周报' };

export function registerImportRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const { db } = deps;

  async function prepare(c: Context<AppEnv>) {
    const { fileName, bytes, options } = await readUpload(c);
    const now = deps.now();
    const rows = await readSheet(fileName, bytes);
    const sheet = parseSheet(rows, { today: beijingDate(now), ...(options.year ? { year: options.year } : {}) });
    return { now, fileName, options, plan: planImport(db, now, currentAuth(c).user, sheet, options, fileName) };
  }

  app.post('/api/import/preview', async (c) => {
    const { plan } = await prepare(c);
    return c.json(plan.preview);
  });

  app.post('/api/import/commit', async (c) => {
    const { now, fileName, options, plan } = await prepare(c);
    const result = applyImport(db, now, currentAuth(c).user, plan, options);
    // 采纳了清宝建议、而且真的写进去了的行（16.4）
    const assistantRows = result.rows.filter((r) => options.decisions[r.key]?.viaAssistant && WRITTEN.has(r.outcome)).length;
    // 记一条审计，带逐行结果（5.2）
    writeAudit(db, c, now, {
      action: 'import.commit',
      objectType: 'import',
      objectName: fileName,
      detail: {
        kind: plan.sheet.kind,
        summary: result.summary,
        ignored: result.ignored,
        aliasesSaved: result.aliasesSaved,
        ...(assistantRows > 0 ? { assistantRows } : {}),
        rows: result.rows.map((r) => ({ rowNos: r.rowNos, customer: r.customerName, outcome: r.outcome, message: r.message })),
      },
    });
    for (const ch of result.customerChanges) {
      writeAudit(db, c, now, { action: 'customer.update', objectType: 'customer', objectId: ch.id, objectName: ch.name, detail: { ...ch.changes, reason: '导入' } });
    }
    const { customerChanges: _changes, ...response } = result;
    return c.json(response);
  });

  app.get('/api/import/template', async (c) => download(c, await templateXlsx(), '报备导入模板.xlsx', XLSX_TYPE));

  app.get('/api/export/:kind', async (c) => {
    const kind = c.req.param('kind') as ExportKind;
    if (!(kind in EXPORT_NAMES)) throw badRequest('没有这种导出');
    const parsed = exportQuerySchema.safeParse(c.req.query());
    if (!parsed.success) throw fromZodError(parsed.error);
    const query = parsed.data;
    const now = deps.now();
    const actor = currentAuth(c).user;
    const table = kind === 'customers' ? customersTable(db, now, actor, query) : kind === 'followups' ? followupsTable(db, now, actor, query) : weeklyTable(db, now, actor, query);
    // 周报一律导 Excel（每周一列、单元格里有换行）
    const format = kind === 'weekly' ? 'xlsx' : query.format;
    const { format: _f, page: _p, pageSize: _ps, ...filters } = query;
    writeAudit(db, c, now, {
      action: `export.${kind}`,
      objectType: 'export',
      objectName: EXPORT_NAMES[kind],
      detail: { format, rows: table.rows.length, filters },
    });
    const name = `${EXPORT_NAMES[kind]}-${beijingDate(now)}.${format}`;
    return format === 'csv' ? download(c, toCsv(table), name, 'text/csv; charset=utf-8') : download(c, await toXlsx(table), name, XLSX_TYPE);
  });
}
