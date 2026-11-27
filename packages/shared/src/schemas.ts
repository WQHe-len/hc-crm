/**
 * 接口的输入格式，前后端共用：前端表单用它提示，后端用它校验。
 * 账号 3–50 位（沿用旧系统）；密码至少 8 位，需要同时包含字母和数字（2026-11-20 定）。
 * 登录时不检查密码规则，旧密码照样能登录，改密码时才按新规则。
 */
import { z } from 'zod';
import { isIsoDate } from './date';
import { CUSTOM_TONES } from './domain';

export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;
export const PASSWORD_RULE_TEXT = `至少 ${PASSWORD_MIN} 位，需要同时包含字母和数字`;

export function meetsPasswordRule(password: string): boolean {
  return password.length >= PASSWORD_MIN && /[A-Za-z]/.test(password) && /\d/.test(password);
}

export const passwordSchema = z
  .string()
  .max(PASSWORD_MAX, `密码最多 ${PASSWORD_MAX} 位`)
  .refine(meetsPasswordRule, { message: PASSWORD_RULE_TEXT });

export const usernameSchema = z
  .string()
  .trim()
  .min(3, '账号至少 3 位')
  .max(50, '账号最多 50 位')
  .regex(/^\S+$/, '账号里不能有空格');

export const loginSchema = z.object({
  username: z.string().trim().min(1, '请输入账号').max(50, '账号最多 50 位'),
  password: z.string().min(1, '请输入密码').max(PASSWORD_MAX, `密码最多 ${PASSWORD_MAX} 位`),
});
export type LoginInput = z.infer<typeof loginSchema>;

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, '请输入当前密码').max(PASSWORD_MAX),
    newPassword: passwordSchema,
  })
  .refine((d) => d.currentPassword !== d.newPassword, {
    message: '新密码不能和当前密码相同',
    path: ['newPassword'],
  });
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

/** 主管理员建的账号只有管理层和销售两种；主管理员只能在服务器上用命令行创建 */
export const ACCOUNT_ROLES = ['manager', 'sales'] as const;
export type AccountRole = (typeof ACCOUNT_ROLES)[number];

const salespersonIdSchema = z.number().int().positive().nullable();

export const createUserSchema = z
  .object({
    username: usernameSchema,
    password: passwordSchema,
    role: z.enum(ACCOUNT_ROLES, { message: '请选择角色' }),
    salespersonId: salespersonIdSchema.optional(),
  })
  .refine((d) => d.role !== 'sales' || !!d.salespersonId, {
    message: '销售账号要绑定一个销售身份',
    path: ['salespersonId'],
  });
export type CreateUserInput = z.infer<typeof createUserSchema>;

export const updateUserSchema = z
  .object({
    role: z.enum(ACCOUNT_ROLES).optional(),
    salespersonId: salespersonIdSchema.optional(),
    active: z.boolean().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: '没有要修改的内容' });
export type UpdateUserInput = z.infer<typeof updateUserSchema>;

export const resetPasswordSchema = z.object({ password: passwordSchema });
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;

export const salespersonNameSchema = z.string().trim().min(1, '请输入姓名').max(30, '姓名最多 30 个字');

export const createSalespersonSchema = z.object({ name: salespersonNameSchema });
export const updateSalespersonSchema = z
  .object({ name: salespersonNameSchema.optional(), active: z.boolean().optional() })
  .refine((d) => Object.keys(d).length > 0, { message: '没有要修改的内容' });
export const createAliasSchema = z.object({
  alias: z.string().trim().min(1, '请输入简称').max(20, '简称最多 20 个字'),
});

// ---------- 客户与报备 ----------

const isoDateField = z.string().refine(isIsoDate, { message: '日期格式不对' });
const customerNameField = z.string().trim().min(1, '请输入客户名称').max(100, '客户名称最多 100 个字');
const budgetField = z.string().trim().max(100, '预算最多 100 个字');
const notesField = z.string().trim().max(1000, '备注最多 1000 个字');

