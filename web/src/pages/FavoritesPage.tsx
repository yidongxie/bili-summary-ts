import { useEffect, useMemo, useRef, useState } from 'react';
import { Search, BookOpen, Trash2, CheckSquare, Square, RefreshCw, Tags, Layers } from 'lucide-react';
import {
  getLibrary,
  getLibraryItem,
  deleteLibrary,
  fetchAndDownload,
  getObsidianPayload,
  reindexLibrary,
  bulkAddTags,
  bulkRemoveTags,
  bulkSetCategory,
  bulkDeleteLibrary,
  downloadBulkExport,
  getThemes,
  createThemeApi,
  classifyItemApi,
  reindexEmbeddings,
  type LibraryItem,
  type AppConfig,
  type Theme,
} from '@/lib/api';
import { formatDate } from '@/lib/format';
import { TagManagerModal } from '@/components/modals/TagManagerModal';
import { ObsidianExportModal } from '@/components/modals/ObsidianExportModal';
import { DownloadModal } from '@/components/modals/DownloadModal';
import { ConfirmModal } from '@/components/modals/ConfirmModal';
import { PromptModal } from '@/components/modals/PromptModal';
import { ThemeDetailModal } from '@/components/modals/ThemeDetailModal';
import { Skeleton } from '@/components/ui';

interface FavoritesPageProps {
  isLoggedIn: boolean;
  config: AppConfig;
  refreshKey: number;
  bumpRefreshKey: () => void;
  initialOpenId?: string | null;
  onConsumedInitialOpen?: () => void;
  onShowToast: (msg: string, type: 'ok' | 'error' | 'info') => void;
  onOpenItem?: (item: LibraryItem) => void;
}

const inputBoxStyle: React.CSSProperties = {
  background: 'var(--surface-elevated)',
  border: '1px solid var(--hairline)',
  borderRadius: 'var(--radius-xs)',
};

const selectStyle: React.CSSProperties = {
  background: 'var(--surface-elevated)',
  border: '1px solid var(--hairline)',
  borderRadius: 'var(--radius-xs)',
  padding: '0.5rem 2rem 0.5rem 0.75rem',
  fontSize: 12,
  color: 'var(--ink)',
  outline: 'none',
  appearance: 'none',
  backgroundImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%23b23a22' stroke-width='2'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E")`,
  backgroundRepeat: 'no-repeat',
  backgroundPosition: 'right 0.6rem center',
  cursor: 'pointer',
};

const cardStyle: React.CSSProperties = {
  background: 'var(--surface-elevated)',
  border: '1px solid var(--hairline)',
  borderRadius: 'var(--radius-sm)',
};

function normalizeCoverUrl(pic?: string): string {
  const raw = String(pic || '').trim();
  if (!raw) return '';
  if (raw.startsWith('//')) return 'https:' + raw;
  if (raw.startsWith('http://')) return 'https://' + raw.slice('http://'.length);
  return raw;
}

function titleInitial(title?: string): string {
  return String(title || '学').trim().slice(0, 1).toUpperCase() || '学';
}

function highlightText(text: string, query: string) {
  const terms = query.trim().split(/\s+/).filter(Boolean).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!terms.length || !text) return text;
  const re = new RegExp(`(${terms.join('|')})`, 'ig');
  const parts = String(text).split(re);
  return parts.map((p, i) => (i % 2 === 1 ? <mark key={i} className="search-hit">{p}</mark> : p));
}

function CoverFallback({ item }: { item: LibraryItem }) {
  return (
    <div
      className="w-full h-full flex flex-col justify-between p-3"
      style={{
        background:
          'var(--surface)',
      }}
    >
      <div className="flex items-center gap-2">
        <div
          className="w-9 h-9 flex items-center justify-center text-base font-semibold"
          style={{ background: 'var(--canvas)', color: 'var(--accent)', border: '1px solid var(--hairline)', borderRadius: 'var(--radius-xs)', fontFamily: 'var(--font-serif)' }}
        >
          {titleInitial(item.title)}
        </div>
        <div className="text-[10.5px] tracking-wider uppercase" style={{ color: 'var(--steel)' }}>
          {item.category || '视频封面'}
        </div>
      </div>
      <div className="serif text-[15px] font-semibold line-clamp-2 leading-snug" style={{ color: 'var(--ink)' }}>
        {item.title || '未命名内容'}
      </div>
    </div>
  );
}

