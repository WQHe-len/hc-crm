/**
 * 审计日志的“详情”写成一句中文（规则文档第 11 节）。审计日志页面和导出的 CSV 用同一套写法。
 * 日志里存的是原始数据（改前改后的值、状态的 key 等），这里只负责翻译；状态名由调用方按 key 查。
 * 跟进内容、客户备注、裁定理由这类长文字只截前一段，完整内容在客户详情或冲突单里看。
 */
import type { CaseOption, ImportKind, ImportOutcome } from './api';
import { formatBudgetFull } from './budget';
import { CASE_DECISION_LABEL, ROLE_LABEL } from './domain';

export const IMPORT_OUTCOME_LABEL: Record<ImportOutcome, string> = {
  new: '新客户',
  existing: '本人已有',
  renew: '续报',
  conflict: '撞单',
  already_pending: '等裁定',
  similar: '疑似',
  confirm_same: '要确认',
  not_own: '非本人',
  needs_salesperson: '要选销售',
  skip: '跳过',
};

/** 汇总里各种结果的先后顺序 */
export const IMPORT_OUTCOME_ORDER: readonly ImportOutcome[] = ['new', 'existing', 'renew', 'conflict', 'already_pending', 'similar', 'confirm_same', 'needs_salesperson', 'not_own', 'skip'];

export const IMPORT_KIND_LABEL: Record<ImportKind, string> = { simple: '简单表', weekly: '周报' };

/** 裁定时选的那一项（和冲突裁定页上的选项对应） */
export const CASE_OPTION_LABEL: Record<CaseOption, string> = {
  award_holder: '判给原归属人',
  award_claimant: '判给新报备人',
  split: '不是同一家，给新报备人另建客户',
  merge_holder: '是同一家，合并后归原归属人',
  merge_claimant: '是同一家，合并后归新报备人',
  distinct: '不是同一家',
};

