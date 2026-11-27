/**
 * 导航结构，对应规则文档 6.1：左侧栏放主模块，点进模块后子功能是顶部标签。
 * 角色看不到的模块和标签直接不出现。
 */
import type { Role } from '@hc/shared';
import type { IconName } from './Icon';

export interface TabDef {
  key: string;
  label: string;
  /** 一句话说明这一页做什么（页面还在搭建时显示） */
  summary: string;
  roles?: readonly Role[];
}

export interface ModuleDef {
  key: 'home' | 'customers' | 'conflicts' | 'assistant' | 'admin';
  path: string;
  label: string;
  /** 销售看到的名字（“客户”→“我的客户”） */
  salesLabel?: string;
  icon: IconName;
  roles: readonly Role[];
  summary: string;
  tabs: readonly TabDef[];
}

const ALL: readonly Role[] = ['super_admin', 'manager', 'sales'];
const MANAGERS: readonly Role[] = ['super_admin', 'manager'];

export const MODULES: readonly ModuleDef[] = [
  {
    key: 'home',
    path: '/',
    label: '首页',
    icon: 'home',
    roles: ALL,
    summary: '只放现在要处理的事：待我处理、超期未跟进、本周跟进。',
    tabs: [],
  },
  {
    key: 'customers',
    path: '/customers',
    label: '客户',
    salesLabel: '我的客户',
    icon: 'users',
    roles: ALL,
    summary: '',
    tabs: [
      { key: 'list', label: '列表', summary: '客户表格：点表头排序、分页，选择后可以批量导出或转移。' },
      { key: 'board', label: '看板', summary: '每个状态一列，拖动卡片换状态；卡片菜单里也能改状态。' },
      { key: 'by-sales', label: '按销售', summary: '每位销售一栏：活跃客户数、超期数、本周已更新几个。', roles: MANAGERS },
      { key: 'claims', label: '报备记录', summary: '本人所有报备和状态：有效、待裁定、未通过、已撤回、已转出。', roles: ['sales'] },
      { key: 'trash', label: '回收站', summary: '删除的客户保留 30 天，可以恢复。' },
    ],
  },
  {
    key: 'conflicts',
    path: '/conflicts',
    label: '冲突裁定',
    icon: 'scale',
    roles: ['super_admin'],
    summary: '',
    tabs: [
      { key: 'pending', label: '待裁定', summary: '等主管理员裁定的冲突单，按等待天数排。' },
      { key: 'decided', label: '已裁定', summary: '已经裁定的冲突单，可以重新打开改判。' },
    ],
  },
  {
    key: 'assistant',
    path: '/assistant',
    label: '清宝',
    icon: 'qingbao',
    roles: ['super_admin'],
    summary: '和清宝对话：查客户和项目、统计、审计日志、本周待办和动向总结。',
    tabs: [],
  },
  {
    key: 'admin',
    path: '/admin',
    label: '系统管理',
    icon: 'settings',
    roles: ['super_admin'],
    summary: '',
    tabs: [
      { key: 'accounts', label: '账号', summary: '账号列表、新建、停用、重置密码、账号回收站。' },
      { key: 'salespersons', label: '销售身份与简称', summary: '在职 / 离职、简称对照；设为离职前要先把客户转走。' },
      { key: 'statuses', label: '跟进状态与提醒', summary: '各状态的默认提醒周期和排序；改了周数要点保存。' },
      { key: 'audit', label: '审计日志', summary: '按人、操作、对象、时间筛选，可以按使用段分组、导出 CSV。' },
      { key: 'backup', label: '数据备份', summary: '下载完整的数据库备份。' },
      { key: 'assistant', label: '智能助手', summary: '清宝是否已开通、用的哪个模型、本月提问次数和估算花费。' },
    ],
  },
];

export function modulesFor(role: Role): ModuleDef[] {
  return MODULES.filter((m) => m.roles.includes(role));
}

export function tabsFor(module: ModuleDef, role: Role): TabDef[] {
  return module.tabs.filter((t) => !t.roles || t.roles.includes(role));
}

export function moduleLabel(module: ModuleDef, role: Role): string {
  return role === 'sales' && module.salesLabel ? module.salesLabel : module.label;
}

export function findModule(key: ModuleDef['key']): ModuleDef {
  const found = MODULES.find((m) => m.key === key);
  if (!found) throw new Error(`没有这个模块：${key}`);
  return found;
}
