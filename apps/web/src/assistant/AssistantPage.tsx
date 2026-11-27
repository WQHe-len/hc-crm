/**
 * 清宝的对话页（规则文档 16.6）：内容区左栏是对话列表（可以收起），右栏是对话区。
 * - 网址里带 ?conv=对话编号：刷新、关掉再打开都回到这个对话（D18）；?c= 照常打开客户详情抽屉，对话不关。
 * - 别的页面跳过来时带 ?ask=问题（比如裁定页的“让清宝整理”），这里新开一个对话并马上问。
 * - 问一句以后先显示“清宝在查……”，每 1.5 秒刷新一次，直到答完。
 * - 第二步：粘贴或拖入截图 → 清宝认出客户，出报备草稿；拖入表格 → 打开平时的导入框（16.2）。草稿在回答下面确认。
 */
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { addDays, beijingDate, weekday, type AssistantConversationRow, type AssistantMessageView } from '@hc/shared';
import { messageOf } from '../api/client';
import { ImportDialog } from '../customers/ImportDialog';
import { formatBizDate, formatDateTime } from '../lib/format';
import { currentSearchParams } from '../lib/urlParams';
import { Icon } from '../shell/Icon';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { useToast } from '../ui/Toast';
import {
  askInConversation,
  createConversation,
  deleteConversation,
  refreshConversations,
  renameConversation,
  useAssistantStatus,
  useConversation,
  useConversations,
  type AskImage,
} from './api';
import { DraftCard } from './DraftCard';
import { Markdown } from './Markdown';

/** 快捷入口：问题完整的直接发出去；要补内容的先填进输入框 */
const CHIPS: Array<{ label: string; ask?: string; fill?: string; pick?: true }> = [
  { label: '本周待办', ask: '列一下本周待办：已超期和本周到期的客户，按销售分组。' },
  { label: '本周动向总结', ask: '写一段本周动向总结，按销售分段，可以直接发到群里。' },
  { label: '问客户', fill: '帮我看看客户：' },
  { label: '统计金额', fill: '这个月新增客户的预算一共多少？按销售分别是多少？' },
  { label: '问审计日志', fill: '上周谁导出过数据？' },
  { label: '一句话报备', fill: '帮我报个新客户：' },
  { label: '截图录入', pick: true },
];

/** 截图：png / jpg / webp，不超过 5MB；表格：.xlsx / .csv（打开平时的导入框） */
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const isSheet = (f: File) => /\.(xlsx|csv)$/i.test(f.name);

interface Attached extends AskImage {
  /** 预览用的 data: 地址 */
  url: string;
  name: string;
}

function readImage(file: File): Promise<Attached> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      resolve({ url, name: file.name || '截图', mediaType: file.type as AskImage['mediaType'], data: url.slice(url.indexOf(',') + 1) });
    };
    reader.onerror = () => reject(new Error('读不出这张截图，换一张试试'));
    reader.readAsDataURL(file);
  });
}

/**
 * 发出去的截图只留在这个页面里（服务器不存截图），清宝没答上来点“重试”时再发一次。
 * 按问题那条消息记，只留最近几张；刷新页面就没了，重试时请主管理员重新粘贴。
 */
const sentImages = new Map<number, Attached>();
const KEEP_SENT_IMAGES = 3;

function rememberSentImage(messages: AssistantMessageView[], attached: Attached): void {
  const asked = messages.findLast((m) => m.role === 'user');
  if (!asked) return;
  sentImages.set(asked.id, attached);
  for (const id of sentImages.keys()) {
    if (sentImages.size <= KEEP_SENT_IMAGES) break;
    sentImages.delete(id);
  }
}

const SUGGESTIONS = ['这个月谁报的新客户最多', '重点推进的客户预算一共多少', '上周谁导出过数据', '现在有哪些冲突单等我裁定'];

const COLLAPSE_KEY = 'hc:qingbao:list-collapsed';

function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem(COLLAPSE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeCollapsed(value: boolean): void {
  try {
    window.localStorage.setItem(COLLAPSE_KEY, value ? '1' : '0');
  } catch {
    // 存不了就下次再展开，不影响使用
  }
}

/** 对话列表里的时间：今天写“14:32”，昨天写“昨天”，更早写“11-20” */
function timeLabel(iso: string, now = new Date()): string {
  const day = beijingDate(new Date(iso));
  const today = beijingDate(now);
  if (day === today) return formatDateTime(iso, now).slice(-5);
  if (day === addDays(today, -1)) return '昨天';
  return formatBizDate(day, now);
}

/** 复制给别人看（比如发到群里）：去掉链接地址和加粗符号 */
function toPlainText(markdown: string): string {
  return markdown.replace(/\[([^\]]*)\]\((?:[^()\s]|\([^()\s]*\))*\)/g, '$1').replace(/\*\*/g, '');
}

