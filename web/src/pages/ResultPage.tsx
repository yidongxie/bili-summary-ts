import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  ArrowLeft,
  Check,
  Circle,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Loader2,
  RefreshCw,
  Save,
  Sparkles,
  Subtitles,
} from 'lucide-react';
import {
  createSummarizeTask,
  subscribeTask,
  saveLibrary,
  checkLibraryByBvid,
  getSimilarItems,
  type SummaryResult,
  type SubtitleSegment,
  type AppConfig,
  type LibraryItem,
  rewriteApi,
  articleApi,
  updateLibraryArticle,
  translateApi,
} from '@/lib/api';
import { copyText } from '@/lib/clipboard';
import { formatDuration, formatTimelineTime, markdownToHtml } from '@/lib/format';
import {
  progressToStep,
  plainMarkdown,
  buildChapters,
  parseTranscriptToSegments,
  buildSrt,
  subtitleTimestamp,
  ensureTimedSegments,
  formatSubtitleSegments,
  formattedSubtitleText,
  downloadText,
  extractYouTubeId,
  getPlatformLabel,
  getHost,
} from '@/lib/resultUtils';
import { DownloadModal } from '@/components/modals/DownloadModal';

let ytApiPromise: Promise<any> | null = null;
function loadYouTubeApi(): Promise<any> {
  const w = window as any;
  if (w.YT && w.YT.Player) return Promise.resolve(w.YT);
  if (ytApiPromise) return ytApiPromise;
  ytApiPromise = new Promise((resolve) => {
    const prev = w.onYouTubeIframeAPIReady;
    w.onYouTubeIframeAPIReady = () => {
      if (typeof prev === 'function') prev();
      resolve(w.YT);
    };
    if (!document.querySelector('script[src="https://www.youtube.com/iframe_api"]')) {
      const s = document.createElement('script');
      s.src = 'https://www.youtube.com/iframe_api';
      document.head.appendChild(s);
    }
  });
  return ytApiPromise;
}

type Phase = 'submitting' | 'progress' | 'success' | 'error';
type TabKey = 'summary' | 'subtitles' | 'article';

interface ResultPageProps {
  url: string;
  mode: string;
  config: AppConfig;
  initialResult?: SummaryResult;
  initialSaved?: boolean;
  initialSeek?: number;
  onOpenItem?: (item: LibraryItem) => void;
  onBack: () => void;
  onSaved: () => void;
  onShowToast: (msg: string, type: 'ok' | 'error' | 'info') => void;
  onRequireLogin: () => void;
}

const PROCESS_STEPS = [
  '正在解析视频链接...',
  '正在提取音频轨道...',
  '正在进行语音转写...',
  '正在生成 AI 总结...',
  '即将完成...',
];

const pageBg = 'var(--canvas)';
const border = 'var(--hairline)';
const fg = 'var(--ink)';
const muted = 'var(--steel)';

const darkCardStyle: CSSProperties = {
  background: 'var(--surface-elevated)',
  border: `1px solid ${border}`,
  borderRadius: 'var(--radius-sm)',
};
const darkSubtleStyle: CSSProperties = {
  background: 'var(--surface)',
  border: '1px solid var(--hairline-soft)',
  borderRadius: 'var(--radius-xs)',
};

function DarkButton({ children, onClick, variant = 'ghost', disabled }: { children: ReactNode; onClick?: () => void; variant?: 'ghost' | 'primary'; disabled?: boolean }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium tracking-wide transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
      style={
        variant === 'primary'
          ? { background: 'var(--primary)', color: 'var(--on-primary)', border: '1px solid var(--primary)', borderRadius: 'var(--radius-xs)' }
          : { background: 'transparent', color: disabled ? 'var(--muted)' : 'var(--ink)', border: '1px solid var(--hairline)', borderRadius: 'var(--radius-xs)' }
      }
    >
      {children}
    </button>
  );
}

