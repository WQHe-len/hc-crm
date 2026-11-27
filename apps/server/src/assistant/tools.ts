/**
 * 清宝能用的查询（规则文档 16.2 第一步：只查不改），以及第二步的“准备跟进草稿”“准备报备草稿”（只出草稿，不写库）。
 *
 * - 每个查询都调用页面用的同一套代码（2.3 的统一入口、第 9 节的口径），不自己拼数据库查询，
 *   所以清宝给的数和页面上一致，回收站里的客户也不会被算进去（16.3 第 2 条）。
 * - 数字由这里算好（合计、条数、谁先报早了多久），模型只负责转述（16.3 第 4 条）。
 * - 返回给模型的只有回答需要的字段：IP、登录会话一律不给（16.4）。
 * - 链接和口径都给写好的现成文字（[星河传媒](customer:1)、[看明细](/customers/list?…)、“口径：……”），
 *   模型照抄就行，不用自己拼——小模型自己拼很容易拼错。
 */
import { and, asc, eq, gte, isNull, lte } from 'drizzle-orm';
import { z } from 'zod';
import {
  AUDIT_ACTION_LABEL,
  CASE_DECISION_LABEL,
  CASE_KIND_LABEL,
  CASE_STATUS_LABEL,
  CLAIM_KIND_LABEL,
  CLAIM_SOURCE_LABEL,
  CLAIM_STATUS_LABEL,
  FOLLOWUP_KIND_LABEL,
  FOLLOWUP_SOURCE_LABEL,
  ROLE_LABEL,
  addDays,
  beijingDate,
  describeAuditDetail,
  formatBudgetFull,
  formatBudgetShort,
  isIsoDate,
  mondayOf,
  normalizeName,
  parseBudget,
  monthStartOf,
  sundayOf,
  type AuditAction,
  type ClaimDraft,
  type FollowupDraft,
  type CaseSide,
  type CustomerListItem,
  type CustomerListQuery,
  type ReminderState,
  type Role,
  type TimelineEntry,
} from '@hc/shared';
import { listSalespersons } from '../accounts/salespersons';
import { getCase, listCases } from '../cases/cases';
import { checkName } from '../customers/claims';
import { filterCustomers, getCustomerDetail, listStatuses, urgencyCompare } from '../customers/customers';
import { customerScope } from '../customers/scope';
import type { Db } from '../db/client';
import { customers, followups, salespersons } from '../db/schema';
import { reminders } from '../followups/alerts';
import { groupBySalesperson } from '../followups/views';
import { HttpError } from '../http/errors';
import type { AuthUser } from '../http/types';
import { auditUsers, listAuditEvents } from '../system/audit-log';
import type { ToolDef } from './model';

export interface ToolContext {
  db: Db;
  now: Date;
  actor: AuthUser;
}

export interface ToolOutcome {
  /** 人话写的名称和条件，显示在“正在查……”和“用了哪些查询”里 */
  label: string;
  ok: boolean;
  data: unknown;
  /** 准备好的草稿（只有 draft_followup、draft_claim 会有）：挂在这条回答上，等主管理员确认才写入 */
  draft?: FollowupDraft | ClaimDraft;
}

interface Tool<S extends z.ZodType> {
  def: ToolDef;
  args: S;
  run(ctx: ToolContext, args: z.output<S>): ToolOutcome;
}

const tool = <S extends z.ZodType>(t: Tool<S>) => t;

/* ---------- 共用的小工具 ---------- */

/** UTC 时间戳 → 北京时间“2026-11-20 14:32” */
export function beijingTime(iso: string): string {
  return new Date(new Date(iso).getTime() + 8 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ');
}

function reminderText(r: ReminderState): string {
  switch (r.kind) {
    case 'over':
      return `已超期 ${r.weeks} 周`;
    case 'due':
      return '本周到期';
    case 'ok':
      return '正常';
    case 'off':
      return '不提醒（终止状态）';
    default:
      return '不提醒';
  }
}

function budgetOf(amount: number | null, note: string) {
  return { amount: amount === null ? null : formatBudgetShort(amount), note: note || null };
}

const BUDGET_RULE = '预算金额：区间写法（比如“30-50万”）按下限记，原文在预算备注里；没填金额的客户不算进合计。';

function brief(item: CustomerListItem) {
  return {
    id: item.id,
    link: `[${item.name}](customer:${item.id})`,
    name: item.name,
    owner: item.owner.name,
    status: item.status?.label ?? null,
    firstReportedOn: item.firstReportedOn,
    budget: budgetOf(item.budgetAmount, item.budgetNote),
    lastActivity: item.lastActivity ? `${item.lastActivity.label || item.lastActivity.on}：${item.lastActivity.note}` : null,
    reminder: reminderText(item.reminder),
    ...(item.conflictPending ? { conflictPending: true } : {}),
  };
}

function timelineBrief(t: TimelineEntry) {
  return {
    when: t.periodLabel || t.periodStart,
    kind: FOLLOWUP_KIND_LABEL[t.kind],
    status: t.statusLabel,
    note: t.note || null,
    source: FOLLOWUP_SOURCE_LABEL[t.source],
    author: t.authorName || null,
  };
}

/** 去掉模型传来的 null 和空字符串，当作没填 */
function stripEmpty(raw: unknown): unknown {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return raw;
  return Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== null && v !== ''));
}

const isoDate = z.string().refine(isIsoDate, { message: '日期要写成 YYYY-MM-DD' });
const limit = z.number().int().min(1).max(50).optional();

/* ---------- 客户筛选：和客户列表同一套条件 ---------- */

const REPORTED_LABEL = { all: '全部', month: '本月', prev_month: '上月', '30d': '近 30 天', custom: '自定义' } as const;

