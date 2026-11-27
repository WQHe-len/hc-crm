/** 表单字段（设计规范 .hc-field / .hc-input）：标签、输入框、说明、错误提示 */
import { useId, useState, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from 'react';
import { Icon } from '../shell/Icon';

interface FieldShellProps {
  label: string;
  required?: boolean;
  help?: ReactNode;
  error?: string | undefined;
  children: (id: string, describedBy: string | undefined) => ReactNode;
}

function FieldShell({ label, required, help, error, children }: FieldShellProps) {
  const id = useId();
  const helpId = `${id}-help`;
  const errorId = `${id}-error`;
  const describedBy = [help ? helpId : '', error ? errorId : ''].filter(Boolean).join(' ') || undefined;
  return (
    <div className="hc-field">
      <label className="hc-field__label" htmlFor={id}>
        {label}
        {required && (
          <span className="hc-field__req" aria-hidden="true">
            {' *'}
          </span>
        )}
      </label>
      {children(id, describedBy)}
      {help && !error && (
        <span id={helpId} className="hc-field__help">
          {help}
        </span>
      )}
      {error && (
        <span id={errorId} className="hc-field__error">
          <Icon name="alert" small />
          {error}
        </span>
      )}
    </div>
  );
}

type TextFieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'id'> & {
  label: string;
  help?: ReactNode;
  error?: string | undefined;
};

export function TextField({ label, help, error, required, readOnly, ...input }: TextFieldProps) {
  return (
    <FieldShell label={label} required={required} help={help} error={error}>
      {(id, describedBy) => (
        <div className={`hc-input${error ? ' is-error' : ''}${readOnly ? ' is-readonly' : ''}`}>
          <input
            id={id}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
            readOnly={readOnly}
            required={required}
            {...input}
          />
        </div>
      )}
    </FieldShell>
  );
}

export function PasswordField({ label, help, error, required, ...input }: TextFieldProps) {
  const [visible, setVisible] = useState(false);
  return (
    <FieldShell label={label} required={required} help={help} error={error}>
      {(id, describedBy) => (
        <div className={`hc-input${error ? ' is-error' : ''}`}>
          <input
            id={id}
            type={visible ? 'text' : 'password'}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
            required={required}
            {...input}
          />
          <button
            type="button"
            className="hc-btn hc-btn--text hc-btn--icon hc-btn--sm"
            aria-label={visible ? '隐藏密码' : '显示密码'}
            aria-pressed={visible}
            onClick={() => setVisible((v) => !v)}
          >
            <Icon name={visible ? 'eyeOff' : 'eye'} small />
          </button>
        </div>
      )}
    </FieldShell>
  );
}

type SelectFieldProps = Omit<SelectHTMLAttributes<HTMLSelectElement>, 'id'> & {
  label: string;
  help?: ReactNode;
  error?: string | undefined;
  children: ReactNode;
};

export function SelectField({ label, help, error, required, children, ...select }: SelectFieldProps) {
  return (
    <FieldShell label={label} required={required} help={help} error={error}>
      {(id, describedBy) => (
        <div className={`hc-input${error ? ' is-error' : ''}`}>
          <select id={id} aria-invalid={error ? true : undefined} aria-describedby={describedBy} required={required} {...select}>
            {children}
          </select>
          <Icon name="chevronDown" small />
        </div>
      )}
    </FieldShell>
  );
}

/** 用 zod 的校验结果得到 { 字段: 第一条提示 } */
export function zodFieldErrors(issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const issue of issues) {
    const key = issue.path.map(String).join('.') || '_';
    if (!(key in fields)) fields[key] = issue.message;
  }
  return fields;
}