export const createClaimSchema = z.object({
  customerName: customerNameField,
  /** 管理层、主管理员代报时必填；销售报备时忽略，一律记在本人名下 */
  salespersonId: z.number().int().positive().optional(),
  /** 报备日期，默认今天（北京时间） */
  reportedOn: isoDateField.optional(),
  /** 预算原文，比如“30万”“30-50万”“待定”，和导入用同一套解析 */
  budget: budgetField.optional(),
  notes: notesField.optional(),
  /** 名字和自己已有的客户相近时的二选一：是同一家传那个客户的编号，不是传 null；不传表示还没选 */
  sameAsCustomerId: z.number().int().positive().nullable().optional(),
});
export type CreateClaimInput = z.infer<typeof createClaimSchema>;

export const updateCustomerSchema = z
  .object({
    name: customerNameField.optional(),
    reportedOn: isoDateField.optional(),
    budget: budgetField.optional(),
    notes: notesField.optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: '没有要修改的内容' });
export type UpdateCustomerInput = z.infer<typeof updateCustomerSchema>;

export const thresholdSchema = z.object({
  /** null 表示跟随状态的默认周期；0 表示这个客户不提醒 */
  weeks: z.number().int().min(0, '周数不能小于 0').max(52, '周数最多 52').nullable(),
});

export const transferSchema = z.object({
  customerIds: z.array(z.number().int().positive()).min(1, '先选择要转移的客户').max(500, '一次最多转 500 个客户'),
  toSalespersonId: z.number({ message: '请选择接收的销售' }).int().positive('请选择接收的销售'),
});

export const REPORTED_RANGES = ['all', '30d', 'month', 'prev_month', 'custom'] as const;
export type ReportedRange = (typeof REPORTED_RANGES)[number];
export const CUSTOMER_SORTS = ['reported', 'name', 'budget', 'activity'] as const;
export type CustomerSort = (typeof CUSTOMER_SORTS)[number];

export const customerListQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  salespersonId: z.coerce.number().int().positive().optional(),
  status: z.string().trim().max(40).optional(),
  reported: z.enum(REPORTED_RANGES).optional(),
  from: isoDateField.optional(),
  to: isoDateField.optional(),
  overdue: z.enum(['1']).optional(),
  trash: z.enum(['1']).optional(),
  sort: z.enum(CUSTOMER_SORTS).optional(),
  order: z.enum(['asc', 'desc']).optional(),
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(200).optional(),
});
export type CustomerListQuery = z.infer<typeof customerListQuerySchema>;

export const searchLogSchema = z.object({ q: z.string().trim().min(1).max(100) });

// ---------- 跟进与提醒 ----------

const statusKeyField = z.string().trim().min(1, '请选择状态').max(40);
/** 跟进必须写内容：没写内容的“跟进”会把超期提醒清掉，这正是旧版看板的漏洞（规则文档第 7 节） */
const followupNoteField = z.string().trim().min(1, '请写跟进内容').max(1000, '跟进内容最多 1000 个字');

/** 新增跟进记在今天（北京时间），和旧版一样；以前的周由周报导入补 */
export const createFollowupSchema = z.object({
  /** 这次跟进之后的状态；不传表示沿用当前状态 */
  statusKey: statusKeyField.optional(),
  note: followupNoteField,
});
export type CreateFollowupInput = z.infer<typeof createFollowupSchema>;

export const updateFollowupSchema = z
  .object({ statusKey: statusKeyField.optional(), note: followupNoteField.optional() })
  .refine((d) => Object.keys(d).length > 0, { message: '没有要修改的内容' });
export type UpdateFollowupInput = z.infer<typeof updateFollowupSchema>;

/** 看板拖动换列、卡片菜单“改状态”：写了说明算一次动向（重新计时），不写只改状态（第 7 节） */
export const changeStatusSchema = z.object({
  statusKey: statusKeyField,
  note: z.string().trim().max(1000, '说明最多 1000 个字').optional(),
});
export type ChangeStatusInput = z.infer<typeof changeStatusSchema>;

// ---------- 冲突裁定（规则文档 4.3） ----------

export const CASE_ACTIONS = ['award', 'split', 'merge', 'distinct'] as const;