export function ResultPage({ url, mode, config, initialResult, initialSaved, initialSeek, onOpenItem, onBack, onSaved, onShowToast, onRequireLogin }: ResultPageProps) {
  const [phase, setPhase] = useState<Phase>(initialResult ? 'success' : 'submitting');
  const [progress, setProgress] = useState('正在提交任务…');
  const [error, setError] = useState('');
  const [result, setResult] = useState<SummaryResult | null>(initialResult || null);
  const [saved, setSaved] = useState(!!initialSaved);
  const [downloadTarget, setDownloadTarget] = useState<{ kind: 'bilibili' | 'xiaoyuzhou'; bvid?: string; urlOrId?: string; title?: string } | null>(null);
  const [savedItemId, setSavedItemId] = useState(initialResult?.id || '');
  const [similarItems, setSimilarItems] = useState<LibraryItem[]>([]);
  const [runId, setRunId] = useState(0);
  const [reRunKey, setReRunKey] = useState(0);
  const closeRef = useRef<(() => void) | null>(null);

  const [activeTab, setActiveTab] = useState<TabKey>('summary');
  const [article, setArticle] = useState(initialResult?.article || '');
  const [generatingArticle, setGeneratingArticle] = useState(false);
  const [saving, setSaving] = useState(false);
  const [copiedNotes, setCopiedNotes] = useState(false);
  const [rewritePlatform, setRewritePlatform] = useState('小红书');
  const [rewriteText, setRewriteText] = useState('');
  const [translating, setTranslating] = useState(false);
  const [translation, setTranslation] = useState('');
  const [language, setLanguage] = useState('English');
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const youtubeContainerRef = useRef<HTMLDivElement | null>(null);
  const youtubePlayerRef = useRef<any>(null);
  const [videoCurrentTime, setVideoCurrentTime] = useState(0);
  const [streamFailed, setStreamFailed] = useState(false);
  const pendingSeekRef = useRef<number | null>(null);
  // Last whole-second playhead already pushed into state; keeps timeupdate
  // (fired ~4x/s) from re-rendering the page more than once per second.
  const lastVideoTimeRef = useRef(-1);
  // Typewriter timers for 改写/翻译 — cleared on unmount and on re-start so
  // repeated clicks don't stack intervals.
  const streamTimersRef = useRef<{ rewrite: ReturnType<typeof setInterval> | null; translation: ReturnType<typeof setInterval> | null }>({ rewrite: null, translation: null });
  const rewriteSeqRef = useRef(0);
  const translateSeqRef = useRef(0);

  // Seek the player once when the user arrives via a citation (initialSeek).
  useEffect(() => {
    if (initialSeek != null && initialSeek > 0) pendingSeekRef.current = initialSeek;
  }, [initialSeek]);

  // Similar videos (recommendations) for the saved item.
  useEffect(() => {
    if (!savedItemId) { setSimilarItems([]); return; }
    let cancelled = false;
    getSimilarItems(savedItemId)
      .then((d) => { if (!cancelled) setSimilarItems(d.items || []); })
      .catch(() => { if (!cancelled) setSimilarItems([]); });
    return () => { cancelled = true; };
  }, [savedItemId]);

  useEffect(() => {
    if (initialResult && !reRunKey) {
      setResult(initialResult);
      setSaved(!!initialSaved);
      setSavedItemId(initialResult.id || '');
      setPhase('success');
      return;
    }
    let cancelled = false;
    setPhase('submitting');
    setProgress('正在提交任务…');
    setError('');
    setResult(null);
    setSaved(false);
    (async () => {
      try {
        const created = await createSummarizeTask({
          url,
          mode,
          api_key: config.api_key || '',
          model: config.deepseek_model || 'deepseek-v4-flash',
          base_url: config.deepseek_base_url || 'https://api.deepseek.com/v1',
          whisper_api_key: config.whisper_api_key || '',
          whisper_base_url: config.whisper_base_url || '',
          whisper_model: config.whisper_model || '',
        });
        if (cancelled) return;
        if (!created.success || !created.task_id) throw new Error(created.error || '提交失败');
        setPhase('progress');
        setProgress('正在解析视频链接...');
        closeRef.current = subscribeTask(created.task_id, (e) => {
          if (e.type === 'status') setProgress(e.data?.progress || '处理中…');
          else if (e.type === 'complete') {
            const data: SummaryResult = e.data;
            setResult(data);
            setPhase('success');
            const idToCheck = data.video?.bvid || data.podcast?.audioUrl || data.podcast?.id;
            setSaved(false);
            if (idToCheck) {
              checkLibraryByBvid(idToCheck).then((r) => {
                if (r?.item?.id) {
                  // Already in the library (e.g. a re-run) — keep its id so the
                  // "更新收藏" button updates it instead of creating a duplicate.
                  setSavedItemId(r.item.id);
                } else {
                  // Fresh result not yet saved — auto-save to prevent loss.
                  setSavedItemId('');
                  void autoSave(data);
                }
              }).catch(() => {});
            }
            closeRef.current?.();
            closeRef.current = null;
          } else if (e.type === 'network-error') {
            // Non-terminal: the EventSource keeps reconnecting (or the client
            // falls back to /poll). Keep the last known step and just annotate it.
            setProgress((prev) => (prev.includes('连接中断') ? prev : prev + '（连接中断，正在自动重连…）'));
          } else if (e.type === 'error') {
            const msg = e.data?.error || '总结失败';
            setError(msg);
            setPhase('error');
            if (/未登录|401/.test(msg)) onRequireLogin();
            closeRef.current?.();
            closeRef.current = null;
          }
        });
      } catch (err: any) {
        if (cancelled) return;
        setError(err.message || '提交失败');
        setPhase('error');
      }
    })();
    return () => {
      cancelled = true;
      closeRef.current?.();
      closeRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId, initialResult, initialSaved, reRunKey]);

  const meta = result?.video || result?.podcast;
  const chapters = useMemo(() => {
    // Prefer LLM-generated chapters (real timestamps); fall back to heuristics.
    if (result?.chapters?.length) {
      return result.chapters.map((c) => ({
        timestamp: formatTimelineTime(c.from),
        from: c.from,
        title: c.title,
        detail: c.detail,
      }));
    }
    return buildChapters(result?.subtitle_segments, result?.summary || '');
  }, [result]);
  const notes = result?.summary || '';
  const subtitles = useMemo(() => {
    if (result?.subtitle_segments?.length) return result.subtitle_segments;
    // Fallback: parse transcript text into segments for display
    if (result?.transcript) {
      return parseTranscriptToSegments(result.transcript);
    }
    return [];
  }, [result]);

  useEffect(() => {
    const link = result?.video?.link;
    if (result?.type !== 'youtube' || !link) return;
    const videoId = extractYouTubeId(link);
    if (!videoId) return;
    let disposed = false;
    let player: any = null;
    let interval: ReturnType<typeof setInterval> | null = null;
    loadYouTubeApi().then((YT) => {
      if (disposed) return;
      player = new YT.Player(youtubeContainerRef.current, {
        width: '100%',
        height: '100%',
        videoId,
        playerVars: { autoplay: 0, rel: 0 },
        events: {
          onReady: () => {
            if (disposed) return;
            youtubePlayerRef.current = player;
            interval = setInterval(() => {
              try {
                const t = player.getCurrentTime?.();
                if (typeof t === 'number') {
                  const s = Math.floor(t);
                  setVideoCurrentTime((prev) => (prev === s ? prev : s));
                }
              } catch { /* ignore */ }
            }, 1000);
          },
        },
      });
    });
    return () => {
      disposed = true;
      if (interval) clearInterval(interval);
      youtubePlayerRef.current = null;
      if (player) { try { player.destroy?.(); } catch { /* ignore */ } }
    };
  }, [result?.type, result?.video?.link]);

  useEffect(() => {
    setStreamFailed(false);
  }, [result?.video?.bvid]);

  const seekVideo = useCallback((seconds: number) => {
    const v = videoRef.current;
    if (v) {
      v.currentTime = seconds;
      v.play().catch(() => {});
      return;
    }
    const yt = youtubePlayerRef.current;
    if (yt) {
      try {
        yt.seekTo(seconds, true);
        yt.playVideo();
      } catch { /* ignore */ }
    }
  }, []);

  async function handleSave() {
    if (!result || saving) return;
    const video = result.video || {
      title: result.podcast?.title || '',
      author: result.podcast?.author || '',
      duration: result.podcast?.duration || 0,
      bvid: result.podcast?.audioUrl || result.podcast?.id || '',
      link: result.podcast?.link || '',
      pic: result.podcast?.cover || '',
    };
    const isUpdate = !!savedItemId;
    setSaving(true);
    try {
      const data = await saveLibrary({
        id: savedItemId || undefined,
        video,
        summary: result.summary,
        transcript: result.transcript || '',
        subtitle_count: result.subtitle_count,
        subtitle_segments: result.subtitle_segments || [],
        chapters: result.chapters || [],
        mode: result.mode || mode,
        // Empty string → undefined so an update omits article and keeps the stored
        // text, while a create still defaults to ''.
        article: article || undefined,
        // On update, omit notes/tags/category so the server keeps the user's
        // existing values instead of wiping them with the fresh task's defaults.
        ...(isUpdate ? {} : {
          category: config.default_category || '待整理',
          tags: result.suggested_tags || [],
          notes: '',
        }),
      });
      setSaved(true);
      setSavedItemId(data.item.id || savedItemId);
      onSaved();
      onShowToast(isUpdate ? `已更新：${data.item.title}` : `已保存：${data.item.title}`, 'ok');
      if (data.duplicates?.length) {
        onShowToast('发现相似收藏：' + data.duplicates.map((d) => d.title).join('、'), 'info');
      }
    } catch (err: any) {
      onShowToast((isUpdate ? '更新收藏失败：' : '保存失败：') + (err?.message || '请稍后重试'), 'error');
    } finally {
      setSaving(false);
    }
  }

  // Auto-save a freshly-generated summary so nothing is lost if the user
  // forgets to click "保存". Best-effort — if it fails, the manual button stays.
  async function autoSave(data: SummaryResult) {
    const video = data.video || {
      title: data.podcast?.title || '',
      author: data.podcast?.author || '',
      duration: data.podcast?.duration || 0,
      bvid: data.podcast?.audioUrl || data.podcast?.id || '',
      link: data.podcast?.link || '',
      pic: data.podcast?.cover || '',
    };
    try {
      const saved = await saveLibrary({
        video,
        summary: data.summary,
        transcript: data.transcript || '',
        subtitle_count: data.subtitle_count,
        subtitle_segments: data.subtitle_segments || [],
        chapters: data.chapters || [],
        mode: data.mode || mode,
        category: config.default_category || '待整理',
        tags: data.suggested_tags || [],
        notes: '',
      });
      setSavedItemId(saved.item.id);
      setSaved(true);
      onSaved();
      onShowToast('已自动保存到收藏库', 'info');
      if (saved.duplicates?.length) {
        onShowToast('发现相似收藏：' + saved.duplicates.map((d) => d.title).join('、'), 'info');
      }
    } catch {
      // keep saved=false so the user can still save manually
    }
  }

  function stopStream(key: 'rewrite' | 'translation') {
    const t = streamTimersRef.current[key];
    if (t) {
      clearInterval(t);
      streamTimersRef.current[key] = null;
    }
  }

  function streamText(key: 'rewrite' | 'translation', text: string, setter: (s: string) => void, speed = 20, chunk = 2, done?: () => void) {
    // Restarting must not stack intervals on top of the previous run.
    stopStream(key);
    setter('');
    let i = 0;
    const t = setInterval(() => {
      i += chunk;
      setter(text.slice(0, i));
      if (i >= text.length) {
        clearInterval(t);
        streamTimersRef.current[key] = null;
        done?.();
      }
    }, speed);
    streamTimersRef.current[key] = t;
  }

  // Never leave a typewriter interval running after the page unmounts.
  useEffect(() => () => {
    stopStream('rewrite');
    stopStream('translation');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleRewrite = useCallback(async () => {
    const summary = plainMarkdown(notes).trim();
    if (!summary) { onShowToast('暂无内容可改写', 'info'); return; }
    const seq = ++rewriteSeqRef.current;
    try {
      const data = await rewriteApi({ platform: rewritePlatform, summary });
      if (seq !== rewriteSeqRef.current) return; // a newer rewrite superseded this one
      streamText('rewrite', data.text || '', setRewriteText, 15, 4);
    } catch (e: any) {
      if (seq !== rewriteSeqRef.current) return;
      onShowToast(e?.message || '改写失败，请稍后重试', 'error');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notes, rewritePlatform, onShowToast]);

  const handleTranslate = useCallback(async () => {
    setTranslating(true);
    setTranslation('');
    const raw = subtitles.map((s) => s.content).join('\n').trim();
    if (!raw) { setTranslating(false); onShowToast('暂无字幕可翻译', 'info'); return; }
    const seq = ++translateSeqRef.current;
    try {
      const data = await translateApi({ text: raw, target: language });
      if (seq !== translateSeqRef.current) return;
      streamText('translation', data.text || '', setTranslation, 12, 6, () => setTranslating(false));
    } catch (e: any) {
      if (seq !== translateSeqRef.current) return;
      setTranslating(false);
      onShowToast(e?.message || '翻译失败，请稍后重试', 'error');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subtitles, language, onShowToast]);

  const handleGenerateArticle = useCallback(async () => {
    const raw = (result?.transcript || subtitles.map((s) => s.content).join('\n')).trim();
    if (!raw) { onShowToast('没有字幕内容可生成文章', 'info'); return; }
    setGeneratingArticle(true);
    setArticle('');
    try {
      const data = await articleApi({ text: raw });
      const text = data.article || '';
      setArticle(text);
      // Persist so the article survives reloads / later views from the library.
      // Best-effort: if it fails, a later 保存/更新收藏 still carries the article.
      if (text && savedItemId) {
        try {
          await updateLibraryArticle(savedItemId, text);
          onShowToast('文章已保存到收藏', 'info');
        } catch {
          /* keep showing the generated article */
        }
      }
    } catch (e: any) {
      onShowToast('生成失败：' + (e?.message || ''), 'error');
    } finally {
      setGeneratingArticle(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result, subtitles, savedItemId, onShowToast]);

  if (phase === 'submitting' || phase === 'progress') return <LoadingState progress={progress} onBack={onBack} />;
  if (phase === 'error') return <ErrorState error={error} onBack={onBack} onRetry={() => setRunId((n) => n + 1)} onCopy={() => copyText(error).then(() => onShowToast('错误信息已复制', 'ok'))} />;
  if (!result || !meta || (!result.summary && !result.transcript && !subtitles.length)) return <NoDataState onBack={onBack} link={meta?.link} />;

  return (
    <main className="min-h-full overflow-y-auto px-5 sm:px-8 py-6 sm:py-10" style={{ background: pageBg, color: fg }}>
      <div className="mx-auto max-w-6xl space-y-8">
        <header>
          <div className="flex items-center gap-3 flex-wrap">
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-1 text-xs tracking-wide transition-colors hover:underline underline-offset-4"
              style={{ color: 'var(--steel)' }}
            >
              <ArrowLeft className="w-3.5 h-3.5" /> 返回
            </button>
            <span style={{ color: 'var(--muted)' }}>·</span>
            <span className="kicker" style={{ color: 'var(--accent)' }}>讲义 · Study Note</span>
            <span style={{ color: 'var(--muted)' }}>·</span>
            <span className="kicker" style={{ color: 'var(--muted)' }}>{getPlatformLabel(result)}</span>
            <div className="ml-auto flex items-center gap-2 flex-wrap">
              {savedItemId && (
                <DarkButton onClick={() => { copyText(window.location.origin + window.location.pathname + '#/item/' + savedItemId).then(() => onShowToast('链接已复制', 'ok')); }}><Copy className="w-3.5 h-3.5" />复制链接</DarkButton>
              )}
              <DarkButton onClick={() => setReRunKey((n) => n + 1)}><RefreshCw className="w-3.5 h-3.5" />重新总结</DarkButton>
              {result.type === 'bilibili' && result.video?.bvid && !result.video.bvid.startsWith('http') && (
                <DarkButton onClick={() => setDownloadTarget({ kind: 'bilibili', bvid: result.video!.bvid, title: result.video!.title })}><Download className="w-3.5 h-3.5" />下载视频</DarkButton>
              )}
              {result.type === 'xiaoyuzhou' && (result.podcast?.audioUrl || result.podcast?.id) && (
                <DarkButton onClick={() => setDownloadTarget({ kind: 'xiaoyuzhou', urlOrId: result.podcast?.id || result.podcast?.audioUrl || '', title: result.podcast?.title })}><Download className="w-3.5 h-3.5" />下载音频</DarkButton>
              )}
              {meta.link && <a href={meta.link} target="_blank" rel="noreferrer" className="hidden sm:inline-flex items-center gap-1 px-3 py-2 text-xs tracking-wide" style={{ ...darkSubtleStyle, color: 'var(--ink)', border: '1px solid var(--hairline)' }}><ExternalLink className="w-3.5 h-3.5" />查看原视频</a>}
            </div>
          </div>
          <h1 className="serif-display mt-4 text-[26px] sm:text-[34px] leading-[1.3]" style={{ color: 'var(--ink)' }}>
            {meta.title || '视频总结'}
          </h1>
          <div className="mt-3 flex items-center gap-3 flex-wrap">
            <span className="kicker" style={{ color: 'var(--stone)' }}>{getHost(meta.link)}</span>
            <span style={{ color: 'var(--muted)' }}>·</span>
            <span className="kicker" style={{ color: 'var(--stone)' }}>{formatDuration(meta.duration || 0)}</span>
            <span style={{ color: 'var(--muted)' }}>·</span>
            <span className="kicker" style={{ color: 'var(--brand-green-deep)' }}>已完成</span>
            <span style={{ color: 'var(--muted)' }}>·</span>
            <span className="kicker" style={{ color: 'var(--stone)' }}>{chapters.length} 个章节</span>
          </div>
          <div className="rule-double mt-6" />
        </header>

        <div className="grid gap-8 lg:grid-cols-5">
          <aside className="lg:col-span-2">
            <div className="lg:sticky lg:top-24 space-y-4">
              <div className="overflow-hidden" style={darkCardStyle}>
                <div className="aspect-video overflow-hidden flex items-center justify-center" style={{ background: `var(--surface)` }}>
                  {result.video?.bvid && result.type === 'bilibili' && !result.video.bvid.startsWith('http') ? (
                    streamFailed ? (
                      <iframe
                        src={`https://player.bilibili.com/player.html?bvid=${result.video.bvid}&autoplay=0&high_quality=1`}
                        frameBorder={0}
                        allowFullScreen
                        className="w-full h-full"
                      />
                    ) : (
                      <video
                        ref={videoRef}
                        controls
                        playsInline
                        className="w-full h-full"
                        src={`/api/stream/bilibili?bvid=${result.video.bvid}`}
                        onLoadedMetadata={(e) => {
                          const t = pendingSeekRef.current;
                          if (t != null) {
                            pendingSeekRef.current = null;
                            e.currentTarget.currentTime = t;
                            e.currentTarget.play().catch(() => {});
                          }
                        }}
                        onTimeUpdate={(e) => {
                          // timeupdate fires ~4x/s; only push whole seconds into
                          // state so the page re-renders at most once per second.
                          const s = Math.floor(e.currentTarget.currentTime);
                          if (s !== lastVideoTimeRef.current) {
                            lastVideoTimeRef.current = s;
                            setVideoCurrentTime(s);
                          }
                        }}
                        onError={() => setStreamFailed(true)}
                      />
                    )
                  ) : result.type === 'youtube' && result.video?.link ? (
                    <div ref={youtubeContainerRef} className="w-full h-full" />
                  ) : result.video?.bvid?.startsWith('http') || result.podcast?.audioUrl ? (
                    <div className="w-full p-5 flex flex-col items-center gap-4">
                      {(result.video?.pic || result.podcast?.cover) && <img src={result.video?.pic || result.podcast?.cover} alt="封面" className="w-36 h-36 object-cover" style={{ borderRadius: 'var(--radius-xs)', boxShadow: 'rgba(36,31,23,0.18) 0 12px 32px' }} />}
                      <audio controls className="w-full max-w-sm" src={`/api/proxy/audio?url=${encodeURIComponent(result.video?.bvid || result.podcast?.audioUrl || '')}`} />
                    </div>
                  ) : (
                    <div className="text-center">
                      <div className="mx-auto mb-3 size-16 flex items-center justify-center" style={{ background: 'var(--primary)', borderRadius: 'var(--radius-xs)' }}><Sparkles className="w-8 h-8" style={{ color: 'var(--on-primary)' }} /></div>
                      <div className="text-xs" style={{ color: muted }}>视频预览区域</div>
                    </div>
                  )}
                </div>
                <div className="p-5 space-y-2">
                  <div className="kicker" style={{ color: 'var(--muted)' }}>本页信息 · Colophon</div>
                  <div className="serif text-[15px] leading-relaxed" style={{ color: 'var(--ink)' }}>{meta.title}</div>
                  <div className="text-xs" style={{ color: muted }}>{getHost(meta.link)} · {formatDuration(meta.duration || 0)}</div>
                </div>
              </div>
              {chapters.length > 0 && (
                <div className="p-4 space-y-2" style={darkCardStyle}>
                  <div className="kicker" style={{ color: 'var(--accent)' }}>章节 · Chapters</div>
                  <div className="space-y-0.5 max-h-[320px] overflow-y-auto">
                    {chapters.map((ch, i) => (
                      <button
                        key={i}
                        type="button"
                        onClick={() => seekVideo(ch.from)}
                        className="w-full text-left px-2 py-2 transition-colors hover:bg-[var(--surface)]"
                        style={{ color: 'var(--steel)', borderRadius: 'var(--radius-xs)', borderBottom: '1px solid var(--hairline-soft)' }}
                      >
                        <span className="block font-mono text-[11px] tabular-nums" style={{ color: 'var(--accent)' }}>{ch.timestamp}</span>
                        <span className="block truncate text-xs font-medium" style={{ color: 'var(--ink)' }}>{ch.title}</span>
                        {ch.detail && <span className="block truncate text-[11px]" style={{ color: 'var(--steel)' }}>{ch.detail}</span>}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <button
                type="button"
                onClick={handleSave}
                disabled={saved || saving}
                className="w-full flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium tracking-wide transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
                style={{ background: saved ? 'var(--brand-green)' : 'var(--primary)', color: saved ? 'var(--on-primary)' : 'var(--on-primary)', border: `1px solid ${saved ? 'var(--brand-green)' : 'var(--primary)'}`, borderRadius: 'var(--radius-xs)' }}
              >
                <Save className="w-4 h-4" />{saved ? '已收藏' : saving ? '保存中…' : savedItemId ? '更新收藏' : '保存到收藏库'}
              </button>

              {onOpenItem && similarItems.length > 0 && (
                <div className="p-4 space-y-1" style={darkCardStyle}>
                  <div className="kicker" style={{ color: 'var(--stone)' }}>相关视频 · Related</div>
                  {similarItems.map((it) => (
                    <button key={it.id} type="button" onClick={() => onOpenItem(it)} className="w-full text-left text-xs px-2 py-1.5 transition-colors hover:underline underline-offset-4" style={{ color: 'var(--steel)' }}>
                      <span className="block truncate">{it.title}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </aside>

          <section className="lg:col-span-3 space-y-5">
            <TabBar active={activeTab} onChange={setActiveTab} />
            {activeTab === 'summary' && <SummaryTab notes={notes} copied={copiedNotes} setCopied={setCopiedNotes} rewritePlatform={rewritePlatform} setRewritePlatform={setRewritePlatform} rewriteText={rewriteText} onRewrite={handleRewrite} />}
            {activeTab === 'subtitles' && <SubtitlesTab segments={subtitles} duration={meta?.duration || 0} language={language} setLanguage={setLanguage} translating={translating} translation={translation} seek={seekVideo} currentTime={videoCurrentTime} onTranslate={handleTranslate} />}
            {activeTab === 'article' && <ArticleTab article={article} generating={generatingArticle} onGenerate={handleGenerateArticle} />}
          </section>
        </div>
      </div>
      {downloadTarget && (
        <DownloadModal
          open={!!downloadTarget}
          onClose={() => setDownloadTarget(null)}
          kind={downloadTarget.kind}
          bvid={downloadTarget.bvid}
          urlOrId={downloadTarget.urlOrId}
          title={downloadTarget.title}
          onShowToast={onShowToast}
        />
      )}
    </main>
  );
}

function LoadingState({ progress, onBack }: { progress: string; onBack: () => void }) {
  const current = progressToStep(progress);
  const totalSteps = PROCESS_STEPS.length;
  const stepNames = PROCESS_STEPS.map(function pickLabel(raw: string) {
    return raw.replace(/正在(.*?)\.{3}/, '$1').replace(/。*\.*$/, '');
  });
  function isDone(i: number, cur: number) { return i < cur; }
  function isActive(i: number, cur: number) { return i === cur; }
  function stepPercent(cur: number) { return totalSteps ? Math.round(((cur + 0.5) / totalSteps) * 100) : 0; }
  return (
    <main className="min-h-full flex items-center justify-center p-6" style={{ background: pageBg, color: fg }}>
      <div className="w-full max-w-md p-8" style={darkCardStyle}>
        <div className="text-center">
          <span className="kicker" style={{ color: 'var(--accent)' }}>Processing · 正在转录</span>
          <h2 className="serif-display text-xl mt-2">正在处理您的视频</h2>
          <p className="mt-2 text-sm" style={{ color: muted }}>{progress}</p>
        </div>
        <div className="mt-7 mb-2">
          <div className="w-full overflow-hidden" style={{ height: 3, background: 'var(--hairline-soft)' }}>
            <div
              className="h-full transition-all duration-700 ease-out"
              style={{
                width: `${stepPercent(current)}%`,
                background: 'var(--accent)',
              }}
            />
          </div>
        </div>
        <div className="flex items-center justify-between text-[11px]" style={{ color: muted }}>
          <span className="kicker">{stepNames[0]}</span>
          <span className="font-mono">{current + 1} / {totalSteps}</span>
          <span className="kicker">{stepNames[totalSteps - 1]}</span>
        </div>
        <div className="mt-6">
          {PROCESS_STEPS.map((s, i) => (
            <div
              key={s}
              className="flex items-center gap-3 px-1 py-2.5 text-sm transition-colors duration-300"
              style={{
                color: isDone(i, current) ? fg : isActive(i, current) ? fg : muted,
                borderBottom: '1px solid var(--hairline-soft)',
                fontWeight: isActive(i, current) ? 600 : 400,
              }}
            >
              {isDone(i, current) ? (
                <Check className="w-4 h-4" style={{ color: 'var(--brand-green)' }} />
              ) : isActive(i, current) ? (
                <Loader2 className="w-4 h-4 animate-spin" style={{ color: 'var(--accent)' }} />
              ) : (
                <Circle className="w-4 h-4 opacity-30" />
              )}
              <span className="flex-1">{s}</span>
              <span className="folio" style={{ color: isDone(i, current) ? 'var(--brand-green)' : 'var(--muted)' }}>{String(i + 1).padStart(2, '0')}</span>
            </div>
          ))}
        </div>
        <button onClick={onBack} className="mt-6 w-full text-xs tracking-wide transition-colors hover:underline underline-offset-4" style={{ color: muted }}>取消并返回</button>
      </div>
    </main>
  );
}

function ErrorState({ error, onBack, onRetry, onCopy }: { error: string; onBack: () => void; onRetry: () => void; onCopy: () => void }) {
  return (
    <main className="min-h-full flex items-center justify-center p-6" style={{ background: pageBg, color: fg }}>
      <div className="max-w-lg p-8 text-center space-y-4" style={darkCardStyle}>
        <span className="kicker" style={{ color: 'var(--brand-error)' }}>Error · 处理中断</span>
        <h2 className="serif-display text-xl">处理失败</h2>
        <p className="text-sm leading-relaxed" style={{ color: muted }}>{error}</p>
        <div className="flex flex-wrap justify-center gap-2">
          <DarkButton variant="primary" onClick={onRetry}><RefreshCw className="w-4 h-4" />重试</DarkButton>
          <DarkButton onClick={onCopy}><Copy className="w-4 h-4" />复制错误</DarkButton>
          <DarkButton onClick={onBack}>返回</DarkButton>
        </div>
      </div>
    </main>
  );
}

function NoDataState({ onBack, link }: { onBack: () => void; link?: string }) {
  return (
    <main className="min-h-full flex items-center justify-center p-6" style={{ background: pageBg, color: fg }}>
      <div className="max-w-lg p-8 text-center" style={darkCardStyle}>
        <Sparkles className="w-10 h-10 mx-auto mb-4" style={{ color: 'var(--accent)' }} />
        <h2 className="serif-display text-xl">未获取到可展示内容</h2>
        <p className="text-sm mt-2" style={{ color: muted }}>视频可能没有可用字幕，或转写服务暂时不可用。</p>
        <div className="mt-5 flex gap-2 justify-center">
          <DarkButton onClick={onBack}>返回首页</DarkButton>
          {link && <a href={link} target="_blank" rel="noreferrer"><DarkButton>查看原视频</DarkButton></a>}
        </div>
      </div>
    </main>
  );
}

function TabBar({ active, onChange }: { active: TabKey; onChange: (t: TabKey) => void }) {
  const tabs = [
    ['summary', FileText, '总结', 'Summary'], ['subtitles', Subtitles, '字幕', 'Transcript'], ['article', FileText, '文章', 'Article'],
  ] as const;
  return (
    <div className="flex items-stretch gap-7 border-b" style={{ borderColor: 'var(--hairline)' }}>
      {tabs.map(([key, Icon, label, en], i) => {
        const isActive = active === key;
        return (
          <button
            key={key}
            onClick={() => onChange(key)}
            aria-current={isActive ? 'page' : undefined}
            className="flex items-center gap-1.5 pb-2.5 pt-1 text-[13px] transition-colors"
            style={{
              color: isActive ? 'var(--ink)' : 'var(--stone)',
              fontWeight: isActive ? 600 : 400,
              borderBottom: `2px solid ${isActive ? 'var(--accent)' : 'transparent'}`,
              marginBottom: -1,
            }}
          >
            <span className="folio" style={{ color: isActive ? 'var(--accent)' : 'var(--muted)' }}>{String(i + 1).padStart(2, '0')}</span>
            <Icon className="w-3.5 h-3.5" />
            <span>{label}</span>
            <span className="hidden md:inline kicker" style={{ fontSize: 9.5, color: 'var(--muted)' }}>{en}</span>
          </button>
        );
      })}
    </div>
  );
}

function Panel({ title, en, children }: { title: string; en?: string; children: ReactNode }) {
  return (
    <div className="paper-sheet">
      <div className="flex items-center justify-between px-6 pt-5 pb-3 border-b" style={{ borderColor: 'var(--hairline-soft)' }}>
        <h3 className="serif-display text-lg" style={{ color: 'var(--ink)' }}>{title}</h3>
        {en && <span className="kicker" style={{ color: 'var(--muted)' }}>{en}</span>}
      </div>
      <div className="px-6 py-5">{children}</div>
    </div>
  );
}

const SummaryTab = memo(function SummaryTab({ notes, copied, setCopied, rewritePlatform, setRewritePlatform, rewriteText, onRewrite }: any) {
  // Rendering the whole markdown summary to HTML is expensive — only redo it
  // when the summary text itself changes.
  const html = useMemo(() => markdownToHtml(notes), [notes]);
  async function copyNotes() { await copyText(notes); setCopied(true); setTimeout(() => setCopied(false), 2000); }
  return (
    <div className="space-y-5">
      <div className="paper-sheet">
        <div className="flex items-center justify-between px-6 pt-5 pb-3 border-b" style={{ borderColor: 'var(--hairline-soft)' }}>
          <span className="kicker" style={{ color: 'var(--accent)' }}>笔记 · Notes</span>
          <span className="kicker" style={{ color: 'var(--muted)' }}>AI Generated</span>
        </div>
        <div className="summary px-6 py-6 text-sm" dangerouslySetInnerHTML={{ __html: html }} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <DarkButton onClick={copyNotes}>{copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}{copied ? '已复制' : '复制笔记'}</DarkButton>
        <DarkButton onClick={() => downloadText('summary.md', notes, 'text/markdown;charset=utf-8')}><Download className="w-4 h-4" />导出 Markdown</DarkButton>
        <div className="ml-auto flex gap-2">
          <select
            value={rewritePlatform}
            onChange={(e) => setRewritePlatform(e.target.value)}
            aria-label="改写平台"
            className="px-2 py-2 text-xs"
            style={{ background: 'var(--surface-elevated)', color: fg, border: `1px solid ${border}`, borderRadius: 'var(--radius-xs)' }}
          >
            <option>公众号</option><option>小红书</option><option>微博</option><option>博客</option>
          </select>
          <DarkButton variant="primary" onClick={onRewrite}>改写</DarkButton>
        </div>
      </div>
      {rewriteText && (
        <div className="paper-sheet px-6 py-5">
          <div className="kicker mb-2" style={{ color: 'var(--brand-tag)' }}>改写 · Rewrite</div>
          <div className="text-sm whitespace-pre-wrap serif leading-[1.85]" style={{ color: 'var(--ink)' }}>{rewriteText}</div>
        </div>
      )}
    </div>
  );
});

const ArticleTab = memo(function ArticleTab({ article, generating, onGenerate }: { article: string; generating: boolean; onGenerate: () => void }) {
  const html = useMemo(() => (article ? markdownToHtml(article) : ''), [article]);
  return (
    <Panel title="文章" en="Article">
      <div className="mb-5 flex flex-wrap gap-2">
        <DarkButton variant="primary" onClick={onGenerate} disabled={generating}>
          {generating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
          {generating ? '生成中…' : article ? '重新生成文章' : '生成文章'}
        </DarkButton>
        {article && <DarkButton onClick={() => copyText(article)}><Copy className="w-4 h-4" />复制</DarkButton>}
        {article && <DarkButton onClick={() => downloadText('article.md', article, 'text/markdown;charset=utf-8')}><Download className="w-4 h-4" />导出 Markdown</DarkButton>}
      </div>
      {article ? (
        <div className="summary text-sm" dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <div className="text-sm py-10 text-center serif" style={{ color: 'var(--stone)' }}>点击「生成文章」，把视频字幕改写成一篇通顺的文章。</div>
      )}
    </Panel>
  );
});

const SubtitlesTab = memo(function SubtitlesTab({ segments, duration, language, setLanguage, translating, translation, onTranslate, seek, currentTime }: any) {
  // Segment normalisation / line-splitting is pure and relatively heavy — only
  // recompute when the underlying subtitles change, not on every playhead tick.
  const timed = useMemo(() => ensureTimedSegments(segments, duration), [segments, duration]);
  const formatted = useMemo(() => formatSubtitleSegments(timed), [timed]);
  const txt = useMemo(() => formattedSubtitleText(formatted), [formatted]);
  const markdown = useMemo(() => `# 字幕\n\n${txt}`, [txt]);
  const listRef = useRef<HTMLDivElement | null>(null);
  const lastActiveRef = useRef(-1);
  const lastScrollTopRef = useRef(0);
  // Auto-scroll to the playing line by default; pausing as soon as the user
  // scrolls up, resuming when they come back to the bottom.
  const [autoFollow, setAutoFollow] = useState(true);
  let activeIdx = -1;
  if (currentTime != null) {
    for (let i = 0; i < formatted.length; i++) {
      if (currentTime >= formatted[i].from) activeIdx = i;
      else break;
    }
  }
  useEffect(() => {
    if (!autoFollow) return;
    if (activeIdx < 0 || activeIdx === lastActiveRef.current) return;
    lastActiveRef.current = activeIdx;
    listRef.current?.querySelector('[data-idx="' + activeIdx + '"]')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [activeIdx, autoFollow]);
  function handleListScroll() {
    const el = listRef.current;
    if (!el) return;
    const prev = lastScrollTopRef.current;
    lastScrollTopRef.current = el.scrollTop;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (nearBottom) {
      if (!autoFollow) {
        lastActiveRef.current = -1; // force the next tick to re-anchor
        setAutoFollow(true);
      }
    } else if (autoFollow && el.scrollTop < prev - 4) {
      setAutoFollow(false);
    }
  }
  return (
    <Panel title="字幕" en="Transcript">
      <div className="mb-5 flex flex-wrap items-center gap-2">
        <DarkButton onClick={() => copyText(txt)}><Copy className="w-4 h-4" />复制全部</DarkButton>
        <DarkButton onClick={() => downloadText('subtitles.srt', buildSrt(timed))}><Download className="w-4 h-4" />导出 SRT</DarkButton>
        <DarkButton onClick={() => downloadText('subtitles.md', markdown, 'text/markdown;charset=utf-8')}><Download className="w-4 h-4" />导出 Markdown</DarkButton>
        <select
          value={language}
          onChange={(e) => setLanguage(e.target.value)}
          aria-label="翻译语言"
          className="px-2 py-2 text-xs"
          style={{ background: 'var(--surface-elevated)', color: fg, border: `1px solid ${border}`, borderRadius: 'var(--radius-xs)' }}
        >
          <option>English</option><option>日本語</option><option>한국어</option><option>繁體中文</option><option>Français</option><option>Deutsch</option><option>Español</option>
        </select>
        <DarkButton variant="primary" onClick={onTranslate} disabled={translating}>{translating ? <Loader2 className="w-4 h-4 animate-spin" /> : null}开始翻译</DarkButton>
        <label className="ml-auto inline-flex items-center gap-1.5 text-xs" style={{ color: muted }}>
          <input type="checkbox" checked={autoFollow} onChange={(e) => setAutoFollow(e.target.checked)} />
          自动跟随
        </label>
      </div>
      {translation && (
        <div className="mb-4 px-4 py-4" style={darkSubtleStyle}>
          <div className="kicker mb-2" style={{ color: 'var(--brand-tag)' }}>翻译 · Translation</div>
          <div className="text-sm whitespace-pre-wrap leading-relaxed" style={{ color: fg }}>{translation}</div>
        </div>
      )}
      <div ref={listRef} onScroll={handleListScroll} className="max-h-[500px] overflow-y-auto" style={{ borderTop: '1px solid var(--hairline-soft)' }}>
        {formatted.map((line, i) => (
          <div
            key={i}
            id={'subtitle-' + Math.floor(line.from)}
            data-idx={i}
            onClick={(e) => { const sel = window.getSelection(); if (sel && sel.rangeCount > 0 && !sel.isCollapsed) return; seek?.(line.from); }}
            className="flex items-start gap-4 px-2 py-3 cursor-pointer transition-colors"
            style={{
              background: i === activeIdx ? 'rgba(178,58,34,0.06)' : undefined,
              borderBottom: '1px solid var(--hairline-soft)',
              boxShadow: i === activeIdx ? 'inset 2px 0 0 var(--accent)' : 'none',
            }}
          >
            <span className="w-20 shrink-0 font-mono text-[11px] tabular-nums pt-0.5" style={{ color: i === activeIdx ? 'var(--accent)' : 'var(--muted)' }}>[{subtitleTimestamp(line.from)}]</span>
            <span className="min-w-0 flex-1 text-sm leading-relaxed" style={{ color: fg }}>{line.text}</span>
          </div>
        ))}
      </div>
    </Panel>
  );
});

