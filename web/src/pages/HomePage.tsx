import { useEffect, useState } from 'react';
import { Sparkles, X, Zap, Download, Clock, ChevronRight, Users, Link2 } from 'lucide-react';
import type { LibraryItem } from '@/lib/api';
import { getLibrary, downloadBiliVideo, downloadXiaoyuzhou } from '@/lib/api';
import { relativeTime } from '@/lib/format';
import { UploaderModal } from '@/components/modals/UploaderModal';
import { Button, Skeleton } from '@/components/ui';
import { EmptyState } from '@/components/ui/EmptyState';

const PLATFORMS = [
  {
    name: 'Bilibili',
    icon: (
      <svg viewBox="0 0 24 24" fill="currentColor" className="w-3.5 h-3.5">
        <path d="M17.813 4.653h.854c1.51.054 2.769.578 3.773 1.574 1.004.995 1.524 2.249 1.56 3.76v7.36c-.036 1.51-.556 2.769-1.56 3.773s-2.262 1.524-3.773 1.56H5.333c-1.51-.036-2.769-.556-3.773-1.56S.036 18.858 0 17.347v-7.36c.036-1.511.556-2.765 1.56-3.76 1.004-.996 2.262-1.52 3.773-1.574h.774l-1.174-1.12a1.234 1.234 0 0 1-.373-.906c0-.356.124-.658.373-.907l.027-.027c.267-.249.573-.373.92-.373.347 0 .653.124.92.373L9.653 4.44c.071.071.134.142.187.213h4.267a.836.836 0 0 1 .16-.213l2.853-2.747c.267-.249.573-.373.92-.373.347 0 .662.151.929.4.267.249.391.551.391.907 0 .355-.124.657-.373.906zM5.333 7.24c-.746.018-1.373.276-1.88.773-.506.498-.769 1.13-.786 1.894v7.52c.017.764.28 1.395.786 1.893.507.498 1.134.756 1.88.773h13.334c.746-.017 1.373-.275 1.88-.773.506-.498.769-1.129.786-1.893v-7.52c-.017-.765-.28-1.396-.786-1.894-.507-.497-1.134-.755-1.88-.773zM8 11.107c.373 0 .684.124.933.373.25.249.383.569.4.96v1.173c-.017.391-.15.711-.4.96-.249.25-.56.374-.933.374s-.684-.125-.933-.374c-.25-.249-.383-.569-.4-.96V12.44c0-.373.129-.689.386-.947.258-.257.574-.386.947-.386zm8 0c.373 0 .684.124.933.373.25.249.383.569.4.96v1.173c-.017.391-.15.711-.4.96-.249.25-.56.374-.933.374s-.684-.125-.933-.374c-.25-.249-.383-.569-.4-.96V12.44c.017-.391.15-.711.4-.96.249-.249.56-.373.933-.373z" />
      </svg>
    ),
  },
  {
    name: '小宇宙',
    icon: <svg viewBox="0 0 24 24" fill="currentColor" className="w-3.5 h-3.5"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-1 14.5c-.55 0-1-.45-1-1v-5c0-.55.45-1 1-1s1 .45 1 1v5c0 .55-.45 1-1 1zm4 0c-.55 0-1-.45-1-1v-5c0-.55.45-1 1-1s1 .45 1 1v5c0 .55-.45 1-1 1zm-8 0c-.55 0-1-.45-1-1v-5c0-.55.45-1 1-1s1 .45 1 1v5c0 .55-.45 1-1 1z" /></svg>,
  },
];

const QUICK_TAGS = [
  { label: '刷刷热门', sample: 'https://www.bilibili.com/video/BV1Pr4y1z7Yi' },
  { label: '学术论文', sample: 'https://www.bilibili.com/video/BV1uv411q7Mv' },
];

const MODES: Array<{ key: SummaryMode; label: string; en: string }> = [
  { key: 'brief', label: '简要', en: 'Brief' },
  { key: 'detailed', label: '详细', en: 'Detail' },
  { key: 'timeline', label: '时间轴', en: 'Timeline' },
  { key: 'knowledge', label: '知识', en: 'Knowledge' },
];

