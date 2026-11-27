/**
 * 系统管理 · 智能助手（规则文档 16.6）：清宝开通了没有、用的哪个模型、本月提问次数和估算花费。
 * 模型、密钥、单价都写在服务器的 .env 里，页面上只看不改（16.5：密钥不在页面上填）。
 */
import { messageOf } from '../api/client';
import { Icon } from '../shell/Icon';
import { useAssistantStatus } from './api';

const tokens = (n: number) => n.toLocaleString('en-US');

export function AssistantAdminPage() {
  const status = useAssistantStatus(true);
  const s = status.data;
  return (
    <div className="app-page app-qb-admin">
      <div className="app-page__head">
        <div>
          <h1 className="hc-title-page">智能助手</h1>
          <p className="hc-cap">清宝只给主管理员用。下面是本月（北京时间）的用量，从每次提问的审计记录里算，删掉对话也照样算。</p>
        </div>
      </div>
      {status.isPending ? (
        <div className="hc-empty">
          <span className="hc-spinner" />
        </div>
      ) : status.isError || !s ? (
        <div className="hc-empty hc-empty--error">
          <span className="hc-empty__icon">!</span>
          <span className="hc-empty__title">{messageOf(status.error)}</span>
        </div>
      ) : (
        <section className="app-home-block">
          <div className="app-home-block__head">
            <img className="app-qb-admin__art" src={s.enabled ? '/qingbao/happy.svg' : '/qingbao/sorry.svg'} alt="" />
            <h2 className="hc-title-section">{s.enabled ? '清宝已开通' : '清宝还没有开通'}</h2>
            {s.enabled ? (
              <span className="hc-badge hc-badge--success">
                <Icon name="check" small />
                可以使用
              </span>
            ) : (
              <span className="hc-badge hc-badge--neutral">没开通</span>
            )}
          </div>
          <dl className="hc-kv app-qb-admin__kv">
            <dt>对话模型</dt>
            <dd>{s.chatModel ?? '—'}</dd>
            <dt>看图模型</dt>
            <dd>{s.visionModel ?? '—'}</dd>
            <dt>本月提问</dt>
            <dd className="hc-num">{s.month.questions} 次</dd>
            <dt>用了多少</dt>
            <dd className="hc-num">
              输入 {tokens(s.month.promptTokens)} tokens，输出 {tokens(s.month.completionTokens)} tokens
            </dd>
            <dt>估算花费</dt>
            <dd className="hc-num">{s.month.estimatedCost === null ? '没配单价，不估算（免费模型不用配）' : `约 ¥${s.month.estimatedCost.toFixed(2)}`}</dd>
          </dl>
          <p className="hc-cap">
            {s.enabled
              ? '换模型、换密钥、填单价：改服务器上 .env 里的 ASSISTANT_* 几项，重启服务后生效。'
              : '在服务器的 .env 里配好 ASSISTANT_BASE_URL、ASSISTANT_API_KEY、ASSISTANT_CHAT_MODEL，重启服务后左侧栏就会出现“清宝”。'}
          </p>
        </section>
      )}
    </div>
  );
}
