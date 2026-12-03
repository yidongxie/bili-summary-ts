import { useEffect, useState, useCallback, useMemo, useRef, lazy, Suspense } from 'react';
import { AmbientBackdrop, LogoMark } from './components/AmbientBackdrop';
import { Home as HomeIcon, Library, Settings, User, GraduationCap, MessageCircle, ShieldCheck } from 'lucide-react';
import { ThemeProvider } from './lib/theme';
import { Masthead, type NavKey } from './components/Masthead';
import { GlobalSearch } from './components/GlobalSearch';
import { LoginOverlay } from './components/LoginOverlay';
import { ToastStack, type ToastItem } from './components/Toast';
import { ErrorBoundary } from './components/ErrorBoundary';
import type { SummaryMode } from './pages/HomePage';

const HomePage = lazy(() => import('./pages/HomePage').then((m) => ({ default: m.HomePage })));
const ResultPage = lazy(() => import('./pages/ResultPage').then((m) => ({ default: m.ResultPage })));
const AskPage = lazy(() => import('./pages/AskPage').then((m) => ({ default: m.AskPage })));
const FavoritesPage = lazy(() => import('./pages/FavoritesPage').then((m) => ({ default: m.FavoritesPage })));
const LearningPage = lazy(() => import('./pages/LearningPage').then((m) => ({ default: m.LearningPage })));
const AdminPage = lazy(() => import('./pages/AdminPage').then((m) => ({ default: m.AdminPage })));
const SettingsPage = lazy(() => import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })));
import {
  getMe,
  getConfig,
  getLibraryItem,
  logout as apiLogout,
  type AppConfig,
  type CurrentUser,
  type LibraryItem,
  type SummaryResult,
  type SubtitleSegment,
  type AskCitation,
} from './lib/api';

type View =
  | { kind: 'home' }
  | { kind: 'result'; url: string; mode: string; initialResult?: SummaryResult; initialSaved?: boolean; seekTo?: number }
  | { kind: 'library'; openId?: string }
  | { kind: 'ask' }
  | { kind: 'learning' }
  | { kind: 'admin' }
  | { kind: 'settings' };

/** Serialize a navigable view to a URL hash. Transient views (result) map to null. */
function viewToHash(view: View): string | null {
  switch (view.kind) {
    case 'home': return '#/';
    case 'library': return view.openId ? '#/item/' + encodeURIComponent(view.openId) : '#/library';
    case 'ask': return '#/ask';
    case 'learning': return '#/learning';
    case 'admin': return '#/admin';
    case 'settings': return '#/settings';
    case 'result': return null;
  }
}