/**
 * 裁定：
 * - award 选定归属人（同名单；疑似单合并以后改判也用它）
 * - split 同名但确实是两家：给新报备人另建一个客户，名称要能区分开
 * - merge 疑似单是同一家：两个客户合并成一个，再选定归属人
 * - distinct 疑似单不是同一家：关闭，以后不再互相提示
 */
export const decideCaseSchema = z.object({
  action: z.enum(CASE_ACTIONS),
  /** award、merge：判给原归属人还是新报备人 */
  awardTo: z.enum(['holder', 'claimant']).optional(),
  /** split：新报备人那个客户的名称 */
  newName: customerNameField.optional(),
  /** 裁定理由：必填，只有主管理员能看 */
  internalNote: z.string().trim().min(1, '请写裁定理由').max(1000, '裁定理由最多 1000 个字'),
  /** 销售可见说明：选填，当事销售能看到 */
  publicNote: z.string().trim().max(500, '说明最多 500 个字').optional(),
});
export type DecideCaseInput = z.infer<typeof decideCaseSchema>;

/** 冲突单里的说明：当事销售在待裁定期间写，主管理员随时可以写 */
export const caseNoteSchema = z.object({ body: z.string().trim().min(1, '请写说明').max(1000, '说明最多 1000 个字') });

export const caseListQuerySchema = z.object({ status: z.enum(['pending', 'closed']).default('pending') });

// ---------- 导入与导出（规则文档第 5 节、12 节） ----------

/** 预览里对某一行的决定；行用它在表格里的行号（字符串）标识 */
export const importDecisionSchema = z.object({
  /** 未知销售、只靠名字包含猜出来的销售：选定一位在职的销售 */
  salespersonId: z.number().int().positive().optional(),
  /** 不导入这一行 */
  skip: z.boolean().optional(),
  /** 名字和本人已有的客户相近：是同一家传那个客户的编号，不是传 null */
  sameAs: z.number().int().positive().nullable().optional(),
  /** 预算和现有的不一样：保留现有（默认）还是改用导入值 */
  budget: z.enum(['keep', 'replace']).optional(),
  /** 推进情况对不上时选定的状态（比如采纳清宝的建议，16.2） */
  statusKey: z.string().trim().max(40).optional(),
  /** 预算写法看不懂时改用的写法（比如采纳清宝的建议），按同一套规则解析（5.3） */
  budgetText: z.string().trim().max(100).optional(),
  /** 这一行采纳了清宝的建议：导入的审计里写明有几行（16.4） */
  viaAssistant: z.boolean().optional(),
});
export type ImportDecision = z.infer<typeof importDecisionSchema>;

export const importOptionsSchema = z.object({
  /** 周列的年份：默认自动推断，导入去年的周报时手动改 */
  year: z.number().int().min(2000).max(2100).optional(),
  /** 简单表没有“销售”列时，管理层和主管理员选这批记在哪位销售名下 */
  defaultSalespersonId: z.number().int().positive().optional(),
  decisions: z.record(z.string(), importDecisionSchema).default({}),
  /** 把确认过的“表格里的写法 → 销售”存进简称表（只有主管理员能用，D11） */
  saveAliases: z.boolean().optional(),
});
export type ImportOptions = z.infer<typeof importOptionsSchema>;

export const EXPORT_KINDS = ['customers', 'followups', 'weekly'] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];

/** 导出：和客户列表共用筛选；ids 是“导出所选”；weeks 是导出周报时往前导几周 */
export const exportQuerySchema = customerListQuerySchema.extend({
  format: z.enum(['xlsx', 'csv']).default('xlsx'),
  ids: z.string().regex(/^\d+(,\d+)*$/, '所选记录的格式不对').optional(),
  weeks: z.coerce.number().int().min(1, '至少导出 1 周').max(52, '最多导出 52 周').default(8),
});
export type ExportQuery = z.infer<typeof exportQuerySchema>;

// ---------- 系统管理：跟进状态、审计日志（规则文档 6.6、第 7 节、11 节） ----------

