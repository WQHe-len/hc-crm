/**
 * 顶部搜索（规则文档 6.1、12 节）：范围是客户名（含曾用名）、归属销售（管理层和主管理员）、备注和预算备注。
 * 输入时下拉显示匹配的客户，点一个直接打开详情；回车进“客户”模块并带上关键词。
 * 在列表、看板、按销售里回车，就地加上关键词筛选。搜索记一条审计（连续输入只记最后一次）。
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import type { CustomerListResponse } from '@hc/shared';
import { api } from '../api/client';
import { useOpenCustomer } from '../customers/openCustomer';
import { useDebounced } from '../lib/useDebounced';
import { currentSearchParams } from '../lib/urlParams';
import { StatusTag } from '../ui/tags';
import { Icon } from './Icon';
import { useCurrentUser } from './currentUser';

/** 这几页有筛选行，回车就地加关键词；在别的页面回车，跳到客户列表再搜 */
const FILTER_PAGES = new Set(['/customers/list', '/customers/board', '/customers/by-sales']);
const SUGGEST_LIMIT = 8;

export function GlobalSearch() {
  const user = useCurrentUser();
  const location = useLocation();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const openCustomer = useOpenCustomer();
  const listboxId = useId();
  const inPlace = FILTER_PAGES.has(location.pathname);
  const urlQ = inPlace ? (params.get('q') ?? '') : '';
  const [text, setText] = useState(urlQ);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const logged = useRef('');

  // 网址里的关键词被别处改了（比如点了“清除关键词”、换了页面），输入框跟着变
  useEffect(() => {
    setText((t) => (t.trim() === urlQ ? t : urlQ));
  }, [urlQ]);

  const q = useDebounced(text.trim(), 250);
  const suggest = useQuery({
    queryKey: ['customer-suggest', q],
    queryFn: () => api<CustomerListResponse>(`/api/customers?q=${encodeURIComponent(q)}&pageSize=${SUGGEST_LIMIT}`),
    enabled: open && q.length > 0,
    staleTime: 10_000,
  });
  const items = q.length > 0 ? (suggest.data?.items ?? []) : [];
  const showMenu = open && text.trim().length > 0 && q === text.trim() && (items.length > 0 || suggest.isSuccess);

  function log(value: string) {
    if (!value || value === logged.current) return;
    logged.current = value;
    void api('/api/customers/search-log', { method: 'POST', body: { q: value.slice(0, 100) } }).catch(() => undefined);
  }

  function applyKeyword(value: string) {
    log(value);
    setOpen(false);
    if (inPlace) {
      const next = currentSearchParams();
      next.set('q', value);
      next.delete('page');
      setParams(next);
    } else {
      navigate(`/customers/list?q=${encodeURIComponent(value)}`);
    }
  }

  function pick(id: number) {
    log(text.trim());
    setOpen(false);
    setText(urlQ);
    openCustomer(id);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown' && showMenu) {
      e.preventDefault();
      setActive((i) => Math.min(items.length - 1, i + 1));
    } else if (e.key === 'ArrowUp' && showMenu) {
      e.preventDefault();
      setActive((i) => Math.max(-1, i - 1));
    } else if (e.key === 'Escape') {
      if (open) setOpen(false);
      else setText(urlQ);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const chosen = showMenu && active >= 0 ? items[active] : undefined;
      if (chosen) pick(chosen.id);
      else if (text.trim()) applyKeyword(text.trim());
      else if (inPlace && urlQ) applyKeywordCleared();
    }
  }

  function applyKeywordCleared() {
    const next = currentSearchParams();
    next.delete('q');
    next.delete('page');
    setParams(next);
  }

  return (
    <div className="app-search-wrap">
      <label className="hc-search">
        <Icon name="search" small />
        <input
          type="search"
          placeholder="搜索客户名、曾用名、备注"
          aria-label="搜索客户"
          role="combobox"
          aria-expanded={showMenu}
          aria-controls={listboxId}
          aria-autocomplete="list"
          value={text}
          maxLength={100}
          onChange={(e) => {
            setText(e.target.value);
            setOpen(true);
            setActive(-1);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
          onBlur={() => {
            setOpen(false);
            log(text.trim());
          }}
        />
      </label>
      {showMenu && (
        <div className="hc-menu app-search-menu" id={listboxId} role="listbox" aria-label="匹配的客户">
          {items.length === 0 ? (
            <span className="hc-cap app-search-empty">{inPlace ? '没有匹配的客户' : '没有匹配的客户，按回车在客户列表里搜'}</span>
          ) : (
            <>
              {items.map((item, i) => (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={i === active}
                  className={`hc-menu__item app-search-item${i === active ? ' is-active' : ''}`}
                  // 先于输入框失焦触发，点击才不会被吞掉
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pick(item.id)}
                >
                  <span className="app-search-item__name">{item.name}</span>
                  {user.role !== 'sales' && <span className="hc-cap">{item.owner.name}</span>}
                  <StatusTag status={item.status} />
                </button>
              ))}
              <span className="hc-cap app-search-hint">{inPlace ? '按回车用这个关键词筛选本页' : '按回车在客户列表里看全部结果'}</span>
            </>
          )}
        </div>
      )}
    </div>
  );
}
