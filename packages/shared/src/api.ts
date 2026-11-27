/** 接口返回的数据形状，前后端共用 */
import type { Role } from './domain';

export interface ApiErrorBody {
  error: string;
  /** 需要前端特殊处理的错误，比如 MUST_CHANGE_PASSWORD */
  code?: string;
  /** 表单字段对应的错误 */
  fields?: Record<string, string>;
}

export interface SalespersonRef {
  id: number;
  name: string;
}

export interface MeResponse {
  id: number;
  username: string;
  role: Role;
  salesperson: SalespersonRef | null;
  mustChangePassword: boolean;
}

export interface AccountRow {
  id: number;
  username: string;
  role: Role;
  active: boolean;
  salesperson: SalespersonRef | null;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  deletedAt: string | null;
  /** 主管理员受保护：不能停用、改角色、删除，只能在服务器上重置密码 */
  protected: boolean;
  /** 在回收站里还剩几天（只有删除的账号有） */
  daysLeft: number | null;
}

export interface SalespersonRow {
  id: number;
  name: string;
  active: boolean;
  aliases: Array<{ id: number; alias: string }>;
  customerCount: number;
  account: { id: number; username: string } | null;
}

export interface MutationResult {
  ok: true;
  /** 提醒但不阻止的事，比如“名下还有客户，记得转移” */
  warning?: string;
}

export const ERROR_CODES = {
  MUST_CHANGE_PASSWORD: 'MUST_CHANGE_PASSWORD',
  UNAUTHENTICATED: 'UNAUTHENTICATED',
} as const;

// ---------- 客户与报备 ----------
import type { IsoDate } from './date';
import type {
  CaseDecision,
  CaseKind,
  CaseStatus,
  ClaimKind,
  ClaimSource,
  ClaimStatus,
  FollowupEditField,
  FollowupKind,
  FollowupSource,
  NotificationKind,
  StatusTone,
} from './domain';
import type { ReminderState } from './reminder';
import type { AuditAction } from './audit';

export interface StatusRow {
  key: string;
  label: string;
  terminal: boolean;
  defaultThresholdWeeks: number | null;
  sortOrder: number;
  tone: StatusTone;
  builtin: boolean;
}

export interface SalespersonOption {
  id: number;
  name: string;
  active: boolean;
}

export interface CustomerListItem {
  id: number;
  name: string;
  owner: SalespersonRef;
  status: { key: string; label: string; tone: StatusTone; terminal: boolean } | null;
  firstReportedOn: IsoDate;
  budgetAmount: number | null;
  budgetNote: string;
  /** 最近一条动向：日期（按周记的取那一周的周日）、周区间、内容 */
  lastActivity: { on: IsoDate; label: string; note: string } | null;
  reminder: ReminderState;
  /** 这个客户单独设置的提醒周期；null 表示跟随状态 */
  thresholdWeeks: number | null;
  /** 实际生效的提醒周期 */
  effectiveThresholdWeeks: number | null;
  /** 有待裁定的冲突单（只对主管理员和当事销售显示） */
  conflictPending: boolean;
  /** 本周（周一到周日）有没有动向：手工跟进和周报导入都算，系统自动写的不算（第 9 节） */
  updatedThisWeek: boolean;
  deletedAt: string | null;
  /** 在回收站里还剩几天 */
  daysLeft: number | null;
}