const statusLabelField = z.string().trim().min(1, '请输入状态名').max(12, '状态名最多 12 个字');
const thresholdField = z.number({ message: '请填提醒周期' }).int('提醒周期要是整数').min(0, '周数不能小于 0').max(52, '周数最多 52');

export const createStatusSchema = z.object({
  label: statusLabelField,
  /** 终止状态（已成交、暂缓、已流失这类）：不提醒 */
  terminal: z.boolean().default(false),
  /** 默认提醒周期（周），0 表示不提醒；终止状态不用填 */
  defaultThresholdWeeks: thresholdField.optional(),
  tone: z.enum(CUSTOM_TONES).optional(),
});
export type CreateStatusInput = z.infer<typeof createStatusSchema>;

export const updateStatusSchema = z
  .object({ label: statusLabelField.optional(), defaultThresholdWeeks: thresholdField.optional(), tone: z.enum(CUSTOM_TONES).optional() })
  .refine((d) => Object.keys(d).length > 0, { message: '没有要修改的内容' });
export type UpdateStatusInput = z.infer<typeof updateStatusSchema>;

/** 调整顺序：按新的顺序列出全部状态 */
export const reorderStatusesSchema = z.object({ keys: z.array(z.string().min(1).max(40)).min(1).max(100) });

export const auditQuerySchema = z.object({
  userId: z.coerce.number().int().positive().optional(),
  action: z.string().trim().max(40).optional(),
  objectType: z.string().trim().max(20).optional(),
  /** 关键词：对象名称、用户名、详情里包含这段文字 */
  q: z.string().trim().max(100).optional(),
  from: isoDateField.optional(),
  to: isoDateField.optional(),
  success: z.enum(['1', '0']).optional(),
  sessionId: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(200).optional(),
});
export type AuditQuery = z.infer<typeof auditQuerySchema>;

/** 标为已读：不传 ids 表示全部 */
export const markNotificationsReadSchema = z.object({ ids: z.array(z.number().int().positive()).max(500).optional() });

/* ---------- 智能助手“清宝” ---------- */
/** 截图：png / jpg / webp，不超过 5MB（base64 不带 data: 前缀） */
export const assistantImageSchema = z.object({
  mediaType: z.enum(['image/png', 'image/jpeg', 'image/webp'], { message: '截图只支持 png、jpg、webp' }),
  data: z.string().min(1).max(7_000_000, '截图太大了，请不要超过 5MB'),
});
export const assistantAskSchema = z.object({
  question: z.string().trim().min(1, '请输入问题').max(2000, '问题太长了，最多 2000 字'),
  image: assistantImageSchema.optional(),
});

/** 确认草稿：页面把你改过的内容一起交上来；不勾的项不传 */
export const confirmFollowupDraftSchema = z.object({
  kind: z.literal('followup'),
  customerId: z.number().int().positive(),
  note: followupNoteField,
  budget: budgetField.optional(),
  statusKey: statusKeyField.optional(),
});
export const confirmClaimDraftSchema = z.object({
  kind: z.literal('claim'),
  customerName: customerNameField,
  salespersonId: z.number({ message: '请选归属销售' }).int().positive(),
  budget: budgetField.optional(),
  notes: notesField.optional(),
  sameAsCustomerId: z.number().int().positive().nullable().optional(),
});
export const confirmDraftSchema = z.discriminatedUnion('kind', [confirmFollowupDraftSchema, confirmClaimDraftSchema]);
export type ConfirmDraftInput = z.infer<typeof confirmDraftSchema>;

/** 周报导入兜底：把识别不了的地方交给清宝看看 */
export const assistantImportSuggestSchema = z.object({
  items: z
    .array(
      z.object({
        key: z.string().max(40),
        customerName: z.string().max(100),
        salespersonText: z.string().max(50).optional(),
        statusRaw: z.string().max(100).optional(),
        budgetRaw: z.string().max(100).optional(),
      }),
    )
    .min(1)
    .max(200),
});
export const assistantRenameSchema = z.object({
  title: z.string().trim().min(1, '标题不能为空').max(60, '标题最多 60 个字'),
});