const filterProps = {
  keyword: { type: 'string', description: '关键词：客户名（含曾用名）、归属销售、备注、预算备注里包含的文字' },
  salesperson: { type: 'string', description: '归属销售的姓名或简称' },
  status: { type: 'string', description: '跟进状态的名称，比如“重点推进”“已成交”' },
  reported: {
    type: 'string',
    enum: ['all', 'month', 'prev_month', '30d', 'custom'],
    description: '报备日期范围：all 全部、month 本月、prev_month 上月、30d 近 30 天、custom 自定义（配合 from、to）',
  },
  from: { type: 'string', description: '自定义范围的开始日期，YYYY-MM-DD' },
  to: { type: 'string', description: '自定义范围的结束日期，YYYY-MM-DD' },
  overdueOnly: { type: 'boolean', description: '只看已超期的客户' },
} as const;

const filterSchema = z.object({
  keyword: z.string().trim().max(100).optional(),
  salesperson: z.string().trim().max(50).optional(),
  status: z.string().trim().max(40).optional(),
  reported: z.enum(['all', 'month', 'prev_month', '30d', 'custom']).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  overdueOnly: z.boolean().optional(),
});
type FilterArgs = z.output<typeof filterSchema>;

interface ResolvedFilter {
  query: Partial<CustomerListQuery>;
  /** 页面网址里的筛选参数（6.3：筛选写在网址里） */
  params: URLSearchParams;
  conditions: string[];
}

function listLink(params: URLSearchParams): string {
  const qs = params.toString();
  return `[看明细](/customers/list${qs ? `?${qs}` : ''})`;
}

function resolveFilter(ctx: ToolContext, args: FilterArgs): ResolvedFilter | { error: string } {
  const query: Partial<CustomerListQuery> = {};
  const params = new URLSearchParams();
  const conditions: string[] = [];
  if (args.keyword) {
    query.q = args.keyword;
    params.set('q', args.keyword);
    conditions.push(`关键词“${args.keyword}”`);
  }
  if (args.salesperson) {
    const name = args.salesperson;
    const people = listSalespersons(ctx.db);
    const person = people.find((p) => p.name === name) ?? people.find((p) => p.aliases.some((a) => a.alias === name));
    if (!person) return { error: `没有叫“${name}”的销售。现有的销售：${people.map((p) => p.name).join('、') || '还没有'}` };
    query.salespersonId = person.id;
    params.set('sp', String(person.id));
    conditions.push(`归属销售 ${person.name}`);
  }
  if (args.status) {
    const wanted = args.status;
    const statuses = listStatuses(ctx.db);
    const status = statuses.find((s) => s.label === wanted || s.key === wanted) ?? statuses.find((s) => s.label.includes(wanted));
    if (!status) return { error: `没有叫“${wanted}”的跟进状态。现有的状态：${statuses.map((s) => s.label).join('、')}` };
    query.status = status.key;
    params.set('st', status.key);
    conditions.push(`状态“${status.label}”`);
  }
  const reported = args.reported ?? (args.from || args.to ? 'custom' : 'all');
  if (reported !== 'all') {
    query.reported = reported;
    params.set('rep', reported);
    if (reported === 'custom') {
      if (args.from) {
        query.from = args.from;
        params.set('from', args.from);
      }
      if (args.to) {
        query.to = args.to;
        params.set('to', args.to);
      }
      conditions.push(`报备日期 ${args.from ?? '最早'} 到 ${args.to ?? '今天'}`);
    } else {
      conditions.push(`报备日期：${REPORTED_LABEL[reported]}`);
    }
  }
  if (args.overdueOnly) {
    query.overdue = '1';
    params.set('od', '1');
    conditions.push('只看已超期');
  }
  return { query, params, conditions };
}

const conditionText = (conditions: string[]) => conditions.join('，') || '全部客户';

/* ---------- 查询 ---------- */

const searchCustomers = tool({
  def: {
    type: 'function',
    function: {
      name: 'search_customers',
      description: '按条件查客户。问某个客户、某类客户、某位销售名下的客户时用。返回客户列表（默认最多 20 个，越急的越靠前）、总数和“看明细”链接。',
      parameters: { type: 'object', properties: { ...filterProps, limit: { type: 'integer', minimum: 1, maximum: 50, description: '最多返回几个客户，默认 20' } } },
    },
  },
  args: filterSchema.extend({ limit }),
  run(ctx, args) {
    const resolved = resolveFilter(ctx, args);
    if ('error' in resolved) return { label: '查客户', ok: false, data: { error: resolved.error } };
    const items = filterCustomers(ctx.db, ctx.now, ctx.actor, resolved.query).sort(urgencyCompare);
    const shown = items.slice(0, args.limit ?? 20);
    return {
      label: `查客户：${conditionText(resolved.conditions)}`,
      ok: true,
      data: {
        conditions: conditionText(resolved.conditions),
        total: items.length,
        shown: shown.length,
        customers: shown.map(brief),
        listLink: listLink(resolved.params),
        budgetRule: BUDGET_RULE,
      },
    };
  },
});

