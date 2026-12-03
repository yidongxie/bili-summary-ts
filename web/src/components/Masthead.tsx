import React, { useEffect, useRef, useState } from 'react';
import { Search, User, LogOut, Sun, Moon, Settings as SettingsIcon, ShieldCheck } from 'lucide-react';
import type { CurrentUser } from '@/lib/api';
import { useTheme } from '@/lib/theme';
import { LogoMark } from './AmbientBackdrop';

export type NavKey = 'home' | 'library' | 'ask' | 'learning' | 'admin' | 'settings';

const NAV_ITEMS: Array<{ key: NavKey; index: string; label: string; en: string }> = [
  { key: 'home', index: '01', label: '总结', en: 'Compose' },
  { key: 'library', index: '02', label: '收藏库', en: 'Library' },
  { key: 'ask', index: '03', label: '问知识库', en: 'Ask' },
  { key: 'learning', index: '04', label: '学习中心', en: 'Study' },
  { key: 'settings', index: '05', label: '设置', en: 'Settings' },
];

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.userAgent);

function todayLabel(): string {
  try {
    return new Date().toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' });
  } catch {
    return '';
  }
}

interface MastheadProps {
  active: NavKey;
  onChange: (key: NavKey) => void;
  onOpenSearch: () => void;
  user: CurrentUser | null;
  onLogin: () => void;
  onLogout: () => void;
}