/** 点菜单外面或按 Esc 时关掉菜单 */
function useDismiss(ref: RefObject<HTMLElement | null>, open: boolean, onClose: () => void) {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [ref, open, onClose]);
}

export function AssistantPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const status = useAssistantStatus(true);
  const [params, setParams] = useSearchParams();
  const convId = Number(params.get('conv')) || null;
  const askParam = params.get('ask');
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const handledAsk = useRef(false);

  const select = useCallback(
    (id: number | null) => {
      const next = currentSearchParams();
      if (id === null) next.delete('conv');
      else next.set('conv', String(id));
      setParams(next);
    },
    [setParams],
  );

  const toggleList = (value: boolean) => {
    setCollapsed(value);
    writeCollapsed(value);
  };

  // 从别的页面带着问题跳过来：新开一个对话问这个问题（只处理一次）
  const enabled = status.data?.enabled === true;
  useEffect(() => {
    if (!askParam || !enabled || handledAsk.current) return;
    handledAsk.current = true;
    const next = currentSearchParams();
    next.delete('ask');
    setParams(next, { replace: true });
    createConversation(askParam)
      .then((res) => {
        qc.setQueryData(['assistant', 'conversation', res.conversation.id], res);
        void refreshConversations(qc);
        select(res.conversation.id);
      })
      .catch((err: unknown) => toast(messageOf(err), { error: true }));
  }, [askParam, enabled, qc, select, setParams, toast]);

  if (status.isPending) {
    return (
      <div className="hc-empty">
        <span className="hc-spinner" />
      </div>
    );
  }
  if (!enabled) {
    return (
      <div className="hc-empty">
        <img className="app-qb-empty-art" src="/qingbao/sorry.svg" alt="" />
        <span className="hc-empty__title">清宝还没有开通</span>
        <span className="hc-cap">在服务器的 .env 里配好 ASSISTANT_API_KEY 等几项、重启服务以后就能用。</span>
      </div>
    );
  }

  return (
    <div className={collapsed ? 'app-qb is-collapsed' : 'app-qb'}>
      {!collapsed && <ConversationList activeId={convId} onSelect={select} onCollapse={() => toggleList(true)} />}
      <ChatArea key={convId ?? 'new'} convId={convId} onSelect={select} onExpandList={collapsed ? () => toggleList(false) : null} />
    </div>
  );
}

/* ---------- 左栏：对话列表 ---------- */