const getCustomer = tool({
  def: {
    type: 'function',
    function: {
      name: 'get_customer',
      description: '看一个客户的详情：基本信息、曾用名、备注、提醒、最近的跟进时间线、报备记录和冲突单。先用 search_customers 找到客户编号再用。',
      parameters: {
        type: 'object',
        properties: { customerId: { type: 'integer', description: '客户编号（search_customers 结果里的 id）' } },
        required: ['customerId'],
      },
    },
  },
  args: z.object({ customerId: z.number().int().positive() }),
  run(ctx, { customerId }) {
    let d;
    try {
      d = getCustomerDetail(ctx.db, ctx.now, ctx.actor, customerId);
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) {
        return { label: `看客户详情：#${customerId}`, ok: false, data: { error: '没有这个客户（编号不对，或者已经彻底删除）' } };
      }
      throw err;
    }
    return {
      label: `看客户详情：${d.name}`,
      ok: true,
      data: {
        ...brief(d),
        aliases: d.aliases,
        notes: d.notes || null,
        inTrash: d.deletedAt !== null,
        reminderWeeks: d.effectiveThresholdWeeks,
        recentTimeline: d.timeline.slice(0, 12).map(timelineBrief),
        claims: d.claims?.map((c) => ({
          salesperson: c.salesperson.name,
          kind: CLAIM_KIND_LABEL[c.kind],
          status: CLAIM_STATUS_LABEL[c.status],
          source: CLAIM_SOURCE_LABEL[c.source],
          reportedOn: c.reportedOn,
          enteredAt: beijingTime(c.enteredAt),
          budget: budgetOf(c.budgetAmount, c.budgetNote),
          notes: c.notes || null,
        })),
        cases: d.cases?.map((c) => ({
          caseId: c.id,
          kind: CASE_KIND_LABEL[c.kind],
          status: CASE_STATUS_LABEL[c.status],
          openedAt: beijingTime(c.openedAt),
          otherCustomer: c.otherCustomer?.name ?? null,
        })),
        budgetRule: BUDGET_RULE,
      },
    };
  },
});

const GROUP_LABEL = { none: '', salesperson: '归属销售', status: '跟进状态', month: '报备月份' } as const;

function totals(list: CustomerListItem[]) {
  const sum = list.reduce((s, i) => s + (i.budgetAmount ?? 0), 0);
  return {
    count: list.length,
    budgetTotal: formatBudgetShort(sum),
    budgetTotalFull: formatBudgetFull(sum),
    budgetMissing: list.filter((i) => i.budgetAmount === null).length,
  };
}

function monthEnd(ym: string): string {
  return addDays(monthStartOf(addDays(`${ym}-01`, 32)), -1);
}

const customerStats = tool({
  def: {
    type: 'function',
    function: {
      name: 'customer_stats',
      description:
        '统计客户数和预算合计，可以按归属销售、跟进状态、报备月份分组。“本月新增”就是 reported=month 的客户数（和首页口径一样）。所有数字都由系统算好，直接引用。',
      parameters: {
        type: 'object',
        properties: {
          ...filterProps,
          groupBy: { type: 'string', enum: ['none', 'salesperson', 'status', 'month'], description: '按什么分组：none 不分组、salesperson 归属销售、status 跟进状态、month 报备月份' },
        },
      },
    },
  },
  args: filterSchema.extend({ groupBy: z.enum(['none', 'salesperson', 'status', 'month']).optional() }),
  run(ctx, args) {
    const resolved = resolveFilter(ctx, args);
    if ('error' in resolved) return { label: '算统计', ok: false, data: { error: resolved.error } };
    const items = filterCustomers(ctx.db, ctx.now, ctx.actor, resolved.query);
    const groupBy = args.groupBy ?? 'none';
    const linkWith = (extra: Record<string, string>) => {
      const p = new URLSearchParams(resolved.params);
      for (const [k, v] of Object.entries(extra)) p.set(k, v);
      return listLink(p);
    };
    let groups: Array<Record<string, unknown>> | undefined;
    if (groupBy === 'salesperson') {
      const by = new Map<number, { name: string; list: CustomerListItem[] }>();
      for (const i of items) {
        const g = by.get(i.owner.id) ?? { name: i.owner.name, list: [] };
        g.list.push(i);
        by.set(i.owner.id, g);
      }
      groups = [...by.entries()]
        .sort((a, b) => b[1].list.length - a[1].list.length || a[1].name.localeCompare(b[1].name, 'zh-CN'))
        .map(([id, g]) => ({ group: g.name, ...totals(g.list), listLink: linkWith({ sp: String(id) }) }));
    } else if (groupBy === 'status') {
      const order = new Map(listStatuses(ctx.db).map((s, idx) => [s.key, idx]));
      const by = new Map<string, { label: string; list: CustomerListItem[] }>();
      for (const i of items) {
        const key = i.status?.key ?? '';
        const g = by.get(key) ?? { label: i.status?.label ?? '没有状态', list: [] };
        g.list.push(i);
        by.set(key, g);
      }
      groups = [...by.entries()]
        .sort((a, b) => (order.get(a[0]) ?? 99) - (order.get(b[0]) ?? 99))
        .map(([key, g]) => ({ group: g.label, ...totals(g.list), ...(key ? { listLink: linkWith({ st: key }) } : {}) }));
    } else if (groupBy === 'month') {
      const by = new Map<string, CustomerListItem[]>();
      for (const i of items) {
        const ym = i.firstReportedOn.slice(0, 7);
        by.set(ym, [...(by.get(ym) ?? []), i]);
      }
      groups = [...by.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([ym, list]) => ({ group: ym, ...totals(list), listLink: linkWith({ rep: 'custom', from: `${ym}-01`, to: monthEnd(ym) }) }));
    }
    const conditions = conditionText(resolved.conditions);
    const missing = items.filter((i) => i.budgetAmount === null).length;
    return {
      label: `算统计：${conditions}${groupBy !== 'none' ? `，按${GROUP_LABEL[groupBy]}分` : ''}`,
      ok: true,
      data: {
        conditions,
        total: totals(items),
        ...(groups ? { groupBy: GROUP_LABEL[groupBy], groups } : {}),
        listLink: listLink(resolved.params),
        basisLine: `口径：${conditions}；只算没删除的客户，续报不算新增；预算区间按下限记${missing ? `，${missing} 个客户没填预算，没算进去` : ''}。`,
      },
    };
  },
});

const ACTION_KEYS = Object.keys(AUDIT_ACTION_LABEL) as AuditAction[];

function auditLink(params: URLSearchParams): string {
  const qs = params.toString();
  return `[在审计日志里查看](/admin/audit${qs ? `?${qs}` : ''})`;
}

