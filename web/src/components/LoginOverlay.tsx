import { useEffect, useState } from 'react';
import { X as CloseIcon, Eye, EyeOff, Loader2 } from 'lucide-react';
import { LogoMark } from './AmbientBackdrop';
import { login as apiLogin, register as apiRegister } from '@/lib/api';
import { useDialogBehavior } from '@/lib/useDialog';

interface LoginOverlayProps {
  open: boolean;
  onClose: () => void;
  onSuccess: () => void;
}

const overlayCard: React.CSSProperties = {
  background: 'var(--surface-elevated)',
  border: '1px solid var(--hairline)',
  borderRadius: 'var(--radius-sm)',
  boxShadow: 'rgba(36,31,23,0.18) 0 24px 64px',
};

const inputStyle: React.CSSProperties = {
  background: 'var(--canvas)',
  border: '1px solid var(--hairline)',
  color: 'var(--ink)',
  borderRadius: 'var(--radius-xs)',
  padding: '0.7rem 0.875rem',
  fontSize: 14,
  width: '100%',
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function LoginOverlay({ open, onClose, onSuccess }: LoginOverlayProps) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const dialogRef = useDialogBehavior<HTMLDivElement>(open, onClose);

  useEffect(() => {
    if (open) {
      setError('');
      setShowPassword(false);
    }
  }, [open, mode]);

  if (!open) return null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    const mail = email.trim();
    if (!mail || !password) {
      setError('请输入邮箱和密码');
      return;
    }
    if (!EMAIL_RE.test(mail)) {
      setError('邮箱格式不正确');
      return;
    }
    if (mode === 'register' && password.length < 6) {
      setError('密码至少 6 位');
      return;
    }
    setSubmitting(true);
    try {
      const data = mode === 'login' ? await apiLogin(mail, password) : await apiRegister(mail, password, displayName.trim() || undefined);
      if (!data.success) throw new Error(data.error || (mode === 'login' ? '登录失败' : '注册失败'));
      onSuccess();
    } catch (err: any) {
      setError(err.message || '请求失败');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="dialog-overlay fixed inset-0 z-50 flex items-center justify-center px-4" style={{ background: 'rgba(36,31,23,0.48)' }} onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={mode === 'login' ? '登录' : '注册'}
        className="dialog-card w-full max-w-sm p-7"
        onClick={(e) => e.stopPropagation()}
        style={overlayCard}
      >
        <div className="flex justify-end -mt-2 -mr-2">
          <button type="button" onClick={onClose} aria-label="关闭" className="icon-btn" style={{ width: 30, height: 30 }}><CloseIcon className="w-4 h-4" /></button>
        </div>
        <div className="text-center mb-6">
          <div className="inline-flex"><LogoMark size={48} /></div>
          <h2 className="mt-3 text-xl serif-display" style={{ color: 'var(--ink)' }}>BiliStudy</h2>
          <p className="kicker mt-1.5" style={{ letterSpacing: '0.14em' }}>
            {mode === 'login' ? 'Sign in · 登录以同步你的书房' : 'Register · 注册一个新账号'}
          </p>
        </div>
        <form onSubmit={handleSubmit} className="flex flex-col gap-3.5">
          <div>
            <label htmlFor="login-email" className="block kicker mb-1.5" style={{ color: 'var(--steel)' }}>邮箱 · Email</label>
            <input
              id="login-email"
              autoFocus
              type="email"
              autoComplete="email"
              style={inputStyle}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="your@email.com"
            />
          </div>
          {mode === 'register' && (
            <div>
              <label htmlFor="login-name" className="block kicker mb-1.5" style={{ color: 'var(--steel)' }}>显示名称 · 可选</label>
              <input
                id="login-name"
                type="text"
                autoComplete="nickname"
                style={inputStyle}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="默认使用邮箱前缀"
              />
            </div>
          )}
          <div>
            <label htmlFor="login-password" className="block kicker mb-1.5" style={{ color: 'var(--steel)' }}>密码 · Password</label>
            <div className="relative">
              <input
                id="login-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                style={{ ...inputStyle, paddingRight: 42 }}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={mode === 'register' ? '至少 6 位' : ''}
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? '隐藏密码' : '显示密码'}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5"
                style={{ color: 'var(--stone)' }}
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>
          {error && <div role="alert" className="text-sm px-3 py-2" style={{ background: 'rgba(168,52,44,0.06)', border: '1px solid rgba(168,52,44,0.28)', borderRadius: 'var(--radius-xs)', color: 'var(--brand-error)' }}>{error}</div>}
          <button
            type="submit"
            disabled={submitting}
            className="mt-2 px-5 py-2.5 text-sm font-medium tracking-wide transition-colors disabled:opacity-50 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2"
            style={{ background: 'var(--primary)', color: 'var(--on-primary)', border: '1px solid var(--primary)', borderRadius: 'var(--radius-xs)' }}
          >
            {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
            {submitting ? '提交中…' : mode === 'login' ? '登录' : '注册'}
          </button>
          <p className="text-center text-xs mt-1" style={{ color: 'var(--steel)' }}>
            {mode === 'login' ? '还没有账号？' : '已有账号？'}{' '}
            <button type="button" onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setError(''); }} style={{ color: 'var(--accent)', fontWeight: 600 }}>
              {mode === 'login' ? '注册' : '登录'}
            </button>
          </p>
        </form>
      </div>
    </div>
  );
}
