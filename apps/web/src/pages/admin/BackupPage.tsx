/**
 * 系统管理 · 数据备份（规则文档 6.6）：下载一份完整的数据库。下载会记一条审计。
 */
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { BackupInfo } from '@hc/shared';
import { api, downloadFile, messageOf } from '../../api/client';
import { formatDateTime } from '../../lib/format';
import { Icon } from '../../shell/Icon';
import { useToast } from '../../ui/Toast';
import { ADMIN_KEY } from './useAdminAction';

function sizeText(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function autoText(info: BackupInfo | undefined): string {
  if (!info) return '…';
  const { enabled, keepDays, latest, count, next } = info.auto;
  if (!enabled) return '没有开启（只在正式环境开启）';
  const last = latest ? `最近一次 ${formatDateTime(latest.at)}，服务器上现有 ${count} 份` : '还没有自动备份过';
  return `每两周的星期一凌晨 3 点备份到服务器上，保留 ${keepDays} 天。${last}；下一次 ${formatDateTime(next)}`;
}

export function BackupPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const info = useQuery({ queryKey: [...ADMIN_KEY, 'backup'], queryFn: () => api<BackupInfo>('/api/admin/backup/info') });
  const [busy, setBusy] = useState(false);

  async function download() {
    setBusy(true);
    try {
      await downloadFile('/api/admin/backup');
      await qc.invalidateQueries({ queryKey: [...ADMIN_KEY, 'backup'] });
      toast('备份已下载');
    } catch (err) {
      toast(messageOf(err), { error: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="app-page app-narrow">
      <div className="app-page__head">
        <div>
          <h1 className="hc-title-page">数据备份</h1>
          <p className="hc-cap">下载一份完整的数据库：客户、报备、跟进、冲突单、账号和审计日志都在里面。</p>
        </div>
      </div>
      <dl className="hc-kv">
        <dt>自动备份</dt>
        <dd>{autoText(info.data)}</dd>
        <dt>上次手动下载</dt>
        <dd>{info.data?.lastBackup ? `${formatDateTime(info.data.lastBackup.at)} · ${info.data.lastBackup.username ?? '—'}` : info.isPending ? '…' : '还没有下载过备份'}</dd>
        <dt>数据库大小</dt>
        <dd>{info.data ? sizeText(info.data.databaseBytes) : '…'}</dd>
      </dl>
      {info.data?.auto.enabled && (
        <p className="hc-cap">自动备份两周一次，而且和数据放在同一台服务器上，服务器出了问题会一起丢。隔一段时间（比如每周）在这里下载一份，存到别的地方更保险。</p>
      )}
      <div className="hc-alert hc-alert--warning">
        <Icon name="alert" small />
        <span>备份文件里有全部客户资料和账号信息，请存放在安全的地方，不要发到群里或上传到网盘。</span>
      </div>
      <div>
        <button type="button" className="hc-btn hc-btn--primary" onClick={() => void download()} disabled={busy}>
          {busy ? <span className="hc-spinner" /> : <Icon name="arrowRight" small />}
          下载备份
        </button>
      </div>
      <p className="hc-cap">备份时大家可以照常使用，不会读到写了一半的数据。需要用备份恢复时，请技术人员停掉服务，用备份文件替换数据库文件后再启动。</p>
    </div>
  );
}