const queryAuditLog = tool({
  def: {
    type: 'function',
    function: {
      name: 'query_audit_log',
      description: '查审计日志：谁在什么时候做了什么（登录、新建报备、修改客户、导出、导入等）。返回最近的记录（默认最多 20 条）、总数和“在审计日志里查看”链接。',
      parameters: {
        type: 'object',
        properties: {
          username: { type: 'string', description: '操作人的账号名' },
          action: { type: 'string', description: '操作类型的名称，比如“导出客户”“登录失败”；写“导出”会把各种导出都查出来' },
          keyword: { type: 'string', description: '关键词：对象名称、账号名、详情里包含的文字' },
          from: { type: 'string', description: '开始日期，YYYY-MM-DD' },
          to: { type: 'string', description: '结束日期，YYYY-MM-DD' },
          failedOnly: { type: 'boolean', description: '只看失败的操作' },
          limit: { type: 'integer', minimum: 1, maximum: 50, description: '最多返回几条，默认 20' },
        },
      },
    },
  },
  args: z.object({
    username: z.string().trim().max(50).optional(),
    action: z.string().trim().max(40).optional(),
    keyword: z.string().trim().max(100).optional(),
    from: isoDate.optional(),
    to: isoDate.optional(),
    failedOnly: z.boolean().optional(),
    limit,
  }),
  run(ctx, args) {
    const conditions: string[] = [];
    const params = new URLSearchParams();
    let userId: number | undefined;
    if (args.username) {
      const wanted = args.username.toLowerCase();
      const users = auditUsers(ctx.db);
      const user = users.find((u) => u.username.toLowerCase() === wanted);
      if (!user) return { label: '查审计日志', ok: false, data: { error: `审计日志里没有账号“${args.username}”的记录。出现过的账号：${users.map((u) => u.username).join('、')}` } };
      userId = user.userId;
      params.set('user', String(user.userId));
      conditions.push(`操作人 ${user.username}`);
    }
    let actions: Array<AuditAction | undefined> = [undefined];
    if (args.action) {
      const wanted = args.action;
      const exact = ACTION_KEYS.filter((k) => k === wanted || AUDIT_ACTION_LABEL[k] === wanted);
      // 只看失败时，“登录”也要查“登录失败”：失败的登录记在单独的操作类型里
      const withFailed = args.failedOnly ? exact.flatMap((k) => [k, ...ACTION_KEYS.filter((f) => f === `${k}_failed`)]) : exact;
      const matched = withFailed.length > 0 ? withFailed : ACTION_KEYS.filter((k) => AUDIT_ACTION_LABEL[k].includes(wanted));
      if (matched.length === 0) return { label: '查审计日志', ok: false, data: { error: `没有叫“${wanted}”的操作类型。可以用的：${ACTION_KEYS.map((k) => AUDIT_ACTION_LABEL[k]).join('、')}` } };
      actions = matched;
      if (matched.length === 1 && matched[0]) params.set('action', matched[0]);
      conditions.push(`操作：${matched.map((k) => AUDIT_ACTION_LABEL[k]).join('、')}`);
    }
    if (args.keyword) {
      params.set('q', args.keyword);
      conditions.push(`关键词“${args.keyword}”`);
    }
    if (args.from) params.set('from', args.from);
    if (args.to) params.set('to', args.to);
    if (args.from || args.to) conditions.push(`日期 ${args.from ?? '最早'} 到 ${args.to ?? '今天'}`);
    if (args.failedOnly) {
      params.set('failed', '1');
      conditions.push('只看失败');
    }
    const pageSize = args.limit ?? 20;
    const statuses = new Map(listStatuses(ctx.db).map((s) => [s.key, s.label]));
    let total = 0;
    const events = actions
      .flatMap((action) => {
        const res = listAuditEvents(ctx.db, {
          ...(userId ? { userId } : {}),
          ...(action ? { action } : {}),
          ...(args.keyword ? { q: args.keyword } : {}),
          ...(args.from ? { from: args.from } : {}),
          ...(args.to ? { to: args.to } : {}),
          ...(args.failedOnly ? { success: '0' as const } : {}),
          page: 1,
          pageSize,
        });
        total += res.total;
        return res.items;
      })
      .sort((a, b) => b.at.localeCompare(a.at) || b.id - a.id)
      .slice(0, pageSize)
      // 不给 IP 和登录会话（16.4）
      .map((e) => ({
        at: beijingTime(e.at),
        user: e.username ?? '（系统）',
        role: e.role ? (ROLE_LABEL[e.role as Role] ?? e.role) : null,
        action: AUDIT_ACTION_LABEL[e.action as AuditAction] ?? e.action,
        object: e.objectName,
        success: e.success,
        detail: describeAuditDetail(e.action, e.detail, { statusLabel: (key) => statuses.get(key) ?? key }) || null,
      }));
    const text = conditions.join('，') || '最近的操作';
    return { label: `查审计日志：${text}`, ok: true, data: { conditions: text, total, shown: events.length, events, auditLink: auditLink(params) } };
  },
});

const weeklyTodo = tool({
  def: {
    type: 'function',
    function: {
      name: 'weekly_todo',
      description: '本周待办：按销售分组列出已超期和本周到期的客户，每个附最近一次动向。和首页“超期未跟进”是同一份数据。',
      parameters: { type: 'object', properties: {} },
    },
  },
  args: z.object({}),
  run(ctx) {
    const today = beijingDate(ctx.now);
    const { items } = reminders(ctx.db, ctx.now, ctx.actor);
    const by = new Map<number, { salesperson: string; list: CustomerListItem[] }>();
    for (const i of items) {
      const g = by.get(i.owner.id) ?? { salesperson: i.owner.name, list: [] };
      g.list.push(i);
      by.set(i.owner.id, g);
    }
    return {
      label: '列本周待办',
      ok: true,
      data: {
        today,
        week: `${mondayOf(today)} 到 ${sundayOf(today)}`,
        overdueTotal: items.filter((i) => i.reminder.kind === 'over').length,
        dueTotal: items.filter((i) => i.reminder.kind === 'due').length,
        groups: [...by.values()].map((g) => ({
          salesperson: g.salesperson,
          overdue: g.list.filter((i) => i.reminder.kind === 'over').length,
          due: g.list.filter((i) => i.reminder.kind === 'due').length,
          customers: g.list.map(brief),
        })),
        overdueListLink: '[看已超期的客户](/customers/list?od=1)',
      },
    };
  },
});

