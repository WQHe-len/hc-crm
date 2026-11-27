/**
 * 外框：左侧栏（主模块 + 账号区）+ 顶部标签栏（子功能 + 搜索、铃铛、新建报备）+ 内容区。
 * 客户详情抽屉也在这里统一渲染：网址里带 ?c=客户编号，在哪个页面都能打开（6.4）。
 * 样式全部来自设计规范（tokens.css / components.css），这里不写颜色和尺寸。
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { NavLink, useLocation, useSearchParams } from 'react-router';
import { useCasesSummary } from '../api/hooks';
import { useAssistantStatus } from '../assistant/api';
import { useLogout } from '../auth/AuthGate';
import { PasswordChangeForm } from '../auth/PasswordChangeForm';
import { CustomerDrawer } from '../customers/CustomerDrawer';
import { filterSearch } from '../customers/filters';
import { NewClaimDrawer } from '../customers/NewClaimDrawer';
import { NewClaimContext } from '../customers/newClaim';
import { useCloseCustomer } from '../customers/openCustomer';
import { currentSearchParams } from '../lib/urlParams';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { Modal } from '../ui/Modal';
import { useToast } from '../ui/Toast';
import { Bell } from './Bell';
import { GlobalSearch } from './GlobalSearch';
import { Icon } from './Icon';
import { moduleLabel, modulesFor, tabsFor, type ModuleDef } from './nav';
import { useCurrentUser } from './currentUser';

function AccountMenu() {
  const user = useCurrentUser();
  const logout = useLogout();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [dialog, setDialog] = useState<'password' | 'logout' | null>(null);
  const [passwordBusy, setPasswordBusy] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={wrapRef} className="app-account">
      {open && (
        <div className="hc-menu app-account-menu" role="menu">
          <button
            type="button"
            role="menuitem"
            className="hc-menu__item"
            onClick={() => {
              setOpen(false);
              setDialog('password');
            }}
          >
            <Icon name="key" small />
            修改密码
          </button>
          <hr className="hc-menu__sep" />
          <button
            type="button"
            role="menuitem"
            className="hc-menu__item"
            onClick={() => {
              setOpen(false);
              setDialog('logout');
            }}
          >
            <Icon name="logout" small />
            退出登录
          </button>
        </div>
      )}
      <button
        type="button"
        className="hc-side__account"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`账号 ${user.username}：修改密码或退出登录`}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="hc-avatar">{user.username.slice(0, 1).toUpperCase()}</span>
        <span className="hc-side__account-meta">
          <b className="app-account-name">{user.username}</b>
          <span className="hc-cap">
            {user.roleLabel}
            {user.salesperson ? ` · ${user.salesperson}` : ''}
          </span>
        </span>
      </button>

      {dialog === 'password' && (
        <Modal title="修改密码" busy={passwordBusy} onClose={() => setDialog(null)}>
          <PasswordChangeForm
            submitText="保存新密码"
            onBusyChange={setPasswordBusy}
            onCancel={() => setDialog(null)}
            onDone={() => {
              setDialog(null);
              toast('密码已修改，其他设备上的登录已退出');
            }}
          />
        </Modal>
      )}
      {dialog === 'logout' && (
        <ConfirmDialog
          title="退出登录"
          message="退出后需要重新输入账号和密码。"
          confirmText="退出登录"
          onConfirm={logout}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}

/** 和样式规范一致：窗口宽度小于 1360px 时侧栏自动收成图标栏 */
const NARROW_QUERY = '(max-width: 1359px)';
const SIDEBAR_COLLAPSED_KEY = 'hc:sidebar-collapsed';

