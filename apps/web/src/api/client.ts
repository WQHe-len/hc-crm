/**
 * 调接口的唯一入口：统一带 Cookie、统一解析错误。
 * 登录失效（401）或必须改密码（403 MUST_CHANGE_PASSWORD）时通知登录守卫重新判断。
 */
import { ERROR_CODES, type ApiErrorBody } from '@hc/shared';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
    readonly fields?: Record<string, string>,
  ) {
    super(message);
  }
}

type Listener = () => void;
const authListeners = new Set<Listener>();

/** 订阅“登录状态可能变了”的通知，返回取消订阅的函数 */
export function onAuthChange(listener: Listener): () => void {
  authListeners.add(listener);
  return () => authListeners.delete(listener);
}

export async function api<T>(path: string, options: { method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; body?: unknown } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: options.method ?? 'GET',
      credentials: 'same-origin',
      ...(options.body !== undefined
        ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(options.body) }
        : {}),
    });
  } catch {
    throw new ApiError(0, '连不上服务器，检查一下网络再试');
  }
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const body = (data ?? {}) as Partial<ApiErrorBody>;
    const error = new ApiError(res.status, body.error ?? `请求失败（${res.status}）`, body.code, body.fields);
    // 登录请求和读取当前账号的请求本身不再通知：登录守卫收到通知后正是去重新读取当前账号，
    // 如果它失败了又通知，就会无限循环地请求下去
    const isAuthProbe = path === '/api/auth/login' || path === '/api/me';
    if (!isAuthProbe && (body.code === ERROR_CODES.UNAUTHENTICATED || body.code === ERROR_CODES.MUST_CHANGE_PASSWORD)) {
      authListeners.forEach((l) => l());
    }
    throw error;
  }
  return data as T;
}

async function failure(res: Response, path: string): Promise<ApiError> {
  let body: Partial<ApiErrorBody> = {};
  try {
    body = (await res.json()) as Partial<ApiErrorBody>;
  } catch {
    body = {};
  }
  if (path !== '/api/me' && (body.code === ERROR_CODES.UNAUTHENTICATED || body.code === ERROR_CODES.MUST_CHANGE_PASSWORD)) {
    authListeners.forEach((l) => l());
  }
  return new ApiError(res.status, body.error ?? `请求失败（${res.status}）`, body.code, body.fields);
}

/** 上传文件（导入）：multipart，选项放在 options 字段里 */
export async function apiUpload<T>(path: string, file: File, options: unknown): Promise<T> {
  const form = new FormData();
  form.append('file', file);
  form.append('options', JSON.stringify(options));
  let res: Response;
  try {
    res = await fetch(path, { method: 'POST', credentials: 'same-origin', body: form });
  } catch {
    throw new ApiError(0, '连不上服务器，检查一下网络再试');
  }
  if (!res.ok) throw await failure(res, path);
  return (await res.json()) as T;
}

/** 下载文件（导出）：先拿到文件再保存，出错时能提示原因，不会跳到一个报错页面 */
export async function downloadFile(path: string): Promise<void> {
  let res: Response;
  try {
    res = await fetch(path, { credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, '连不上服务器，检查一下网络再试');
  }
  if (!res.ok) throw await failure(res, path);
  const disposition = res.headers.get('content-disposition') ?? '';
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
  const name = encoded ? decodeURIComponent(encoded) : 'export';
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** 把接口返回的字段错误和表单校验错误统一成 { 字段: 提示 } */
export function fieldErrorsOf(err: unknown): Record<string, string> {
  return err instanceof ApiError && err.fields ? err.fields : {};
}

export function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : '出错了，请稍后再试';
}