const weeklyActivity = tool({
  def: {
    type: 'function',
    function: {
      name: 'weekly_activity',
      description: '本周（或上周）各销售的客户动向，用来写“本周动向总结”。只有手工跟进和周报导入的动向，不含冲突单和报备的任何信息。',
      parameters: {
        type: 'object',
        properties: { week: { type: 'string', enum: ['this', 'last'], description: 'this 本周（周一到今天），last 上周' } },
      },
    },
  },
  args: z.object({ week: z.enum(['this', 'last']).optional() }),
  run(ctx, args) {
    const today = beijingDate(ctx.now);
    const last = args.week === 'last';
    const monday = mondayOf(last ? addDays(today, -7) : today);
    const end = last ? sundayOf(monday) : today;
    const rows = ctx.db
      .select({ f: followups, customerName: customers.name, salespersonName: salespersons.name })
      .from(followups)
      .innerJoin(customers, eq(customers.id, followups.customerId))
      .innerJoin(salespersons, eq(salespersons.id, followups.salespersonId))
      .where(
        and(
          eq(followups.kind, 'activity'),
          gte(followups.periodStart, monday),
          lte(followups.periodStart, end),
          isNull(customers.deletedAt),
          customerScope(ctx.actor),
        ),
      )
      .orderBy(asc(followups.periodStart), asc(followups.id))
      .all();
    const bySales = new Map<string, Map<number, { id: number; link: string; name: string; updates: Array<{ when: string; note: string; source: string }> }>>();
    for (const r of rows) {
      const people = bySales.get(r.salespersonName) ?? new Map();
      const c = people.get(r.f.customerId) ?? { id: r.f.customerId, link: `[${r.customerName}](customer:${r.f.customerId})`, name: r.customerName, updates: [] };
      c.updates.push({ when: r.f.periodLabel || r.f.periodStart, note: r.f.note, source: FOLLOWUP_SOURCE_LABEL[r.f.source] });
      people.set(r.f.customerId, c);
      bySales.set(r.salespersonName, people);
    }
    const weeklyCounts = last
      ? undefined
      : groupBySalesperson(ctx.db, filterCustomers(ctx.db, ctx.now, ctx.actor, {})).map((g) => ({
          salesperson: g.salesperson.name,
          updatedThisWeek: `${g.updatedThisWeek} / ${g.activeCount}`,
        }));
    return {
      label: last ? '整理上周动向' : '整理本周动向',
      ok: true,
      data: {
        range: `${monday} 到 ${end}`,
        groups: [...bySales.entries()].map(([salesperson, people]) => ({ salesperson, customers: [...people.values()] })),
        ...(weeklyCounts ? { weeklyCounts } : {}),
        rules: '只算手工跟进和周报导入的动向；系统自动写的（报备建档、续报、归属变更、状态变更）不算。“本周已更新 X / Y”是非终止状态的客户里本周有动向的个数。',
      },
    };
  },
});

function leadText(holder: CaseSide, claimant: CaseSide): string | null {
  const a = holder.claim;
  const b = claimant.claim;
  if (!a || !b) return null;
  // 旧系统迁移来的报备没有可靠的录入时间，按报备日期比（D4）
  if (a.source === 'legacy' || b.source === 'legacy') {
    const days = Math.abs(new Date(a.reportedOn).getTime() - new Date(b.reportedOn).getTime()) / 86_400_000;
    return days === 0 ? '报备日期是同一天' : `报备日期早 ${days} 天`;
  }
  let minutes = Math.round(Math.abs(new Date(a.enteredAt).getTime() - new Date(b.enteredAt).getTime()) / 60_000);
  const d = Math.floor(minutes / 1440);
  minutes -= d * 1440;
  const h = Math.floor(minutes / 60);
  const m = minutes - h * 60;
  const parts = [d ? `${d} 天` : '', h ? `${h} 小时` : '', m ? `${m} 分` : ''].filter(Boolean);
  return parts.length ? `录入时间早 ${parts.join(' ')}` : '录入时间相同';
}

function sideOf(s: CaseSide) {
  return {
    role: s.role === 'holder' ? '原归属人' : '新报备人',
    salesperson: s.salesperson?.name ?? null,
    customer: s.customer ? { name: s.customer.name, link: `[${s.customer.name}](customer:${s.customer.id})`, ownerName: s.customer.ownerName, deleted: s.customer.deleted } : null,
    claim: s.claim
      ? {
          reportedOn: s.claim.reportedOn,
          enteredAt: beijingTime(s.claim.enteredAt),
          kind: CLAIM_KIND_LABEL[s.claim.kind],
          status: CLAIM_STATUS_LABEL[s.claim.status],
          source: CLAIM_SOURCE_LABEL[s.claim.source],
          budget: budgetOf(s.claim.budgetAmount, s.claim.budgetNote),
          notes: s.claim.notes || null,
        }
      : null,
    reportedFirst: s.first,
    recentFollowups: s.recentFollowups.slice(0, 5).map(timelineBrief),
  };
}

