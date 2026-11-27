/** 提示条：黑底，底部居中；4 秒消失（样式规范） */
import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import { Icon } from '../shell/Icon';

interface ToastItem {
  id: number;
  message: string;
  error: boolean;
}

type ShowToast = (message: string, options?: { error?: boolean }) => void;

const ToastContext = createContext<ShowToast>(() => undefined);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);

  const show = useCallback<ShowToast>((message, options) => {
    const id = Date.now() + Math.random();
    setItems((list) => [...list, { id, message, error: options?.error ?? false }]);
    window.setTimeout(() => setItems((list) => list.filter((t) => t.id !== id)), 4000);
  }, []);

  return (
    <ToastContext.Provider value={show}>
      {children}
      <div className="hc-toast-region" role="status" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className="hc-toast">
            {t.error && (
              <span className="hc-toast__error-icon">
                <Icon name="alert" small />
              </span>
            )}
            {t.message}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ShowToast {
  return useContext(ToastContext);
}