function useNarrowScreen(): boolean {
  const [narrow, setNarrow] = useState(() => window.matchMedia(NARROW_QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia(NARROW_QUERY);
    const onChange = () => setNarrow(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return narrow;
}

/** 宽屏时手动收起的选择：浏览器记住，存不了也不影响使用 */
function readSidebarCollapsed(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

function writeSidebarCollapsed(value: boolean): void {
  try {
    window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, value ? '1' : '0');
  } catch {
    // 隐私模式等情况下存不了，下次打开还是展开的
  }
}

/**
 * 侧栏的展开和收起：再点一下当前所在页面的导航项（比如在首页时点“首页”），就收起或展开侧栏，不另放按钮。
 * - 宽屏：收成图标栏，浏览器记住；
 * - 窄屏（< 1360px）：照样自动是图标栏，点当前页面的图标临时浮出完整侧栏，不挤内容；
 *   点了某一项、点旁边的遮罩或按 Esc 就收回去。遮罩挡住下面的页面，点它只收起侧栏，不会误点到下面的东西。
 */
function Sidebar() {
  const user = useCurrentUser();
  const location = useLocation();
  const narrow = useNarrowScreen();
  const [collapsed, setCollapsed] = useState(readSidebarCollapsed);
  const [open, setOpen] = useState(false);
  // 换了页面、窗口宽窄变了，临时浮出的侧栏都收回去
  useEffect(() => setOpen(false), [location.pathname, location.search, narrow]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);
  const expanded = narrow ? open : !collapsed;
  const toggle = () => {
    if (narrow) setOpen((v) => !v);
    else {
      setCollapsed(!collapsed);
      writeSidebarCollapsed(!collapsed);
    }
  };
  const sideClass = ['hc-side', !narrow && collapsed ? 'is-collapsed' : '', narrow && open ? 'is-open' : ''].filter(Boolean).join(' ');
  /** 当前页面属于哪个模块：首页只认“/”，其他模块认它下面的所有地址 */
  const isCurrent = (m: ModuleDef) =>
    m.path === '/' ? location.pathname === '/' : location.pathname === m.path || location.pathname.startsWith(`${m.path}/`);
  const cases = useCasesSummary(user.role === 'super_admin');
  const pending = cases.data?.pending ?? 0;
  const assistant = useAssistantStatus(user.role === 'super_admin');
  // 清宝没开通（服务器上没配模型密钥）时不显示这一项
  const modules = modulesFor(user.role).filter((m) => m.key !== 'assistant' || assistant.data?.enabled === true);
  /** 鼠标停在导航项上的提示：图标栏里看名字；当前这一项提示再点一下能收起或展开 */
  const navTitle = (m: ModuleDef) => {
    const base = m.key === 'conflicts' && pending > 0 ? `${moduleLabel(m, user.role)}（${pending} 张待裁定）` : moduleLabel(m, user.role);
    return isCurrent(m) ? `${base} · 再点一下${expanded ? '收起' : '展开'}侧栏` : base;
  };
  return (
    <>
      {narrow && open && <div className="hc-scrim" aria-hidden="true" onClick={() => setOpen(false)} />}
      <aside id="app-sidebar" className={sideClass}>
        <div className="hc-side__brand">
          <img src="/hc-logo.png" alt="" />
          <b>桦澄传媒CRM系统</b>
        </div>
        <nav className="hc-nav" aria-label="主导航">
          {modules.map((m) => (
            <NavLink
              key={m.key}
              to={m.path}
              end={m.path === '/'}
              className="hc-nav__item"
              title={navTitle(m)}
              aria-controls={isCurrent(m) ? 'app-sidebar' : undefined}
              aria-expanded={isCurrent(m) ? expanded : undefined}
              onClick={(e) => {
                if (!isCurrent(m)) return;
                e.preventDefault();
                toggle();
              }}
            >
              <Icon name={m.icon} />
              <span className="hc-nav__label">{moduleLabel(m, user.role)}</span>
              {m.key === 'conflicts' && pending > 0 && (
                <span className="hc-count hc-count--arbitration" aria-label={`${pending} 张待裁定`}>
                  {pending}
                </span>
              )}
            </NavLink>
          ))}
        </nav>
        <AccountMenu />
      </aside>
    </>
  );
}

/** 列表、看板、按销售共用筛选：在这三个标签之间切换时把筛选条件带过去（6.3） */
const FILTER_TABS = new Set(['list', 'board', 'by-sales']);

function Topbar({ module, onNewClaim }: { module: ModuleDef; onNewClaim: () => void }) {
  const user = useCurrentUser();
  const location = useLocation();
  const tabs = tabsFor(module, user.role);
  const carry = module.key === 'customers' ? filterSearch(location.search) : '';
  return (
    <header className="hc-topbar">
      {tabs.length > 0 ? (
        <nav className="hc-tabs" aria-label={`${moduleLabel(module, user.role)}的子功能`}>
          {tabs.map((t) => (
            <NavLink
              key={t.key}
              to={{ pathname: `${module.path}/${t.key}`, search: FILTER_TABS.has(t.key) ? carry : '' }}
              className="hc-tabs__item"
            >
              {t.label}
            </NavLink>
          ))}
        </nav>
      ) : (
        <h1 className="hc-title-section">{moduleLabel(module, user.role)}</h1>
      )}
      <div className="hc-topbar__actions">
        <GlobalSearch />
        <Bell />
        <button type="button" className="hc-btn hc-btn--primary" aria-label="新建报备" title="新建报备" onClick={onNewClaim}>
          <Icon name="plus" small />
          <span className="app-new-claim-label">新建报备</span>
        </button>
      </div>
    </header>
  );
}

/** 网址里带 ?c=客户编号 时打开详情抽屉；fu=1 时“新增跟进”直接展开 */
function CustomerDrawerHost() {
  const [params, setParams] = useSearchParams();
  const close = useCloseCustomer();
  const clearFollowupFlag = useCallback(() => {
    const next = currentSearchParams();
    if (!next.has('fu')) return;
    next.delete('fu');
    setParams(next, { replace: true });
  }, [setParams]);
  const id = Number(params.get('c'));
  if (!Number.isInteger(id) || id <= 0) return null;
  return <CustomerDrawer key={id} id={id} openFollowup={params.get('fu') === '1'} onFollowupOpened={clearFollowupFlag} onClose={close} />;
}

export function AppShell({ module, children }: { module: ModuleDef; children: ReactNode }) {
  const [newClaim, setNewClaim] = useState(false);
  const openNewClaim = useCallback(() => setNewClaim(true), []);
  return (
    <NewClaimContext.Provider value={openNewClaim}>
      <div className="hc-shell">
        <Sidebar />
        <main className="hc-main">
          <Topbar module={module} onNewClaim={openNewClaim} />
          <section className="hc-panel app-content">{children}</section>
        </main>
      </div>
      <CustomerDrawerHost />
      {newClaim && <NewClaimDrawer onClose={() => setNewClaim(false)} />}
    </NewClaimContext.Provider>
  );
}
