/**
 * 清宝的接口（规则文档第 16 节）：只有主管理员能用（D14），管理层和销售一律 403，和系统管理的接口一样。
 * 服务器上没配模型密钥时，清宝算没开通：看状态、看历史对话照常，提问返回 503。
 */
import type { Context, Hono } from 'hono';
import { assistantAskSchema, assistantImportSuggestSchema, assistantRenameSchema, confirmDraftSchema, type MutationResult } from '@hc/shared';
import { writeAudit } from '../audit/audit';
import { HttpError } from '../http/errors';
import { currentAuth, requireRole } from '../http/middleware';
import type { AppDeps, AppEnv } from '../http/types';
import { idParam, readJson } from '../http/validate';
import { createOpenAiCompatibleModel, type ChatModel } from './model';
import {
  ask,
  assistantStatus,
  confirmDraft,
  conversationDetail,
  deleteConversation,
  discardDraft,
  importSuggest,
  listConversations,
  renameConversation,
  type AskContext,
  type WriteContext,
} from './service';

export function registerAssistantRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  const { db } = deps;
  const admin = requireRole('super_admin');
  const cfg = deps.config.assistant ?? null;
  const model: ChatModel | null = deps.assistantModel !== undefined ? deps.assistantModel : cfg ? createOpenAiCompatibleModel(cfg) : null;
  // 看截图的模型：可以和对话分开配（16.5）；没单独配就用对话的模型
  const visionModel: ChatModel | null =
    deps.assistantVisionModel !== undefined
      ? deps.assistantVisionModel
      : cfg && cfg.visionModel !== cfg.chatModel
        ? createOpenAiCompatibleModel({ ...cfg, chatModel: cfg.visionModel })
        : model;

  function askContext(c: Context<AppEnv>): AskContext {
    if (!model) throw new HttpError(503, '清宝还没有开通：服务器上没有配置模型密钥');
    const auth = currentAuth(c);
    return { db, model, visionModel: visionModel ?? model, now: deps.now, actor: auth.user, sessionId: auth.sessionId, requestId: c.get('requestId'), ip: c.get('ip') };
  }

  function writeContext(c: Context<AppEnv>): WriteContext {
    const auth = currentAuth(c);
    return { db, now: deps.now(), actor: auth.user, sessionId: auth.sessionId, requestId: c.get('requestId'), ip: c.get('ip') };
  }

  app.get('/api/assistant/status', admin, (c) => c.json(assistantStatus(db, deps.now(), currentAuth(c).user.id, model, cfg)));

  app.get('/api/assistant/conversations', admin, (c) => c.json(listConversations(db, deps.now(), currentAuth(c).user.id)));

  /** 新对话：带着第一个问题建，标题取这个问题；可以附一张截图（截图录入） */
  app.post('/api/assistant/conversations', admin, async (c) => {
    const ctx = askContext(c);
    const { question, image } = await readJson(c, assistantAskSchema);
    const { conversationId } = ask(ctx, null, question, image);
    return c.json(conversationDetail(db, ctx.actor.id, conversationId, deps.now()), 201);
  });

  app.get('/api/assistant/conversations/:id', admin, (c) => c.json(conversationDetail(db, currentAuth(c).user.id, idParam(c), deps.now())));

  app.patch('/api/assistant/conversations/:id', admin, async (c) => {
    const id = idParam(c);
    const { title } = await readJson(c, assistantRenameSchema);
    return c.json(renameConversation(db, currentAuth(c).user.id, id, title));
  });

  app.delete('/api/assistant/conversations/:id', admin, (c) => {
    const id = idParam(c);
    const title = deleteConversation(db, currentAuth(c).user.id, id);
    writeAudit(db, c, deps.now(), { action: 'assistant.conversation_delete', objectType: 'assistant_conversation', objectId: id, objectName: title });
    return c.json({ ok: true } satisfies MutationResult);
  });

  /** 在已有的对话里接着问 */
  app.post('/api/assistant/conversations/:id/messages', admin, async (c) => {
    const id = idParam(c);
    const ctx = askContext(c);
    const { question, image } = await readJson(c, assistantAskSchema);
    ask(ctx, id, question, image);
    return c.json(conversationDetail(db, ctx.actor.id, id, deps.now()), 201);
  });

  /** 确认草稿：按对应的普通功能写入（新增跟进、编辑客户、新建报备），审计里标“经由清宝” */
  app.post('/api/assistant/messages/:id/draft/confirm', admin, async (c) => {
    const id = idParam(c);
    const input = await readJson(c, confirmDraftSchema);
    return c.json(confirmDraft(writeContext(c), id, input));
  });

  /** 放弃草稿：什么都不写 */
  app.post('/api/assistant/messages/:id/draft/discard', admin, (c) => c.json(discardDraft(db, deps.now(), currentAuth(c).user.id, idParam(c))));

  /** 周报导入兜底：把识别不了的地方交给清宝看看，返回建议（要你逐条采纳才算数） */
  app.post('/api/assistant/import-suggest', admin, async (c) => {
    const ctx = askContext(c);
    const { items } = await readJson(c, assistantImportSuggestSchema);
    return c.json({ suggestions: await importSuggest(ctx, items) });
  });
}
