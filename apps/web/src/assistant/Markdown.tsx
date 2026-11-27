/**
 * 显示清宝的回答（Markdown 的一小部分）：段落、加粗、行内代码、列表、表格、标题、引用、代码块、链接。
 * 不用 innerHTML，全部生成 React 元素，回答里夹带的 HTML 只会原样显示成文字。
 * 链接只认这几种（服务器已经过滤过一遍，这里再把一次关）：
 *   customer:编号        → 点了打开客户详情抽屉，对话不关（16.6）
 *   /customers/list?…   → 筛好的客户列表（“看明细”）
 *   /admin/audit?…      → 筛好的审计日志
 *   做不到的事“去哪做”：回收站、冲突裁定（待裁定、已裁定）、系统管理的各个标签
 * 其余链接只显示文字。
 */
import { Fragment, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useOpenCustomer } from '../customers/openCustomer';

const INLINE = /(\*\*[^*\n]+?\*\*|`[^`\n]+`|\[[^\]\n]*\]\((?:[^()\s]|\([^()\s]*\))*\))/g;
const LINK = /^\[([^\]\n]*)\]\(((?:[^()\s]|\([^()\s]*\))*)\)$/;
const PAGE_LINK = /^\/(customers\/(list|trash)|conflicts\/(pending|decided)|admin\/(accounts|salespersons|statuses|audit|backup|assistant))(\?[^\s]*)?$/;

function InlineLink({ label, target }: { label: string; target: string }) {
  const openCustomer = useOpenCustomer();
  const customer = /^customer:(\d+)$/.exec(target);
  if (customer) {
    const id = Number(customer[1]);
    return (
      <button type="button" className="app-qb-link" onClick={() => openCustomer(id)}>
        {label}
      </button>
    );
  }
  if (PAGE_LINK.test(target)) {
    return (
      <Link className="hc-link" to={target}>
        {label}
      </Link>
    );
  }
  return <>{label}</>;
}

function inline(text: string): ReactNode[] {
  return text.split(INLINE).map((part, i) => {
    if (!part) return null;
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) return <strong key={i}>{part.slice(2, -2)}</strong>;
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) return <code key={i}>{part.slice(1, -1)}</code>;
    const link = LINK.exec(part);
    if (link) return <InlineLink key={i} label={link[1] ?? ''} target={link[2] ?? ''} />;
    return <Fragment key={i}>{part}</Fragment>;
  });
}

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());

const isTableSep = (line: string | undefined) => !!line && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.、)])\s+(.*)$/;

export function Markdown({ text }: { text: string }) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  let key = 0;
  while (i < lines.length) {
    const line = lines[i] ?? '';
    if (!line.trim()) {
      i++;
      continue;
    }
    // 代码块
    if (line.trim().startsWith('```')) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !(lines[i] ?? '').trim().startsWith('```')) body.push(lines[i++] ?? '');
      i++;
      blocks.push(<pre key={key++}>{body.join('\n')}</pre>);
      continue;
    }
    // 表格：表头一行 + 分隔行 + 数据行
    if (line.trim().startsWith('|') && isTableSep(lines[i + 1])) {
      const head = cells(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && (lines[i] ?? '').trim().startsWith('|')) rows.push(cells(lines[i++] ?? ''));
      blocks.push(
        <div key={key++} className="hc-table-wrap app-qb-table">
          <table className="hc-table hc-table--compact app-table--static">
            <thead>
              <tr>
                {head.map((h, j) => (
                  <th key={j}>{inline(h)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, j) => (
                <tr key={j}>
                  {head.map((_, k) => (
                    <td key={k}>{inline(r[k] ?? '')}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    // 列表（有序、无序都按顺序列出来）
    if (LIST_ITEM.test(line)) {
      const ordered = /^\s*\d/.test(line);
      const items: string[] = [];
      while (i < lines.length && LIST_ITEM.test(lines[i] ?? '')) items.push(LIST_ITEM.exec(lines[i++] ?? '')?.[1] ?? '');
      const children = items.map((it, j) => <li key={j}>{inline(it)}</li>);
      blocks.push(ordered ? <ol key={key++}>{children}</ol> : <ul key={key++}>{children}</ul>);
      continue;
    }
    // 标题：样式规范只有 6 档字号，回答里的标题一律显示成加粗的一行
    const heading = /^\s*#{1,6}\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push(
        <p key={key++} className="app-qb-heading">
          {inline(heading[1] ?? '')}
        </p>,
      );
      i++;
      continue;
    }
    if (line.trim().startsWith('>')) {
      const body: string[] = [];
      while (i < lines.length && (lines[i] ?? '').trim().startsWith('>')) body.push((lines[i++] ?? '').trim().replace(/^>\s?/, ''));
      blocks.push(<blockquote key={key++}>{body.map((b, j) => (j ? [<br key={`b${j}`} />, ...inline(b)] : inline(b)))}</blockquote>);
      continue;
    }
    // 普通段落：连着的几行合成一段，保留换行
    const para: string[] = [];
    while (
      i < lines.length &&
      (lines[i] ?? '').trim() &&
      !LIST_ITEM.test(lines[i] ?? '') &&
      !(lines[i] ?? '').trim().startsWith('```') &&
      !((lines[i] ?? '').trim().startsWith('|') && isTableSep(lines[i + 1])) &&
      !/^\s*#{1,6}\s/.test(lines[i] ?? '')
    ) {
      para.push(lines[i++] ?? '');
    }
    blocks.push(
      <p key={key++}>
        {para.map((p, j) => (
          <Fragment key={j}>
            {j > 0 && <br />}
            {inline(p)}
          </Fragment>
        ))}
      </p>,
    );
  }
  return <div className="app-qb-md">{blocks}</div>;
}
