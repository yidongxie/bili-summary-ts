import React, { useEffect, useRef, useState } from 'react';
import { Library, FileText, Settings, User, GraduationCap, MessageCircle, LogOut, ShieldCheck } from 'lucide-react';
import type { CurrentUser } from '@/lib/api';
import { LogoMark } from './AmbientBackdrop';

export type NavKey = 'home' | 'library' | 'ask' | 'learning' | 'admin' | 'settings';

const BASE_ITEMS: Array<{ key: NavKey; icon: typeof Library; label: string; sub?: string }> = [
  { key: 'home', icon: Library, label: '总结', sub: 'Home' },
  { key: 'library', icon: FileText, label: '收藏库', sub: 'Library' },
  { key: 'ask', icon: MessageCircle, label: '问知识库', sub: 'Ask' },
  { key: 'learning', icon: GraduationCap, label: '学习中心', sub: 'Learn' },
  { key: 'settings', icon: Settings, label: '设置', sub: 'Settings' },
];

interface SidebarProps {
  active: NavKey;
  onChange: (key: NavKey) => void;
  user: CurrentUser | null;
  onUserClick: () => void;
  onLogout: () => void;
}

export const Sidebar = React.memo(function Sidebar({ active, onChange, user, onUserClick, onLogout }: SidebarProps) {
  const isAdmin = !!user?.is_admin;
  const [menuOpen, setMenuOpen] = useState(false);
  const userAreaRef = useRef<HTMLDivElement>(null);

  const items = isAdmin
    ? [
        ...BASE_ITEMS.filter((i) => i.key !== 'settings'),
        { key: 'admin' as NavKey, icon: ShieldCheck, label: '管理后台', sub: 'Admin' },
        BASE_ITEMS.find((i) => i.key === 'settings')!,
      ]
    : BASE_ITEMS;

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
      onUserClick();
      return;
    }
    setMenuOpen((v) => !v);
  }

  return (
    <aside
      className="flex flex-col py-5 px-3 gap-1 border-r shrink-0"
      style={{
        width: 224,
        background: 'linear-gradient(180deg, var(--side-bg), var(--side-bg-deep))',
        borderColor: 'var(--side-border)',
      }}
    >
      <button
        type="button"
        className="mb-5 flex items-center gap-3 px-2 text-left rounded-md"
        onClick={() => onChange('home')}
        title="BiliStudy"
      >
        <LogoMark size={38} />
        <div>
          <div className="text-sm font-semibold" style={{ color: 'var(--side-ink)' }}>BiliStudy</div>
          <div className="text-xs font-mono" style={{ color: 'var(--side-faint)' }}>AI learning docs</div>
        </div>
      </button>

      {items.map((item) => {
        const Icon = item.icon;
        const isActive = active === item.key;
        return (
          <button
            key={item.key}
            type="button"
            aria-current={isActive ? 'page' : undefined}
            onClick={() => onChange(item.key)}
            className={`side-item relative flex items-center gap-3 w-full px-3 py-2 rounded-md transition-colors duration-150 text-left${isActive ? ' active' : ''}`}
          >
            {isActive && (
              <span
                className="absolute left-0 top-2 bottom-2 w-0.5 rounded-full"
                style={{ background: 'linear-gradient(180deg, var(--brand-green), var(--brand-annotate))' }}
              />
            )}
            <Icon className="w-4 h-4 shrink-0" style={{ color: isActive ? 'var(--side-accent)' : 'var(--side-muted)' }} />
            <span className="min-w-0">
              <span className="block text-sm font-medium leading-tight" style={{ color: isActive ? 'var(--side-ink)' : 'var(--side-muted)' }}>{item.label}</span>
              {item.sub && <span className="block text-[11px] font-mono leading-tight" style={{ color: 'var(--side-faint)' }}>{item.sub}</span>}
            </span>
          </button>
        );
      })}

      <div className="flex-1" />

      <div ref={userAreaRef} className="relative">
        {menuOpen && user && (
          <div
            role="menu"
            aria-label="账户菜单"
            className="dialog-card absolute left-0 right-0 bottom-full mb-2 rounded-lg p-1"
            style={{ background: 'var(--surface-elevated)', border: '1px solid var(--hairline)' }}
          >
            <button
              type="button"
              role="menuitem"
              onClick={() => { setMenuOpen(false); onChange('settings'); }}
              className="flex items-center gap-2 w-full px-3 py-2 rounded-md text-sm text-left transition-colors hover:bg-[var(--surface)]"
              style={{ color: 'var(--ink)' }}
            >
              <Settings className="w-3.5 h-3.5" style={{ color: 'var(--steel)' }} />
              设置
            </button>
            {isAdmin && (
              <button
                type="button"
                role="menuitem"
                onClick={() => { setMenuOpen(false); onChange('admin'); }}
                className="flex items-center gap-2 w-full px-3 py-2 rounded-md text-sm text-left transition-colors hover:bg-[var(--surface)]"
                style={{ color: 'var(--ink)' }}
              >
                <ShieldCheck className="w-3.5 h-3.5" style={{ color: 'var(--steel)' }} />
                管理后台
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              onClick={() => { setMenuOpen(false); onLogout(); }}
              className="flex items-center gap-2 w-full px-3 py-2 rounded-md text-sm text-left transition-colors hover:bg-[var(--surface)]"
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
          className="side-user-btn flex items-center gap-3 rounded-md px-3 py-2 text-left w-full"
          title={user ? user.display_name || user.email : '登录'}
        >
          <div className="w-8 h-8 rounded-full flex items-center justify-center" style={{ background: 'var(--side-active)', border: '1px solid var(--side-border)', color: 'var(--side-avatar-ink)' }}>
            {user ? <span className="text-xs font-semibold">{(user.display_name || user.email).slice(0, 1).toUpperCase()}</span> : <User className="w-4 h-4" />}
          </div>
          <div className="min-w-0">
            <div className="text-xs font-medium truncate" style={{ color: 'var(--side-ink)' }}>{user ? user.display_name || user.email : '注册 / 登录'}</div>
            <div className="text-[11px]" style={{ color: 'var(--side-faint)' }}>{user ? '账户与设置' : '点击登录'}</div>
          </div>
        </button>
      </div>
    </aside>
  );
});
