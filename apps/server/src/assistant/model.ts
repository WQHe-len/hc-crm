/**
 * 清宝连接的大模型（规则文档 16.5）。
 *
 * 用的是“对话补全”接口格式（国内几家主流服务都支持），换服务商只改 .env 里的地址、密钥和模型名，不改代码。
 * 模型服务繁忙（429）、偶尔出错（5xx）、网络断了或太久没回应，隔几秒自动重试；还不行就告诉主管理员“暂时不可用”，
 * 平台其他功能照常（16.3 第 7 条）。密钥只放在请求头里，不写进日志、不写进数据库。
 */
import type { AssistantConfig } from '../config';

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

/** 用户消息的内容：纯文字，或者文字加图片（看截图时用） */
export type UserContent = string | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }>;

export type ChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: UserContent }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

export interface ToolDef {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface ChatReply {
  content: string;
  toolCalls: ToolCall[];
  promptTokens: number;
  completionTokens: number;
  finishReason: string | null;
}

export interface ChatModel {
  /** 用的哪个模型，显示在系统管理里 */
  readonly name: string;
  /**
   * deadlineMs：连重试在内最多等多久。页面同步等结果的请求（比如周报导入兜底）要用，
   * 免得超过反向代理的 120 秒、页面只拿到一个看不懂的 504。
   */
  chat(input: { messages: ChatMessage[]; tools?: ToolDef[]; maxTokens?: number; deadlineMs?: number }): Promise<ChatReply>;
}

export type ModelErrorKind = 'busy' | 'auth' | 'quota' | 'timeout' | 'network' | 'blocked' | 'bad_response';

/** 给主管理员看的说明：发生了什么、下一步做什么 */
const ERROR_TEXT: Record<ModelErrorKind, string> = {
  busy: '模型服务正忙，清宝暂时不可用，请稍后再试',
  auth: '模型服务的密钥不对或已经失效，请检查服务器上 .env 里的 ASSISTANT_API_KEY',
  quota: '模型服务的余额或额度用完了，请到服务商那里充值后再试',
  timeout: '模型服务太久没有回应，请稍后再试',
  network: '连不上模型服务，请检查服务器的网络',
  blocked: '模型服务商的内容审核拦下了这次回答（问题、客户名称或查到的资料里可能有被它当成敏感的词），换个说法再试',
  bad_response: '模型服务返回的内容看不懂，请稍后再试',
};

export class ModelError extends Error {
  constructor(
    readonly kind: ModelErrorKind,
    /** 技术细节（状态码和返回内容的开头），只写服务器日志 */
    readonly detail: string,
  ) {
    super(ERROR_TEXT[kind]);
  }
}

/** 重试也没用的错误（密钥、额度、返回格式），直接停 */
const RETRYABLE: ReadonlySet<ModelErrorKind> = new Set(['busy', 'timeout', 'network']);

export interface ModelOptions {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** 单次请求最多等多久 */
  timeoutMs?: number;
  /** 每次重试前等多久；默认重试三次，分别等 3 秒、8 秒、15 秒（免费模型高峰期常常要排队） */
  retryDelaysMs?: readonly number[];
  /** 现在的毫秒数；测试里换成假的时钟 */
  now?: () => number;
}

export function createOpenAiCompatibleModel(
  cfg: Pick<AssistantConfig, 'baseUrl' | 'apiKey' | 'chatModel'>,
  options: ModelOptions = {},
): ChatModel {
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const timeoutMs = options.timeoutMs ?? 120_000;
  const retryDelays = options.retryDelaysMs ?? [3_000, 8_000, 15_000];
  const now = options.now ?? Date.now;

  async function once(body: string, waitMs: number): Promise<ChatReply> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), waitMs);
    let status: number;
    let text: string;
    try {
      const res = await fetchImpl(`${cfg.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${cfg.apiKey}`, 'Content-Type': 'application/json' },
        body,
        signal: controller.signal,
      });
      status = res.status;
      text = await res.text();
    } catch (err) {
      throw new ModelError(controller.signal.aborted ? 'timeout' : 'network', (err as Error).message);
    } finally {
      clearTimeout(timer);
    }
    if (status < 200 || status >= 300) throw classify(status, text);
    return parseReply(text);
  }

  return {
    name: cfg.chatModel,
    async chat({ messages, tools, maxTokens, deadlineMs }) {
      const body = JSON.stringify({
        model: cfg.chatModel,
        messages,
        ...(tools && tools.length > 0 ? { tools, tool_choice: 'auto' } : {}),
        max_tokens: maxTokens ?? 8192,
      });
      const deadline = deadlineMs === undefined ? Infinity : now() + deadlineMs;
      let lastError: ModelError | undefined;
      for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
        if (attempt > 0) {
          const delay = retryDelays[attempt - 1] ?? 0;
          // 等完这一下就超过限定时间了：不再重试，直接告诉页面
          if (now() + delay >= deadline) break;
          await sleep(delay);
        }
        const left = deadline - now();
        if (left <= 0) break;
        try {
          return await once(body, Math.min(timeoutMs, left));
        } catch (err) {
          if (!(err instanceof ModelError)) throw err;
          lastError = err;
          if (!RETRYABLE.has(err.kind)) break;
        }
      }
      throw lastError ?? new ModelError('timeout', '超过了限定的时间，没有发出请求');
    },
  };
}

/** 按状态码和返回内容判断是哪一类错误 */
export function classify(status: number, body: string): ModelError {
  const detail = `HTTP ${status}: ${body.slice(0, 300)}`;
  if (status === 401 || status === 403) return new ModelError('auth', detail);
  // 有的服务商额度用完也回 429，先看返回内容里有没有“余额、欠费、额度”这类字
  if (status === 402 || /余额|欠费|额度|quota|insufficient|balance|arrears/i.test(body)) return new ModelError('quota', detail);
  if (status === 408) return new ModelError('timeout', detail);
  // 服务商的内容审核拦下了（智谱是 1301）：同样的内容再发还会被拦，不重试
  if (/contentFilter|"1301"|敏感内容|不安全/.test(body)) return new ModelError('blocked', detail);
  if (status === 429 || status >= 500) return new ModelError('busy', detail);
  return new ModelError('bad_response', detail);
}

function isToolCall(v: unknown): v is ToolCall {
  if (typeof v !== 'object' || v === null) return false;
  const call = v as { id?: unknown; function?: { name?: unknown; arguments?: unknown } };
  return typeof call.id === 'string' && typeof call.function?.name === 'string' && typeof call.function.arguments === 'string';
}

export function parseReply(text: string): ChatReply {
  let data: {
    choices?: Array<{ message?: { content?: unknown; tool_calls?: unknown }; finish_reason?: string | null }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  try {
    data = JSON.parse(text);
  } catch {
    throw new ModelError('bad_response', text.slice(0, 300));
  }
  const choice = data.choices?.[0];
  const message = choice?.message;
  if (!message) throw new ModelError('bad_response', text.slice(0, 300));
  const toolCalls = Array.isArray(message.tool_calls)
    ? message.tool_calls.filter(isToolCall).map((c) => ({ id: c.id, type: 'function' as const, function: { name: c.function.name, arguments: c.function.arguments } }))
    : [];
  return {
    content: typeof message.content === 'string' ? message.content : '',
    toolCalls,
    promptTokens: data.usage?.prompt_tokens ?? 0,
    completionTokens: data.usage?.completion_tokens ?? 0,
    finishReason: choice?.finish_reason ?? null,
  };
}
