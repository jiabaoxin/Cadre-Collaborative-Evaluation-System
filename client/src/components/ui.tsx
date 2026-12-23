import { createContext, forwardRef, useCallback, useContext, useEffect, useId, useMemo, useState } from 'react';
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, TextareaHTMLAttributes } from 'react';
import { AlertCircle, CheckCircle2, ChevronLeft, ChevronRight, Eye, EyeOff, Inbox, LoaderCircle, X } from 'lucide-react';

export function Button({ variant = 'primary', size = 'md', loading, children, className = '', disabled, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger'; size?: 'sm' | 'md'; loading?: boolean;
}) {
  return <button className={`btn btn-${variant} btn-${size} ${className}`} disabled={disabled || loading} {...props}>
    {loading && <LoaderCircle size={16} className="spin" aria-hidden="true" />}{children}
  </button>;
}

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean }>(
  function Input({ className = '', invalid, ...props }, ref) {
    return <input ref={ref} className={`input ${invalid ? 'is-invalid' : ''} ${className}`} aria-invalid={invalid || undefined} {...props} />;
  },
);

export const PasswordInput = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean }>(
  function PasswordInput({ className = '', invalid, ...props }, ref) {
    const [visible, setVisible] = useState(false);
    return <div className="password-wrap">
      <input ref={ref} className={`input ${invalid ? 'is-invalid' : ''} ${className}`} aria-invalid={invalid || undefined} {...props} type={visible ? 'text' : 'password'} />
      <button type="button" className="input-action" onClick={() => setVisible((value) => !value)} aria-label={visible ? '隐藏密码' : '显示密码'} title={visible ? '隐藏密码' : '显示密码'}>
        {visible ? <EyeOff size={17} /> : <Eye size={17} />}
      </button>
    </div>;
  },
);

export function Textarea({ className = '', ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={`input textarea ${className}`} {...props} />;
}

export function Field({ label, hint, error, required, children, htmlFor }: {
  label: string; hint?: string; error?: string; required?: boolean; children: ReactNode; htmlFor?: string;
}) {
  return <div className="field">
    <div className="field-label-row"><label className="field-label" htmlFor={htmlFor}>{label}{required && <span className="required" aria-hidden="true"> *</span>}</label>{hint && <span className="field-hint">{hint}</span>}</div>
    {children}{error && <p className="field-error" role="alert">{error}</p>}
  </div>;
}

export function Badge({ tone = 'neutral', children }: { tone?: 'neutral' | 'blue' | 'green' | 'amber' | 'red'; children: ReactNode }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

export function StatusBadge({ status }: { status: string }) {
  const map: Record<string, { label: string; tone: 'neutral' | 'blue' | 'green' | 'amber' | 'red' }> = {
    submitted: { label: '已提交', tone: 'green' }, draft: { label: '草稿', tone: 'amber' },
    not_started: { label: '未开始', tone: 'neutral' }, open: { label: '进行中', tone: 'blue' },
    closed: { label: '已关闭', tone: 'neutral' }, active: { label: '已启用', tone: 'green' },
    inactive: { label: '已停用', tone: 'neutral' },
  };
  const item = map[status] || { label: status, tone: 'neutral' as const };
  return <Badge tone={item.tone}>{item.label}</Badge>;
}

export function Loading({ label = '正在加载…' }: { label?: string }) {
  return <div className="loading-state" role="status"><LoaderCircle className="spin" size={24} /><span>{label}</span></div>;
}

export function Empty({ title = '暂无数据', description, action }: { title?: string; description?: string; action?: ReactNode }) {
  return <div className="empty-state"><div className="empty-icon"><Inbox size={26} /></div><h3>{title}</h3>{description && <p>{description}</p>}{action}</div>;
}

export function ErrorState({ message, retry }: { message: string; retry?: () => void }) {
  return <div className="empty-state error-state" role="alert"><AlertCircle size={28} /><h3>加载失败</h3><p>{message}</p>{retry && <Button variant="secondary" onClick={retry}>重新加载</Button>}</div>;
}

export function Modal({ open, onClose, title, children, footer, wide = false, extraWide = false }: {
  open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode; wide?: boolean; extraWide?: boolean;
}) {
  const titleId = useId();
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = previous; };
  }, [open, onClose]);
  if (!open) return null;
  return <div className="overlay">
    <section className={`modal ${extraWide ? 'modal-extra-wide' : wide ? 'modal-wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <header className="modal-header"><h2 id={titleId}>{title}</h2><button className="icon-btn" onClick={onClose} aria-label="关闭对话框" title="关闭"><X size={20} /></button></header>
      <div className="modal-body">{children}</div>{footer && <footer className="modal-footer">{footer}</footer>}
    </section>
  </div>;
}

export function Drawer({ open, onClose, title, children, footer }: {
  open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode;
}) {
  const titleId = useId();
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return <div className="overlay drawer-overlay">
    <aside className="drawer" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <header className="modal-header"><h2 id={titleId}>{title}</h2><button className="icon-btn" onClick={onClose} aria-label="关闭抽屉" title="关闭"><X size={20} /></button></header>
      <div className="drawer-body">{children}</div>{footer && <footer className="modal-footer">{footer}</footer>}
    </aside>
  </div>;
}

interface ToastItem { id: number; message: string; type: 'success' | 'error' | 'info' }
const ToastContext = createContext<{ showToast: (message: string, type?: ToastItem['type']) => void } | null>(null);
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const showToast = useCallback((message: string, type: ToastItem['type'] = 'success') => {
    const id = Date.now() + Math.random();
    setToasts((items) => [...items, { id, message, type }]);
    window.setTimeout(() => setToasts((items) => items.filter((item) => item.id !== id)), 3600);
  }, []);
  const value = useMemo(() => ({ showToast }), [showToast]);
  return <ToastContext.Provider value={value}>{children}<div className="toast-region" aria-live="polite">{toasts.map((toast) => <div className={`toast toast-${toast.type}`} key={toast.id}>
    {toast.type === 'success' ? <CheckCircle2 size={18} /> : <AlertCircle size={18} />}<span>{toast.message}</span><button onClick={() => setToasts((items) => items.filter((item) => item.id !== toast.id))} aria-label="关闭提示"><X size={16} /></button>
  </div>)}</div></ToastContext.Provider>;
}
export function useToast() {
  const value = useContext(ToastContext);
  if (!value) throw new Error('useToast 必须在 ToastProvider 中使用');
  return value.showToast;
}

export function Pagination({ page, pageSize, total, onPageChange }: { page: number; pageSize: number; total: number; onPageChange: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return <div className="pagination"><span>共 {total} 条 · 第 {page}/{pages} 页</span><div>
    <Button variant="secondary" size="sm" onClick={() => onPageChange(page - 1)} disabled={page <= 1} aria-label="上一页"><ChevronLeft size={16} />上一页</Button>
    <Button variant="secondary" size="sm" onClick={() => onPageChange(page + 1)} disabled={page >= pages} aria-label="下一页">下一页<ChevronRight size={16} /></Button>
  </div></div>;
}
