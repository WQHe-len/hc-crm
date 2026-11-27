/**
 * 数据库表结构，对应规则文档 3.2。
 *
 * 约定：
 * - 时间戳存 UTC ISO 字符串（2026-11-20T04:00:00.000Z），显示时转北京时间。
 * - 业务日期存 'YYYY-MM-DD'（北京时间的日期）。
 * - 枚举值存英文代码，中文名在 @hc/shared 的 domain.ts。
 * - 唯一性尽量交给数据库：唯一主管理员、在用用户名唯一、客户标准化名唯一、同一客户同一周只有一条周报导入动向。
 */
import { sql } from 'drizzle-orm';
import { check, index, integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

const now = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;
const createdAt = () => text('created_at').notNull().default(now);
const updatedAt = () => text('updated_at').notNull().default(now);

export const ROLE_CODES = ['super_admin', 'manager', 'sales'] as const;

/** 销售身份：客户归属记在这里，不记在账号上 */
export const salespersons = sqliteTable('salespersons', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull().unique(),
  active: integer('active', { mode: 'boolean' }).notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** 销售简称，比如“海潮”→ 某位销售；全库唯一 */
export const salespersonAliases = sqliteTable('salesperson_aliases', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  alias: text('alias').notNull().unique(),
  salespersonId: integer('salesperson_id')
    .notNull()
    .references(() => salespersons.id, { onDelete: 'cascade' }),
  createdAt: createdAt(),
});

export const users = sqliteTable(
  'users',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    username: text('username').notNull(),
    /** 小写后的用户名，用来保证“在用账号里唯一、不区分大小写” */
    usernameNorm: text('username_norm').notNull(),
    passwordHash: text('password_hash').notNull(),
    role: text('role', { enum: ROLE_CODES }).notNull(),
    active: integer('active', { mode: 'boolean' }).notNull().default(true),
    salespersonId: integer('salesperson_id').references(() => salespersons.id, { onDelete: 'restrict' }),
    mustChangePassword: integer('must_change_password', { mode: 'boolean' }).notNull().default(true),
    lastLoginAt: text('last_login_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: text('deleted_at'),
  },
  (t) => [
    uniqueIndex('users_username_active').on(t.usernameNorm).where(sql`deleted_at is null`),
    uniqueIndex('users_one_super_admin').on(t.role).where(sql`role = 'super_admin' and deleted_at is null`),
    uniqueIndex('users_salesperson_active').on(t.salespersonId).where(sql`salesperson_id is not null and deleted_at is null`),
    check('users_sales_need_salesperson', sql`role <> 'sales' or salesperson_id is not null`),
  ],
);

/** 登录会话：只存令牌的哈希，可以随时吊销 */
export const sessions = sqliteTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
    expiresAt: text('expires_at').notNull(),
    lastSeenAt: text('last_seen_at').notNull().default(now),
    revokedAt: text('revoked_at'),
    ip: text('ip'),
    userAgent: text('user_agent'),
  },
  (t) => [index('sessions_user').on(t.userId)],
);

