/**
 * 角色、状态和各种取值的代码与中文名。
 * 数据库里存英文代码，界面上显示中文名；中文名只在这里定义一次。
 */

export const ROLES = ['super_admin', 'manager', 'sales'] as const;
export type Role = (typeof ROLES)[number];
export const ROLE_LABEL: Record<Role, string> = {
  super_admin: '主管理员',
  manager: '管理层',
  sales: '销售',
};

/** 跟进状态在设计规范里的样式（hc-status--*） */
export type StatusTone =
  | 'new' | 'key' | 'ongoing' | 'wait' | 'won' | 'pause' | 'lost'
  | 'custom-1' | 'custom-2' | 'custom-3' | 'custom-4' | 'custom-5' | 'custom-6';

export interface StatusDefinition {
  key: string;
  label: string;
  terminal: boolean;
  /** 默认提醒周期（周）；终止状态为 null */
  defaultThresholdWeeks: number | null;
  sortOrder: number;
  tone: StatusTone;
  builtin: boolean;
}

/** 7 个内置状态。key 沿用旧系统，方便迁移；“新增客户”默认 2 周（D9） */
export const BUILTIN_STATUSES: readonly StatusDefinition[] = [
  { key: 'new', label: '新增客户', terminal: false, defaultThresholdWeeks: 2, sortOrder: 10, tone: 'new', builtin: true },
  { key: 'pri', label: '重点推进', terminal: false, defaultThresholdWeeks: 2, sortOrder: 20, tone: 'key', builtin: true },
  { key: 'green', label: '持续跟进', terminal: false, defaultThresholdWeeks: 4, sortOrder: 30, tone: 'ongoing', builtin: true },
  { key: 'wait', label: '等待反馈', terminal: false, defaultThresholdWeeks: 4, sortOrder: 40, tone: 'wait', builtin: true },
  { key: 'deal', label: '已成交', terminal: true, defaultThresholdWeeks: null, sortOrder: 80, tone: 'won', builtin: true },
  { key: 'paused', label: '暂缓', terminal: true, defaultThresholdWeeks: null, sortOrder: 90, tone: 'pause', builtin: true },
  { key: 'lost', label: '已流失', terminal: true, defaultThresholdWeeks: null, sortOrder: 100, tone: 'lost', builtin: true },
];

export const NEW_CUSTOMER_STATUS = 'new';

/** 自定义状态可选的颜色（设计规范 hc-status--custom-1 … 6） */
export const CUSTOM_TONES = ['custom-1', 'custom-2', 'custom-3', 'custom-4', 'custom-5', 'custom-6'] as const;
export type CustomTone = (typeof CUSTOM_TONES)[number];

/**
 * 周报“推进情况”的常见写法 → 状态（规则文档 5.3）。先按状态名、再按这里的别名精确匹配；
 * 都对不上时，只有唯一一个状态名被包含在内（或包含它）才算匹配，否则标“状态未识别”。
 * 自定义状态（比如“待签约”）按状态名匹配。
 */
export const STATUS_ALIASES: Readonly<Record<string, readonly string[]>> = {
  new: ['新增', '新客户', '新报备', '新增客户'],
  pri: ['重点跟进', '重点跟进中', '重点推进中', '重点'],
  green: ['持续跟进中', '跟进中', '正常跟进', '持续推进'],
  wait: ['等待回复', '待反馈', '等反馈', '等待客户反馈', '等待中'],
  deal: ['成交', '已签约', '签约', '已合作'],
  paused: ['暂停', '搁置', '暂缓跟进'],
  lost: ['流失', '已丢失', '丢单'],
};

export const CLAIM_KIND_LABEL = { first: '首次报备', renew: '续报', conflict: '撞单' } as const;
export type ClaimKind = keyof typeof CLAIM_KIND_LABEL;

export const CLAIM_SOURCE_LABEL = {
  manual: '手工',
  table_import: '表格导入',
  weekly_import: '周报导入',
  legacy: '旧系统迁移',
} as const;
export type ClaimSource = keyof typeof CLAIM_SOURCE_LABEL;

export const CLAIM_STATUS_LABEL = {
  valid: '有效',
  pending: '待裁定',
  rejected: '未通过',
  withdrawn: '已撤回',
  transferred: '已转出',
} as const;
export type ClaimStatus = keyof typeof CLAIM_STATUS_LABEL;

export const CASE_KIND_LABEL = { same_name: '同名', similar: '疑似' } as const;
export type CaseKind = keyof typeof CASE_KIND_LABEL;

export const CASE_STATUS_LABEL = { pending: '待裁定', decided: '已裁定', dismissed: '已排除', withdrawn: '已撤回' } as const;
export type CaseStatus = keyof typeof CASE_STATUS_LABEL;

export const CASE_DECISION_LABEL = {
  keep_owner: '判给原归属人',
  transfer: '判给新报备人',
  merge: '合并为同一客户',
  distinct: '不是同一客户',
} as const;
export type CaseDecision = keyof typeof CASE_DECISION_LABEL;

export const FOLLOWUP_KIND_LABEL = {
  activity: '动向',
  created: '报备建档',
  renewed: '续报',
  transferred: '归属变更',
  status_changed: '状态变更',
} as const;
export type FollowupKind = keyof typeof FOLLOWUP_KIND_LABEL;

export const FOLLOWUP_SOURCE_LABEL = {
  manual: '手工',
  weekly_import: '周报导入',
  system: '系统',
  legacy: '旧系统迁移',
} as const;
export type FollowupSource = keyof typeof FOLLOWUP_SOURCE_LABEL;

/** 首页“我的报备”里的结果（6.2） */
export const HOME_CLAIM_RESULT_LABEL = {
  pending: '待裁定',
  awarded: '判给你',
  rejected: '未通过',
  transferred: '已转出',
} as const;

/** 跟进修改记录里的字段名 */
export const FOLLOWUP_EDIT_FIELD_LABEL = { note: '内容', status: '状态' } as const;
export type FollowupEditField = keyof typeof FOLLOWUP_EDIT_FIELD_LABEL;

export const NOTIFICATION_KIND_LABEL = {
  case_opened: '冲突待裁定',
  case_decided: '冲突已裁定',
  customer_in: '客户转入',
  customer_out: '客户转出',
} as const;
export type NotificationKind = keyof typeof NOTIFICATION_KIND_LABEL;