function ConversationList({ activeId, onSelect, onCollapse }: { activeId: number | null; onSelect: (id: number | null) => void; onCollapse: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const list = useConversations();
  const [menuFor, setMenuFor] = useState<number | null>(null);
  const [renaming, setRenaming] = useState<number | null>(null);
  const [deleting, setDeleting] = useState<AssistantConversationRow | null>(null);

  async function saveTitle(c: AssistantConversationRow, title: string) {
    setRenaming(null);
    const next = title.trim();
    if (!next || next === c.title) return;
    try {
      await renameConversation(c.id, next);
      await Promise.all([refreshConversations(qc), qc.invalidateQueries({ queryKey: ['assistant', 'conversation', c.id] })]);
    } catch (err) {
      toast(messageOf(err), { error: true });
    }
  }

  return (
    <aside className="app-qb-list" aria-label="对话列表">
      <div className="app-qb-list__head">
        <button type="button" className="hc-btn hc-btn--secondary app-qb-new" onClick={() => onSelect(null)}>
          <Icon name="plus" small />
          新对话
        </button>
        <button type="button" className="hc-btn hc-btn--text hc-btn--icon hc-btn--sm" aria-label="收起对话列表" title="收起对话列表" onClick={onCollapse}>
          <Icon name="panel" small />
        </button>
      </div>
      <p className="hc-cap app-qb-list__label">最近</p>
      {list.isPending ? (
        <div className="app-qb-list__loading">
          <span className="hc-skeleton" />
          <span className="hc-skeleton" />
          <span className="hc-skeleton" />
        </div>
      ) : list.isError ? (
        <p className="hc-cap app-qb-list__empty">{messageOf(list.error)}</p>
      ) : list.data.length === 0 ? (
        <p className="hc-cap app-qb-list__empty">还没有对话</p>
      ) : (
        <ul className="app-qb-items">
          {list.data.map((c) => (
            <ConversationItem
              key={c.id}
              conversation={c}
              active={c.id === activeId}
              menuOpen={menuFor === c.id}
              renaming={renaming === c.id}
              onOpen={() => onSelect(c.id)}
              onMenu={(open) => setMenuFor(open ? c.id : null)}
              onRename={() => {
                setMenuFor(null);
                setRenaming(c.id);
              }}
              onSaveTitle={(title) => void saveTitle(c, title)}
              onCancelRename={() => setRenaming(null)}
              onDelete={() => {
                setMenuFor(null);
                setDeleting(c);
              }}
            />
          ))}
        </ul>
      )}
      {deleting && (
        <ConfirmDialog
          danger
          title="删除对话"
          message={`删除“${deleting.title}”以后不能恢复。审计里的提问记录照旧保留。`}
          confirmText="删除对话"
          onConfirm={async () => {
            await deleteConversation(deleting.id);
            qc.removeQueries({ queryKey: ['assistant', 'conversation', deleting.id] });
            await refreshConversations(qc);
            if (deleting.id === activeId) onSelect(null);
            toast('对话已删除');
          }}
          onClose={() => setDeleting(null)}
        />
      )}
    </aside>
  );
}

function ConversationItem(props: {
  conversation: AssistantConversationRow;
  active: boolean;
  menuOpen: boolean;
  renaming: boolean;
  onOpen: () => void;
  onMenu: (open: boolean) => void;
  onRename: () => void;
  onSaveTitle: (title: string) => void;
  onCancelRename: () => void;
  onDelete: () => void;
}) {
  const { conversation: c, menuOpen, onMenu } = props;
  const menuRef = useRef<HTMLLIElement>(null);
  const closeMenu = useCallback(() => onMenu(false), [onMenu]);
  useDismiss(menuRef, menuOpen, closeMenu);
  const [title, setTitle] = useState(c.title);

  if (props.renaming) {
    return (
      <li className="app-qb-item-row">
        <label className="hc-input hc-input--sm app-qb-rename">
          <input
            autoFocus
            aria-label="对话标题"
            maxLength={60}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => props.onSaveTitle(title)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) props.onSaveTitle(title);
              if (e.key === 'Escape') props.onCancelRename();
            }}
          />
        </label>
      </li>
    );
  }
  return (
    <li ref={menuRef} className={props.active ? 'app-qb-item-row is-active' : 'app-qb-item-row'}>
      <button type="button" className="app-qb-item" aria-current={props.active ? 'page' : undefined} onClick={props.onOpen}>
        <span className="app-qb-item__title">{c.title}</span>
        <span className="hc-cap app-qb-item__time">{timeLabel(c.lastMessageAt)}</span>
      </button>
      <button type="button" className="hc-btn hc-btn--text hc-btn--icon hc-btn--sm app-qb-item__more" aria-label={`“${c.title}”的更多操作`} aria-expanded={menuOpen} onClick={() => onMenu(!menuOpen)}>
        <Icon name="more" small />
      </button>
      {menuOpen && (
        <div className="hc-menu app-qb-menu" role="menu">
          <button type="button" role="menuitem" className="hc-menu__item" onClick={props.onRename}>
            <Icon name="edit" small />
            改名
          </button>
          <button type="button" role="menuitem" className="hc-menu__item hc-menu__item--danger" onClick={props.onDelete}>
            <Icon name="trash" small />
            删除
          </button>
        </div>
      )}
    </li>
  );
}

/* ---------- 右栏：对话区 ---------- */

