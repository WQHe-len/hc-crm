/**
 * 端到端测试用的假模型：按“对话补全”接口的格式回话。不连外网、不花钱，每次结果一样。
 * - 问“××最近怎么样”：先让清宝调用 search_customers 查“××”，拿到查询结果后再回答，客户名用结果里写好的链接。
 * - 说“今天跟××聊了，预算加到 N 万……”：让清宝调用 draft_followup 准备跟进草稿，再回一句“草稿在下面”。
 * - 说“帮我报个新客户：××，归××，预算××”：让清宝调用 draft_claim 准备报备草稿，再回一句“草稿在下面”。
 * - 截图录入（看图）：回一张固定的名片内容；问题里有“先失败一次”的，第一次回 401（密钥不对，不重试），用来测“重试”会连截图一起再发。
 * - 周报导入兜底：“小林”“老陈”这类简称按姓找名单里的人，推进情况一律建议“重点推进”，“三四十万吧”建议写成“30-40万”。
 * - 其他问题：直接回一句话。
 */
import http from 'node:http';

const port = Number(process.env.E2E_MODEL_PORT ?? 8798);
/** 已经故意失败过一次的问题 */
const failedOnce = new Set();

const textOf = (content) =>
  Array.isArray(content)
    ? content
        .filter((p) => p.type === 'text')
        .map((p) => p.text)
        .join('\n')
    : String(content ?? '');

const say = (content) => ({ message: { role: 'assistant', content } });
const callTool = (name, args) => ({
  message: { role: 'assistant', content: null, tool_calls: [{ id: `call_${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] },
});

/** 截图录入：看图模型只回 JSON */
function readCard(lastUser, question) {
  if (question.includes('先失败一次') && !failedOnce.has(question)) {
    failedOnce.add(question);
    return { status: 401 };
  }
  const hasImage = Array.isArray(lastUser?.content) && lastUser.content.some((p) => p.type === 'image_url');
  if (!hasImage) return say(JSON.stringify({ customerName: '', budget: '', notes: '', contact: '', phone: '', other: '' }));
  return say(JSON.stringify({ customerName: '截图测试文化', budget: '20-30万', notes: '寒假档投放', contact: '品牌部 林小雨', phone: '139-0000-1111', other: '' }));
}

/** 周报导入兜底：只回 JSON */
function suggestImport(question) {
  const data = JSON.parse(question);
  const people = (data.销售名单 ?? []).map((p) => p.姓名);
  const suggestions = (data.要看的行 ?? []).map((row) => {
    const alias = row.销售写法 ?? '';
    const surname = alias.replace(/^[小老阿]/, '').slice(0, 1);
    const salesperson = alias ? (people.find((n) => n.startsWith(surname)) ?? '') : '';
    return {
      key: row.key,
      salesperson,
      status: row.推进情况原文 ? '重点推进' : '',
      budgetText: row.预算原文 === '三四十万吧' ? '30-40万' : '',
      reason: salesperson ? `“${alias}”像是${salesperson}` : '',
    };
  });
  return say(JSON.stringify({ suggestions }));
}

function reply(messages) {
  const system = messages[0]?.role === 'system' ? String(messages[0].content) : '';
  const lastUser = [...messages].reverse().find((m) => m.role === 'user');
  const question = textOf(lastUser?.content);
  if (system.startsWith('你是录入助手')) return readCard(lastUser, question);
  if (system.startsWith('你帮主管理员核对周报导入')) return suggestImport(question);

  const after = lastUser ? messages.slice(messages.lastIndexOf(lastUser) + 1) : [];
  const toolResult = after.find((m) => m.role === 'tool');
  if (toolResult) {
    const data = JSON.parse(toolResult.content);
    if (typeof data.draft === 'string') return say('**草稿在下面，确认后写入。**');
    const c = data.customers?.[0];
    return say(c ? `**${c.name}归${c.owner}，提醒：${c.reminder}。**\n- ${c.link}：${c.status ?? '没有状态'}\n${data.listLink}` : '**没查到这个客户。**');
  }
  const asking = /^(.+?)最近怎么样/.exec(question);
  if (asking) return callTool('search_customers', { keyword: asking[1].trim() });
  const claiming = /^帮我报个新客户[：:]([^，,]+)(?:[，,]归([^，,]+))?(?:[，,]预算\s*([^，,]+))?/.exec(question);
  if (claiming) {
    const [, customerName, salesperson, budget] = claiming;
    return callTool('draft_claim', {
      customerName: customerName.trim(),
      ...(salesperson ? { salesperson: salesperson.trim() } : {}),
      ...(budget ? { budget: budget.replace(/\s+/g, '') } : {}),
    });
  }
  const following = /^今天跟(.+?)聊了/.exec(question);
  if (following) {
    const budget = /预算加到\s*(\d+)\s*万/.exec(question);
    return callTool('draft_followup', { customerName: following[1].trim(), note: question, ...(budget ? { budget: `${budget[1]}万` } : {}) });
  }
  return say('**你好，我是清宝。** 可以问我客户、统计和审计日志。');
}

http
  .createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/health') {
      res.end('ok');
      return;
    }
    if (req.method !== 'POST' || !req.url?.endsWith('/chat/completions')) {
      res.statusCode = 404;
      res.end();
      return;
    }
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      const { messages = [] } = JSON.parse(body || '{}');
      const out = reply(messages);
      res.setHeader('content-type', 'application/json');
      if (out.status) {
        res.statusCode = out.status;
        res.end(JSON.stringify({ error: { message: '假模型：故意失败一次' } }));
        return;
      }
      res.end(
        JSON.stringify({
          choices: [{ message: out.message, finish_reason: out.message.tool_calls ? 'tool_calls' : 'stop' }],
          usage: { prompt_tokens: 100, completion_tokens: 20 },
        }),
      );
    });
  })
  .listen(port, '127.0.0.1');
