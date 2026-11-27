/** 清宝的接口（规则文档第 16 节）：只有主管理员会调用 */
import { useQuery, type QueryClient } from '@tanstack/react-query';
import type { AssistantConversationDetail, AssistantConversationRow, AssistantStatus } from '@hc/shared';
import { api } from '../api/client';

/** 清宝还在回答时，隔多久刷新一次对话 */
const ANSWERING_REFRESH_MS = 1_500;

/** 开通了没有、本月用量；侧栏据此决定显不显示“清宝” */
export function useAssistantStatus(enabled: boolean) {
  return useQuery({
    queryKey: ['assistant', 'status'],
    queryFn: () => api<AssistantStatus>('/api/assistant/status'),
    enabled,
    staleTime: 60_000,
  });
}

export function useConversations(enabled = true) {
  return useQuery({
    queryKey: ['assistant', 'conversations'],
    queryFn: () => api<AssistantConversationRow[]>('/api/assistant/conversations'),
    enabled,
  });
}

/** 一个对话；清宝还在回答时每 1.5 秒刷新一次，答完就停 */
export function useConversation(id: number | null) {
  return useQuery({
    queryKey: ['assistant', 'conversation', id],
    queryFn: () => api<AssistantConversationDetail>(`/api/assistant/conversations/${id}`),
    enabled: id !== null,
    retry: false,
    refetchInterval: (q) => (q.state.data?.answering ? ANSWERING_REFRESH_MS : false),
  });
}

/** 附带的截图：base64（不带 data: 前缀），截图本身服务器不保存 */
export interface AskImage {
  mediaType: 'image/png' | 'image/jpeg' | 'image/webp';
  data: string;
}

export function createConversation(question: string, image?: AskImage) {
  return api<AssistantConversationDetail>('/api/assistant/conversations', { method: 'POST', body: { question, ...(image ? { image } : {}) } });
}

export function askInConversation(id: number, question: string, image?: AskImage) {
  return api<AssistantConversationDetail>(`/api/assistant/conversations/${id}/messages`, { method: 'POST', body: { question, ...(image ? { image } : {}) } });
}

export function renameConversation(id: number, title: string) {
  return api<AssistantConversationRow>(`/api/assistant/conversations/${id}`, { method: 'PATCH', body: { title } });
}

export function deleteConversation(id: number) {
  return api<{ ok: true }>(`/api/assistant/conversations/${id}`, { method: 'DELETE' });
}

export function refreshConversations(qc: QueryClient) {
  return qc.invalidateQueries({ queryKey: ['assistant', 'conversations'] });
}
