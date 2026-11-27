/**
 * 模块页面：按网址决定显示哪个标签；角色看不到的模块或标签，跳回能看的地方。
 * “客户”模块默认打开“列表”，之后记住每个人上次用的标签（6.3）。还没做的页面先显示这一页要做什么。
 */
import { useEffect, type ReactNode } from 'react';
import { Navigate, useLocation, useParams } from 'react-router';
import { AssistantAdminPage } from '../assistant/AssistantAdminPage';
import { AssistantPage } from '../assistant/AssistantPage';
import { ConflictsPage } from '../conflicts/ConflictsPage';
import { BoardPage } from '../customers/BoardPage';
import { BySalesPage } from '../customers/BySalesPage';
import { ClaimsPage } from '../customers/ClaimsPage';
import { CustomerListPage } from '../customers/CustomerListPage';
import { TrashPage } from '../customers/TrashPage';
import { AppShell } from '../shell/AppShell';
import { Icon } from '../shell/Icon';
import { findModule, moduleLabel, tabsFor, type ModuleDef } from '../shell/nav';
import { useCurrentUser } from '../shell/currentUser';
import { HomePage } from './HomePage';
import { AccountsPage } from './admin/AccountsPage';
import { AuditPage } from './admin/AuditPage';
import { BackupPage } from './admin/BackupPage';
import { SalespersonsPage } from './admin/SalespersonsPage';
import { StatusesPage } from './admin/StatusesPage';

/** 已经做好的页面：模块/标签 → 组件 */
const PAGES: Record<string, () => ReactNode> = {
  'home/': () => <HomePage />,
  'customers/list': () => <CustomerListPage />,
  'customers/board': () => <BoardPage />,
  'customers/by-sales': () => <BySalesPage />,
  'customers/claims': () => <ClaimsPage />,
  'customers/trash': () => <TrashPage />,
  'conflicts/pending': () => <ConflictsPage tab="pending" />,
  'conflicts/decided': () => <ConflictsPage tab="decided" />,
  'assistant/': () => <AssistantPage />,
  'admin/accounts': () => <AccountsPage />,
  'admin/salespersons': () => <SalespersonsPage />,
  'admin/statuses': () => <StatusesPage />,
  'admin/audit': () => <AuditPage />,
  'admin/backup': () => <BackupPage />,
  'admin/assistant': () => <AssistantAdminPage />,
};

/** 记住上次用的标签：只是方便，浏览器不让存也不影响使用 */
const REMEMBER_TABS: ReadonlySet<ModuleDef['key']> = new Set(['customers']);
const lastTabKey = (userId: number, moduleKey: string) => `hc:last-tab:${userId}:${moduleKey}`;

function readLastTab(userId: number, moduleKey: string): string | null {
  try {
    return window.localStorage.getItem(lastTabKey(userId, moduleKey));
  } catch {
    return null;
  }
}

function writeLastTab(userId: number, moduleKey: string, tab: string): void {
  try {
    window.localStorage.setItem(lastTabKey(userId, moduleKey), tab);
  } catch {
    // 隐私模式等情况下存不了，下次打开还是“列表”
  }
}

function UnderConstruction({ title, summary }: { title: string; summary: string }) {
  return (
    <div className="app-page">
      <h1 className="hc-title-page">{title}</h1>
      <div className="hc-empty">
        <span className="hc-empty__icon">
          <Icon name="tool" />
        </span>
        <span className="hc-empty__title">这一页还在搭建</span>
        <span className="hc-cap">{summary}</span>
      </div>
    </div>
  );
}

export function ModulePage({ moduleKey }: { moduleKey: ModuleDef['key'] }) {
  const user = useCurrentUser();
  const { tab } = useParams();
  const location = useLocation();
  const module = findModule(moduleKey);
  const allowed = module.roles.includes(user.role);
  const tabs = tabsFor(module, user.role);
  const current = tabs.find((t) => t.key === tab);

  useEffect(() => {
    if (allowed && current && REMEMBER_TABS.has(module.key)) writeLastTab(user.id, module.key, current.key);
  }, [allowed, current, module.key, user.id]);

  if (!allowed) return <Navigate to="/" replace />;
  if (tabs.length > 0 && !current) {
    const remembered = REMEMBER_TABS.has(module.key) && !tab ? readLastTab(user.id, module.key) : null;
    const target = tabs.find((t) => t.key === remembered)?.key ?? tabs[0]?.key ?? '';
    return <Navigate to={`${module.path}/${target}${location.search}`} replace />;
  }

  const page = PAGES[`${module.key}/${current?.key ?? ''}`];
  const title = current ? `${moduleLabel(module, user.role)} · ${current.label}` : moduleLabel(module, user.role);
  return (
    <AppShell module={module}>
      {page ? page() : <UnderConstruction title={title} summary={current?.summary ?? module.summary} />}
    </AppShell>
  );
}
