import { useEffect, useRef, useState } from 'react';
import { Send, Sparkles, Loader2, MessageCircle, Trash2, ArrowRight } from 'lucide-react';
import { askStream, getAskHistory, clearAskHistory, type AskCitation } from '@/lib/api';
import { markdownToHtml, formatDuration } from '@/lib/format';

interface AskPageProps {
  onOpenCitation: (c: AskCitation) => void;
  onShowToast: (msg: string, type: 'ok' | 'error' | 'info') => void;
}

type QA = { question: string; answer: string; citations: AskCitation[]; error?: string };

const SUGGESTIONS = [
  '我的收藏里有哪些关于学习方法的观点？',
  '总结一下我收藏里提到的关键概念',
  '有哪些可以立刻实践的建议？',
];

export function AskPage({ onOpenCitation, onShowToast }: AskPageProps) {
  const [input, setInput] = useState('');
  const [qa, setQa] = useState<QA[]>([]);
  const [loading, setLoading] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    getAskHistory()
      .then((d) => {
        if (d.history?.length) {
          setQa(d.history.slice().reverse().map((h) => ({ question: h.question, answer: h.answer, citations: h.citations || [] })));
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [qa, loading]);

  function updateQa(idx: number, patch: Partial<QA>) {
    setQa((prev) => prev.map((item, i) => (i === idx ? { ...item, ...patch } : item)));
  }

  function appendAnswer(idx: number, text: string) {
    setQa((prev) => prev.map((item, i) => (i === idx ? { ...item, answer: item.answer + text } : item)));
  }

  function buildHistory(): Array<{ role: string; content: string }> {
    const out: Array<{ role: string; content: string }> = [];
    for (const item of qa.slice(-6)) {
      out.push({ role: 'user', content: item.question });
      if (item.answer) out.push({ role: 'assistant', content: item.answer.slice(0, 2000) });
    }
    return out;
  }

  async function submit(q?: string) {
    const question = (q ?? input).trim();
    if (!question || loading) return;
    setInput('');
    setLoading(true);
    const history = buildHistory();
    const idx = qa.length;
    setQa((prev) => [...prev, { question, answer: '', citations: [] }]);
    try {
      await askStream(question, history, {
        onCitations: (c) => updateQa(idx, { citations: c }),
        onDelta: (t) => appendAnswer(idx, t),
        onError: (e) => updateQa(idx, { error: e }),
      });
    } catch (e: any) {
      updateQa(idx, { error: e?.message || '问答失败' });
    } finally {
      setLoading(false);
    }
  }

  async function handleClear() {
    try {
      await clearAskHistory();
      setQa([]);
      onShowToast('已清空问答历史', 'ok');
    } catch (e: any) {
      onShowToast('清空失败：' + (e?.message || ''), 'error');
    }
  }

  return (
    <div className="flex flex-col h-full overflow-y-auto px-5 sm:px-8 py-8 sm:py-10">
      <div className="max-w-3xl mx-auto w-full flex flex-col flex-1">
        <header className="flex items-start justify-between gap-3 pb-5 border-b" style={{ borderColor: 'var(--hairline)' }}>
          <div>
            <span className="kicker" style={{ color: 'var(--accent)' }}>咨询台 · Inquiry</span>
            <h2 className="serif-display text-[26px] mt-1.5" style={{ color: 'var(--ink)' }}>问知识库</h2>
            <p className="text-[13px] mt-2 leading-relaxed" style={{ color: 'var(--stone)' }}>
              基于你收藏的视频直接提问，AI 综合回答并标注出处——像向一位读过你全部藏书的人请教。
            </p>
          </div>
          {qa.length > 0 && (
            <button
              type="button"
              onClick={handleClear}
              className="flex items-center gap-1.5 text-xs px-2.5 py-1.5 shrink-0 transition-colors hover:underline underline-offset-4"
              style={{ color: 'var(--brand-error)' }}
            >
              <Trash2 className="w-3.5 h-3.5" /> 清空
            </button>
          )}
        </header>

        <div className="flex-1 space-y-8 mt-8">
          {qa.length === 0 && !loading && (
            <div className="py-8 text-center">
              <div className="mx-auto size-14 flex items-center justify-center" style={{ border: '1px solid var(--hairline)', borderRadius: 'var(--radius-xs)' }}>
                <MessageCircle className="w-6 h-6" style={{ color: 'var(--accent)' }} />
              </div>
              <div className="serif-display text-lg mt-4" style={{ color: 'var(--ink)' }}>试试这样问</div>
              <div className="mt-1 kicker" style={{ color: 'var(--muted)' }}>Ask your library anything</div>
              <div className="mt-6 text-left max-w-xl mx-auto">
                {SUGGESTIONS.map((s, i) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => submit(s)}
                    className="group w-full flex items-center gap-3 py-3 text-left transition-colors hover:bg-[var(--surface)]"
                    style={{ borderBottom: '1px solid var(--hairline-soft)' }}
                  >
                    <span className="folio" style={{ color: 'var(--accent)' }}>{String(i + 1).padStart(2, '0')}</span>
                    <span className="flex-1 serif text-[15px]" style={{ color: 'var(--ink)' }}>{s}</span>
                    <ArrowRight className="w-4 h-4 opacity-0 group-hover:opacity-60 transition-opacity" style={{ color: 'var(--steel)' }} />
                  </button>
                ))}
              </div>
            </div>
          )}

          {qa.map((item, i) => (
            <article key={i} className="space-y-4">
              <div className="flex justify-end">
                <div className="max-w-[85%] text-right pr-4" style={{ borderRight: '2px solid var(--accent)' }}>
                  <div className="kicker mb-1" style={{ color: 'var(--muted)' }}>问 · Question</div>
                  <div className="serif text-[15px] leading-relaxed" style={{ color: 'var(--ink)' }}>{item.question}</div>
                </div>
              </div>
              <div className="paper-sheet">
                <div className="flex items-center justify-between px-5 pt-4 pb-2.5 border-b" style={{ borderColor: 'var(--hairline-soft)' }}>
                  <span className="kicker" style={{ color: 'var(--brand-green-deep)' }}>答 · Answer</span>
                  <Sparkles className="w-3.5 h-3.5" style={{ color: 'var(--brand-green)' }} />
                </div>
                {item.error ? (
                  <div className="px-5 py-4 text-sm" style={{ color: 'var(--brand-error)' }}>{item.error}</div>
                ) : item.answer ? (
                  <div className="summary px-5 py-4 text-sm" dangerouslySetInnerHTML={{ __html: markdownToHtml(item.answer) }} />
                ) : (
                  <div className="px-5 py-4 text-sm flex items-center gap-2" style={{ color: 'var(--steel)' }}>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" /> 正在组稿…
                  </div>
                )}
                {item.citations.length > 0 && (
                  <div className="px-5 pb-4 pt-1 flex flex-wrap gap-2">
                    {item.citations.map((c) => (
                      <button
                        key={c.itemId + ':' + c.time}
                        type="button"
                        onClick={() => onOpenCitation(c)}
                        className="flex items-center gap-1.5 text-xs px-2 py-1 transition-colors hover:underline underline-offset-4"
                        style={{ color: 'var(--brand-tag)', border: '1px solid var(--hairline)', borderRadius: 'var(--radius-xs)' }}
                      >
                        <span className="font-mono" style={{ color: 'var(--stone)' }}>[{c.index}]</span>
                        <span className="max-w-[180px] truncate">{c.title}</span>
                        {c.time > 0 && <span className="font-mono" style={{ color: 'var(--steel)' }}>{formatDuration(c.time)}</span>}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </article>
          ))}

          {loading && (
            <div className="flex items-center gap-2 text-sm" style={{ color: 'var(--steel)' }}>
              <Sparkles className="w-4 h-4 animate-pulse" style={{ color: 'var(--brand-green)' }} />
              <Loader2 className="w-4 h-4 animate-spin" /> 正在检索你的知识库…
            </div>
          )}
          <div ref={bottomRef} />
        </div>

        <div className="sticky bottom-0 pt-5 mt-6" style={{ background: 'linear-gradient(to top, var(--canvas) 72%, transparent)' }}>
          <div className="paper-sheet flex items-end gap-2 p-2" style={{ borderRadius: 'var(--radius-sm)' }}>
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); } }}
              placeholder="问你的知识库…（Enter 发送，Shift+Enter 换行）"
              rows={2}
              className="flex-1 bg-transparent text-sm resize-none px-2 py-1.5"
              style={{ color: 'var(--ink)' }}
            />
            <button
              type="button"
              onClick={() => submit()}
              disabled={loading}
              aria-label="发送问题"
              className="size-9 flex items-center justify-center shrink-0 transition-colors"
              style={{ background: 'var(--accent)', color: 'var(--on-primary)', borderRadius: 'var(--radius-xs)', opacity: loading ? 0.5 : 1 }}
            >
              <Send className="w-4 h-4" />
            </button>
          </div>
          <div className="flex items-center justify-between mt-2 px-1">
            <span className="kicker" style={{ color: 'var(--muted)' }}>RAG · 基于收藏内容</span>
            <span className="kicker" style={{ color: 'var(--muted)' }}>Enter 发送</span>
          </div>
        </div>
      </div>
    </div>
  );
}
