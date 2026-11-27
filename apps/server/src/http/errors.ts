import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { ZodError } from 'zod';
import { ERROR_CODES } from '@hc/shared';

/** 业务里主动抛出的错误：状态码 + 给用户看的中文提示 */
export class HttpError extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    message: string,
    readonly code?: string,
    readonly fields?: Record<string, string>,
    readonly headers?: Record<string, string>,
  ) {
    super(message);
  }
}

export const badRequest = (message: string, fields?: Record<string, string>) => new HttpError(400, message, undefined, fields);
export const unauthorized = (message = '请先登录') => new HttpError(401, message, ERROR_CODES.UNAUTHENTICATED);
export const forbidden = (message = '没有权限做这件事') => new HttpError(403, message);
export const notFound = (message = '不存在') => new HttpError(404, message);
export const conflict = (message: string, fields?: Record<string, string>) => new HttpError(409, message, undefined, fields);
export const tooManyRequests = (retryAfterSeconds: number, message = '尝试过于频繁，请稍后再试') =>
  new HttpError(429, message, undefined, undefined, { 'Retry-After': String(retryAfterSeconds) });

/** 校验失败：第一条提示放在 error，每个字段的提示放在 fields */
export function fromZodError(err: ZodError): HttpError {
  const fields: Record<string, string> = {};
  for (const issue of err.issues) {
    const key = issue.path.join('.') || '_';
    if (!(key in fields)) fields[key] = issue.message;
  }
  return badRequest(err.issues[0]?.message ?? '填写的内容不对', fields);
}