function ChatArea({ convId, onSelect, onExpandList }: { convId: number | null; onSelect: (id: number | null) => void; onExpandList: (() => void) | null }) {
  const qc = useQueryClient();
  const conv = useConversation(convId);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [image, setImage] = useState<Attached | null>(null);
  const [importFile, setImportFile] = useState<File | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  /** 粘贴、拖入、点“＋”选的文件：截图挂到输入框上，表格打开导入框 */
  async function takeFiles(files: FileList | File[]) {
    const file = Array.from(files)[0];
    if (!file) return;
    setError('');
    if (isSheet(file)) {
      setImportFile(file);
      return;
    }
    if (!IMAGE_TYPES.has(file.type)) {
      setError('只能粘贴截图（png、jpg、webp），或者拖入表格（.xlsx、.csv）');
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      setError('截图太大了，请不要超过 5MB');
      return;
    }
    try {
      setImage(await readImage(file));
      inputRef.current?.focus();
    } catch (err) {
      setError(messageOf(err));
    }
  }

  // 答完的时候刷新对话列表（列表按最后一条消息排）
  const answering = conv.data?.answering ?? false;
  const wasAnswering = useRef(answering);
  useEffect(() => {
    if (wasAnswering.current && !answering) void refreshConversations(qc);
    wasAnswering.current = answering;
  }, [answering, qc]);

  // 有新消息、回答有进展时滚到最下面
  const messages = conv.data?.messages;
  const last = messages?.at(-1);
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages?.length, last?.status, last?.steps.length]);

  async function send(question: string, attached: Attached | null = null) {
    // 只附了截图没写字：就当“从截图录入这个客户”
    const q = question.trim() || (attached ? '从截图录入这个客户' : '');
    if (!q || sending) return;
    const img = attached ? { mediaType: attached.mediaType, data: attached.data } : undefined;
    setSending(true);
    setError('');
    try {
      if (convId === null) {
        const res = await createConversation(q, img);
        if (attached) rememberSentImage(res.messages, attached);
        qc.setQueryData(['assistant', 'conversation', res.conversation.id], res);
        setDraft('');
        setImage(null);
        await refreshConversations(qc);
        onSelect(res.conversation.id);
      } else {
        const res = await askInConversation(convId, q, img);
        if (attached) rememberSentImage(res.messages, attached);
        qc.setQueryData(['assistant', 'conversation', convId], res);
        setDraft('');
        setImage(null);
        void refreshConversations(qc);
      }
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setSending(false);
    }
  }

  const extras = (
    <>
      <input
        ref={fileRef}
        type="file"
        hidden
        accept="image/png,image/jpeg,image/webp,.xlsx,.csv"
        onChange={(e) => {
          if (e.target.files) void takeFiles(e.target.files);
          e.target.value = '';
        }}
      />
      {importFile && <ImportDialog initialFile={importFile} onClose={() => setImportFile(null)} />}
    </>
  );
  const composer = (large: boolean, busy: boolean) => (
    <Composer
      inputRef={inputRef}
      value={draft}
      onChange={setDraft}
      onSend={() => void send(draft, image)}
      busy={busy}
      error={error}
      large={large}
      image={image}
      onRemoveImage={() => setImage(null)}
      onFiles={(files) => void takeFiles(files)}
      onPick={() => fileRef.current?.click()}
    />
  );

  const expandButton = onExpandList && (
    <button type="button" className="hc-btn hc-btn--text hc-btn--icon hc-btn--sm" aria-label="展开对话列表" title="展开对话列表" onClick={onExpandList}>
      <Icon name="panel" small />
    </button>
  );

  if (convId === null) {
    const isMonday = weekday(beijingDate(new Date())) === 0;
    return (
      <section className="app-qb-chat app-qb-chat--welcome">
        {expandButton && <div className="app-qb-chat__head">{expandButton}</div>}
        <div className="app-qb-welcome">
          <h1 className="app-qb-greeting">交给清宝，超人空中歇一歇</h1>
          {isMonday && <p className="hc-cap">今天周一，先看看这周要跟的客户吧。</p>}
          <div className="app-qb-chips" role="group" aria-label="快捷入口">
            {CHIPS.map((chip) => (
              <button
                key={chip.label}
                type="button"
                className={isMonday && chip.label === '本周待办' ? 'hc-btn hc-btn--primary hc-btn--sm' : 'hc-btn hc-btn--secondary hc-btn--sm'}
                disabled={sending}
                onClick={() => {
                  if (chip.ask) void send(chip.ask);
                  else if (chip.pick) fileRef.current?.click();
                  else {
                    setDraft(chip.fill ?? '');
                    inputRef.current?.focus();
                  }
                }}
              >
                {chip.label}
              </button>
            ))}
          </div>
          <div className="app-qb-composer-wrap">
            <img className="app-qb-peek" src="/qingbao/welcome.svg" alt="" />
            {composer(true, sending)}
          </div>
          <div className="app-qb-suggestions">
            {SUGGESTIONS.map((q) => (
              <button key={q} type="button" className="app-qb-suggest" disabled={sending} onClick={() => void send(q)}>
                {q}
                <Icon name="arrowUpRight" small />
              </button>
            ))}
          </div>
        </div>
        <p className="hc-cap app-qb-footnote">清宝的回答由 AI 生成，数字请点“看明细”核对</p>
        {extras}
      </section>
    );
  }

  if (conv.isPending) {
    return (
      <section className="app-qb-chat">
        <div className="hc-empty">
          <span className="hc-spinner" />
        </div>
      </section>
    );
  }
  if (conv.isError) {
    return (
      <section className="app-qb-chat">
        {expandButton && <div className="app-qb-chat__head">{expandButton}</div>}
        <div className="hc-empty hc-empty--error">
          <span className="hc-empty__icon">!</span>
          <span className="hc-empty__title">{messageOf(conv.error)}</span>
          <button type="button" className="hc-btn hc-btn--secondary" onClick={() => onSelect(null)}>
            开个新对话
          </button>
        </div>
      </section>
    );
  }

  const d = conv.data;
  /** 重试：把这条回答前面的问题再问一次；附过截图的连截图一起再发 */
  const retry = (index: number) => {
    const asked = d.messages.slice(0, index).findLast((m) => m.role === 'user');
    if (!asked) return;
    if (asked.attachment !== 'image') {
      void send(asked.content);
      return;
    }
    const img = sentImages.get(asked.id);
    if (img) {
      void send(asked.content, img);
      return;
    }
    // 刷新过页面，截图已经不在了：把问题放回输入框，请主管理员重新粘贴截图
    setDraft(asked.content);
    setError('截图没有保存，请重新粘贴或拖入截图再发送');
    inputRef.current?.focus();
  };
  return (
    <section className="app-qb-chat">
      <div className="app-qb-chat__head">
        {expandButton}
        <h2 className="hc-title-section app-qb-chat__title">{d.conversation.title}</h2>
      </div>
      <div className="app-qb-messages" ref={scrollRef}>
        <div className="app-qb-thread">
          {d.messages.map((m, index) => (
            <MessageItem key={m.id} message={m} conversationId={d.conversation.id} retryDisabled={d.answering || sending} onRetry={() => retry(index)} />
          ))}
        </div>
      </div>
      <div className="app-qb-bottom">
        {d.longConversation && (
          <div className="hc-alert hc-alert--neutral app-qb-long">
            <span>这个对话已经很长了，回答会变慢、变贵，开个新对话吧。</span>
            <button type="button" className="hc-btn hc-btn--secondary hc-btn--sm" onClick={() => onSelect(null)}>
              新对话
            </button>
          </div>
        )}
        {composer(false, sending || d.answering)}
      </div>
      {extras}
    </section>
  );
}