export function FavoritesPage({
  isLoggedIn,
  config,
  refreshKey,
  bumpRefreshKey,
  initialOpenId,
  onConsumedInitialOpen,
  onShowToast,
  onOpenItem,
}: FavoritesPageProps) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('');
  const [tag, setTag] = useState('');
  const [sort, setSort] = useState('updated_desc');
  const [items, setItems] = useState<LibraryItem[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const pageSize = 20;
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [tagManagerOpen, setTagManagerOpen] = useState(false);
  const [downloadTarget, setDownloadTarget] = useState<{ kind: 'bilibili' | 'xiaoyuzhou'; bvid?: string; urlOrId?: string; title?: string } | null>(null);
  const requestSeq = useRef(0);
  // Obsidian export state — see handleObsidian() for the flow.
  const [obsidianModal, setObsidianModal] = useState<{
    md: string;
    uri: string;
    filePath: string;
    copied: boolean;
  } | null>(null);
  const [confirmState, setConfirmState] = useState<{ title: string; message: string; confirmLabel?: string; danger?: boolean; onConfirm: () => void } | null>(null);
  const [promptState, setPromptState] = useState<{ title: string; label?: string; defaultValue?: string; placeholder?: string; confirmLabel?: string; onConfirm: (v: string) => void } | null>(null);
  const [viewMode, setViewMode] = useState<'videos' | 'themes'>('videos');
  const [themes, setThemes] = useState<Theme[]>([]);
  const [themesLoading, setThemesLoading] = useState(false);
  const [openThemeId, setOpenThemeId] = useState<string | null>(null);

  async function reloadThemes() {
    setThemesLoading(true);
    try {
      const d = await getThemes();
      setThemes(d.themes || []);
    } catch {
      setThemes([]);
    } finally {
      setThemesLoading(false);
    }
  }

  async function handleClassify(itemId: string) {
    try {
      const d = await classifyItemApi(itemId);
      onShowToast(`已归入主题「${d.themeName}」${d.created ? '（新建）' : ''}`, 'ok');
      if (viewMode === 'themes') reloadThemes();
    } catch (err: any) {
      onShowToast('归类失败：' + (err?.message || ''), 'error');
    }
  }

  function handleCreateTheme() {
    setPromptState({
      title: '新建主题',
      label: '输入主题名称（如「AI」「学习方法」）',
      placeholder: '例如：深度学习',
      confirmLabel: '创建',
      onConfirm: async (raw) => {
        try {
          await createThemeApi(raw);
          await reloadThemes();
          onShowToast('主题已创建', 'ok');
        } catch (err: any) {
          onShowToast('创建失败：' + (err?.message || ''), 'error');
        }
      },
    });
  }

  useEffect(() => {
    if (viewMode === 'themes' && isLoggedIn) reloadThemes();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewMode, isLoggedIn, refreshKey]);

  const reload = useMemo(
    () => async (q: string, cat: string, t: string, nextPage = 1, nextSort = sort) => {
      const seq = ++requestSeq.current;
      setLoading(true);
      setLoadError('');
      try {
        const data = await getLibrary({ q, category: cat, tag: t, page: nextPage, page_size: pageSize, sort: nextSort });
        if (seq !== requestSeq.current) return;
        setItems(data.items || []);
        setCategories(data.categories || []);
        setTags(data.tags || []);
        setTotal(data.total || 0);
        setPage(data.page || nextPage);
        setSelectedIds((ids) => ids.filter((id) => (data.items || []).some((item) => item.id === id)));
      } catch (err: any) {
        if (seq !== requestSeq.current) return;
        // Keep the real error visible — an empty list here means "failed to
        // load", not "you have no favorites yet".
        setItems([]);
        setTotal(0);
        setLoadError(err?.message || '网络异常，请稍后重试');
      } finally {
        if (seq === requestSeq.current) setLoading(false);
      }
    },
    [sort],
  );

  useEffect(() => {
    if (!isLoggedIn) {
      setItems([]);
      setCategories([]);
      setTags([]);
      return;
    }
    reload(query.trim(), category, tag, page, sort);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoggedIn, refreshKey]);

  // If parent navigated us here with a specific item to focus on, fetch it.
  useEffect(() => {
    if (!initialOpenId) return;
    let cancelled = false;
    getLibraryItem(initialOpenId)
      .then((data) => {
        if (!cancelled && data?.item && onOpenItem) onOpenItem(data.item);
      })
      .catch(() => {})
      .finally(() => {
        onConsumedInitialOpen?.();
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialOpenId]);

  async function handleSearch() {
    await reload(query.trim(), category, tag, 1, sort);
  }

  async function handlePage(nextPage: number) {
    await reload(query.trim(), category, tag, nextPage, sort);
  }

  async function applyFilter(nextCategory = category, nextTag = tag, nextSort = sort) {
    setCategory(nextCategory);
    setTag(nextTag);
    setSort(nextSort);
    await reload(query.trim(), nextCategory, nextTag, 1, nextSort);
  }

  async function resetFilters() {
    setQuery('');
    setCategory('');
    setTag('');
    setSort('updated_desc');
    await reload('', '', '', 1, 'updated_desc');
  }

  async function handleOpen(id: string) {
    try {
      const data = await getLibraryItem(id);
      if (data?.item && onOpenItem) onOpenItem(data.item);
    } catch (err: any) {
      onShowToast('打开失败：' + (err.message || ''), 'error');
    }
  }

  function handleDelete(id: string) {
    setConfirmState({
      title: '删除收藏',
      message: '确定删除这条收藏吗？此操作不可撤销。',
      confirmLabel: '删除',
      danger: true,
      onConfirm: async () => {
        try {
          await deleteLibrary(id);
          bumpRefreshKey();
          onShowToast('已删除', 'ok');
        } catch (err: any) {
          onShowToast('删除失败：' + (err.message || ''), 'error');
        }
      },
    });
  }

  function toggleSelect(id: string) {
    setSelectedIds((ids) => ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);
  }

  function selectCurrentPage() {
    setSelectedIds(items.map((item) => item.id));
  }

  async function refreshAfterBulk(msg: string) {
    setSelectedIds([]);
    await reload(query.trim(), category, tag, page, sort);
    bumpRefreshKey();
    onShowToast(msg, 'ok');
  }

  async function handleReindex() {
    try {
      const data = await reindexLibrary();
      onShowToast(`已重建 ${data.indexed || 0} 条索引`, 'ok');
    } catch (err: any) {
      onShowToast('重建索引失败：' + (err.message || ''), 'error');
    }
  }

  async function handleReindexEmbeddings() {
    try {
      const data = await reindexEmbeddings();
      onShowToast(`已为 ${data.total || 0} 条收藏生成语义索引`, 'ok');
    } catch (err: any) {
      onShowToast('生成失败：' + (err.message || ''), 'error');
    }
  }

  function parseTagInput(raw: string) {
    return raw.split(/[,，\s#]+/).map((s) => s.trim()).filter(Boolean);
  }

  function handleBulkAddTags() {
    setPromptState({
      title: '添加标签',
      label: '输入要添加的标签，多个用空格或逗号分隔',
      placeholder: '例如：AI 效率',
      confirmLabel: '添加',
      onConfirm: async (raw) => {
        try {
          const data = await bulkAddTags({ ids: selectedIds, tags: parseTagInput(raw) });
          await refreshAfterBulk(`已更新 ${data.changed || 0} 条收藏`);
        } catch (err: any) {
          onShowToast('批量添加标签失败：' + (err.message || ''), 'error');
        }
      },
    });
  }

  function handleBulkRemoveTags() {
    setPromptState({
      title: '移除标签',
      label: '输入要移除的标签，多个用空格或逗号分隔',
      placeholder: '例如：AI 效率',
      confirmLabel: '移除',
      onConfirm: async (raw) => {
        try {
          const data = await bulkRemoveTags({ ids: selectedIds, tags: parseTagInput(raw) });
          await refreshAfterBulk(`已更新 ${data.changed || 0} 条收藏`);
        } catch (err: any) {
          onShowToast('批量移除标签失败：' + (err.message || ''), 'error');
        }
      },
    });
  }

  function handleBulkCategory() {
    setPromptState({
      title: '修改分类',
      label: '输入新的分类名称',
      defaultValue: category || '待整理',
      confirmLabel: '修改',
      onConfirm: async (raw) => {
        try {
          const data = await bulkSetCategory({ ids: selectedIds, category: raw || '待整理' });
          await refreshAfterBulk(`已更新 ${data.changed || 0} 条收藏`);
        } catch (err: any) {
          onShowToast('批量修改分类失败：' + (err.message || ''), 'error');
        }
      },
    });
  }

  function handleBulkDelete() {
    setConfirmState({
      title: '批量删除',
      message: `确定删除选中的 ${selectedIds.length} 条收藏吗？此操作不可撤销。`,
      confirmLabel: '删除',
      danger: true,
      onConfirm: async () => {
        try {
          const data = await bulkDeleteLibrary({ ids: selectedIds });
          await refreshAfterBulk(`已删除 ${data.changed || 0} 条收藏`);
        } catch (err: any) {
          onShowToast('批量删除失败：' + (err.message || ''), 'error');
        }
      },
    });
  }

  async function handleBulkExport(kind: 'markdown' | 'json') {
    try {
      await downloadBulkExport(kind, selectedIds);
      onShowToast('已开始下载', 'ok');
    } catch (err: any) {
      onShowToast('批量导出失败：' + (err.message || ''), 'error');
    }
  }

  async function handleObsidian(id: string) {
    // We *never* try to stuff the markdown into the obsidian:// URI's
    // `content=` param. Windows shell silently truncates URIs around 2KB,
    // and any non-ASCII content (Chinese summaries) inflates 3× under URI
    // encoding, so even a "short" Chinese note can lose its body.
    //
    // Reliable flow instead:
    //   1. Copy markdown to clipboard.
    //   2. Open obsidian://new with vault + name only — creates an empty note.
    //   3. Show a persistent banner telling the user to Ctrl+V inside Obsidian.
    try {
      const data = await getObsidianPayload(id);
      if (!data.success) throw new Error(data.error || '加载笔记失败');
      const md = data.markdown || '';
      const vault = (config.obsidian_vault_name || data.vault_name || '').trim();
      const filePath = data.relative_path || data.name || '';

      let copied = false;
      try {
        await navigator.clipboard.writeText(md);
        copied = true;
      } catch {
        // navigator.clipboard can fail under non-https origins (e.g. raw IP
        // access without https). We surface that explicitly below.
      }

      const params: string[] = [];
      if (vault) params.push('vault=' + encodeURIComponent(vault));
      params.push('name=' + encodeURIComponent(filePath));
      params.push('content=' + encodeURIComponent(md));
      const uri = 'obsidian://new?' + params.join('&');

      setObsidianModal({ md, uri, filePath, copied });
      window.location.href = uri;
    } catch (err: any) {
      onShowToast('唤起 Obsidian 失败：' + (err.message || ''), 'error');
    }
  }

  return (
    <div className="flex flex-col h-full overflow-y-auto px-4 sm:px-8 py-6 sm:py-8">
      <div className="mb-7">
        <span className="kicker" style={{ color: 'var(--accent)' }}>藏书 · Library</span>
        <h2 className="serif-display text-[26px] mt-1.5" style={{ color: 'var(--ink)' }}>
          收藏库
        </h2>
        <p className="text-[13px] mt-2" style={{ color: 'var(--stone)' }}>
          搜索、筛选、打开和导出你的学习资料。
        </p>
        <div className="flex items-stretch gap-6 mt-4 border-b" style={{ borderColor: 'var(--hairline)' }}>
          {([['videos', '视频', 'Videos'], ['themes', '主题', 'Themes']] as const).map(([key, label, en], i) => {
            const active = viewMode === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setViewMode(key)}
                aria-current={active ? 'page' : undefined}
                className="flex items-center gap-1.5 pb-2.5 text-[13px] transition-colors"
                style={{
                  color: active ? 'var(--ink)' : 'var(--stone)',
                  fontWeight: active ? 600 : 400,
                  borderBottom: `2px solid ${active ? 'var(--accent)' : 'transparent'}`,
                  marginBottom: -1,
                }}
              >
                <span className="folio" style={{ color: active ? 'var(--accent)' : 'var(--muted)' }}>{String(i + 1).padStart(2, '0')}</span>
                {label}
                <span className="kicker" style={{ fontSize: 9.5, color: 'var(--muted)' }}>{en}</span>
              </button>
            );
          })}
        </div>
      </div>

      {viewMode === 'themes' ? (
        <div className="max-w-5xl">
          <div className="flex items-center gap-2 mb-4">
            <button type="button" onClick={handleCreateTheme} className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium tracking-wide" style={{ background: 'var(--primary)', color: 'var(--on-primary)', border: '1px solid var(--primary)', borderRadius: 'var(--radius-xs)' }}>
              <Layers className="w-3.5 h-3.5" /> 新建主题
            </button>
          </div>
          {themesLoading ? (
            <div className="flex items-center justify-center py-16" style={{ border: '1px solid var(--hairline-soft)', borderRadius: 'var(--radius-sm)' }}><div className="bs-spinner" /></div>
          ) : themes.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 px-5" style={{ border: '1px dashed var(--hairline)', borderRadius: 'var(--radius-sm)' }}>
              <Layers className="w-8 h-8 mb-3" style={{ color: 'var(--muted)' }} strokeWidth={1.4} />
              <p className="text-sm text-center leading-relaxed" style={{ color: 'var(--stone)' }}>还没有主题。点「新建主题」创建，或在视频视图点「归类」让 AI 自动分组。</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
              {themes.map((th) => (
                <button key={th.id} type="button" onClick={() => setOpenThemeId(th.id)} className="p-4 flex flex-col gap-2 text-left transition-colors hover:border-[var(--accent)]" style={cardStyle}>
                  <div className="flex items-center gap-2">
                    <Layers className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />
                    <span className="serif-display text-[15px] truncate" style={{ color: 'var(--ink)' }}>{th.name}</span>
                  </div>
                  <div className="kicker" style={{ color: 'var(--muted)' }}>{th.item_count} 个视频</div>
                  {th.description && <div className="text-xs line-clamp-2 leading-relaxed" style={{ color: 'var(--steel)' }}>{th.description}</div>}
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <>
      {/* Search + filters */}
      <div className="flex items-center gap-3 max-w-5xl flex-wrap">
        <div
          className="flex-1 min-w-[260px] flex items-center gap-2 px-4 py-2.5"
          style={inputBoxStyle}
        >
          <Search className="w-4 h-4 shrink-0" style={{ color: 'var(--muted)' }} />
          <input
            type="text"
            placeholder="搜索标题、UP主、总结、标签"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleSearch();
            }}
            className="flex-1 bg-transparent text-sm"
            style={{ color: 'var(--ink)' }}
          />
        </div>

        <select
          value={sort}
          onChange={(e) => applyFilter(category, tag, e.target.value)}
          style={selectStyle}
          aria-label="排序方式"
        >
          <option value="updated_desc">最近更新</option>
          <option value="updated_asc">最早更新</option>
          <option value="title_asc">标题 A-Z</option>
          <option value="duration_desc">时长最长</option>
        </select>

        <button
          type="button"
          onClick={handleSearch}
          className="px-5 py-2.5 text-sm font-medium tracking-wide transition-colors"
          style={{
            background: 'var(--primary)',
            color: 'var(--on-primary)',
            borderRadius: 'var(--radius-xs)',
            border: '1px solid var(--primary)',
          }}
        >
          搜索
        </button>
      </div>

      <div className="max-w-5xl mt-4 flex flex-col gap-2.5">
        {categories.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="kicker w-10" style={{ color: 'var(--muted)' }}>分类</span>
            {categories.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => applyFilter(category === c ? '' : c, tag, sort)}
                className="text-[11px] px-2.5 py-1 transition-colors"
                style={{
                  background: category === c ? 'var(--primary)' : 'transparent',
                  color: category === c ? 'var(--on-primary)' : 'var(--steel)',
                  border: `1px solid ${category === c ? 'var(--primary)' : 'var(--hairline)'}`,
                  borderRadius: 'var(--radius-xs)',
                  fontWeight: category === c ? 600 : 500,
                }}
              >
                {c}{category === c ? ' ×' : ''}
              </button>
            ))}
          </div>
        )}
        {tags.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="kicker w-10" style={{ color: 'var(--muted)' }}>标签</span>
            {tags.slice(0, 18).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => applyFilter(category, tag === t ? '' : t, sort)}
                className="text-[11px] px-2.5 py-1 transition-colors"
                style={{
                  background: tag === t ? 'var(--primary)' : 'transparent',
                  color: tag === t ? 'var(--on-primary)' : 'var(--steel)',
                  border: `1px solid ${tag === t ? 'var(--primary)' : 'var(--hairline)'}`,
                  borderRadius: 'var(--radius-xs)',
                  fontWeight: tag === t ? 600 : 500,
                }}
              >
                #{t}{tag === t ? ' ×' : ''}
              </button>
            ))}
            {(query || category || tag || sort !== 'updated_desc') && (
              <button type="button" onClick={resetFilters} className="text-[11px] px-2.5 py-1 transition-colors hover:underline underline-offset-4" style={{ color: 'var(--brand-error)', background: 'transparent', border: '1px solid rgba(168,52,44,0.25)', borderRadius: 'var(--radius-xs)' }}>
                重置筛选
              </button>
            )}
          </div>
        )}
      </div>

      {isLoggedIn && (
        <div className="max-w-5xl mt-4 flex flex-wrap items-center gap-2 text-xs">
          <button type="button" onClick={handleReindex} className="flex items-center gap-1 px-2.5 py-1 transition-colors" style={{ background: 'transparent', color: 'var(--brand-tag)', border: '1px solid var(--hairline)', borderRadius: 'var(--radius-xs)' }}>
            <RefreshCw className="w-3 h-3" /> 重建索引
          </button>
          <button type="button" onClick={handleReindexEmbeddings} className="flex items-center gap-1 px-2.5 py-1 transition-colors" style={{ background: 'transparent', color: 'var(--brand-tag)', border: '1px solid var(--hairline)', borderRadius: 'var(--radius-xs)' }}>
            <RefreshCw className="w-3 h-3" /> 重建语义索引
          </button>
          <button type="button" onClick={() => setTagManagerOpen(true)} className="flex items-center gap-1 px-2.5 py-1 transition-colors" style={{ background: 'transparent', color: 'var(--brand-tag)', border: '1px solid var(--hairline)', borderRadius: 'var(--radius-xs)' }}>
            <Tags className="w-3 h-3" /> 标签管理
          </button>
          {selectedIds.length > 0 && (
            <div className="flex flex-wrap items-center gap-3 px-3 py-2" style={{ background: 'var(--surface)', border: '1px solid var(--hairline)', borderLeft: '2px solid var(--accent)', color: 'var(--brand-tag)' }}>
              <span className="font-semibold" style={{ color: 'var(--ink)' }}>已选择 {selectedIds.length} 条</span>
              <button type="button" onClick={selectCurrentPage} className="hover:underline underline-offset-4">全选本页</button>
              <button type="button" onClick={() => setSelectedIds([])} className="hover:underline underline-offset-4">清空</button>
              <button type="button" onClick={handleBulkAddTags} className="hover:underline underline-offset-4">加标签</button>
              <button type="button" onClick={handleBulkRemoveTags} className="hover:underline underline-offset-4">移除标签</button>
              <button type="button" onClick={handleBulkCategory} className="hover:underline underline-offset-4">改分类</button>
              <button type="button" onClick={() => handleBulkExport('markdown')} className="hover:underline underline-offset-4">导出 MD</button>
              <button type="button" onClick={() => handleBulkExport('json')} className="hover:underline underline-offset-4">导出 JSON</button>
              <button type="button" onClick={handleBulkDelete} style={{ color: 'var(--brand-error)' }} className="hover:underline underline-offset-4">删除</button>
            </div>
          )}
        </div>
      )}

      {/* Cards / empty */}
      <div className="max-w-5xl mt-5">
        {!isLoggedIn ? (
          <div
            className="flex flex-col items-center justify-center py-16"
            style={{
              border: '1px dashed var(--hairline)',
              borderRadius: 'var(--radius-sm)',
            }}
          >
            <BookOpen className="w-9 h-9 mb-3" strokeWidth={1.4} style={{ color: 'var(--muted)' }} />
            <p className="serif text-[15px] text-center leading-relaxed" style={{ color: 'var(--stone)' }}>
              请先登录后查看你的收藏。
            </p>
          </div>
        ) : loading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="p-4 flex flex-col gap-3" style={cardStyle}>
                <div className="flex items-center gap-2">
                  <Skeleton className="w-2 h-2" />
                  <Skeleton className="h-4 flex-1" />
                </div>
                <Skeleton className="h-3 w-4/5" />
                <Skeleton className="h-3 w-3/5" />
                <div className="flex items-center gap-2 mt-1">
                  <Skeleton className="h-5 w-14" />
                  <Skeleton className="h-5 w-10" />
                </div>
              </div>
            ))}
          </div>
        ) : loadError ? (
          <div
            className="flex flex-col items-center justify-center py-16 gap-4"
            style={{
              border: '1px dashed rgba(168,52,44,0.4)',
              borderRadius: 'var(--radius-sm)',
            }}
          >
            <p className="serif text-[15px] text-center leading-relaxed" style={{ color: 'var(--brand-error)' }}>
              收藏加载失败：{loadError}
            </p>
            <button
              type="button"
              onClick={() => reload(query.trim(), category, tag, page, sort)}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium tracking-wide transition-colors"
              style={{ background: 'transparent', color: 'var(--brand-tag)', border: '1px solid var(--hairline)', borderRadius: 'var(--radius-xs)' }}
            >
              <RefreshCw className="w-3 h-3" /> 重试
            </button>
          </div>
        ) : !items.length ? (
          <div
            className="flex flex-col items-center justify-center py-16"
            style={{
              border: '1px dashed var(--hairline)',
              borderRadius: 'var(--radius-sm)',
            }}
          >
            <BookOpen className="w-9 h-9 mb-3" strokeWidth={1.4} style={{ color: 'var(--muted)' }} />
            <p className="serif text-[15px] text-center leading-relaxed" style={{ color: 'var(--stone)' }}>
              还没有收藏。先总结一个视频，然后
              <br />
              保存到收藏库。
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {items.map((item) => (
              <article
                key={item.id}
                className="p-4 flex flex-col gap-3 relative transition-colors"
                style={{ ...cardStyle, borderColor: selectedIds.includes(item.id) ? 'var(--accent)' : 'var(--hairline)' }}
              >
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); toggleSelect(item.id); }}
                  className="absolute top-3 right-3 p-1 z-10 transition-colors"
                  style={{
                    background: selectedIds.includes(item.id) ? 'var(--primary)' : 'var(--surface-elevated)',
                    color: selectedIds.includes(item.id) ? 'var(--on-primary)' : 'var(--stone)',
                    border: '1px solid var(--hairline)',
                    borderRadius: 'var(--radius-xs)',
                  }}
                  title="选择"
                >
                  {selectedIds.includes(item.id) ? <CheckSquare className="w-4 h-4" /> : <Square className="w-4 h-4" />}
                </button>
                <div className="w-full h-28 overflow-hidden relative" style={{ background: 'var(--surface)', borderRadius: 'var(--radius-xs)' }}>
                  <CoverFallback item={item} />
                  {normalizeCoverUrl(item.pic) ? (
                    <img
                      src={normalizeCoverUrl(item.pic)}
                      alt=""
                      loading="lazy"
                      referrerPolicy="no-referrer"
                      className="absolute inset-0 w-full h-full object-cover"
                      onError={(e) => {
                        e.currentTarget.style.display = 'none';
                      }}
                    />
                  ) : null}
                </div>
                <h3
                  className="serif text-[15px] leading-snug line-clamp-2"
                  style={{ color: 'var(--ink)' }}
                >
                  {highlightText(item.title, query)}
                </h3>
                <div className="flex flex-wrap gap-1.5 kicker" style={{ color: 'var(--stone)' }}>
                  <span>{item.author}</span>
                  <span style={{ color: 'var(--hairline)' }}>/</span>
                  <span>{item.category || '待整理'}</span>
                  <span style={{ color: 'var(--hairline)' }}>/</span>
                  <span style={{ color: 'var(--muted)' }}>{formatDate(item.created_at)}</span>
                </div>
                {item.tags && item.tags.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {item.tags.map((t) => (
                      <span
                        key={t}
                        className="text-[10px] px-1.5 py-0.5"
                        style={{
                          background: 'transparent',
                          color: 'var(--brand-tag)',
                          border: '1px solid var(--hairline)',
                          borderRadius: 'var(--radius-xs)',
                        }}
                      >
                        #{t}
                      </span>
                    ))}
                  </div>
                )}
                {(item.snippet || item.summary) && (
                  <p className="text-xs line-clamp-2 leading-relaxed" style={{ color: 'var(--steel)' }}>
                    {highlightText((item.snippet || item.summary).replace(/<\/?mark>/g, '').replace(/[#>*`_\-]/g, '').slice(0, 140), query)}…
                  </p>
                )}
                <div className="flex flex-wrap gap-1.5 mt-auto pt-2 text-[11px]">
                  <button
                    type="button"
                    onClick={() => handleOpen(item.id)}
                    className="px-2.5 py-1 font-medium tracking-wide transition-colors"
                    style={{
                      background: 'var(--primary)',
                      color: 'var(--on-primary)',
                      border: '1px solid var(--primary)',
                      borderRadius: 'var(--radius-xs)',
                    }}
                  >
                    打开
                  </button>
                  <button
                    type="button"
                    onClick={() => handleClassify(item.id)}
                    className="px-2.5 py-1 font-medium transition-colors"
                    style={{
                      background: 'transparent',
                      color: 'var(--brand-tag)',
                      border: '1px solid var(--hairline)',
                      borderRadius: 'var(--radius-xs)',
                    }}
                  >
                    归类
                  </button>
                  <button
                    type="button"
                    onClick={() => fetchAndDownload('/api/export/' + item.id + '.pdf')}
                    className="px-2.5 py-1 transition-colors"
                    style={{
                      background: 'transparent',
                      color: 'var(--steel)',
                      border: '1px solid var(--hairline)',
                      borderRadius: 'var(--radius-xs)',
                    }}
                  >
                    PDF
                  </button>
                  <button
                    type="button"
                    onClick={() => fetchAndDownload('/api/export/' + item.id + '.md')}
                    className="px-2.5 py-1 transition-colors"
                    style={{
                      background: 'transparent',
                      color: 'var(--steel)',
                      border: '1px solid var(--hairline)',
                      borderRadius: 'var(--radius-xs)',
                    }}
                  >
                    Markdown
                  </button>
                  <button
                    type="button"
                    onClick={() => handleObsidian(item.id)}
                    className="px-2.5 py-1 font-medium transition-colors"
                    style={{
                      background: 'transparent',
                      color: 'var(--brand-tag)',
                      border: '1px solid var(--hairline)',
                      borderRadius: 'var(--radius-xs)',
                    }}
                  >
                    Obsidian
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(item.id)}
                    className="px-2 py-1 transition-colors ml-auto"
                    style={{
                      background: 'transparent',
                      color: 'var(--brand-error)',
                      border: '1px solid rgba(168,52,44,0.2)',
                      borderRadius: 'var(--radius-xs)',
                    }}
                    title="删除"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
      </div>

      {isLoggedIn && total > pageSize && (
        <div className="max-w-5xl mt-5 flex items-center justify-center gap-3 text-xs" style={{ color: 'var(--steel)' }}>
          <button
            type="button"
            disabled={page <= 1 || loading}
            onClick={() => handlePage(page - 1)}
            className="px-3 py-1.5 font-medium disabled:opacity-50 transition-colors"
            style={{ background: 'transparent', border: '1px solid var(--hairline)', borderRadius: 'var(--radius-xs)' }}
          >
            上一页
          </button>
          <span className="kicker" style={{ color: 'var(--muted)' }}>
            第 {page} / {Math.max(1, Math.ceil(total / pageSize))} 页 · 共 {total} 条
          </span>
          <button
            type="button"
            disabled={page >= Math.ceil(total / pageSize) || loading}
            onClick={() => handlePage(page + 1)}
            className="px-3 py-1.5 font-medium disabled:opacity-50 transition-colors"
            style={{ background: 'transparent', border: '1px solid var(--hairline)', borderRadius: 'var(--radius-xs)' }}
          >
            下一页
          </button>
        </div>
      )}
        </>
      )}

      {/* Obsidian export modal — persistent banner so the user can re-copy
          if Obsidian was already open and didn't grab focus, and the URI
          can be re-clicked if the OS scheme handler missed the first time. */}
      {tagManagerOpen && (
        <TagManagerModal
          tags={tags}
          onClose={() => setTagManagerOpen(false)}
          onRefresh={() => reload(query.trim(), category, tag, page, sort)}
          onShowToast={onShowToast}
        />
      )}

      {obsidianModal && (
        <ObsidianExportModal
          state={obsidianModal}
          onClose={() => setObsidianModal(null)}
          onShowToast={onShowToast}
        />
      )}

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

      <ConfirmModal
        open={!!confirmState}
        title={confirmState?.title || ''}
        message={confirmState?.message || ''}
        confirmLabel={confirmState?.confirmLabel}
        danger={confirmState?.danger}
        onConfirm={() => confirmState?.onConfirm()}
        onClose={() => setConfirmState(null)}
      />

      <PromptModal
        open={!!promptState}
        title={promptState?.title || ''}
        label={promptState?.label}
        defaultValue={promptState?.defaultValue}
        placeholder={promptState?.placeholder}
        confirmLabel={promptState?.confirmLabel}
        onConfirm={(v) => promptState?.onConfirm(v)}
        onClose={() => setPromptState(null)}
      />

      {openThemeId && (
        <ThemeDetailModal
          themeId={openThemeId}
          onClose={() => setOpenThemeId(null)}
          onShowToast={onShowToast}
          onChanged={reloadThemes}
        />
      )}
    </div>
  );
}

// TagManagerModal and ObsidianExportModal are now in
// web/src/components/modals/ — imported at the top of this file.
