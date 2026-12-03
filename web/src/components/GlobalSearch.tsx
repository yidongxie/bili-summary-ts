import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Search, ArrowRight, X as CloseIcon, Clock } from 'lucide-react';
import { getLibrary, semanticSearch, type LibraryItem } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { useDialogBehavior } from '@/lib/useDialog';
import { Skeleton } from './ui';

interface GlobalSearchProps {
  open: boolean;
  onClose: () => void;
  onPick: (item: LibraryItem) => void;
}

export function GlobalSearch({ open, onClose, onPick }: GlobalSearchProps) {
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<LibraryItem[]>([]);
  const [semantic, setSemantic] = useState<LibraryItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [recent, setRecent] = useState<LibraryItem[]>([]);
  const [recentLoading, setRecentLoading] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const dialogRef = useDialogBehavior<HTMLDivElement>(open, onClose);

  const flat = useMemo(() => [...items, ...semantic], [items, semantic]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setItems([]);
      setSemantic([]);
      setLoading(false);
      setActiveIndex(0);
      setTimeout(() => inputRef.current?.focus(), 50);
      setRecentLoading(true);
      getLibrary({})
        .then((data) => setRecent((data.items || []).slice(0, 5)))
        .catch(() => setRecent([]))
        .finally(() => setRecentLoading(false));
    }
  }, [open]);

  useEffect(() => {
    if (!open) {
      // Closing mid-request must not leave the spinner stuck on.
      setLoading(false);
      return;
    }
    const q = query.trim();
    if (q.length < 2) {
      // Also covers clearing the input: reset results AND the spinner.
      setItems([]);
      setSemantic([]);
      setLoading(false);
      setActiveIndex(0);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const t = setTimeout(async () => {
      try {
        const [kw, sem] = await Promise.all([
          getLibrary({ q }),
          semanticSearch(q),
        ]);
        if (cancelled) return;
        const kwItems = kw.items || [];
        const seen = new Set(kwItems.map((i) => i.id));
        setItems(kwItems);
        setSemantic((sem.items || []).filter((i) => !seen.has(i.id)));
        setActiveIndex(0);
      } catch {
        if (!cancelled) {
          setItems([]);
          setSemantic([]);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [query, open]);

  useEffect(() => {
    if (activeIndex >= flat.length) setActiveIndex(Math.max(0, flat.length - 1));
  }, [flat.length, activeIndex]);

  useEffect(() => {
    itemRefs.current[activeIndex]?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  if (!open) return null;

  function pick(item: LibraryItem) {
    onPick(item);
    onClose();
  }

  function handleInputKeyDown(e: ReactKeyboardEvent<HTMLInputElement>) {
    if (!flat.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((i) => (i + 1) % flat.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) => (i - 1 + flat.length) % flat.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      pick(flat[activeIndex]);
    }
  }

  function renderItem(item: LibraryItem, index: number, isSemantic = false) {
    const active = index === activeIndex;
    return (
      <button
        key={item.id}
        ref={(el) => { itemRefs.current[index] = el; }}
        type="button"
        role="option"
        aria-selected={active}
        onMouseMove={() => setActiveIndex(index)}
        onClick={() => pick(item)}
        className="w-full text-left px-4 py-3 flex items-center gap-3 transition-colors"
        style={{
          borderTop: '1px solid var(--hairline-soft)',
          background: active ? 'var(--surface)' : 'transparent',
          boxShadow: active ? 'inset 2px 0 0 var(--accent)' : 'none',
        }}
      >
        <div className="w-1.5 h-1.5 shrink-0" style={{ background: isSemantic ? 'var(--brand-tag)' : 'var(--brand-green)', borderRadius: 1 }} />
        <div className="flex-1 min-w-0">
          <div className="text-sm font-medium truncate" style={{ color: 'var(--ink)' }}>{item.title}</div>
          <div className="text-xs mt-0.5 truncate" style={{ color: 'var(--steel)' }}>{item.author} · {item.category || '待整理'} · {formatDate(item.created_at)}</div>
        </div>
        {isSemantic && (
          <span
            className="text-[10px] px-1.5 py-0.5 shrink-0 tracking-wider"
            style={{ color: 'var(--brand-tag)', border: '1px solid var(--hairline)', borderRadius: 'var(--radius-xs)' }}
          >
            语义
          </span>
        )}
        <ArrowRight className="w-3.5 h-3.5 shrink-0" style={{ color: active ? 'var(--ink)' : 'var(--stone)', opacity: active ? 1 : 0.6 }} />
      </button>
    );
  }

  function renderRecentItem(item: LibraryItem) {
    return (
      <button
        key={item.id}
        type="button"
        onClick={() => pick(item)}
        className="w-full text-left px-4 py-2.5 flex items-center gap-3 transition-colors hover:bg-[var(--surface)]"
      >
        <Clock className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--muted)' }} />
        <span className="flex-1 min-w-0 text-sm truncate" style={{ color: 'var(--ink)' }}>{item.title}</span>
        <span className="text-xs shrink-0" style={{ color: 'var(--stone)' }}>{formatDate(item.created_at)}</span>
      </button>
    );
  }

  const trimmed = query.trim();

  return (
    <div className="dialog-overlay fixed inset-0 z-50 flex items-start justify-center pt-24 px-4" style={{ background: 'rgba(36,31,23,0.42)', backdropFilter: 'blur(2px)' }} onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="全局搜索"
        className="dialog-card w-full max-w-xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
        style={{ background: 'var(--surface-elevated)', border: '1px solid var(--hairline)', borderRadius: 'var(--radius-sm)', boxShadow: 'rgba(36,31,23,0.18) 0 24px 64px' }}
      >
        <div className="flex items-center gap-3 px-5 py-4 border-b" style={{ borderColor: 'var(--hairline)' }}>
          <Search className="w-4 h-4" style={{ color: 'var(--steel)' }} />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded={flat.length > 0}
            aria-controls="gs-results"
            aria-autocomplete="list"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder="搜索收藏库（标题 / UP主 / 总结 / 标签）"
            className="flex-1 bg-transparent outline-none text-sm"
            style={{ color: 'var(--ink)' }}
          />
          <span className="kbd">ESC</span>
          <button type="button" onClick={onClose} aria-label="关闭搜索"><CloseIcon className="w-4 h-4" style={{ color: 'var(--steel)' }} /></button>
        </div>

        <div id="gs-results" role="listbox" aria-label="搜索结果" className="max-h-[50vh] overflow-y-auto">
          {!trimmed && (
            <div>
              <div className="px-5 pt-3 pb-1 kicker" style={{ color: 'var(--stone)' }}>
                最近收藏 · Recent
              </div>
              {recentLoading && (
                <div className="px-5 py-2 flex flex-col gap-2">
                  {[0, 1, 2].map((i) => <Skeleton key={i} className="h-8 w-full" />)}
                </div>
              )}
              {!recentLoading && recent.map(renderRecentItem)}
              {!recentLoading && !recent.length && (
                <div className="px-4 py-8 text-center text-sm" style={{ color: 'var(--steel)' }}>
                  输入关键词，搜索你已收藏的视频
                </div>
              )}
            </div>
          )}
          {trimmed.length === 1 && <div className="px-4 py-8 text-center text-sm" style={{ color: 'var(--steel)' }}>再输入至少 1 个字符即可开始搜索</div>}
          {trimmed.length >= 2 && !loading && !flat.length && <div className="px-4 py-8 text-center text-sm" style={{ color: 'var(--steel)' }}>没有匹配的收藏</div>}
          {loading && (
            <div className="px-4 py-3 flex flex-col gap-3">
              {[0, 1, 2].map((i) => (
                <div key={i} className="flex items-center gap-3">
                  <Skeleton className="w-2 h-2 rounded-full" />
                  <div className="flex-1 flex flex-col gap-1.5">
                    <Skeleton className="h-3.5 w-2/3" />
                    <Skeleton className="h-3 w-1/3" />
                  </div>
                </div>
              ))}
            </div>
          )}
          {items.map((item, i) => renderItem(item, i, false))}
          {semantic.map((item, i) => renderItem(item, items.length + i, true))}
        </div>

        <div className="flex items-center gap-4 px-5 py-2.5 border-t text-[11px]" style={{ borderColor: 'var(--hairline)', color: 'var(--stone)', background: 'var(--surface)' }}>
          <span className="flex items-center gap-1"><span className="kbd">↑</span><span className="kbd">↓</span> 选择</span>
          <span className="flex items-center gap-1"><span className="kbd">Enter</span> 打开</span>
          <span className="flex items-center gap-1"><span className="kbd">Esc</span> 关闭</span>
        </div>
      </div>
    </div>
  );
}
