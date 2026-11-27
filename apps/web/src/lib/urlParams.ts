/**
 * 读浏览器当前网址里的查询参数。
 * react-router 的 searchParams 要等重新渲染后才更新，连续快速点两个筛选时会拿到上一次的值，
 * 把刚清掉的条件又写回去；改参数时以这里为准。
 */
export function currentSearchParams(): URLSearchParams {
  return new URLSearchParams(window.location.search);
}
