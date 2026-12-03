import { useEffect, useState } from 'react';
import { BookOpen, CheckCircle2, Plus, Brain, HelpCircle, Loader2 } from 'lucide-react';
import {
  getPaths,
  createPathApi,
  addPathItem,
  completePathItem,
  getDueReviews,
  answerReview,
  generateQuiz,
  getLibrary,
  type LearningPath,
  type ReviewItem,
  type LibraryItem,
  type Quiz,
} from '@/lib/api';

interface LearningPageProps {
  isLoggedIn: boolean;
  onShowToast: (msg: string, type: 'ok' | 'error' | 'info') => void;
}

const fieldStyle: React.CSSProperties = {
  background: 'var(--surface-elevated)',
  border: '1px solid var(--hairline)',
  borderRadius: 'var(--radius-xs)',
  color: 'var(--ink)',
};

export function LearningPage({ isLoggedIn, onShowToast }: LearningPageProps) {
  const [tab, setTab] = useState<'paths' | 'review' | 'quiz'>('paths');
  const [paths, setPaths] = useState<LearningPath[]>([]);
  const [reviews, setReviews] = useState<ReviewItem[]>([]);
  const [library, setLibrary] = useState<LibraryItem[]>([]);
  const [selectedPath, setSelectedPath] = useState('');
  const [selectedItem, setSelectedItem] = useState('');
  const [quiz, setQuiz] = useState<Quiz | null>(null);
  const [loading, setLoading] = useState(false);

  async function reload() {
    if (!isLoggedIn) return;
    const [pathData, reviewData, libData] = await Promise.all([
      getPaths(),
      getDueReviews(),
      getLibrary({ page_size: 100 }),
    ]);
    setPaths(pathData.paths || []);
    setReviews(reviewData.items || []);
    setLibrary(libData.items || []);
    if (!selectedPath && pathData.paths?.[0]) setSelectedPath(pathData.paths[0].id);
    if (!selectedItem && libData.items?.[0]) setSelectedItem(libData.items[0].id);
  }

  useEffect(() => {
    reload().catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoggedIn]);

  async function createPath() {
    const title = window.prompt('学习路径名称', '新的学习路径');
    if (!title) return;
    try {
      await createPathApi({ title });
      await reload();
      onShowToast('已创建学习路径', 'ok');
    } catch (err: any) {
      onShowToast('创建失败：' + (err.message || ''), 'error');
    }
  }

  async function addItem() {
    if (!selectedPath || !selectedItem) return;
    try {
      await addPathItem(selectedPath, selectedItem);
      await reload();
      onShowToast('已加入学习路径', 'ok');
    } catch (err: any) {
      onShowToast('添加失败：' + (err.message || ''), 'error');
    }
  }

  async function toggleComplete(pathId: string, itemId: string, done: boolean) {
    try {
      await completePathItem(pathId, itemId, !done);
      await reload();
    } catch (err: any) {
      onShowToast('更新进度失败：' + (err.message || ''), 'error');
    }
  }

  async function gradeReview(id: string, quality: number) {
    try {
      await answerReview(id, quality);
      await reload();
      onShowToast('已安排下一次复习', 'ok');
    } catch (err: any) {
      onShowToast('提交复习失败：' + (err.message || ''), 'error');
    }
  }

  async function makeQuiz() {
    if (!selectedItem) return;
    setLoading(true);
    try {
      const data = await generateQuiz(selectedItem);
      setQuiz(data.quiz);
      onShowToast('测验已生成', 'ok');
    } catch (err: any) {
      onShowToast('生成测验失败：' + (err.message || ''), 'error');
    } finally {
      setLoading(false);
    }
  }

  if (!isLoggedIn) {
    return (
      <div className="px-6 py-20 text-center">
        <BookOpen className="w-8 h-8 mx-auto" style={{ color: 'var(--muted)' }} />
        <h2 className="serif-display text-xl mt-4" style={{ color: 'var(--ink)' }}>请先登录</h2>
        <p className="text-sm mt-2" style={{ color: 'var(--steel)' }}>登录后即可使用学习路径、复习卡和测验。</p>
      </div>
    );
  }

  const tabs = [
    ['paths', '学习路径', 'Paths', BookOpen],
    ['review', `今日复习 ${reviews.length}`, 'Review', Brain],
    ['quiz', '测验', 'Quiz', HelpCircle],
  ] as const;

  return (
    <div className="flex flex-col h-full overflow-y-auto px-5 sm:px-8 py-8 sm:py-10">
      <div className="max-w-5xl w-full mx-auto">
        <header>
          <span className="kicker" style={{ color: 'var(--accent)' }}>研习 · Study</span>
          <h2 className="serif-display text-[26px] mt-1.5" style={{ color: 'var(--ink)' }}>学习中心</h2>
          <p className="text-[13px] mt-2" style={{ color: 'var(--stone)' }}>把收藏内容组织成路径、复习卡和测验。</p>
        </header>

        <div className="flex items-stretch gap-7 mt-6 border-b" style={{ borderColor: 'var(--hairline)' }}>
          {tabs.map(([key, label, en, Icon], i) => {
            const active = tab === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setTab(key)}
                aria-current={active ? 'page' : undefined}
                className="flex items-center gap-1.5 pb-2.5 pt-1 text-[13px] transition-colors"
                style={{
                  color: active ? 'var(--ink)' : 'var(--stone)',
                  fontWeight: active ? 600 : 400,
                  borderBottom: `2px solid ${active ? 'var(--accent)' : 'transparent'}`,
                  marginBottom: -1,
                }}
              >
                <span className="folio" style={{ color: active ? 'var(--accent)' : 'var(--muted)' }}>{String(i + 1).padStart(2, '0')}</span>
                <Icon className="w-3.5 h-3.5" />
                {label}
                <span className="hidden sm:inline kicker" style={{ fontSize: 9.5, color: 'var(--muted)' }}>{en}</span>
              </button>
            );
          })}
        </div>

        {tab === 'paths' && (
          <div className="flex flex-col gap-5 mt-6">
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={createPath} className="flex items-center gap-1.5 px-3 py-2 text-xs font-medium tracking-wide" style={{ background: 'var(--primary)', color: 'var(--on-primary)', border: '1px solid var(--primary)', borderRadius: 'var(--radius-xs)' }}><Plus className="w-3.5 h-3.5" /> 创建路径</button>
              <select value={selectedPath} onChange={(e) => setSelectedPath(e.target.value)} className="px-3 py-2 text-xs" style={fieldStyle} aria-label="选择学习路径">{paths.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}</select>
              <select value={selectedItem} onChange={(e) => setSelectedItem(e.target.value)} className="px-3 py-2 text-xs max-w-[240px]" style={fieldStyle} aria-label="选择收藏内容">{library.map((i) => <option key={i.id} value={i.id}>{i.title}</option>)}</select>
              <button type="button" onClick={addItem} className="px-3 py-2 text-xs font-medium" style={{ background: 'transparent', color: 'var(--brand-tag)', border: '1px solid var(--hairline)', borderRadius: 'var(--radius-xs)' }}>加入路径</button>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {paths.map((path) => (
                <div key={path.id} className="paper-sheet p-5">
                  <div className="flex items-baseline justify-between gap-3">
                    <h3 className="serif-display text-lg" style={{ color: 'var(--ink)' }}>{path.title}</h3>
                    <span className="folio shrink-0" style={{ color: 'var(--accent)' }}>{path.completed || 0}/{path.total || 0}</span>
                  </div>
                  <div className="mt-3" style={{ height: 2, background: 'var(--hairline-soft)' }}>
                    <div style={{ height: '100%', width: `${path.total ? Math.round(((path.completed || 0) / path.total) * 100) : 0}%`, background: 'var(--brand-green)' }} />
                  </div>
                  <div className="mt-3">
                    {(path.items || []).map((item, idx) => {
                      const done = !!item.completed_at;
                      return (
                        <button
                          key={item.library_item_id}
                          type="button"
                          onClick={() => toggleComplete(path.id, item.library_item_id, done)}
                          className="w-full flex items-center gap-2.5 text-left py-2.5 transition-colors hover:bg-[var(--surface)]"
                          style={{ borderBottom: '1px solid var(--hairline-soft)' }}
                        >
                          <span className="folio shrink-0" style={{ color: 'var(--muted)' }}>{String(idx + 1).padStart(2, '0')}</span>
                          <CheckCircle2 className="w-4 h-4 shrink-0" style={{ color: done ? 'var(--brand-green)' : 'var(--muted)' }} />
                          <span className="min-w-0 flex-1 text-sm line-clamp-1" style={{ color: done ? 'var(--stone)' : 'var(--ink)', textDecoration: done ? 'line-through' : 'none' }}>{item.title}</span>
                        </button>
                      );
                    })}
                    {!(path.items || []).length && (
                      <div className="text-xs py-3" style={{ color: 'var(--muted)' }}>还没有内容，从上方选择收藏加入。</div>
                    )}
                  </div>
                </div>
              ))}
              {!paths.length && (
                <div className="text-sm py-6" style={{ color: 'var(--steel)' }}>还没有学习路径，点「创建路径」开始。</div>
              )}
            </div>
          </div>
        )}

        {tab === 'review' && (
          <div className="max-w-3xl flex flex-col gap-4 mt-6">
            {reviews.length ? reviews.map((item) => (
              <div key={item.id} className="paper-sheet p-5">
                <div className="kicker" style={{ color: 'var(--brand-tag)' }}>{item.item_title || '复习卡'} · Review</div>
                <h3 className="serif text-lg mt-2 leading-relaxed" style={{ color: 'var(--ink)' }}>{item.front}</h3>
                <p className="text-sm mt-3 pt-3 leading-relaxed" style={{ color: 'var(--steel)', borderTop: '1px solid var(--hairline-soft)' }}>{item.back}</p>
                <div className="flex flex-wrap gap-2 mt-4">
                  {([['忘记', 1, 'var(--brand-error)'], ['模糊', 3, 'var(--brand-warn)'], ['记得', 4, 'var(--brand-tag)'], ['熟练', 5, 'var(--brand-green-deep)']] as const).map(([label, q, color]) => (
                    <button
                      key={label}
                      type="button"
                      onClick={() => gradeReview(item.id, q)}
                      className="px-3 py-1.5 text-xs transition-colors hover:bg-[var(--surface)]"
                      style={{ color, border: '1px solid var(--hairline)', borderRadius: 'var(--radius-xs)' }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            )) : (
              <div className="py-12 text-center" style={{ border: '1px dashed var(--hairline)', borderRadius: 'var(--radius-sm)' }}>
                <div className="serif-display text-base" style={{ color: 'var(--ink)' }}>今天没有待复习内容</div>
                <div className="text-sm mt-1" style={{ color: 'var(--stone)' }}>去学习路径里完成一些内容，复习卡会自动排期。</div>
              </div>
            )}
          </div>
        )}

        {tab === 'quiz' && (
          <div className="max-w-3xl flex flex-col gap-4 mt-6">
            <div className="flex flex-wrap gap-2">
              <select value={selectedItem} onChange={(e) => setSelectedItem(e.target.value)} className="px-3 py-2 text-xs flex-1 min-w-[200px]" style={fieldStyle} aria-label="选择测验内容">{library.map((i) => <option key={i.id} value={i.id}>{i.title}</option>)}</select>
              <button type="button" disabled={loading} onClick={makeQuiz} className="flex items-center gap-1.5 px-4 py-2 text-xs font-medium tracking-wide" style={{ background: 'var(--primary)', color: 'var(--on-primary)', border: '1px solid var(--primary)', borderRadius: 'var(--radius-xs)', opacity: loading ? 0.5 : 1 }}>
                {loading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {loading ? '生成中…' : '生成测验'}
              </button>
            </div>
            {quiz && (
              <div className="paper-sheet p-6">
                <div className="flex items-center justify-between pb-3 border-b" style={{ borderColor: 'var(--hairline-soft)' }}>
                  <span className="kicker" style={{ color: 'var(--accent)' }}>测验 · Quiz</span>
                  <span className="kicker" style={{ color: 'var(--muted)' }}>{quiz.questions?.length || 0} 题</span>
                </div>
                {(quiz.questions || []).map((q, idx) => (
                  <div key={idx} className="py-5" style={{ borderBottom: idx < (quiz.questions?.length || 0) - 1 ? '1px solid var(--hairline-soft)' : 'none' }}>
                    <div className="flex items-baseline gap-2">
                      <span className="folio shrink-0" style={{ color: 'var(--accent)' }}>{String(idx + 1).padStart(2, '0')}</span>
                      <div className="serif text-[15px] leading-relaxed" style={{ color: 'var(--ink)' }}>{q.question}</div>
                    </div>
                    {q.options?.length ? (
                      <ul className="mt-3 ml-6 space-y-1.5">
                        {q.options.map((o, oi) => (
                          <li key={o} className="flex items-baseline gap-2 text-sm" style={{ color: 'var(--steel)' }}>
                            <span className="folio shrink-0" style={{ color: 'var(--muted)' }}>{String.fromCharCode(65 + oi)}</span>
                            {o}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    <details className="text-sm mt-3 ml-6">
                      <summary className="cursor-pointer select-none kicker" style={{ color: 'var(--brand-tag)' }}>查看参考答案</summary>
                      <p className="mt-2 leading-relaxed" style={{ color: 'var(--steel)' }}>{q.answer} {q.explanation}</p>
                    </details>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
