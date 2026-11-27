/**
 * 打开客户详情：网址带上客户编号（?c=），可以直接把链接发给同事（6.4）。
 * 从铃铛、首页、“新增跟进”打开时带 fu=1，抽屉里的“新增跟进”直接展开。
 * 详情抽屉由外框统一渲染，在哪个页面打开都留在原页面。
 */
import { useCallback } from 'react';
import { useSearchParams } from 'react-router';
import { currentSearchParams } from '../lib/urlParams';

export function useOpenCustomer(): (id: number, options?: { followup?: boolean }) => void {
  const [, setParams] = useSearchParams();
  return useCallback(
    (id, options) => {
      const next = currentSearchParams();
      next.set('c', String(id));
      if (options?.followup) next.set('fu', '1');
      else next.delete('fu');
      setParams(next);
    },
    [setParams],
  );
}

export function useCloseCustomer(): () => void {
  const [, setParams] = useSearchParams();
  return useCallback(() => {
    const next = currentSearchParams();
    next.delete('c');
    next.delete('fu');
    setParams(next);
  }, [setParams]);
}