const conflictCases = tool({
  def: {
    type: 'function',
    function: {
      name: 'conflict_cases',
      description: '冲突单。不传 caseId 时列出待裁定的冲突单；传 caseId 时返回这张单的全部材料（双方报备、相关跟进、说明、谁先报）。整理时只摆事实，不建议判给谁。',
      parameters: { type: 'object', properties: { caseId: { type: 'integer', description: '冲突单编号' } } },
    },
  },
  args: z.object({ caseId: z.number().int().positive().optional() }),
  run(ctx, { caseId }) {
    if (!caseId) {
      const list = listCases(ctx.db, ctx.now, 'pending');
      return {
        label: '查待裁定的冲突单',
        ok: true,
        data: {
          pendingCount: list.length,
          cases: list.map((c) => ({
            caseId: c.id,
            kind: CASE_KIND_LABEL[c.kind],
            customer: c.customer ? { name: c.customer.name, link: `[${c.customer.name}](customer:${c.customer.id})` } : null,
            otherCustomer: c.otherCustomer?.name ?? null,
            holder: c.holder?.name ?? null,
            claimant: c.claimant?.name ?? null,
            waitingDays: c.waitingDays,
          })),
        },
      };
    }
    let d;
    try {
      d = getCase(ctx.db, ctx.now, ctx.actor, caseId);
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) return { label: `整理冲突单：#${caseId}`, ok: false, data: { error: '没有这张冲突单' } };
      throw err;
    }
    const first = d.holderSide.first ? d.holderSide : d.claimantSide.first ? d.claimantSide : null;
    return {
      label: `整理冲突单：${d.customer?.name ?? `#${caseId}`}`,
      ok: true,
      data: {
        caseId: d.id,
        kind: CASE_KIND_LABEL[d.kind],
        status: CASE_STATUS_LABEL[d.status],
        decision: d.decision ? CASE_DECISION_LABEL[d.decision] : null,
        customer: d.customer ? { name: d.customer.name, link: `[${d.customer.name}](customer:${d.customer.id})` } : null,
        otherCustomer: d.otherCustomer ? { name: d.otherCustomer.name, link: `[${d.otherCustomer.name}](customer:${d.otherCustomer.id})` } : null,
        openedAt: beijingTime(d.openedAt),
        waitingDays: d.waitingDays,
        holderSide: sideOf(d.holderSide),
        claimantSide: sideOf(d.claimantSide),
        reportedFirst: first?.salesperson?.name ?? null,
        lead: leadText(d.holderSide, d.claimantSide),
        notes: d.notes.map((n) => ({ author: n.authorName, at: beijingTime(n.createdAt), text: n.body })),
        ...(d.status !== 'pending' ? { internalNote: d.internalNote || null, publicNote: d.publicNote || null } : {}),
        reminder: '只摆事实，不建议判给谁；最后由主管理员裁定。',
      },
    };
  },
});

const listSalespeople = tool({
  def: {
    type: 'function',
    function: {
      name: 'list_salespersons',
      description: '销售名单：姓名、在职还是离职、简称、名下客户数。',
      parameters: { type: 'object', properties: {} },
    },
  },
  args: z.object({}),
  run(ctx) {
    return {
      label: '查销售名单',
      ok: true,
      data: listSalespersons(ctx.db).map((p) => ({
        name: p.name,
        active: p.active ? '在职' : '离职',
        aliases: p.aliases.map((a) => a.alias),
        customerCount: p.customerCount,
      })),
    };
  },
});

/* ---------- 第二步：报备草稿（一句话新建报备；写跟进时客户还没建档） ---------- */

/** “小陈”“老陈”“阿陈”“陈总”“静姐”“航哥”这类叫法：去掉前后的称呼，剩下的是姓或名 */
const NICK_PREFIX = /^[小老阿]/;
const NICK_SUFFIX = /(总|姐|哥|经理|老师)$/;

/**
 * 按原话对销售名单（只认在职的）：全名 → 简称表 → 去掉称呼后按姓对 → 按名字里的字对。
 * 每一步都是名单里只有一位对得上才算；好几位都对得上、或者一位都对不上，就返回 null，由主管理员在卡片上选（16.2）。
 */
export function matchSalesperson(db: Db, raw: string): { id: number; name: string } | null {
  const text = raw.replace(/\s+/g, '');
  if (!text) return null;
  const people = listSalespersons(db).filter((p) => p.active);
  const exact = people.find((p) => p.name === text) ?? people.find((p) => p.aliases.some((a) => a.alias === text));
  if (exact) return { id: exact.id, name: exact.name };
  const core = text.replace(NICK_PREFIX, '').replace(NICK_SUFFIX, '');
  if (!core) return null;
  for (const hits of [people.filter((p) => p.name.startsWith(core)), people.filter((p) => p.name.includes(core) || core.includes(p.name))]) {
    const only = hits.length === 1 ? hits[0] : undefined;
    if (only) return { id: only.id, name: only.name };
    if (hits.length > 1) return null;
  }
  return null;
}

/** 查重结果写成给模型看的话：和卡片上的实时查重、确认时的新建报备是同一套规则（4.2） */
function nameCheckText(ctx: ToolContext, name: string, sp: { id: number; name: string } | null): string {
  const r = checkName(ctx.db, ctx.actor, name, sp?.id);
  const candidates = r.candidates ?? [];
  const link = (c: (typeof candidates)[number]) => `[${c.name}](customer:${c.customerId})（归${c.ownerName}）`;
  const exact = candidates.find((c) => c.kind === 'exact');
  const similar = candidates.filter((c) => c.kind === 'similar').slice(0, 5);
  const similarText = similar.length > 0 ? `名字相近的客户：${similar.map(link).join('、')}。如果主管理员说的就是其中一家，提醒他放弃这张草稿。` : '';
  if (exact) {
    if (!sp) return `系统里已经有同名客户 ${link(exact)}：归属销售选${exact.ownerName}就记一次续报，选别人会开冲突单交主管理员裁定。`;
    if (r.own?.kind === 'exact') return `这是${sp.name}已有的客户 ${link(exact)}：确认后记一次续报，不会新建客户。`;
    return `系统里已经有同名客户 ${link(exact)}：确认后这条报备进入待裁定，开冲突单交主管理员裁定，客户仍归${exact.ownerName}。`;
  }
  if (sp && r.own?.kind === 'similar') return `和${sp.name}已有的「${r.own.name}」名字相近：确认时卡片会问是不是同一家，是就记续报，不是就新建客户。${similarText}`;
  if (similar.length > 0) return `${similarText}不是的话，确认后照样新建客户，同时开一张疑似撞单交主管理员确认。`;
  return '系统里没有同名或名字相近的客户，确认后新建客户。';
}

