/**
 * 筛选行右边的“＋ 新增跟进”（规则文档 6.3）：先选客户，再打开详情抽屉，表单已经展开。
 * 没输入时列出超期和本周到期的客户，最可能要写跟进的就是它们。
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { CustomerListItem, CustomerListResponse } from '@hc/shared';
import { api } from '../api/client';
import { useReminders } from '../api/hooks';
import { useDebounced } from '../lib/useDebounced';
import { Icon } from '../shell/Icon';
import { useCurrentUser } from '../shell/currentUser';
import { Modal } from '../ui/Modal';
import { OverdueTag, StatusTag } from '../ui/tags';
import { useOpenCustomer } from './openCustomer';

const PICK_LIMIT = 8;

export function CustomerPickList({ items, onPick }: { items: CustomerListItem[]; onPick: (item: CustomerListItem) => void }) {
  const user = useCurrentUser();
  return (
    <ul className="app-pick-list">
      {items.map((i) => (
        <li key={i.id}>
          <button type="button" className="app-pick-item" onClick={() => onPick(i)}>
            <span className="app-pick-item__name">
              <b>{i.name}</b>
              {user.role !== 'sales' && <span className="hc-cap">{i.owner.name}</span>}
            </span>
            <StatusTag status={i.status} />
            <OverdueTag reminder={i.reminder} quietWhenOff />
          </button>
        </li>
      ))}
    </ul>
  );
}

function FollowupPicker({ onClose }: { onClose: () => void }) {
  const openCustomer = useOpenCustomer();
  const [text, setText] = useState('');
  const q = useDebounced(text.trim(), 250);
  const search = useQuery({
    queryKey: ['customer-pick', q],
    queryFn: () => api<CustomerListResponse>(`/api/customers?q=${encodeURIComponent(q)}&pageSize=${PICK_LIMIT}`),
    enabled: q.length > 0,
  });
  const reminders = useReminders();
  const items = q ? (search.data?.items ?? []) : (reminders.data?.items ?? []).slice(0, PICK_LIMIT);
  const loading = q ? search.isPending : reminders.isPending;

  return (
    <Modal title="新增跟进：先选客户" onClose={onClose}>
      <label className="hc-search app-picker-search">
        <Icon name="search" small />
        <input type="search" value={text} maxLength={100} placeholder="搜索客户名、曾用名、备注" aria-label="搜索客户" onChange={(e) => setText(e.target.value)} />
      </label>
      <p className="hc-cap">{q ? '搜索结果（最多显示 8 个）' : '超期和本周到期的客户'}</p>
      {loading ? (
        <div className="hc-empty">
          <span className="hc-spinner" />
        </div>
      ) : items.length === 0 ? (
        <p className="hc-cap app-pick-empty">{q ? '没有找到匹配的客户' : '没有超期或本周到期的客户，可以直接搜索'}</p>
      ) : (
        <CustomerPickList
          items={items}
          onPick={(item) => {
            onClose();
            openCustomer(item.id, { followup: true });
          }}
        />
      )}
    </Modal>
  );
}

export function NewFollowupButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="hc-btn hc-btn--secondary hc-btn--sm" onClick={() => setOpen(true)}>
        <Icon name="plus" small />
        新增跟进
      </button>
      {open && <FollowupPicker onClose={() => setOpen(false)} />}
    </>
  );
}