function Composer(props: {
  inputRef: RefObject<HTMLTextAreaElement | null>;
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  busy: boolean;
  error: string;
  large?: boolean;
  image: Attached | null;
  onRemoveImage: () => void;
  onFiles: (files: File[]) => void;
  onPick: () => void;
}) {
  const [dragging, setDragging] = useState(false);
  const canSend = (props.value.trim() !== '' || props.image !== null) && !props.busy;
  const cls = ['app-qb-composer', props.large ? 'app-qb-composer--large' : '', dragging ? 'is-dragging' : ''].filter(Boolean).join(' ');
  return (
    <div
      className={cls}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        if (e.dataTransfer.files.length === 0) return;
        e.preventDefault();
        setDragging(false);
        props.onFiles(Array.from(e.dataTransfer.files));
      }}
    >
      {props.image && (
        <div className="app-qb-attached">
          <img src={props.image.url} alt="要识别的截图" />
          <span className="hc-cap">{props.image.name}，发送后清宝认出客户、出报备草稿；截图本身不保存</span>
          <button type="button" className="hc-btn hc-btn--text hc-btn--icon hc-btn--sm" aria-label="去掉这张截图" title="去掉这张截图" onClick={props.onRemoveImage}>
            <Icon name="x" small />
          </button>
        </div>
      )}
      <textarea
        ref={props.inputRef}
        className="app-qb-input"
        rows={props.large ? 3 : 1}
        maxLength={2000}
        aria-label="问清宝"
        placeholder="问清宝：客户情况、统计数字、审计记录，报新客户、记跟进……也可以粘贴截图、拖入表格"
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        onPaste={(e) => {
          const files = Array.from(e.clipboardData.files);
          if (files.length === 0) return;
          e.preventDefault();
          props.onFiles(files);
        }}
        onKeyDown={(e) => {
          // Enter 发送，Shift+Enter 换行；输入法正在选字时按 Enter 不发送
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            if (canSend) props.onSend();
          }
        }}
      />
      <div className="app-qb-composer__foot">
        <button type="button" className="hc-btn hc-btn--text hc-btn--icon hc-btn--sm" aria-label="添加截图或表格" title="添加截图或表格" onClick={props.onPick}>
          <Icon name="plus" small />
        </button>
        {props.error ? <span className="hc-field__error app-qb-composer__error">{props.error}</span> : <span className="hc-cap app-qb-composer__hint">Enter 发送，Shift+Enter 换行</span>}
        <button type="button" className="hc-btn hc-btn--primary hc-btn--icon app-qb-send" aria-label="发送" title="发送" disabled={!canSend} onClick={props.onSend}>
          {props.busy ? <span className="hc-spinner" /> : <Icon name="arrowUp" small />}
        </button>
      </div>
    </div>
  );
}

