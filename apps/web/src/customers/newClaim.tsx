/** “＋ 新建报备”在每个模块右上角；页面里的空状态也能打开同一个抽屉 */
import { createContext, useContext } from 'react';

export const NewClaimContext = createContext<() => void>(() => undefined);

export function useNewClaim(): () => void {
  return useContext(NewClaimContext);
}