/** 跟进状态：7 个内置 + 主管理员加的自定义状态 */
export const followupStatuses = sqliteTable('followup_statuses', {
  key: text('key').primaryKey(),
  label: text('label').notNull().unique(),
  terminal: integer('terminal', { mode: 'boolean' }).notNull().default(false),
  /** 默认提醒周期（周）；0 表示不提醒，终止状态为空 */
  defaultThresholdWeeks: integer('default_threshold_weeks'),
  sortOrder: integer('sort_order').notNull().default(0),
  builtin: integer('builtin', { mode: 'boolean' }).notNull().default(false),
  /** 设计规范里的样式：new / key / ongoing / wait / won / pause / lost / custom-1 … custom-6 */
  tone: text('tone').notNull().default('new'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const customers = sqliteTable(
  'customers',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    name: text('name').notNull(),
    nameNorm: text('name_norm').notNull(),
    ownerSalespersonId: integer('owner_salesperson_id')
      .notNull()
      .references(() => salespersons.id, { onDelete: 'restrict' }),
    /** 报备日期：首次有效报备的业务日期，用于统计 */
    firstReportedOn: text('first_reported_on').notNull(),
    budgetAmount: integer('budget_amount'),
    budgetNote: text('budget_note').notNull().default(''),
    notes: text('notes').notNull().default(''),
    /** 当前跟进状态，系统维护：最新一条有状态的跟进 */
    currentStatusKey: text('current_status_key').references(() => followupStatuses.key, { onDelete: 'restrict' }),
    /** 最近动向日期，系统维护 */
    lastActivityOn: text('last_activity_on'),
    /** 单独设置的提醒周期；为空时用状态默认值 */
    thresholdWeeks: integer('threshold_weeks'),
    createdByUserId: integer('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: text('deleted_at'),
  },
  (t) => [
    uniqueIndex('customers_name_norm_active').on(t.nameNorm).where(sql`deleted_at is null`),
    index('customers_owner').on(t.ownerSalespersonId),
  ],
);

/** 曾用名：改名或合并后留下的旧名字，查重时一起比对 */
export const customerAliases = sqliteTable(
  'customer_aliases',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    customerId: integer('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    alias: text('alias').notNull(),
    aliasNorm: text('alias_norm').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('customer_aliases_norm').on(t.aliasNorm), index('customer_aliases_customer').on(t.customerId)],
);

/** 冲突单：同名撞单或名字相近，由主管理员裁定 */
export const conflictCases = sqliteTable(
  'conflict_cases',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    kind: text('kind', { enum: ['same_name', 'similar'] }).notNull(),
    status: text('status', { enum: ['pending', 'decided', 'dismissed', 'withdrawn'] }).notNull().default('pending'),
    customerId: integer('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    /** 疑似单涉及的另一个客户 */
    otherCustomerId: integer('other_customer_id').references(() => customers.id, { onDelete: 'cascade' }),
    decision: text('decision', { enum: ['keep_owner', 'transfer', 'merge', 'distinct'] }),
    awardedSalespersonId: integer('awarded_salesperson_id').references(() => salespersons.id, { onDelete: 'restrict' }),
    /** 原归属人：同名单是开单时客户的归属销售，疑似单是已有客户的归属销售（改判时要知道双方是谁） */
    holderSalespersonId: integer('holder_salesperson_id'),
    /** 新报备人：同名单是撞单的销售，疑似单是新客户的归属销售 */
    claimantSalespersonId: integer('claimant_salesperson_id'),
    /** 裁定理由，必填，只有主管理员能看 */
    internalNote: text('internal_note').notNull().default(''),
    /** 销售可见说明 */
    publicNote: text('public_note').notNull().default(''),
    openedAt: text('opened_at').notNull().default(now),
    decidedByUserId: integer('decided_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    decidedAt: text('decided_at'),
    updatedAt: updatedAt(),
  },
  (t) => [index('conflict_cases_status').on(t.status), index('conflict_cases_customer').on(t.customerId)],
);

/** 报备：谁在哪天报了哪个客户 */
export const claims = sqliteTable(
  'claims',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    customerId: integer('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    salespersonId: integer('salesperson_id')
      .notNull()
      .references(() => salespersons.id, { onDelete: 'restrict' }),
    reportedOn: text('reported_on').notNull(),
    /** 系统录入时间，不能修改；撞单时用它判断谁先报（D4） */
    enteredAt: text('entered_at').notNull().default(now),
    kind: text('kind', { enum: ['first', 'renew', 'conflict'] }).notNull(),
    source: text('source', { enum: ['manual', 'table_import', 'weekly_import', 'legacy'] }).notNull(),
    status: text('status', { enum: ['valid', 'pending', 'rejected', 'withdrawn', 'transferred'] }).notNull(),
    budgetAmount: integer('budget_amount'),
    budgetNote: text('budget_note').notNull().default(''),
    notes: text('notes').notNull().default(''),
    caseId: integer('case_id').references(() => conflictCases.id, { onDelete: 'set null' }),
    createdByUserId: integer('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('claims_customer').on(t.customerId),
    index('claims_salesperson').on(t.salespersonId),
    index('claims_case').on(t.caseId),
  ],
);

/** 冲突单里当事销售和主管理员留的说明 */
export const caseNotes = sqliteTable(
  'case_notes',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    caseId: integer('case_id')
      .notNull()
      .references(() => conflictCases.id, { onDelete: 'cascade' }),
    authorUserId: integer('author_user_id').references(() => users.id, { onDelete: 'set null' }),
    authorName: text('author_name').notNull(),
    body: text('body').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('case_notes_case').on(t.caseId)],
);

/** 主管理员裁定“不是同一客户”的两个客户，以后不再互相提示疑似 */
export const distinctPairs = sqliteTable(
  'distinct_pairs',
  {
    customerAId: integer('customer_a_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    customerBId: integer('customer_b_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    caseId: integer('case_id').references(() => conflictCases.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.customerAId, t.customerBId] }),
    check('distinct_pairs_ordered', sql`customer_a_id < customer_b_id`),
  ],
);

/** 跟进：挂在客户上的动向流水 */
export const followups = sqliteTable(
  'followups',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    customerId: integer('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['activity', 'created', 'renewed', 'transferred', 'status_changed'] }).notNull(),
    /** 可以为空：历史周只记动向，不记状态 */
    statusKey: text('status_key').references(() => followupStatuses.key, { onDelete: 'restrict' }),
    note: text('note').notNull().default(''),
    /** 按天记的是当天；按周记的是那一周的周一 */
    periodStart: text('period_start').notNull(),
    periodType: text('period_type', { enum: ['day', 'week'] }).notNull(),
    periodLabel: text('period_label').notNull().default(''),
    source: text('source', { enum: ['manual', 'weekly_import', 'system', 'legacy'] }).notNull(),
    authorUserId: integer('author_user_id').references(() => users.id, { onDelete: 'set null' }),
    /** 作者姓名快照：账号删除后只留姓名；周报导入记为那一行的销售 */
    authorName: text('author_name').notNull().default(''),
    importedByUserId: integer('imported_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    /** 记录当时的归属销售；客户转移后历史不变 */
    salespersonId: integer('salesperson_id')
      .notNull()
      .references(() => salespersons.id, { onDelete: 'restrict' }),
    editCount: integer('edit_count').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('followups_customer_period').on(t.customerId, t.periodStart),
    uniqueIndex('followups_weekly_import_once')
      .on(t.customerId, t.periodStart)
      .where(sql`source = 'weekly_import' and kind = 'activity'`),
  ],
);

/** 跟进修改记录 */
export const followupEdits = sqliteTable(
  'followup_edits',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    followupId: integer('followup_id')
      .notNull()
      .references(() => followups.id, { onDelete: 'cascade' }),
    field: text('field').notNull(),
    oldValue: text('old_value'),
    newValue: text('new_value'),
    editorUserId: integer('editor_user_id').references(() => users.id, { onDelete: 'set null' }),
    editorName: text('editor_name').notNull(),
    editedAt: text('edited_at').notNull().default(now),
  },
  (t) => [index('followup_edits_followup').on(t.followupId)],
);

/** “今天不再提示”：按账号存在服务器上 */
export const alertSnoozes = sqliteTable(
  'alert_snoozes',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    snoozeDate: text('snooze_date').notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.snoozeDate] })],
);