export interface CustomerListResponse {
  items: CustomerListItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface TimelineEntry {
  id: number;
  kind: FollowupKind;
  statusKey: string | null;
  statusLabel: string | null;
  note: string;
  periodStart: IsoDate;
  periodType: 'day' | 'week';
  periodLabel: string;
  source: FollowupSource;
  authorName: string;
  editCount: number;
  createdAt: string;
  /** 当前账号能不能修改这一条（2.2：销售只能改本人客户上自己写的，或周报导入的） */
  canEdit: boolean;
  /** 改前改后，最早的在前 */
  edits: FollowupEditView[];
}

export interface FollowupEditView {
  field: FollowupEditField;
  /** 状态写的是中文名 */
  from: string;
  to: string;
  editorName: string;
  at: string;
}

export interface HistoryEntry {
  at: string;
  username: string | null;
  action: AuditAction;
  detail: unknown;
}

export interface ClaimView {
  id: number;
  salesperson: SalespersonRef;
  kind: ClaimKind;
  status: ClaimStatus;
  source: ClaimSource;
  reportedOn: IsoDate;
  enteredAt: string;
  budgetAmount: number | null;
  budgetNote: string;
  notes: string;
  caseId: number | null;
}

export interface CaseRef {
  id: number;
  kind: CaseKind;
  status: CaseStatus;
  openedAt: string;
  otherCustomer: { id: number; name: string } | null;
}

export interface CustomerDetail extends CustomerListItem {
  aliases: string[];
  notes: string;
  createdAt: string;
  timeline: TimelineEntry[];
  history: HistoryEntry[];
  /** 只有主管理员能看到报备和冲突单（D3） */
  claims?: ClaimView[];
  cases?: CaseRef[];
  canEdit: boolean;
  canDelete: boolean;
  canPurge: boolean;
  canSetThreshold: boolean;
  /** 新增跟进、改状态（2.2：销售限本人客户；回收站里的客户不能） */
  canAddFollowup: boolean;
  /** 当事销售可以在这张待裁定的冲突单里写说明（4.3）；没有就是 null */
  noteCaseId: number | null;
}

export type ClaimOutcome = 'created' | 'created_similar' | 'renewed' | 'pending' | 'already_pending' | 'confirm_same';

export interface ClaimResult {
  outcome: ClaimOutcome;
  message: string;
  customerId?: number;
  /** outcome 为 confirm_same 时：名字相近的、自己已有的客户 */
  candidate?: { id: number; name: string };
}

export interface NameCandidateView {
  customerId: number;
  name: string;
  matchedName: string;
  ownerName: string;
  kind: 'exact' | 'similar';
}

/** 新建报备时的实时查重。销售只看到三种状态；管理层和主管理员看到候选客户 */
export interface NameCheckResult {
  level: 'none' | 'conflict' | 'similar';
  /** 和报备人自己已有的客户同名或相近 */
  own: { id: number; name: string; kind: 'exact' | 'similar' } | null;
  candidates?: NameCandidateView[];
}

export interface MyClaimRow {
  id: number;
  customerName: string;
  kind: ClaimKind;
  status: ClaimStatus;
  reportedOn: IsoDate;
  enteredAt: string;
  /** 主管理员写的销售可见说明 */
  publicNote: string;
  canWithdraw: boolean;
  /** 待裁定的报备对应的冲突单，用来在里面写说明；看不到对方是谁 */
  caseId: number | null;
}

export interface TransferResult {
  transferred: number;
  skipped: Array<{ id: number; name: string; reason: string }>;
}

// ---------- 跟进与提醒 ----------

export interface CreatedResult {
  ok: true;
  id: number;
}

/** 看板：每个状态一列（第 7 节），列内最急的在上面 */
export interface BoardColumn {
  status: StatusRow;
  items: CustomerListItem[];
}

export interface BoardResponse {
  columns: BoardColumn[];
  total: number;
}

/** 按销售：每位销售一栏，客户按超期周数排（6.3） */
export interface SalesGroup {
  salesperson: SalespersonOption;
  /** 非终止状态的客户数 */
  activeCount: number;
  overdueCount: number;
  dueCount: number;
  /** 非终止状态里本周有动向的客户数；和 activeCount 合起来就是“本周已更新 X / Y” */
  updatedThisWeek: number;
  items: CustomerListItem[];
}

export interface BySalesResponse {
  groups: SalesGroup[];
  total: number;
}

/** 超期和本周到期的客户（第 8 节）：销售只看本人的，管理层和主管理员看全部 */
export interface RemindersResponse {
  items: CustomerListItem[];
  /** 今天点过“不再提示”：铃铛不显示提醒角标，列表照常 */
  snoozedToday: boolean;
}

export interface NotificationView {
  id: number;
  kind: NotificationKind;
  body: string;
  /** 只有当前账号还能打开这个客户时才给编号 */
  customerId: number | null;
  createdAt: string;
  readAt: string | null;
}

export interface NotificationsResponse {
  items: NotificationView[];
  unread: number;
}

// ---------- 冲突裁定（规则文档 4.3、6.5，只有主管理员能看） ----------

export interface CaseListRow {
  id: number;
  kind: CaseKind;
  status: CaseStatus;
  decision: CaseDecision | null;
  /** 合并以后另一个客户就不在了 */
  customer: { id: number; name: string } | null;
  otherCustomer: { id: number; name: string } | null;
  /** 原归属人 */
  holder: SalespersonRef | null;
  /** 新报备人 */
  claimant: SalespersonRef | null;
  awardedTo: SalespersonRef | null;
  openedAt: string;
  decidedAt: string | null;
  waitingDays: number;
}

export interface CasesSummary {
  pending: number;
}

/** 裁定页并排显示的一方：报备内容和最近 3 条跟进 */
export interface CaseSide {
  role: 'holder' | 'claimant';
  salesperson: SalespersonRef | null;
  customer: { id: number; name: string; ownerName: string; deleted: boolean } | null;
  claim: ClaimView | null;
  /** 先报的一方：看系统录入时间，迁移来的报备看报备日期（D4）。只是参考，最终由人来定 */
  first: boolean;
  recentFollowups: TimelineEntry[];
}

export interface CaseNoteView {
  id: number;
  authorName: string;
  body: string;
  createdAt: string;
  mine: boolean;
}

export interface CaseHistoryEntry {
  at: string;
  username: string | null;
  action: AuditAction;
  detail: unknown;
}

/** 现在能做的裁定（按冲突单的类型和状态） */
export type CaseOption = 'award_holder' | 'award_claimant' | 'split' | 'merge_holder' | 'merge_claimant' | 'distinct';

export interface CaseDetail extends CaseListRow {
  internalNote: string;
  publicNote: string;
  decidedBy: string | null;
  holderSide: CaseSide;
  claimantSide: CaseSide;
  notes: CaseNoteView[];
  history: CaseHistoryEntry[];
  options: CaseOption[];
}

export interface CaseNotesResponse {
  notes: CaseNoteView[];
  /** 还能不能写：销售只能在待裁定期间写 */
  canWrite: boolean;
}

// ---------- 导入（规则文档第 5 节） ----------

export type ImportKind = 'weekly' | 'simple';

/**
 * 每一行的结果（5.4）：
 * new 新客户；existing 本人已有的客户（周报：追加动向）；renew 本人已有的客户（简单表：记一次续报）；
 * conflict 撞单（只生成待裁定的报备）；already_pending 已经报备过、正在等裁定；
 * similar 名字和别人的客户相近（新建客户，同时开疑似单）；confirm_same 名字和本人已有的客户相近（要选是不是同一家）；
 * not_own 非本人的行（销售导入时直接跳过）；needs_salesperson 未知销售（要选定销售或跳过）；skip 跳过（附原因）
 */
export type ImportOutcome =
  | 'new'
  | 'existing'
  | 'renew'
  | 'conflict'
  | 'already_pending'
  | 'similar'
  | 'confirm_same'
  | 'not_own'
  | 'needs_salesperson'
  | 'skip';

/** 销售怎么对上的：姓名 / 简称 / 本人 / 你在预览里选的 / 这批统一选的 / 只靠名字包含猜的 / 已离职 / 对不上 / 没写 */
export type SalespersonMatch = 'exact' | 'alias' | 'self' | 'chosen' | 'default' | 'suggested' | 'inactive' | 'unknown' | 'missing';

export interface ImportRowView {
  /** 第一行的行号，预览里的决定按它对应 */
  key: string;
  /** 表格里的行号（周报里同一客户占多行时有好几个） */
  rowNos: number[];
  customerName: string;
  salespersonText: string;
  salesperson: SalespersonRef | null;
  salespersonMatch: SalespersonMatch;
  suggestion: SalespersonRef | null;
  outcome: ImportOutcome;
  /** 一句话说明这一行会怎么处理 */
  message: string;
  /** 要并入或追加到的客户（只会是本人的客户；管理层导入时附上归属销售） */
  customer: { id: number; name: string } | null;
  /** 名字相近的、本人已有的客户（confirm_same 时） */
  candidate: { id: number; name: string } | null;
  /** 这一行有几周动向；其中要新增几周、要更新几周 */
  weekNotes: number;
  newWeeks: number;
  changedWeeks: number;
  /** 推进情况：表格原文和对上的状态；对不上时 key 为 null（这一行照样导入，只是不写状态） */
  status: { raw: string; key: string | null; label: string | null } | null;
  budget: { amount: number | null; note: string } | null;
  /** 预算和现有的不一样：要选保留现有还是改用导入值（默认保留） */
  budgetDiffers: { existing: { amount: number | null; note: string } } | null;
  /** 新客户的报备日期 */
  reportedOn: IsoDate | null;
  /** 已有客户出现更早的周：报备日期往前校正 */
  reportedOnFix: { from: IsoDate; to: IsoDate } | null;
  /** 还要你做决定才能导入 */
  needsDecision: boolean;
}

export interface ImportPreview {
  kind: ImportKind;
  fileName: string;
  /** 表头在第几行 */
  headerRow: number;
  /** 周报的周列：标签和换算成的周一 */
  weeks: Array<{ label: string; periodStart: IsoDate }>;
  /** 周列用的年份（自动推断或手动指定） */
  year: number | null;
  hasSalespersonColumn: boolean;
  /** 按规则忽略的行数（“讨论”“应援”，D6）：只显示数量，方便和原表核对 */
  ignored: number;
  rows: ImportRowView[];
  summary: Partial<Record<ImportOutcome, number>>;
  /** 能不能把确认过的对应关系存进简称表（只有主管理员） */
  canSaveAliases: boolean;
  /** 所有要决定的都决定了，可以确认导入 */
  ready: boolean;
}

export interface ImportResultRow {
  key: string;
  rowNos: number[];
  customerName: string;
  outcome: ImportOutcome;
  message: string;
}

export interface ImportResult {
  summary: Partial<Record<ImportOutcome, number>>;
  rows: ImportResultRow[];
  ignored: number;
  aliasesSaved: number;
}

// ---------- 系统管理（规则文档 6.6、第 7 节、11 节，只有主管理员） ----------

export interface AdminStatusRow extends StatusRow {
  /** 当前是这个状态的客户（未删除） */
  customerCount: number;
  /** 其中没有单独设置周期、跟随状态默认周期的客户：改默认周期会影响这些客户 */
  followingCount: number;
  /** 被客户或跟进记录用过：用过的自定义状态不能删 */
  used: boolean;
}

export interface AuditEventView {
  id: number;
  at: string;
  userId: number | null;
  username: string | null;
  role: string | null;
  sessionId: string | null;
  action: string;
  objectType: string | null;
  objectId: string | null;
  objectName: string | null;
  detail: unknown;
  success: boolean;
  ip: string | null;
}

export interface AuditListResponse {
  items: AuditEventView[];
  total: number;
  page: number;
  pageSize: number;
}

/** 按使用段分组：一次登录一组 */
export interface AuditSessionView {
  sessionId: string;
  userId: number | null;
  username: string | null;
  role: string | null;
  ip: string | null;
  startedAt: string;
  endedAt: string;
  count: number;
  /** 这一段里做得最多的几种操作 */
  topActions: Array<{ action: string; count: number }>;
}

export interface AuditSessionsResponse {
  items: AuditSessionView[];
  total: number;
  page: number;
  pageSize: number;
}

export interface AuditUserOption {
  userId: number;
  username: string;
}

export interface BackupInfo {
  lastBackup: { at: string; username: string | null } | null;
  databaseBytes: number;
  /** 服务器上的自动备份：每两周一次，星期一凌晨 3 点（规则文档 D20） */
  auto: {
    enabled: boolean;
    keepDays: number;
    /** 最近一份自动备份 */
    latest: { at: string; bytes: number } | null;
    /** 服务器上现存几份 */
    count: number;
    /** 下一次自动备份的时间 */
    next: string;
  };
}

// ---------- 首页（规则文档 6.2、第 9 节） ----------

/** 页头一行数字：都按查看人能看到的范围算，点进去的客户列表条数和数字一致 */
export interface HomeStats {
  /** 能看到的未删除客户 */
  customers: number;
  /** 报备日期在本月的客户（首次报备有效；续报不算） */
  newThisMonth: number;
  /** 上月同口径，只写数字，不算百分比 */
  newLastMonth: number;
  /** 本月新增客户的预算合计（元），每个客户只算一次 */
  budgetThisMonth: number;
}

/** 主管理员的“待我处理”：待裁定的冲突单，等得最久的在前 */
export interface PendingCaseRow {
  id: number;
  kind: CaseKind;
  customer: { id: number; name: string };
  otherCustomer: { id: number; name: string } | null;
  /** 当事销售的姓名 */
  parties: string[];
  openedAt: string;
  waitingDays: number;
}

/** 销售的“待我处理”：本人待裁定的报备，以及 7 天内出了结果的 */
export type HomeClaimResult = 'pending' | 'awarded' | 'rejected' | 'transferred';

export interface HomeClaimRow {
  id: number;
  customerName: string;
  result: HomeClaimResult;
  reportedOn: IsoDate;
  /** 出结果的时间；待裁定的为 null */
  resultAt: string | null;
  /** 主管理员写的销售可见说明 */
  publicNote: string;
}

/** 本周跟进：每位销售一行“本周已更新 X / Y 个客户” */
export interface WeeklyRow {
  salesperson: SalespersonOption;
  activeCount: number;
  updatedThisWeek: number;
}

export interface HomeResponse {
  stats: HomeStats;
  /** 只有主管理员有 */
  pendingCases?: PendingCaseRow[];
  /** 只有销售有 */
  myClaims?: HomeClaimRow[];
  weekly: WeeklyRow[];
}

/* ---------- 智能助手“清宝”（规则文档第 16 节，只有主管理员能用） ---------- */

export interface AssistantStatus {
  /** 服务器上配了模型密钥才算开通；没开通时左侧栏不显示清宝（16.3） */
  enabled: boolean;
  chatModel: string | null;
  visionModel: string | null;
  /** 本月（北京时间）的用量；配了单价才有估算花费（元） */
  month: { questions: number; promptTokens: number; completionTokens: number; estimatedCost: number | null };
}

export interface AssistantConversationRow {
  id: number;
  title: string;
  createdAt: string;
  lastMessageAt: string;
}

/** 清宝这次用过的一个查询：给页面显示“正在查……”和“用了哪些查询” */
export interface AssistantStep {
  name: string;
  /** 人话写的名称和条件，比如“查客户：星河传媒” */
  label: string;
  ok: boolean;
}

export type AssistantMessageStatus = 'done' | 'pending' | 'error';

/** 草稿的状态（16.2 第二步）：待确认 / 已写入 / 已放弃 / 已过期（只在生成当天有效） */
export type AssistantDraftStatus = 'pending' | 'written' | 'discarded' | 'expired';

/** 草稿写入后每一项的结果：写成了，或者没写成和原因 */
export interface DraftItemResult {
  item: 'claim' | 'followup' | 'budget';
  ok: boolean;
  message: string;
}

/** 一句话写跟进的草稿：一条跟进，可能还有预算修改、状态修改（状态默认不勾） */
export interface FollowupDraft {
  kind: 'followup';
  /** 生成那天（北京时间）；过了这天草稿就过期，“记在今天”的跟进不会记错日子 */
  createdOn: IsoDate;
  /** 找到的客户；名字相近的有好几个时为 null，先在 candidates 里选 */
  customer: { id: number; name: string; owner: string } | null;
  candidates: Array<{ id: number; name: string; owner: string }>;
  note: string;
  /** 预算：from 是现在的写法，to 是一句话里的原文；确认时按导入同一套规则解析（5.3） */
  budget: { from: string; to: string } | null;
  status: { from: { key: string; label: string } | null; to: { key: string; label: string; terminal: boolean } } | null;
  result?: DraftItemResult[];
}

/** 报备草稿（截图录入、一句话新建报备、写跟进时客户还没建档）：确认后按新建报备写入，查重、撞单全部照 4.2 */
export interface ClaimDraft {
  kind: 'claim';
  createdOn: IsoDate;
  customerName: string;
  salespersonId: number | null;
  /** 截图或问题里提到的销售写法，没对上名单时给你参考 */
  salespersonHint: string | null;
  /** 预算原文 */
  budget: string;
  notes: string;
  /** 档案里没有的字段（联系人、电话……）：识别到了但不自动写入，勾选后放进备注 */
  extras: Array<{ label: string; value: string }>;
  result?: DraftItemResult[];
}

export type AssistantDraft = FollowupDraft | ClaimDraft;

export interface AssistantMessageView {
  id: number;
  role: 'user' | 'assistant';
  /** 清宝的回答是 Markdown：客户链接写成 [名称](customer:编号)，列表和审计链接是站内地址 */
  content: string;
  status: AssistantMessageStatus;
  steps: AssistantStep[];
  error: string | null;
  /** 问题里附了截图（截图本身不保存，历史里显示“截图（未保存）”） */
  attachment: 'image' | null;
  draft: AssistantDraft | null;
  draftStatus: AssistantDraftStatus | null;
  createdAt: string;
}

/** 确认草稿的结果：报备遇到“可能是同一家”时先问你，再确认一次 */
export interface DraftConfirmResponse {
  message: AssistantMessageView;
  /** 名字和这位销售已有的客户相近：是同一家传那个客户的编号，不是传 null */
  confirmSame?: { message: string; candidate: { id: number; name: string } };
}

/** 周报导入兜底：清宝对识别不了的地方给的建议（要你逐条采纳才算数） */
export interface ImportSuggestion {
  key: string;
  salesperson?: SalespersonRef;
  status?: { key: string; label: string };
  /** 改用的预算写法，以及按同一套规则解析出来的样子 */
  budgetText?: string;
  budgetPreview?: { amount: number | null; note: string };
  reason?: string;
}

export interface ImportSuggestResponse {
  suggestions: ImportSuggestion[];
}

export interface AssistantConversationDetail {
  conversation: AssistantConversationRow;
  messages: AssistantMessageView[];
  /** 清宝还在回答（页面每隔一两秒刷新一次，直到答完） */
  answering: boolean;
  /** 超过 50 轮，提示开新对话（16.4） */
  longConversation: boolean;
}