interface ClaimInput {
  customerName: string;
  salesperson?: string | undefined;
  budget?: string | undefined;
  notes?: string | undefined;
}

/** 准备一张报备草稿：不写库，主管理员在卡片上核对、选好归属销售，确认后按新建报备写入 */
function claimDraftOutcome(ctx: ToolContext, input: ClaimInput, label: string, lead: string): ToolOutcome {
  const sp = input.salesperson ? matchSalesperson(ctx.db, input.salesperson) : null;
  const draft: ClaimDraft = {
    kind: 'claim',
    createdOn: beijingDate(ctx.now),
    customerName: input.customerName,
    salespersonId: sp?.id ?? null,
    salespersonHint: input.salesperson && !sp ? input.salesperson : null,
    budget: input.budget ?? '',
    notes: input.notes ?? '',
    extras: [],
  };
  return {
    label,
    ok: true,
    draft,
    data: {
      draft: `${lead}报备草稿已生成，挂在这条回答下面。还没有写入：主管理员在卡片上核对、选好归属销售，点“确认写入”后才按新建报备写入，查重和撞单照常。回答时简短说明草稿里有什么，提醒主管理员确认，不要说已经报好了。`,
      salesperson: sp
        ? `归属销售：${sp.name}（按“${input.salesperson}”对上的名单，回答里写明，主管理员可以在卡片上改）`
        : input.salesperson
          ? `“${input.salesperson}”没在在职销售名单里对上，归属销售空着，请主管理员在卡片上选一位`
          : '没说归属销售，请主管理员在卡片上选一位',
      nameCheck: nameCheckText(ctx, input.customerName, sp),
      items: [`客户名称：${input.customerName}`, ...(input.budget ? [`预算：${input.budget}`] : []), ...(input.notes ? [`备注：${input.notes}`] : [])],
    },
  };
}

const draftClaim = tool({
  def: {
    type: 'function',
    function: {
      name: 'draft_claim',
      description:
        '主管理员要新建报备、报一个新客户时（比如“帮我报个新客户：云杉文旅，归小陈，预算 30-50 万，对方想做春节档”），准备一张报备草稿。' +
        '这一步不写库：主管理员在卡片上核对、选好归属销售，确认后才按新建报备写入，查重和撞单照常。结果里写明了查重情况（新建、续报、会开冲突单、有名字相近的客户），回答时照着说。',
      parameters: {
        type: 'object',
        properties: {
          customerName: { type: 'string', description: '客户（公司）名称，照原话写，不要自己加“有限公司”这类字' },
          salesperson: { type: 'string', description: '归属销售，照原话写（比如“陈静”“小陈”“林总”）；没说就不传，不要自己猜' },
          budget: { type: 'string', description: '预算，照原文写（比如“30-50万”“待定”）；没说就不传' },
          notes: { type: 'string', description: '备注：对方的需求、进展、时间点，尽量用原话，只去掉“帮我报一下”这类对你说的话；日期、数字、人名不改不省，不编原话里没有的；没有就不传' },
        },
        required: ['customerName'],
      },
    },
  },
  args: z.object({
    customerName: z.string().trim().min(1).max(100),
    salesperson: z.string().trim().max(40).optional(),
    budget: z.string().trim().max(100).optional(),
    notes: z.string().trim().max(1000).optional(),
  }),
  run(ctx, args) {
    const label = `准备报备草稿：${args.customerName}`;
    if (!normalizeName(args.customerName)) return { label, ok: false, data: { error: '客户名称不能只有标点和空格' } };
    return claimDraftOutcome(ctx, args, label, '');
  },
});

/* ---------- 第二步：一句话写跟进（只出草稿） ---------- */

