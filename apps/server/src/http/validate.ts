import type { Context } from 'hono';
import type { z } from 'zod';
import { badRequest, fromZodError } from './errors';

/** 读取 JSON 请求体并按 schema 校验；不合格时抛出带字段提示的 400 */
export async function readJson<S extends z.ZodType>(c: Context, schema: S): Promise<z.output<S>> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    throw badRequest('请求内容不是有效的 JSON');
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw fromZodError(parsed.error);
  return parsed.data;
}

/** 路径里的数字 id */
export function idParam(c: Context, name = 'id'): number {
  const id = Number(c.req.param(name));
  if (!Number.isInteger(id) || id <= 0) throw badRequest('编号不对');
  return id;
}
