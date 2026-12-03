import React from 'react';
import { Plus, Search, User, LogOut, Sun, Moon } from 'lucide-react';
import type { CurrentUser } from '@/lib/api';
import { useTheme } from '@/lib/theme';

interface TopNavProps {
  onNewSummary: () => void;
  onOpenSearch: () => void;
  user: CurrentUser | null;
  onLogin: () => void;
  onLogout: () => void;
}

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.userAgent);

export const TopNav = React.memo(function TopNav({ onNewSummary, onOpenSearch, user, onLogin, onLogout }: TopNavProps) {
  const { theme, toggle } = useTheme();
  return (
    <nav
      className="sticky top-0 z-30 flex items-center px-3 sm:px-6 py-3 border-b shrink-0"
      style={{
        background: 'color-mix(in srgb, var(--canvas) 80%, transparent)',
        backdropFilter: 'blur(14px)',
        WebkitBackdropFilter: 'blur(14px)',
        borderColor: 'var(--hairline)',
      }}
    >
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onNewSummary}
          aria-label="开始新的总结"
          className="icon-btn"
          title="新总结"
        >
          <Plus className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={onOpenSearch}
          aria-label="打开全局搜索"
          aria-haspopup="dialog"
          aria-keyshortcuts={IS_MAC ? 'Meta+K' : 'Control+K'}
          className="flex items-center gap-2 pl-3 pr-2 py-1.5 rounded-full text-sm cursor-pointer transition-colors hover:border-[var(--stone)] w-10 sm:w-64 justify-center sm:justify-start"
          style={{ color: 'var(--steel)', background: 'var(--surface-elevated)', border: '1px solid var(--hairline)' }}
        >
          <Search className="w-3.5 h-3.5 shrink-0" />
          <span className="hidden sm:inline flex-1 text-left truncate">搜索收藏库…</span>
          <span className="kbd hidden sm:inline-flex shrink-0">{IS_MAC ? '⌘K' : 'Ctrl K'}</span>
        </button>
      </div>

      <div className="flex-1" />

      <button
        type="button"
        onClick={toggle}
        className="icon-btn mr-2"
        title={theme === 'light' ? '切换暗色模式' : '切换亮色模式'}
        aria-label="切换主题"
      >
        <span className="theme-icon-stack" aria-hidden="true">
          <Sun className="w-3.5 h-3.5" data-icon="sun" />
          <Moon className="w-3.5 h-3.5" data-icon="moon" />
        </span>
      </button>

      {user ? (
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium px-3 py-1 rounded-full" style={{ color: 'var(--ink)', background: 'var(--surface)', border: '1px solid var(--hairline)' }}>
            <span className="hidden sm:inline">{user.display_name || user.email}</span>
            <span className="sm:hidden">{(user.display_name || user.email).slice(0, 1).toUpperCase()}</span>
          </span>
          <button type="button" onClick={onLogout} title="退出登录" className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-sm font-medium transition-colors" style={{ background: 'transparent', color: 'var(--ink)', border: '1px solid var(--hairline)' }}>
            <LogOut className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">退出</span>
          </button>
        </div>
      ) : (
        <button type="button" onClick={onLogin} className="flex items-center gap-1.5 px-4 py-1.5 rounded-full text-sm font-medium transition-all hover:-translate-y-px" style={{ background: 'var(--grad-primary)', color: 'var(--on-primary)', border: '1px solid transparent', boxShadow: '0 2px 10px var(--primary-glow)' }}>
          <User className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">注册 / 登录</span>
          <span className="sm:hidden">登录</span>
        </button>
      )}
    </nav>
  );
});
