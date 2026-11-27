/**
 * 端到端测试用的账号和销售身份。全部是虚构的，只存在于每次测试新建的空库里（apps/e2e/.tmp），用完即删。
 */
/** 测试用的服务端口，和开发用的 8787、5173 错开 */
export const E2E_PORT = 8797;
export const BASE_URL = `http://localhost:${E2E_PORT}`;
/** 清宝用的假模型（scripts/fake-model.mjs）的端口 */
export const MODEL_PORT = 8798;

/** 主管理员：和正式交付一样用命令行创建 */
export const ADMIN = { key: 'admin', username: 'e2e-admin', password: 'E2e-admin-pass-1' } as const;

/** 其余账号：主管理员建好以后，各自第一次登录时改成 password */
export const USERS = {
  manager: { key: 'manager', username: 'e2e-manager', initial: 'Init-manager-1', password: 'E2e-manager-pass-2', role: 'manager', salesperson: null },
  chen: { key: 'chen', username: 'e2e-chen', initial: 'Init-chen-1', password: 'E2e-chen-pass-2', role: 'sales', salesperson: '陈静' },
  zhou: { key: 'zhou', username: 'e2e-zhou', initial: 'Init-zhou-1', password: 'E2e-zhou-pass-2', role: 'sales', salesperson: '周航' },
} as const;

/** 销售身份：林悦没有平台账号，用来验证“没账号的销售也能挂客户” */
export const SALESPERSONS = ['陈静', '周航', '林悦'] as const;

export type RoleKey = 'admin' | keyof typeof USERS;

export const authFile = (key: RoleKey) => `.auth/${key}.json`;