interface HomePageProps {
  isLoggedIn: boolean;
  onSubmit: (url: string, mode: SummaryMode) => void;
  onOpenItem: (item: LibraryItem) => void;
  onOpenLibrary: () => void;
  refreshKey: number;
  onShowToast: (msg: string, type: 'ok' | 'error' | 'info') => void;
}

/** Extract a supported Bilibili / Xiaoyuzhou link from noisy pasted text. */
function extractSupportedLink(text: string): string | null {
  const urls = text.match(/https?:\/\/[^\s，。；、）)】"'<>]+/g);
  if (!urls) return null;
  return urls.find((u) => /bilibili\.com|b23\.tv|xiaoyuzhoufm|xiaoyuzhou\.fm|xyz\.fm/i.test(u)) || null;
}

export type SummaryMode = 'brief' | 'detailed' | 'timeline' | 'knowledge';

export function HomePage({ isLoggedIn, onSubmit, onOpenItem, onOpenLibrary, refreshKey, onShowToast }: HomePageProps) {
  const [query, setQuery] = useState('');
  const [isFocused, setIsFocused] = useState(false);
  const [mode, setMode] = useState<SummaryMode>('brief');
  const [recent, setRecent] = useState<LibraryItem[]>([]);
  const [recentLoading, setRecentLoading] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const [showUploaderModal, setShowUploaderModal] = useState(false);
  const [uploaderUrl, setUploaderUrl] = useState('');

  useEffect(() => {
    if (!isLoggedIn) { setRecent([]); return; }
    let cancelled = false;
    setRecentLoading(true);
    getLibrary({}).then((data) => {
      if (!cancelled) setRecent((data.items || []).slice(0, 4));
    }).catch(() => { if (!cancelled) setRecent([]); })
      .finally(() => { if (!cancelled) setRecentLoading(false); });
    return () => { cancelled = true; };
  }, [isLoggedIn, refreshKey]);

  function handleSubmit() {
    const trimmed = query.trim();
    if (!trimmed) { setHint('请输入视频或播客链接'); return; }
    setHint(null);
    onSubmit(trimmed, mode);
  }

  async function handleDownload() {
    const trimmed = query.trim();
    if (!trimmed) { setHint('请输入 B 站视频链接'); return; }
    if (!isLoggedIn) { setHint('请先登录后下载视频'); return; }
    setHint(null);
    const isBili = /BV[a-zA-Z0-9]{10,}/.test(trimmed) || /bilibili\.com|b23\.tv/i.test(trimmed);
    const isXyz = /xiaoyuzhoufm|xiaoyuzhou\.fm|xyz\.fm/i.test(trimmed);
    if (!isBili && !isXyz) { setHint('仅支持 B 站视频链接或 BV 号'); return; }
    try {
      setHint(isBili ? '正在下载视频…' : '正在下载音频…');
      if (isBili) await downloadBiliVideo(trimmed);
      else await downloadXiaoyuzhou(trimmed);
      setHint(null);
      onShowToast('已开始下载，进度请查看浏览器下载列表', 'ok');
    } catch (err: any) {
      setHint('下载失败：' + (err.message || ''));
      onShowToast('下载失败：' + (err.message || ''), 'error');
    }
  }

  function handleOpenUploader() {
    const trimmed = query.trim();
    if (!trimmed) { setHint('请输入博主空间链接'); return; }
    if (!isLoggedIn) { setHint('请先登录后使用批量下载'); return; }
    if (!/space\.bilibili\.com/i.test(trimmed)) {
      setHint('请输入博主空间链接（如 https://space.bilibili.com/123456）');
      return;
    }
    setHint(null);
    setUploaderUrl(trimmed);
    setShowUploaderModal(true);
  }

  return (
    <main className="flex-1 px-5 sm:px-8 py-10 sm:py-16">
      <div className="max-w-3xl mx-auto flex flex-col gap-12">
        {/* 卷首语 */}
        <section className="text-center">
          <div className="flex items-center justify-center gap-3">
            <span className="rule" style={{ width: 32, background: 'var(--hairline)' }} />
            <span className="kicker" style={{ color: 'var(--accent)' }}>卷首语 · Editor&apos;s Note</span>
            <span className="rule" style={{ width: 32, background: 'var(--hairline)' }} />
          </div>
          <h1 className="serif-display mt-5 text-[32px] sm:text-[44px] leading-[1.22]" style={{ color: 'var(--ink)' }}>
            把视频，读成
            <span style={{ color: 'var(--accent)' }}>可复习的书</span>。
          </h1>
          <p className="serif mt-4 text-[14px] sm:text-[15px] leading-[1.9] max-w-xl mx-auto" style={{ color: 'var(--slate)' }}>
            粘贴 B 站视频或小宇宙播客的链接，AI 负责转写与结构化整理；
            你得到的不是一段摘要，而是一份可以反复翻阅的讲义。
          </p>
          <div className="mt-5 flex items-center justify-center gap-4 flex-wrap">
            {PLATFORMS.map((p) => (
              <span
                key={p.name}
                className="inline-flex items-center gap-1.5 text-[11px] tracking-wider"
                style={{ color: 'var(--steel)' }}
              >
                {p.icon}
                {p.name}
                <span style={{ color: 'var(--muted)' }}>·</span>
              </span>
            ))}
            <span className="kicker" style={{ color: 'var(--muted)' }}>Markdown / PDF / Obsidian</span>
          </div>
        </section>

        {/* 投稿箱 */}
        <section className="paper-sheet" style={{ padding: '0' }}>
          <div className="flex items-center justify-between px-5 sm:px-6 pt-4 pb-3 border-b" style={{ borderColor: 'var(--hairline-soft)' }}>
            <span className="kicker" style={{ color: 'var(--accent)' }}>提交素材 · Submission</span>
            <span className="kicker" style={{ color: 'var(--muted)' }}>No. {String(new Date().getMonth() + 1).padStart(2, '0')}</span>
          </div>

          <div className="px-5 sm:px-6 py-5">
            <div
              className="flex items-center gap-3 px-4 py-2.5 transition-colors"
              style={{
                border: `1px solid ${isFocused ? 'var(--accent)' : 'var(--hairline)'}`,
                borderRadius: 'var(--radius-xs)',
                background: 'var(--canvas)',
              }}
            >
              <Link2 className="w-4 h-4 shrink-0" style={{ color: isFocused ? 'var(--accent)' : 'var(--muted)' }} />
              <input
                type="text"
                aria-label="视频或播客链接"
                value={query}
                onChange={(e) => { setQuery(e.target.value); if (hint) setHint(null); }}
                onFocus={() => setIsFocused(true)}
                onBlur={() => setIsFocused(false)}
                onPaste={(e) => {
                  // Shared text often contains the link plus a title or emoji;
                  // pull out the supported URL so the user can paste the whole line.
                  const link = extractSupportedLink(e.clipboardData.getData('text'));
                  if (link) { e.preventDefault(); setQuery(link); setHint(null); }
                }}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSubmit(); } }}
                placeholder="粘贴 B 站视频或小宇宙播客链接…"
                className="flex-1 bg-transparent text-[15px]"
                style={{ color: 'var(--ink)', fontFamily: 'var(--font-serif)' }}
              />
              {query && (
                <button type="button" onClick={() => setQuery('')} className="shrink-0 opacity-40 hover:opacity-70 transition-opacity" aria-label="清空">
                  <X className="w-4 h-4" style={{ color: 'var(--ink)' }} />
                </button>
              )}
              <Button variant="primary" onClick={handleSubmit} className="shrink-0">
                <Zap className="w-4 h-4" /> 一键总结
              </Button>
            </div>

            <div className="flex items-center gap-5 mt-4 flex-wrap">
              <span className="kicker" style={{ color: 'var(--muted)' }}>体例</span>
              {MODES.map((m) => {
                const active = mode === m.key;
                return (
                  <button
                    key={m.key}
                    type="button"
                    onClick={() => setMode(m.key)}
                    aria-pressed={active}
                    className="text-[13px] pb-0.5 transition-colors"
                    style={{
                      color: active ? 'var(--ink)' : 'var(--stone)',
                      fontWeight: active ? 600 : 400,
                      borderBottom: `2px solid ${active ? 'var(--accent)' : 'transparent'}`,
                    }}
                  >
                    {m.label}
                  </button>
                );
              })}
              <span className="ml-auto hidden sm:flex items-center gap-2">
                <button type="button" className="btn-ghost text-xs inline-flex items-center gap-1" onClick={handleDownload}>
                  <Download className="w-3.5 h-3.5" /> 下载
                </button>
                <button type="button" className="btn-ghost text-xs inline-flex items-center gap-1" onClick={handleOpenUploader}>
                  <Users className="w-3.5 h-3.5" /> 博主合集
                </button>
              </span>
            </div>

            {hint && (
              <div role="status" className="mt-4 px-3.5 py-2 text-xs" style={{ background: 'rgba(168,106,28,0.07)', border: '1px solid rgba(168,106,28,0.28)', borderRadius: 'var(--radius-xs)', color: 'var(--brand-warn)' }}>
                {hint}
              </div>
            )}

            <div className="flex sm:hidden items-center gap-2 mt-4">
              <button type="button" className="btn-ghost text-xs inline-flex items-center gap-1" onClick={handleDownload}>
                <Download className="w-3.5 h-3.5" /> 下载
              </button>
              <button type="button" className="btn-ghost text-xs inline-flex items-center gap-1" onClick={handleOpenUploader}>
                <Users className="w-3.5 h-3.5" /> 博主合集
              </button>
            </div>
          </div>

          <div className="flex items-center gap-3 px-5 sm:px-6 py-3 flex-wrap border-t" style={{ borderColor: 'var(--hairline-soft)', background: 'var(--surface)' }}>
            <span className="kicker" style={{ color: 'var(--muted)' }}>试读</span>
            {QUICK_TAGS.map((tag) => (
              <button
                key={tag.label}
                type="button"
                onClick={() => setQuery(tag.sample)}
                className="text-xs transition-colors hover:underline underline-offset-4"
                style={{ color: 'var(--steel)' }}
              >
                「{tag.label}」
              </button>
            ))}
            <span className="ml-auto kicker hidden sm:inline" style={{ color: 'var(--muted)' }}>Paste · Enter</span>
          </div>
        </section>

        <UploaderModal open={showUploaderModal} url={uploaderUrl} onClose={() => setShowUploaderModal(false)} onShowToast={onShowToast} />

        {/* 近刊 */}
        {isLoggedIn && (
          <section>
            <div className="flex items-end justify-between mb-4">
              <div>
                <span className="kicker" style={{ color: 'var(--accent)' }}>近刊 · Recent</span>
                <h2 className="serif-display text-xl mt-1" style={{ color: 'var(--ink)' }}>最近的讲义</h2>
              </div>
              {recent.length > 0 && (
                <button
                  type="button"
                  onClick={onOpenLibrary}
                  className="flex items-center gap-0.5 text-xs transition-colors hover:underline underline-offset-4"
                  style={{ color: 'var(--steel)' }}
                >
                  查看全部 <ChevronRight className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            {recentLoading ? (
              <div className="flex flex-col gap-2">
                {[0, 1, 2].map((i) => <Skeleton key={i} className="h-[46px] w-full" />)}
              </div>
            ) : recent.length > 0 ? (
              <div className="flex flex-col">
                {recent.map((s) => (
                  <button key={s.id} type="button" onClick={() => onOpenItem(s)} className="recent-item group text-left">
                    <span className="w-1.5 h-1.5 shrink-0" style={{ background: 'var(--accent)', borderRadius: 1 }} />
                    <span className="flex-1 text-sm truncate font-medium" style={{ color: 'var(--ink)' }}>{s.title}</span>
                    <span className="tag-pill shrink-0">{s.category || 'B站'}</span>
                    <span className="text-xs shrink-0" style={{ color: 'var(--muted)' }}>{relativeTime(s.created_at)}</span>
                    <ChevronRight className="w-3.5 h-3.5 shrink-0 opacity-0 group-hover:opacity-60 group-hover:translate-x-0.5 transition-all" style={{ color: 'var(--steel)' }} />
                  </button>
                ))}
              </div>
            ) : (
              <EmptyState
                title="还没有收藏"
                desc="总结一个视频后，最近内容会显示在这里。"
              />
            )}
          </section>
        )}

        <div className="flex items-center justify-center gap-3 pt-2">
          <Sparkles className="w-3 h-3" style={{ color: 'var(--muted)' }} />
          <span className="kicker" style={{ color: 'var(--muted)' }}>Read · Remember · Reuse</span>
          <Clock className="w-3 h-3" style={{ color: 'var(--muted)' }} />
        </div>
      </div>
    </main>
  );
}