/** 站内消息：冲突和客户转移；只发给有账号的人 */
export const notifications = sqliteTable(
  'notifications',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['case_opened', 'case_decided', 'customer_in', 'customer_out'] }).notNull(),
    caseId: integer('case_id').references(() => conflictCases.id, { onDelete: 'set null' }),
    customerId: integer('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    body: text('body').notNull(),
    createdAt: createdAt(),
    readAt: text('read_at'),
  },
  (t) => [index('notifications_user').on(t.userId, t.createdAt)],
);

/** 清宝的对话（16.4）：只有主管理员有；180 天没有新消息自动删除 */
export const assistantConversations = sqliteTable(
  'assistant_conversations',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** 默认取第一个问题，可以改名 */
    title: text('title').notNull(),
    createdAt: createdAt(),
    lastMessageAt: text('last_message_at').notNull().default(now),
  },
  (t) => [index('assistant_conversations_user').on(t.userId, t.lastMessageAt)],
);

/** 清宝的对话消息：问题和回答、用过哪些查询、草稿（第二步）、用了多少 tokens */
export const assistantMessages = sqliteTable(
  'assistant_messages',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    conversationId: integer('conversation_id')
      .notNull()
      .references(() => assistantConversations.id, { onDelete: 'cascade' }),
    role: text('role', { enum: ['user', 'assistant'] }).notNull(),
    content: text('content').notNull().default(''),
    /** 回答中 / 答完 / 出错；问题本身一律是“答完” */
    status: text('status', { enum: ['done', 'pending', 'error'] }).notNull().default('done'),
    /** 用过的查询（JSON 数组：名称、人话说明、条件、成功与否） */
    steps: text('steps').notNull().default('[]'),
    /** 出错时给主管理员看的说明 */
    error: text('error'),
    /** 问题里附了什么：image 表示附了截图（截图本身不存，16.4） */
    attachment: text('attachment', { enum: ['image'] }),
    /** 草稿（第二步，JSON）和状态：待确认 / 已写入 / 已放弃 / 已过期 */
    draft: text('draft'),
    draftStatus: text('draft_status', { enum: ['pending', 'written', 'discarded', 'expired'] }),
    model: text('model'),
    promptTokens: integer('prompt_tokens').notNull().default(0),
    completionTokens: integer('completion_tokens').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('assistant_messages_conversation').on(t.conversationId, t.id), index('assistant_messages_created').on(t.createdAt)],
);

/**
 * 审计事件：每个操作一条，实时写入。
 * user_id 故意不设外键：账号彻底删除后，审计记录照样保留（用户名、角色有快照）。
 */
export const auditEvents = sqliteTable(
  'audit_events',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    at: text('at').notNull().default(now),
    userId: integer('user_id'),
    username: text('username'),
    role: text('role'),
    sessionId: text('session_id'),
    action: text('action').notNull(),
    objectType: text('object_type'),
    objectId: text('object_id'),
    objectName: text('object_name'),
    /** 详情（JSON）：改前改后、筛选条件、行数等 */
    detail: text('detail'),
    success: integer('success', { mode: 'boolean' }).notNull().default(true),
    requestId: text('request_id'),
    ip: text('ip'),
  },
  (t) => [
    index('audit_events_at').on(t.at),
    index('audit_events_user_at').on(t.userId, t.at),
    index('audit_events_action_at').on(t.action, t.at),
  ],
);
