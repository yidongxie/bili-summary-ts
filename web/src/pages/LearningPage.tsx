import { useEffect, useId, useState } from 'react';
import { BookOpen, CheckCircle2, Plus, Brain, HelpCircle } from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';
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

const cardStyle: React.CSSProperties = {
  background: 'var(--surface-elevated)',
  border: '1px solid var(--hairline)',
};

function ProgressRing({ done, total }: { done: number; total: number }) {
  const gid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const pct = total > 0 ? Math.min(1, done / total) : 0;
  const r = 17;
  const c = 2 * Math.PI * r;
  return (
    <svg width="44" height="44" viewBox="0 0 44 44" className="shrink-0" role="img" aria-label={`进度 ${done}/${total}`}>
      <defs>
        <linearGradient id={`ring-${gid}`} x1="0" y1="0" x2="44" y2="44" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="var(--brand-green-deep)" />
          <stop offset="1" stopColor="var(--brand-green)" />
        </linearGradient>
      </defs>
      <circle cx="22" cy="22" r={r} fill="none" stroke="var(--hairline-soft)" strokeWidth="4" />
      <circle
        cx="22" cy="22" r={r} fill="none"
        stroke={`url(#ring-${gid})`} strokeWidth="4" strokeLinecap="round"
        strokeDasharray={c} strokeDashoffset={c * (1 - pct)}
        transform="rotate(-90 22 22)"
        style={{ transition: 'stroke-dashoffset 700ms cubic-bezier(0.16, 1, 0.3, 1)' }}
      />
      <text x="22" y="26" textAnchor="middle" fontSize="11" fontWeight="700" fill="var(--ink)">
        {Math.round(pct * 100)}%
      </text>
    </svg>
  );
}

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
    return <div className="px-8 py-10" style={{ color: 'var(--steel)' }}>请先登录后使用学习中心。</div>;
  }

  return (
    <div className="flex flex-col h-full overflow-y-auto px-4 sm:px-8 py-6 sm:py-8">
      <div className="mb-6">
        <h2 className="text-xl font-bold" style={{ color: 'var(--ink)' }}>学习中心</h2>
        <p className="text-sm mt-0.5" style={{ color: 'var(--stone)' }}>把收藏内容组织成路径、复习卡和测验。</p>
      </div>

      <div className="flex flex-wrap gap-2 mb-4">
        {[
          ['paths', '学习路径', BookOpen],
          ['review', `今日复习 ${reviews.length}`, Brain],
          ['quiz', '测验', HelpCircle],
        ].map(([key, label, Icon]: any) => (
          <button key={key} type="button" onClick={() => setTab(key)} className="flex items-center gap-1.5 px-3 py-2 rounded-full text-sm font-medium" style={{ background: tab === key ? 'var(--hairline)' : 'var(--canvas)', color: tab === key ? 'var(--brand-tag)' : 'var(--steel)', border: '1px solid var(--hairline)' }}>
            <Icon className="w-4 h-4" /> {label}
          </button>
        ))}
      </div>

      {tab === 'paths' && (
        <div className="max-w-5xl flex flex-col gap-4">
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={createPath} className="flex items-center gap-1.5 px-3 py-2 rounded-full text-sm font-medium" style={{ background: 'var(--primary)', color: 'var(--on-primary)' }}><Plus className="w-4 h-4" /> 创建路径</button>
            <select value={selectedPath} onChange={(e) => setSelectedPath(e.target.value)} className="rounded-md px-3 py-2 text-sm" style={cardStyle}>{paths.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}</select>
            <select value={selectedItem} onChange={(e) => setSelectedItem(e.target.value)} className="rounded-md px-3 py-2 text-sm" style={cardStyle}>{library.map((i) => <option key={i.id} value={i.id}>{i.title}</option>)}</select>
            <button type="button" onClick={addItem} className="px-3 py-2 rounded-full text-sm font-medium" style={{ background: 'var(--surface-elevated)', color: 'var(--brand-tag)', border: '1px solid var(--hairline)' }}>加入路径</button>
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 card-stagger">
            {paths.map((path) => (
              <div key={path.id} className="rounded-lg p-4 card-hover" style={cardStyle}>
                <div className="flex items-center gap-3">
                  <ProgressRing done={path.completed || 0} total={path.total || 0} />
                  <div className="min-w-0">
                    <h3 className="font-bold line-clamp-1" style={{ color: 'var(--ink)' }}>{path.title}</h3>
                    <div className="text-xs mt-0.5" style={{ color: 'var(--stone)' }}>已完成 {path.completed || 0}/{path.total || 0} 项</div>
                  </div>
                </div>
                <div className="mt-3 flex flex-col gap-2">
                  {(path.items || []).map((item) => {
                    const done = !!item.completed_at;
                    return <button key={item.library_item_id} type="button" onClick={() => toggleComplete(path.id, item.library_item_id, done)} className="flex items-center gap-2 text-left rounded-md px-3 py-2" style={{ background: done ? 'rgba(5,150,105,0.08)' : 'var(--surface)', color: 'var(--ink)' }}><CheckCircle2 className="w-4 h-4" style={{ color: done ? 'var(--brand-green-deep)' : 'var(--muted)' }} /> <span className="text-sm line-clamp-1">{item.title}</span></button>;
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'review' && (
        <div className="max-w-3xl flex flex-col gap-3">
          {reviews.length ? reviews.map((item) => (
            <div key={item.id} className="rounded-lg p-4 review-card" style={cardStyle}>
              <div className="text-xs mb-2" style={{ color: 'var(--stone)' }}>{item.item_title || '复习卡'}</div>
              <h3 className="font-bold" style={{ color: 'var(--ink)' }}>{item.front}</h3>
              <p className="text-sm mt-2" style={{ color: 'var(--steel)' }}>{item.back}</p>
              <div className="flex flex-wrap gap-2 mt-3 text-xs">
                {[['忘记', 1], ['模糊', 3], ['记得', 4], ['熟练', 5]].map(([label, q]: any) => <button key={label} type="button" onClick={() => gradeReview(item.id, q)} className="px-3 py-1.5 rounded-lg" style={{ background: 'var(--surface-elevated)', color: 'var(--brand-tag)', border: '1px solid var(--hairline)' }}>{label}</button>)}
              </div>
            </div>
          )) : <EmptyState title="今天没有待复习内容" desc="完成复习后，系统会按记忆曲线安排下一次回顾。" />}
        </div>
      )}

      {tab === 'quiz' && (
        <div className="max-w-3xl flex flex-col gap-3">
          <div className="flex flex-wrap gap-2">
            <select value={selectedItem} onChange={(e) => setSelectedItem(e.target.value)} className="rounded-md px-3 py-2 text-sm flex-1" style={cardStyle}>{library.map((i) => <option key={i.id} value={i.id}>{i.title}</option>)}</select>
            <button type="button" disabled={loading} onClick={makeQuiz} className="px-3 py-2 rounded-full text-sm font-medium" style={{ background: 'var(--primary)', color: 'var(--on-primary)' }}>{loading ? '生成中…' : '生成测验'}</button>
          </div>
          {quiz && <div className="rounded-lg p-4" style={cardStyle}>{(quiz.questions || []).map((q, idx) => <div key={idx} className="mb-4"><div className="font-bold" style={{ color: 'var(--ink)' }}>{idx + 1}. {q.question}</div>{q.options?.length ? <ul className="text-sm mt-2" style={{ color: 'var(--steel)' }}>{q.options.map((o) => <li key={o}>- {o}</li>)}</ul> : null}<details className="text-sm mt-2" style={{ color: 'var(--brand-tag)' }}><summary>查看参考答案</summary><p style={{ color: 'var(--steel)' }}>{q.answer} {q.explanation}</p></details></div>)}</div>}
        </div>
      )}
    </div>
  );
}