/** Decode a URI component without throwing on malformed input (bad hashes must not white-screen). */
function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Parse a URL hash back into a view (used on load + hashchange for back/forward). */
function hashToView(hash: string): View | null {
  const path = (hash || '').replace(/^#/, '').split('?')[0];
  const itemMatch = path.match(/^\/item\/(.+)$/);
  if (itemMatch) return { kind: 'library', openId: safeDecodeURIComponent(itemMatch[1]) };
  switch (path) {
    case '': case '/': return { kind: 'home' };
    case '/library': return { kind: 'library' };
    case '/ask': return { kind: 'ask' };
    case '/learning': return { kind: 'learning' };
    case '/admin': return { kind: 'admin' };
    case '/settings': return { kind: 'settings' };
    default: return null;
  }
}

function libraryItemToSummaryResult(item: LibraryItem): SummaryResult {
  // Prefer the real subtitle segments persisted at save time; fall back to
  // parsing the stored transcript (plain text) into estimated timestamps.
  const transcriptText = item.transcript || '';
  let subtitleSegments: SubtitleSegment[] | undefined;
  if (item.subtitle_segments?.length) {
    subtitleSegments = item.subtitle_segments;
  } else if (transcriptText) {
    subtitleSegments = parseTranscriptToSegments(transcriptText);
  }

  return {
    id: item.id,
    type: item.bvid?.startsWith('http') ? 'xiaoyuzhou' : 'bilibili',
    video: {
      title: item.title,
      author: item.author,
      duration: item.duration || 0,
      bvid: item.bvid || '',
      link: item.link || '',
      pic: item.pic || '',
    },
    summary: item.summary || '',
    transcript: transcriptText,
    subtitle_count: item.subtitle_count || subtitleSegments?.length || 0,
    subtitle_segments: subtitleSegments,
    chapters: item.chapters || undefined,
    mode: item.mode || 'brief',
    suggested_tags: item.tags || [],
    transcript_source: 'whisper',
    article: item.article || '',
  };
}

/** Parse plain transcript text into timestamped segments for the subtitles tab. */
function parseTranscriptToSegments(text: string): SubtitleSegment[] | undefined {
  // Match lines with optional timestamps like "[12:34]" or "[123.4]" or bare text
  const lines = text.split('\n').filter((l) => l.trim());
  const segments: SubtitleSegment[] = [];
  let timeOffset = 0;

  for (const line of lines) {
    const tsMatch = line.match(/^\[?(\d{1,3}:?\d{2}(?:\.\d+)?)\]\s*(.+)/);
    if (tsMatch) {
      let seconds: number;
      if (tsMatch[1].includes(':')) {
        const [min, sec] = tsMatch[1].split(':').map(Number);
        seconds = min * 60 + (sec || 0);
      } else {
        seconds = parseFloat(tsMatch[1]);
      }
      timeOffset = seconds;
      const content = tsMatch[2].trim();
      if (content) {
        segments.push({ from: timeOffset, to: timeOffset + Math.max(3, content.length / 5), content });
      }
    } else {
      // Bare text — estimate 3 seconds per line
      segments.push({ from: timeOffset, to: timeOffset + 3, content: line.trim() });
      timeOffset += 3;
    }
  }

  return segments.length ? segments : undefined;
}

function PageLoader() {
  return (
    <div className="flex flex-col items-center justify-center py-24 gap-4">
      <LogoMark size={30} />
      <div className="kicker">正在翻开…</div>
    </div>
  );
}

export default function App() {
  const [user, setUser] = useState<CurrentUser | null>(null);
  const [config, setConfig] = useState<AppConfig>({});
  const [view, setView] = useState<View>(() => hashToView(window.location.hash) || { kind: 'home' });
  const [loginOpen, setLoginOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [refreshKey, setRefreshKey] = useState(0); // bumps to force HomePage / FavoritesPage to reload
  const pendingSubmitRef = useRef<{ url: string; mode: SummaryMode } | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  // Toast queue: keep the most recent 3 so rapid messages don't overwrite each other.
  const showToast = useCallback((msg: string, type: 'ok' | 'error' | 'info') => {
    setToasts((prev) => [...prev.slice(-2), { id: Date.now() + Math.random(), msg, type }]);
  }, []);
  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  // Initial bootstrap.
  useEffect(() => {
    getMe().then(setUser);
    getConfig().then(setConfig);
  }, []);

  // Keep the URL hash in sync with the current view so refresh / back / forward
  // work for the main pages (result is transient and intentionally not persisted).
  useEffect(() => {
    const h = viewToHash(view);
    if (h == null) return;
    if (window.location.hash !== h) {
      if (!window.location.hash) window.history.replaceState(null, '', h);
      else window.location.hash = h;
    }
  }, [view]);

  useEffect(() => {
    const onHash = () => {
      const v = hashToView(window.location.hash);
      if (v) setView(v);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // Reset the content scroll position whenever the top-level view changes so a
  // new page never opens halfway down.
  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0 });
  }, [view.kind]);

  // ⌘K / Ctrl+K opens global search anywhere in the app.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  function navTo(key: NavKey) {
    if (key === 'home') setView({ kind: 'home' });
    else if (key === 'library') setView({ kind: 'library' });
    else if (key === 'ask') setView({ kind: 'ask' });
    else if (key === 'learning') setView({ kind: 'learning' });
    else if (key === 'admin') setView({ kind: 'admin' });
    else if (key === 'settings') setView({ kind: 'settings' });
  }

  const navActive: NavKey = useMemo(() =>
    view.kind === 'library'
      ? 'library'
      : view.kind === 'ask'
        ? 'ask'
        : view.kind === 'learning'
          ? 'learning'
          : view.kind === 'admin'
            ? 'admin'
            : view.kind === 'settings'
              ? 'settings'
              : 'home',
  [view.kind]);

  // Stable identity of the currently opened result. Used as the React key on
  // the ResultPage subtree so switching items (related videos, citations,
  // library entries) fully remounts it — no stale article/rewrite/translation/
  // reRunKey state, and an errored boundary is reset too.
  const resultKey = view.kind === 'result'
    ? (view.initialResult?.id || view.url || view.initialResult?.video?.title || view.initialResult?.podcast?.title || 'result')
    : 'result';

  const handleSubmitSummary = useCallback((url: string, mode: SummaryMode) => {
    if (!user) {
      pendingSubmitRef.current = { url, mode };
      showToast('请先登录', 'error');
      setLoginOpen(true);
      return;
    }
    setView({ kind: 'result', url, mode });
  }, [user, showToast]);

  const openLibraryItem = useCallback((item: LibraryItem, seekTo?: number) => {
    const show = (full: LibraryItem) => setView({
      kind: 'result',
      url: full.link || full.bvid || '',
      mode: full.mode || 'brief',
      initialResult: libraryItemToSummaryResult(full),
      initialSaved: true,
      seekTo,
    });
    // List responses omit heavy fields (transcript/subtitle_segments); pull the
    // full item from the detail endpoint before rendering the subtitles tab.
    if (item.transcript || item.subtitle_segments?.length) {
      show(item);
      return;
    }
    getLibraryItem(item.id)
      .then((data) => show(data?.item ?? item))
      .catch(() => show(item));
  }, []);

  const handleOpenCitation = useCallback(async (c: AskCitation) => {
    try {
      const data = await getLibraryItem(c.itemId);
      if (data?.item) openLibraryItem(data.item, c.time);
    } catch {
      // ignore — user can still find it in the library
    }
  }, [openLibraryItem]);

  const handleLogout = useCallback(async () => {
    try {
      await apiLogout();
    } catch {
      // ignore
    }
    setUser(null);
    setView({ kind: 'home' });
    showToast('已退出登录', 'info');
  }, [showToast]);

  const handleLoginSuccess = useCallback(async () => {
    setLoginOpen(false);
    const [u, c] = await Promise.all([getMe(), getConfig()]);
    setUser(u);
    setConfig(c);
    showToast('登录成功', 'ok');
    const pending = pendingSubmitRef.current;
    pendingSubmitRef.current = null;
    if (pending) {
      setView({ kind: 'result', url: pending.url, mode: pending.mode });
    }
  }, [showToast]);

  return (
    <ThemeProvider>
    <div
      className="size-full flex flex-col overflow-hidden h-full"
      style={{
        background: 'var(--canvas)',
        fontFamily: "var(--font-sans)",
      }}
    >
      <AmbientBackdrop />

      <div className="relative flex flex-col flex-1 overflow-hidden">
        <div ref={contentRef} className="flex flex-col flex-1 overflow-y-auto min-w-0 pb-20 md:pb-0">
          <Masthead
            active={navActive}
            onChange={navTo}
            onOpenSearch={() => setSearchOpen(true)}
            user={user}
            onLogin={() => setLoginOpen(true)}
            onLogout={handleLogout}
          />

          <Suspense fallback={<PageLoader />}>
          <div className="page-fade" key={view.kind}>
          {view.kind === 'home' && (
            <ErrorBoundary onReset={() => setView({ kind: 'home' })}>
              <HomePage
                isLoggedIn={!!user}
                refreshKey={refreshKey}
                onSubmit={handleSubmitSummary}
                onOpenItem={openLibraryItem}
                onOpenLibrary={() => setView({ kind: 'library' })}
                onShowToast={showToast}
              />
            </ErrorBoundary>
          )}

          {view.kind === 'result' && (
            <ErrorBoundary key={resultKey} onReset={() => setView({ kind: 'home' })}>
              <ResultPage
                url={view.url}
                mode={view.mode}
                config={config}
                initialResult={view.initialResult}
                initialSaved={view.initialSaved}
                initialSeek={view.seekTo}
                onOpenItem={openLibraryItem}
                onBack={() => setView({ kind: 'home' })}
                onSaved={() => setRefreshKey((n) => n + 1)}
                onShowToast={showToast}
                onRequireLogin={() => setLoginOpen(true)}
              />
            </ErrorBoundary>
          )}

          {view.kind === 'library' && (
            <ErrorBoundary onReset={() => setView({ kind: 'home' })}>
              <FavoritesPage
                isLoggedIn={!!user}
                config={config}
                refreshKey={refreshKey}
                bumpRefreshKey={() => setRefreshKey((n) => n + 1)}
                initialOpenId={view.openId}
                onConsumedInitialOpen={() =>
                  setView((v) => (v.kind === 'library' ? { kind: 'library' } : v))
                }
                onShowToast={showToast}
                onOpenItem={openLibraryItem}
              />
            </ErrorBoundary>
          )}

          {view.kind === 'ask' && (
            <ErrorBoundary onReset={() => setView({ kind: 'home' })}>
              <AskPage
                onOpenCitation={handleOpenCitation}
                onShowToast={showToast}
              />
            </ErrorBoundary>
          )}

          {view.kind === 'learning' && (
            <ErrorBoundary onReset={() => setView({ kind: 'home' })}>
              <LearningPage
                isLoggedIn={!!user}
                onShowToast={showToast}
              />
            </ErrorBoundary>
          )}

          {view.kind === 'admin' && (
            <ErrorBoundary onReset={() => setView({ kind: 'home' })}>
              <AdminPage onShowToast={showToast} />
            </ErrorBoundary>
          )}

          {view.kind === 'settings' && (
            <ErrorBoundary onReset={() => setView({ kind: 'home' })}>
              <SettingsPage
                isLoggedIn={!!user}
                onConfigSaved={(c) => setConfig(c)}
                onRequireLogin={() => setLoginOpen(true)}
              />
            </ErrorBoundary>
          )}
          </div>
          </Suspense>

          <footer className="relative z-10 mt-14 px-6 py-8" style={{ borderTop: '3px double var(--hairline)' }}>
            <div className="max-w-5xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <LogoMark size={18} />
                <span className="serif-display text-sm" style={{ color: 'var(--ink)' }}>BiliStudy</span>
                <span className="kicker">视频研习室</span>
              </div>
              <div className="flex items-center gap-5">
                <span className="kicker hidden sm:inline">Read · Remember · Reuse</span>
                <a
                  href="https://beian.miit.gov.cn/"
                  target="_blank"
                  rel="noreferrer"
                  className="text-[11px] transition-colors hover:underline underline-offset-2"
                  style={{ color: 'var(--stone)' }}
                >
                  粤ICP备2026080744号
                </a>
              </div>
            </div>
          </footer>
        </div>
      </div>
      <nav
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 grid"
        aria-label="主导航"
        style={{
          gridTemplateColumns: `repeat(${(user?.is_admin ? 6 : 5) + 1}, minmax(0, 1fr))`,
          background: 'var(--canvas)',
          borderTop: '1px solid var(--hairline)',
          paddingBottom: 'env(safe-area-inset-bottom)',
        }}
      >
        {[
          { key: 'home' as NavKey, label: '总结', icon: HomeIcon },
          { key: 'library' as NavKey, label: '收藏', icon: Library },
          { key: 'ask' as NavKey, label: '问库', icon: MessageCircle },
          { key: 'learning' as NavKey, label: '学习', icon: GraduationCap },
          ...(user?.is_admin ? [{ key: 'admin' as NavKey, label: '管理', icon: ShieldCheck }] : []),
          { key: 'settings' as NavKey, label: '设置', icon: Settings },
        ].map((item) => {
          const Icon = item.icon;
          const active = navActive === item.key;
          return (
            <button
              key={item.key}
              type="button"
              aria-current={active ? 'page' : undefined}
              onClick={() => navTo(item.key)}
              className="relative flex flex-col items-center gap-1 py-2.5 text-[10.5px] font-medium tracking-wide transition-colors"
              style={{ color: active ? 'var(--accent)' : 'var(--steel)' }}
            >
              {active && (
                <span
                  aria-hidden
                  className="absolute top-0 left-1/2 -translate-x-1/2 h-[2px] w-6"
                  style={{ background: 'var(--accent)' }}
                />
              )}
              <Icon className="w-[18px] h-[18px]" strokeWidth={active ? 2.2 : 1.6} />
              {item.label}
            </button>
          );
        })}
        <button
          type="button"
          onClick={() => (user ? handleLogout() : setLoginOpen(true))}
          className="flex flex-col items-center gap-1 py-2.5 text-[10.5px] font-medium tracking-wide transition-colors"
          style={{ color: user ? 'var(--ink)' : 'var(--steel)' }}
        >
          <User className="w-[18px] h-[18px]" strokeWidth={1.6} />
          {user ? '我的' : '登录'}
        </button>
      </nav>

      <LoginOverlay
        open={loginOpen}
        onClose={() => { pendingSubmitRef.current = null; setLoginOpen(false); }}
        onSuccess={handleLoginSuccess}
      />

      <GlobalSearch
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        onPick={(item) => openLibraryItem(item)}
      />

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
    </ThemeProvider>
  );
}