const draftFollowup = tool({
  def: {
    type: 'function',
    function: {
      name: 'draft_followup',
      description:
        '主管理员用一句话说了某个客户的进展（比如“刚和星河传媒开完会，对方想把预算提到 80 万，月底前要报价”）时，准备一张跟进草稿：一条跟进，' +
        '有提到预算就加一处预算修改，明确说了推进到什么阶段才加状态修改。这一步不写库，主管理员在草稿卡片上确认后才写入。' +
        '系统里查不到这个客户时，会自动改出一张报备草稿（进展写进备注），不用再调用 draft_claim。',
      parameters: {
        type: 'object',
        properties: {
          customerName: { type: 'string', description: '客户名称，照原话写' },
          note: { type: 'string', description: '跟进内容：尽量用原话，只去掉“帮我记一下”这类对你说的话。日期和时间（比如“下周二”“月底前”）、数字、人名一个字都不能改、不能省，也不要编原话里没有的内容' },
          budget: { type: 'string', description: '原话里提到的新预算，照原文写，比如“80万”“30-50万”；没提到就不传' },
          status: { type: 'string', description: '原话里明确说了推进到什么阶段时，填对应的跟进状态名称（比如“重点推进”“已成交”）；没说就不传' },
        },
        required: ['customerName', 'note'],
      },
    },
  },
  args: z.object({
    customerName: z.string().trim().min(1).max(100),
    note: z.string().trim().min(1, '跟进内容不能为空').max(1000),
    budget: z.string().trim().max(100).optional(),
    status: z.string().trim().max(40).optional(),
  }),
  run(ctx, args) {
    const label = `准备跟进草稿：${args.customerName}`;
    const found = filterCustomers(ctx.db, ctx.now, ctx.actor, { q: args.customerName });
    if (found.length === 0) {
      // 系统里还没有这个客户：记不了跟进，改出一张报备草稿，进展写进备注（16.2）
      if (!normalizeName(args.customerName)) return { label, ok: false, data: { error: '客户名称不能只有标点和空格' } };
      const lead =
        `系统里没有“${args.customerName}”这个客户，记不了跟进，已改为准备一张报备草稿（进展写在备注里）。` +
        '回答时先说系统里还没有这个客户，问主管理员要不要先报备建档；名字可能写错了的话，看下面的 nameCheck。' +
        (args.status ? `新报备的客户从“新增客户”开始，“${args.status}”要建档后再改，回答里提一句。` : '');
      return claimDraftOutcome(ctx, { customerName: args.customerName, budget: args.budget, notes: args.note }, `准备报备草稿：${args.customerName}（还没建档）`, lead);
    }
    const norm = normalizeName(args.customerName);
    const exact = found.filter((i) => normalizeName(i.name) === norm);
    const chosen = exact.length === 1 ? exact[0] : found.length === 1 ? found[0] : undefined;
    const pick = (i: CustomerListItem) => ({ id: i.id, name: i.name, owner: i.owner.name });
    let status: FollowupDraft['status'] = null;
    let statusNote: string | null = null;
    if (args.status) {
      const statuses = listStatuses(ctx.db);
      const target = statuses.find((s) => s.label === args.status || s.key === args.status) ?? statuses.find((s) => s.label.includes(args.status ?? ''));
      if (!target) statusNote = `没有叫“${args.status}”的跟进状态，草稿里没加状态修改`;
      else if (chosen?.status?.key === target.key) statusNote = `客户已经是“${target.label}”了，不用改状态`;
      else status = { from: chosen?.status ? { key: chosen.status.key, label: chosen.status.label } : null, to: { key: target.key, label: target.label, terminal: target.terminal } };
    }
    let budget: FollowupDraft['budget'] = null;
    if (args.budget) {
      const parsed = parseBudget(args.budget);
      if (parsed.amount !== null || parsed.note) {
        budget = { from: chosen ? (chosen.budgetAmount !== null ? formatBudgetShort(chosen.budgetAmount) + (chosen.budgetNote ? `（${chosen.budgetNote}）` : '') : chosen.budgetNote || '没填') : '', to: args.budget };
      }
    }
    const draft: FollowupDraft = {
      kind: 'followup',
      createdOn: beijingDate(ctx.now),
      customer: chosen ? pick(chosen) : null,
      candidates: chosen ? [] : found.slice(0, 8).map(pick),
      note: args.note,
      budget,
      status,
    };
    return {
      label,
      ok: true,
      draft,
      data: {
        draft: '草稿已生成，挂在这条回答下面。还没有写入，要主管理员在卡片上核对、点“确认写入”才写。回答时简短说明草稿里有哪几项，提醒主管理员确认，不要说已经写入。',
        customer: chosen ? `[${chosen.name}](customer:${chosen.id})` : null,
        ...(chosen ? {} : { candidates: found.slice(0, 8).map((i) => `[${i.name}](customer:${i.id})（${i.owner.name}）`), pickFirst: '有几个名字相近的客户，请主管理员在卡片上选是哪一个' }),
        items: ['一条跟进（记在今天）', ...(budget ? [`预算改成“${budget.to}”`] : []), ...(status ? [`状态改成“${status.to.label}”（默认不勾）`] : [])],
        ...(statusNote ? { statusNote } : {}),
      },
    };
  },
});

const ALL_TOOLS = [searchCustomers, getCustomer, customerStats, queryAuditLog, weeklyTodo, weeklyActivity, conflictCases, listSalespeople, draftFollowup, draftClaim];

/** 会出草稿的两个工具：回答里说有草稿、却一个都没调用时，系统提醒一次（service.ts） */
export const DRAFT_TOOLS: ReadonlySet<string> = new Set([draftFollowup.def.function.name, draftClaim.def.function.name]);

const BY_NAME = new Map<string, Tool<z.ZodType>>(ALL_TOOLS.map((t) => [t.def.function.name, t as unknown as Tool<z.ZodType>]));

export const TOOL_DEFS: ToolDef[] = ALL_TOOLS.map((t) => t.def);

export interface ToolRun extends ToolOutcome {
  name: string;
  /** 校验过的查询条件（写审计用） */
  args: unknown;
}

/** 执行模型要求的一个查询；条件不对、查不到都作为结果交回给模型，不抛错 */
export function runTool(ctx: ToolContext, name: string, rawArgs: string): ToolRun {
  const t = BY_NAME.get(name);
  if (!t) return { name, args: rawArgs, label: `未知的查询：${name}`, ok: false, data: { error: `没有叫 ${name} 的查询` } };
  let json: unknown;
  try {
    json = rawArgs.trim() ? JSON.parse(rawArgs) : {};
  } catch {
    return { name, args: rawArgs, label: name, ok: false, data: { error: '查询条件不是有效的 JSON' } };
  }
  const parsed = t.args.safeParse(stripEmpty(json));
  if (!parsed.success) {
    return { name, args: json, label: name, ok: false, data: { error: `查询条件不对：${parsed.error.issues[0]?.message ?? ''}` } };
  }
  try {
    return { name, args: parsed.data, ...t.run(ctx, parsed.data) };
  } catch (err) {
    if (err instanceof HttpError) return { name, args: parsed.data, label: name, ok: false, data: { error: err.message } };
    throw err;
  }
}

/** 交给模型的查询结果；太长的截断（列表本身已经限了条数，这里只是兜底） */
export function serializeForModel(data: unknown, max = 20_000): string {
  const text = JSON.stringify(data);
  return text.length <= max ? text : `${text.slice(0, max)}…（结果太长，后面省略了；完整内容请看结果里的链接）`;
}