function Steps({ message }: { message: AssistantMessageView }) {
  if (message.steps.length === 0) return null;
  return (
    <details className="app-qb-steps">
      <summary className="hc-cap">用了哪些查询（{message.steps.length}）</summary>
      <ol>
        {message.steps.map((s, i) => (
          <li key={i} className="hc-cap">
            {s.label}
            {s.ok ? '' : '（没查到）'}
          </li>
        ))}
      </ol>
    </details>
  );
}

function BotRow({ art, children }: { art: 'avatar' | 'thinking' | 'sorry'; children: ReactNode }) {
  return (
    <div className="app-qb-msg app-qb-msg--bot">
      {art === 'avatar' ? (
        <img className="app-qb-avatar" src="/qingbao/avatar-32.svg" alt="清宝" width={32} height={32} />
      ) : (
        <img className="app-qb-art" src={art === 'thinking' ? '/qingbao/thinking.svg' : '/qingbao/sorry.svg'} alt="" />
      )}
      <div className="app-qb-body">{children}</div>
    </div>
  );
}

function MessageItem({ message, conversationId, onRetry, retryDisabled }: { message: AssistantMessageView; conversationId: number; onRetry: () => void; retryDisabled: boolean }) {
  const toast = useToast();
  if (message.role === 'user') {
    return (
      <div className="app-qb-msg app-qb-msg--user">
        <div className="app-qb-bubble">
          {message.attachment === 'image' && (
            <span className="app-qb-attach-chip">
              <Icon name="image" small />
              截图（未保存）
            </span>
          )}
          {message.content}
        </div>
      </div>
    );
  }
  if (message.status === 'pending') {
    const step = message.steps.at(-1);
    return (
      <BotRow art="thinking">
        <p className="app-qb-progress" role="status">
          <span className="hc-spinner" />
          {step ? `正在${step.label}…` : '清宝在想……'}
        </p>
        <Steps message={message} />
      </BotRow>
    );
  }
  if (message.status === 'error') {
    return (
      <BotRow art="sorry">
        <div className="hc-alert hc-alert--neutral">{message.error ?? '清宝没答上来，请稍后再试'}</div>
        <div className="app-qb-actions">
          <button type="button" className="hc-btn hc-btn--secondary hc-btn--sm" disabled={retryDisabled} onClick={onRetry}>
            <Icon name="restore" small />
            重试
          </button>
        </div>
      </BotRow>
    );
  }
  return (
    <BotRow art="avatar">
      <Markdown text={message.content} />
      <DraftCard message={message} conversationId={conversationId} />
      <Steps message={message} />
      <div className="app-qb-actions">
        <button
          type="button"
          className="hc-btn hc-btn--text hc-btn--sm"
          onClick={() => {
            navigator.clipboard
              .writeText(toPlainText(message.content))
              .then(() => toast('已复制'))
              .catch(() => toast('浏览器不让复制，请手动选中文字复制', { error: true }));
          }}
        >
          <Icon name="copy" small />
          复制
        </button>
      </div>
    </BotRow>
  );
}