export const Masthead = React.memo(function Masthead({ active, onChange, onOpenSearch, user, onLogin, onLogout }: MastheadProps) {
  const { theme, toggle } = useTheme();
  const [menuOpen, setMenuOpen] = useState(false);
  const userAreaRef = useRef<HTMLDivElement>(null);
  const isAdmin = !!user?.is_admin;

  const items = isAdmin
    ? [
        ...NAV_ITEMS.slice(0, 4),
        { key: 'admin' as NavKey, index: '05', label: '管理后台', en: 'Admin' },
        { ...NAV_ITEMS[4], index: '06' },
      ]
    : NAV_ITEMS;

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!userAreaRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  function handleUserButton() {
    if (!user) {
      onLogin();
      return;
    }
    setMenuOpen((v) => !v);
  }

  return (
    <header className="sticky top-0 z-40 shrink-0" style={{ background: 'var(--canvas)' }}>
      {/* Newspaper-style dateline, desktop only. */}
      <div
        className="hidden lg:flex items-center justify-between px-8 py-1.5 border-b"
        style={{ borderColor: 'var(--hairline-soft)' }}
      >
        <span className="kicker">视频研习室 · Video Study Edition</span>
        <span className="kicker" style={{ letterSpacing: '0.12em' }}>{todayLabel()}</span>
      </div>

      <div className="flex items-center gap-3 sm:gap-5 px-4 sm:px-8 py-3 lg:py-4">
        <button
          type="button"
          onClick={() => onChange('home')}
          className="flex items-center gap-2.5 sm:gap-3 text-left shrink-0"
          title="BiliStudy · 视频研习室"
        >
          <LogoMark size={34} />
          <span className="min-w-0">
            <span className="serif-display block text-[21px] sm:text-[23px] leading-none" style={{ color: 'var(--ink)' }}>
              BiliStudy
            </span>
            <span className="kicker hidden sm:block mt-1">Read · Remember · Reuse</span>
          </span>
        </button>

        <nav className="hidden md:flex items-stretch gap-5 lg:gap-7 ml-2 lg:ml-6 h-10" aria-label="主导航">
          {items.map((item) => {
            const isActive = active === item.key;
            return (
              <button
                key={item.key}
                type="button"
                aria-current={isActive ? 'page' : undefined}
                onClick={() => onChange(item.key)}
                className="group relative flex items-center gap-1.5 text-[13px] transition-colors"
                style={{ color: isActive ? 'var(--ink)' : 'var(--steel)', fontWeight: isActive ? 600 : 450 }}
              >
                <span className="folio" style={{ color: isActive ? 'var(--accent)' : 'var(--muted)' }}>{item.index}</span>
                <span>{item.label}</span>
                <span
                  aria-hidden
                  className="absolute left-0 right-0 -bottom-[1px] h-[2px] transition-opacity"
                  style={{ background: 'var(--accent)', opacity: isActive ? 1 : 0 }}
                />
              </button>
            );
          })}
        </nav>

        <div className="flex-1" />

        <button
          type="button"
          onClick={onOpenSearch}
          aria-label="打开全局搜索"
          aria-haspopup="dialog"
          aria-keyshortcuts={IS_MAC ? 'Meta+K' : 'Control+K'}
          className="flex items-center gap-2 px-2 sm:px-3 py-1.5 transition-colors"
          style={{ color: 'var(--steel)', border: '1px solid var(--hairline)', background: 'var(--surface-elevated)', borderRadius: 'var(--radius-xs)' }}
        >
          <Search className="w-3.5 h-3.5 shrink-0" />
          <span className="hidden md:inline text-xs">搜索</span>
          <span className="kbd hidden lg:inline-flex shrink-0">{IS_MAC ? '⌘K' : 'Ctrl K'}</span>
        </button>

        <button
          type="button"
          onClick={toggle}
          className="icon-btn"
          title={theme === 'light' ? '切换暗色模式' : '切换亮色模式'}
          aria-label="切换主题"
        >
          {theme === 'light' ? <Moon className="w-3.5 h-3.5" /> : <Sun className="w-3.5 h-3.5" />}
        </button>

        <div ref={userAreaRef} className="relative">
          {menuOpen && user && (
            <div
              role="menu"
              aria-label="账户菜单"
              className="dialog-card absolute right-0 top-full mt-2 w-44 py-1"
              style={{ background: 'var(--surface-elevated)', border: '1px solid var(--hairline)', borderRadius: 'var(--radius-sm)' }}
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => { setMenuOpen(false); onChange('settings'); }}
                className="flex items-center gap-2 w-full px-3 py-2 text-[13px] text-left transition-colors hover:bg-[var(--surface)]"
                style={{ color: 'var(--ink)' }}
              >
                <SettingsIcon className="w-3.5 h-3.5" style={{ color: 'var(--stone)' }} />
                设置
              </button>
              {isAdmin && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => { setMenuOpen(false); onChange('admin'); }}
                  className="flex items-center gap-2 w-full px-3 py-2 text-[13px] text-left transition-colors hover:bg-[var(--surface)]"
                  style={{ color: 'var(--ink)' }}
                >
                  <ShieldCheck className="w-3.5 h-3.5" style={{ color: 'var(--stone)' }} />
                  管理后台
                </button>
              )}
              <button
                type="button"
                role="menuitem"
                onClick={() => { setMenuOpen(false); onLogout(); }}
                className="flex items-center gap-2 w-full px-3 py-2 text-[13px] text-left transition-colors hover:bg-[var(--surface)]"
                style={{ color: 'var(--brand-error)' }}
              >
                <LogOut className="w-3.5 h-3.5" />
                退出登录
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={handleUserButton}
            aria-haspopup={user ? 'menu' : undefined}
            aria-expanded={user ? menuOpen : undefined}
            className="flex items-center gap-2.5 pl-1 pr-1 sm:pr-2 py-1 transition-colors"
            title={user ? user.display_name || user.email : '登录'}
          >
            <span
              className="flex items-center justify-center shrink-0"
              style={{
                width: 30,
                height: 30,
                borderRadius: 'var(--radius-xs)',
                background: user ? 'var(--primary)' : 'var(--surface-elevated)',
                color: user ? 'var(--on-primary)' : 'var(--steel)',
                border: user ? '1px solid var(--primary)' : '1px solid var(--hairline)',
                fontFamily: 'var(--font-serif)',
                fontSize: 14,
              }}
            >
              {user ? (user.display_name || user.email).slice(0, 1).toUpperCase() : <User className="w-3.5 h-3.5" />}
            </span>
            <span className="hidden sm:flex flex-col items-start leading-tight">
              <span className="text-[12.5px] font-medium max-w-[110px] truncate" style={{ color: 'var(--ink)' }}>
                {user ? user.display_name || user.email : '注册 / 登录'}
              </span>
              <span className="kicker" style={{ fontSize: 9.5 }}>{user ? '已登录' : 'Sign in'}</span>
            </span>
          </button>
        </div>
      </div>

      <div className="rule-double" />
    </header>
  );
});
