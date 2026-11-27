/**
 * 列表、看板、按销售共用的一行筛选（规则文档 6.3）：销售（销售本人没有这项）、跟进状态、报备日期、只看超期、关键词。
 * 筛选条件写在网址里（12 节），切换标签时带过去，所以三个标签看到的是同一批客户。
 */
import { useCallback, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { useSalespersons, useStatuses } from '../api/hooks';
import { currentSearchParams } from '../lib/urlParams';
import { Icon } from '../shell/Icon';
import { useCurrentUser } from '../shell/currentUser';

/** 网址里的筛选参数（短名）→ 接口参数 */
const FILTER_PARAM_MAP = { q: 'q', sp: 'salespersonId', st: 'status', rep: 'reported', from: 'from', to: 'to', od: 'overdue' } as const;
export const FILTER_KEYS = Object.keys(FILTER_PARAM_MAP) as Array<keyof typeof FILTER_PARAM_MAP>;
const PAGING_PARAM_MAP = { sort: 'sort', order: 'order', page: 'page' } as const;

/** 用网址里的筛选条件拼接口的查询串；列表还要带排序和页码 */
export function filterApiQuery(params: URLSearchParams, options: { paging?: boolean } = {}): string {
  const out = new URLSearchParams();
  const map: Record<string, string> = options.paging ? { ...FILTER_PARAM_MAP, ...PAGING_PARAM_MAP } : FILTER_PARAM_MAP;
  for (const [short, name] of Object.entries(map)) {
    const v = params.get(short);
    if (v) out.set(name, v);
  }
  return out.toString();
}

/** 当前网址里只留筛选参数（切换标签时带过去） */
export function filterSearch(search: string): string {
  const from = new URLSearchParams(search);
  const out = new URLSearchParams();
  for (const key of FILTER_KEYS) {
    const v = from.get(key);
    if (v) out.set(key, v);
  }
  const s = out.toString();
  return s ? `?${s}` : '';
}

export function hasActiveFilter(params: URLSearchParams): boolean {
  return ['q', 'sp', 'st', 'rep', 'od'].some((k) => params.get(k));
}

export type UpdateFilters = (changes: Record<string, string | null>, resetPage?: boolean) => void;

/** 读写网址里的筛选条件。改的时候以浏览器当前网址为准，连续快速点也不会把刚清掉的条件写回去 */
export function useFilterParams(): { params: URLSearchParams; update: UpdateFilters } {
  const [params, setParams] = useSearchParams();
  const update = useCallback<UpdateFilters>(
    (changes, resetPage = true) => {
      const next = currentSearchParams();
      for (const [k, v] of Object.entries(changes)) {
        if (v === null || v === '') next.delete(k);
        else next.set(k, v);
      }
      if (resetPage) next.delete('page');
      setParams(next);
    },
    [setParams],
  );
  return { params, update };
}

const RANGES = [
  ['all', '全部'],
  ['30d', '近 30 天'],
  ['month', '本月'],
  ['prev_month', '上月'],
  ['custom', '自定义'],
] as const;

export function CustomerFilters({ params, update, actions }: { params: URLSearchParams; update: UpdateFilters; actions?: ReactNode }) {
  const user = useCurrentUser();
  const isSales = user.role === 'sales';
  const statuses = useStatuses();
  const people = useSalespersons(!isSales);
  const range = params.get('rep') ?? 'all';

  return (
    <div className="app-filters" role="group" aria-label="筛选">
      {!isSales && (
        <div className="hc-input hc-input--sm app-filter-select">
          <select aria-label="归属销售" value={params.get('sp') ?? ''} onChange={(e) => update({ sp: e.target.value })}>
            <option value="">全部销售</option>
            {(people.data ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {p.active ? '' : '（离职）'}
              </option>
            ))}
          </select>
          <Icon name="chevronDown" small />
        </div>
      )}
      <div className="hc-input hc-input--sm app-filter-select">
        <select aria-label="跟进状态" value={params.get('st') ?? ''} onChange={(e) => update({ st: e.target.value })}>
          <option value="">全部状态</option>
          {(statuses.data ?? []).map((s) => (
            <option key={s.key} value={s.key}>
              {s.label}
            </option>
          ))}
        </select>
        <Icon name="chevronDown" small />
      </div>
      <div className="hc-seg" role="group" aria-label="报备日期">
        {RANGES.map(([key, label]) => (
          <button key={key} type="button" className="hc-seg__item" aria-pressed={range === key} onClick={() => update({ rep: key === 'all' ? null : key })}>
            {label}
          </button>
        ))}
      </div>
      {range === 'custom' && (
        <span className="app-row-actions">
          <div className="hc-input hc-input--sm app-date">
            <input type="date" aria-label="开始日期" value={params.get('from') ?? ''} onChange={(e) => update({ from: e.target.value })} />
          </div>
          <span className="hc-cap">至</span>
          <div className="hc-input hc-input--sm app-date">
            <input type="date" aria-label="结束日期" value={params.get('to') ?? ''} onChange={(e) => update({ to: e.target.value })} />
          </div>
        </span>
      )}
      <label className="hc-checkbox">
        <input type="checkbox" checked={params.get('od') === '1'} onChange={(e) => update({ od: e.target.checked ? '1' : null })} />
        只看超期
      </label>
      {params.get('q') && (
        <span className="hc-badge hc-badge--outline">
          关键词：{params.get('q')}
          <button type="button" className="app-chip-x" aria-label="清除关键词" onClick={() => update({ q: null })}>
            <Icon name="x" small />
          </button>
        </span>
      )}
      {actions && <div className="app-filters__actions">{actions}</div>}
    </div>
  );
}
