/**
 * 铃铛（规则文档 6.1、第 8 节）：超期提醒，加上与我有关的消息（冲突、客户转入转出）。
 * - 点提醒里的客户，直接打开详情，“新增跟进”已经展开；写完自动从列表里消失。
 * - 今天不再提示：按账号保存，第二天自动恢复；只收起角标，列表照常。
 * - 管理层的铃铛里只有超期提醒。
 */
import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { MutationResult, NotificationView } from '@hc/shared';
import { api, messageOf } from '../api/client';
import { useNotifications, useReminders } from '../api/hooks';
import { useOpenCustomer } from '../customers/openCustomer';
import { formatDateTime } from '../lib/format';
import { useToast } from '../ui/Toast';
import { OverdueTag } from '../ui/tags';
import { Icon } from './Icon';
import { useCurrentUser } from './currentUser';

export function Bell() {
  const user = useCurrentUser();
  const isSales = user.role === 'sales';
  const showMessages = user.role !== 'manager';
  const qc = useQueryClient();
  const toast = useToast();
  const openCustomer = useOpenCustomer();
  const reminders = useReminders();
  const notifications = useNotifications();
  const [open, setOpen] = useState(false);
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

  const reminderItems = reminders.data?.items ?? [];
  const snoozed = reminders.data?.snoozedToday ?? false;
  const messages = notifications.data?.items ?? [];
  const unread = showMessages ? (notifications.data?.unread ?? 0) : 0;
  const badge = (snoozed ? 0 : reminderItems.length) + unread;

  async function snooze() {
    try {
      await api<MutationResult>('/api/reminders/snooze', { method: 'POST', body: {} });
      await qc.invalidateQueries({ queryKey: ['reminders'] });
      toast('今天不再显示提醒角标，明天自动恢复');
    } catch (err) {
      toast(messageOf(err), { error: true });
    }
  }

  async function markRead(ids?: number[]) {
    try {
      await api<MutationResult>('/api/notifications/read', { method: 'POST', body: ids ? { ids } : {} });
      await qc.invalidateQueries({ queryKey: ['notifications'] });
    } catch (err) {
      toast(messageOf(err), { error: true });
    }
  }

  function openMessage(n: NotificationView) {
    if (!n.readAt) void markRead([n.id]);
    if (n.customerId !== null) {
      setOpen(false);
      openCustomer(n.customerId);
    }
  }

  return (
    <div ref={wrapRef} className="app-bell-wrap">
      <button
        type="button"
        className="hc-btn hc-btn--secondary hc-btn--icon app-bell"
        aria-label={badge > 0 ? `提醒和消息，${badge} 条` : '提醒和消息'}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon name="bell" />
        {badge > 0 && <span className="hc-dot-badge">{badge > 99 ? '99+' : badge}</span>}
      </button>
      {open && (
        <div className="app-bell-panel" role="dialog" aria-label="提醒和消息">
          <section className="app-bell-section">
            <header className="app-bell-head">
              <b>超期提醒</b>
              <span className="hc-count">{reminderItems.length}</span>
              {reminderItems.length > 0 &&
                (snoozed ? (
                  <span className="hc-cap app-push-right">今天不再提示</span>
                ) : (
                  <button type="button" className="hc-btn hc-btn--text hc-btn--sm app-push-right" onClick={() => void snooze()}>
                    <Icon name="bellOff" small />
                    今天不再提示
                  </button>
                ))}
            </header>
            {reminders.isPending ? (
              <div className="app-bell-empty">
                <span className="hc-spinner" />
              </div>
            ) : reminderItems.length === 0 ? (
              <p className="hc-cap app-bell-empty">
                <Icon name="check" small />
                没有超期或本周到期的客户
              </p>
            ) : (
              <ul className="app-bell-list">
                {reminderItems.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      className="app-bell-item"
                      onClick={() => {
                        setOpen(false);
                        openCustomer(item.id, { followup: true });
                      }}
                    >
                      <span className="app-bell-item__main">
                        <b>{item.name}</b>
                        <span className="hc-cap">
                          {isSales ? '' : `${item.owner.name} · `}
                          {item.status?.label ?? ''}
                        </span>
                      </span>
                      <OverdueTag reminder={item.reminder} quietWhenOff />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {showMessages && (
            <section className="app-bell-section">
              <header className="app-bell-head">
                <b>消息</b>
                {unread > 0 && <span className="hc-count hc-count--arbitration">{unread}</span>}
                {unread > 0 && (
                  <button type="button" className="hc-btn hc-btn--text hc-btn--sm app-push-right" onClick={() => void markRead()}>
                    全部标为已读
                  </button>
                )}
              </header>
              {messages.length === 0 ? (
                <p className="hc-cap app-bell-empty">
                  <Icon name="message" small />
                  没有消息
                </p>
              ) : (
                <ul className="app-bell-list">
                  {messages.map((n) => (
                    <li key={n.id}>
                      <button type="button" className={`app-bell-item${n.readAt ? ' is-read' : ''}`} onClick={() => openMessage(n)}>
                        {!n.readAt && <span className="hc-unread" aria-label="未读" />}
                        <span className="app-bell-item__main">
                          <span>{n.body}</span>
                          <span className="hc-cap">{formatDateTime(n.createdAt)}</span>
                        </span>
                        {n.customerId !== null && <Icon name="arrowRight" small />}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </div>
      )}
    </div>
  );
}