export interface AuditTextOptions {
  /** 状态 key → 状态名；查不到就原样显示 */
  statusLabel?: (key: string) => string;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isChange = (v: unknown): v is { from: unknown; to: unknown } => isObj(v) && 'from' in v && 'to' in v;

function plain(v: unknown): string {
  if (v === null || v === undefined || v === '') return '空';
  if (typeof v === 'boolean') return v ? '是' : '否';
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
}

function clip(s: string, n = 40): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n)}…` : one;
}

/** 客户的提醒周期：null 是跟随状态 */
function customerWeeks(v: unknown): string {
  if (v === null || v === undefined) return '跟随状态';
  return v === 0 ? '不提醒' : `${String(v)} 周`;
}

/** 状态的默认提醒周期：0 或空都是不提醒 */
function statusWeeks(v: unknown): string {
  return v === null || v === undefined || v === 0 ? '不提醒' : `${String(v)} 周`;
}

function budgetText(v: unknown): string {
  if (!isObj(v)) return plain(v);
  const amount = typeof v.amount === 'number' ? v.amount : null;
  const note = typeof v.note === 'string' ? v.note : '';
  if (amount === null) return note || '空';
  return note ? `${formatBudgetFull(amount)}（${note}）` : formatBudgetFull(amount);
}

function roleText(v: unknown): string {
  return typeof v === 'string' && v in ROLE_LABEL ? ROLE_LABEL[v as keyof typeof ROLE_LABEL] : plain(v);
}

function sizeText(v: unknown): string {
  if (typeof v !== 'number') return plain(v);
  return v >= 1024 * 1024 ? `${(v / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(v / 1024))} KB`;
}

/** 一组“字段：改前 → 改后”。active 写成启用/停用，长文字只说改过 */
function changeParts(changes: Obj): string[] {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(changes)) {
    if (key === 'reason') continue;
    if (!isChange(value)) continue;
    const { from, to } = value;
    switch (key) {
      case 'name':
      case 'label':
        parts.push(`名称：${plain(from)} → ${plain(to)}`);
        break;
      case 'reportedOn':
        parts.push(`报备日期：${plain(from)} → ${plain(to)}`);
        break;
      case 'budget':
        parts.push(`预算：${budgetText(from)} → ${budgetText(to)}`);
        break;
      case 'notes':
        parts.push('备注已修改');
        break;
      case 'role':
        parts.push(`角色：${roleText(from)} → ${roleText(to)}`);
        break;
      case 'salesperson':
        parts.push(`销售身份：${from === null ? '无' : plain(from)} → ${to === null ? '无' : plain(to)}`);
        break;
      case 'active':
        parts.push(to ? '启用' : '停用');
        break;
      case 'tone':
        parts.push('颜色已修改');
        break;
      case 'defaultThresholdWeeks':
        parts.push(`默认提醒周期：${statusWeeks(from)} → ${statusWeeks(to)}`);
        break;
      default:
        parts.push(`${key}：${plain(from)} → ${plain(to)}`);
    }
  }
  return parts;
}

const withReason = (text: string, reason: unknown) => (typeof reason === 'string' && reason ? (text ? `${text}（${reason}）` : reason) : text);

const CLAIM_OUTCOME_TEXT: Record<string, string> = {
  created: '新建客户',
  created_similar: '新建客户，名字和别人的客户相近，已开疑似单',
  renewed: '续报',
  pending: '撞单，等主管理员裁定',
};

export function describeAuditDetail(action: string, detail: unknown, options: AuditTextOptions = {}): string {
  // 经清宝草稿确认写入的操作（16.4）：照普通操作写，后面标“经由清宝”
  if (isObj(detail) && detail.via === 'assistant') {
    const { via: _via, ...rest } = detail;
    const text = describeAuditDetail(action, rest, options);
    return text ? `${text}（经由清宝）` : '经由清宝';
  }
  const statusLabel = (key: unknown) => (typeof key === 'string' ? (options.statusLabel?.(key) ?? key) : plain(key));
  if (detail === null || detail === undefined) return '';
  if (!isObj(detail)) return plain(detail);
  const d = detail;
  switch (action) {
    case 'account.create':
      return [`角色：${roleText(d.role)}`, typeof d.salesperson === 'string' ? `销售身份：${d.salesperson}` : ''].filter(Boolean).join('；');
    case 'account.update':
    case 'salesperson.update':
    case 'status.update':
      return changeParts(d).join('；');
    case 'customer.update':
      return withReason(changeParts(d).join('；') || '修改了客户信息', d.reason);
    case 'salesperson.alias_add':
    case 'salesperson.alias_remove':
      return `简称：${plain(d.alias)}`;
    case 'claim.create': {
      const outcome = typeof d.outcome === 'string' ? (CLAIM_OUTCOME_TEXT[d.outcome] ?? d.outcome) : '';
      return [outcome, typeof d.salesperson === 'string' ? `代 ${d.salesperson} 报备` : ''].filter(Boolean).join('；');
    }
    case 'case.open':
    case 'account.purge':
    case 'customer.purge':
      return withReason('', d.reason);
    case 'case.decide': {
      const parts: string[] = [];
      const option = typeof d.option === 'string' ? (CASE_OPTION_LABEL[d.option as CaseOption] ?? d.option) : '';
      if (d.redecide === true) {
        const prev = isObj(d.previous) ? d.previous : {};
        const prevDecision = typeof prev.decision === 'string' ? (CASE_DECISION_LABEL[prev.decision as keyof typeof CASE_DECISION_LABEL] ?? prev.decision) : '';
        const prevTo = typeof prev.awardedTo === 'string' ? `，归 ${prev.awardedTo}` : '';
        parts.push(`改判：${option}${prevDecision ? `（上次：${prevDecision}${prevTo}）` : ''}`);
      } else if (option) {
        parts.push(option);
      }
      if (typeof d.awardedTo === 'string') parts.push(`客户归 ${d.awardedTo}`);
      if (typeof d.newCustomer === 'string') parts.push(`另建「${d.newCustomer}」`);
      if (typeof d.merged === 'string') parts.push(`「${d.merged}」并入「${plain(d.kept)}」`);
      if (typeof d.internalNote === 'string' && d.internalNote) parts.push(`理由：${clip(d.internalNote)}`);
      if (typeof d.publicNote === 'string' && d.publicNote) parts.push(`给销售的说明：${clip(d.publicNote)}`);
      return parts.join('；');
    }
    case 'customer.merge':
      return `把「${plain(d.merged)}」并进来，跟进和报备都合到这里`;
    case 'customer.search':
      return `搜索“${plain(d.q)}”`;
    case 'customer.threshold':
      return `提醒周期：${customerWeeks(d.from)} → ${customerWeeks(d.to)}`;
    case 'customer.transfer':
      return withReason(`归属：${plain(d.from)} → ${plain(d.to)}`, d.reason);
    case 'customer.status':
      return `状态：${d.from === null || d.from === undefined ? '无' : statusLabel(d.from)} → ${statusLabel(d.to)}${d.withNote === true ? '，同时写了跟进' : ''}`;
    case 'assistant.ask': {
      const tools = Array.isArray(d.tools) ? d.tools.length : 0;
      return [
        typeof d.question === 'string' ? `问：${clip(d.question)}` : '',
        d.screenshot === true ? '附了截图' : '',
        d.kind === 'import_suggest' ? '周报导入兜底' : '',
        tools ? `用了 ${tools} 个查询` : '',
        typeof d.draft === 'string' ? `出了${d.draft === 'claim' ? '报备' : '跟进'}草稿` : '',
        typeof d.error === 'string' ? `没答上来：${d.error}` : '',
      ]
        .filter(Boolean)
        .join('；');
    }
    case 'followup.create':
      return d.statusKey ? `状态：${statusLabel(d.statusKey)}` : '';
    case 'followup.update': {
      const changes = Array.isArray(d.changes) ? d.changes.filter(isObj) : [];
      return changes
        .map((ch) => (ch.field === 'status' ? `状态：${ch.from === null ? '无' : statusLabel(ch.from)} → ${statusLabel(ch.to)}` : '内容已修改'))
        .join('；');
    }
    case 'import.commit': {
      const kind = typeof d.kind === 'string' ? (IMPORT_KIND_LABEL[d.kind as ImportKind] ?? d.kind) : '导入';
      const summary = isObj(d.summary) ? d.summary : {};
      const counts = IMPORT_OUTCOME_ORDER.filter((o) => typeof summary[o] === 'number' && summary[o] > 0).map((o) => `${IMPORT_OUTCOME_LABEL[o]} ${String(summary[o])}`);
      const parts = [`${kind}${counts.length > 0 ? `：${counts.join('、')}` : ''}`];
      if (typeof d.ignored === 'number' && d.ignored > 0) parts.push(`按规则忽略 ${d.ignored} 行`);
      if (typeof d.aliasesSaved === 'number' && d.aliasesSaved > 0) parts.push(`记住了 ${d.aliasesSaved} 个简称`);
      if (typeof d.assistantRows === 'number' && d.assistantRows > 0) parts.push(`${d.assistantRows} 行采纳了清宝的建议`);
      return parts.join('；');
    }
    case 'export.customers':
    case 'export.followups':
    case 'export.weekly':
      return `${d.format === 'csv' ? 'CSV' : 'Excel'}，${plain(d.rows)} 行`;
    case 'audit.export':
      return `${plain(d.rows)} 条`;
    case 'status.create':
      return d.terminal === true ? '终止状态（不提醒）' : `默认提醒周期：${statusWeeks(d.defaultThresholdWeeks)}`;
    case 'status.reorder':
      return Array.isArray(d.to) ? `新顺序：${d.to.map((k) => statusLabel(k)).join('、')}` : '';
    case 'system.backup':
      return `文件大小 ${sizeText(d.bytes)}`;
    case 'system.auto_backup':
      if (typeof d.error === 'string') return `失败：${d.error}`;
      return `文件大小 ${sizeText(d.bytes)}${typeof d.removed === 'number' && d.removed > 0 ? `；清理了 ${d.removed} 份过期的自动备份` : ''}`;
    default: {
      const parts = changeParts(d);
      return parts.length > 0 ? parts.join('；') : clip(JSON.stringify(d), 80);
    }
  }
}
