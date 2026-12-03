import { useEffect, useState } from 'react';
import { Activity, Users, AlertTriangle, DollarSign } from 'lucide-react';
import { getAdminStats, getAdminTasks, getAdminUsage, getAdminUsers, getDbStatus, type AdminStats, type DbStatus } from '@/lib/api';

interface AdminPageProps {
  onShowToast: (msg: string, type: 'ok' | 'error' | 'info') => void;
}

function fmtBytes(n: number): string {
  if (!n) return '0 B';
  if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(2) + ' MB';
  if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
  return n + ' B';
}

export function AdminPage({ onShowToast }: AdminPageProps) {
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [users, setUsers] = useState<any[]>([]);
  const [tasks, setTasks] = useState<any[]>([]);
  const [usage, setUsage] = useState<any[]>([]);
  const [dbStatus, setDbStatus] = useState<DbStatus | null>(null);

  async function reload() {
    try {
      const [s, u, t, g, d] = await Promise.all([getAdminStats(), getAdminUsers(), getAdminTasks(), getAdminUsage(), getDbStatus()]);
      setStats(s.stats);
      setUsers(u.users || []);
      setTasks(t.tasks || []);
      setUsage(g.usage || []);
      setDbStatus(d.db || null);
    } catch (err: any) {
      onShowToast('加载管理后台失败：' + (err.message || ''), 'error');
    }
  }

  useEffect(() => { reload(); }, []);

  return (
    <div className="flex flex-col h-full overflow-y-auto px-5 sm:px-8 py-8 sm:py-10">
      <div className="max-w-6xl w-full mx-auto">
        <header>
          <span className="kicker" style={{ color: 'var(--accent)' }}>管理 · Admin</span>
          <h2 className="serif-display text-[26px] mt-1.5" style={{ color: 'var(--ink)' }}>管理后台</h2>
          <p className="text-[13px] mt-2" style={{ color: 'var(--stone)' }}>用户、任务、失败和成本概览。</p>
        </header>

        <div className="grid grid-cols-2 md:grid-cols-4 mt-7 border-y" style={{ borderColor: 'var(--hairline)' }}>
          <Stat icon={Users} label="用户" en="Users" value={stats?.users || 0} />
          <Stat icon={Activity} label="24h 任务" en="Tasks" value={stats?.tasks_today || 0} />
          <Stat icon={AlertTriangle} label="失败任务" en="Failed" value={stats?.failed_tasks || 0} />
          <Stat icon={DollarSign} label="7日估算成本" en="Cost" value={`$${(stats?.estimated_cost_7d || 0).toFixed(4)}`} />
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-2 gap-5 mt-7">
          <Panel title="最近任务" en="Tasks">
            {tasks.slice(0, 20).map((t) => <Row key={t.id} left={`${t.status} · ${t.user_email || t.user_id}`} right={t.error || new Date(t.updated_at || 0).toLocaleString()} />)}
          </Panel>
          <Panel title="用户使用" en="Users">
            {users.slice(0, 20).map((u) => <Row key={u.id} left={u.email || u.display_name || u.id} right={`收藏 ${u.library_count || 0} · 总结 ${u.summarize_count || 0}`} />)}
          </Panel>
          <Panel title="API 使用 / 成本" en="Usage">
            {usage.slice(0, 20).map((u, idx) => <Row key={idx} left={`${u.provider}/${u.model || '-'}`} right={`${u.calls || 0} 次 · $${Number(u.estimated_cost_usd || 0).toFixed(4)}`} />)}
          </Panel>
          <Panel title="数据库" en="Storage">
            <Row left="主库大小" right={fmtBytes(dbStatus?.db_size || 0)} />
            <Row left="WAL 大小" right={fmtBytes(dbStatus?.wal_size || 0)} />
            <Row left="备份数量" right={`${dbStatus?.backups_count || 0} 份`} />
            <Row left="最近备份" right={dbStatus?.latest_backup?.name || '无'} />
          </Panel>
        </div>
      </div>
    </div>
  );
}

function Stat({ icon: Icon, label, en, value }: { icon: any; label: string; en: string; value: any }) {
  return (
    <div className="relative px-5 py-5 border-r" style={{ borderColor: 'var(--hairline)' }}>
      <div className="flex items-center justify-between">
        <span className="kicker" style={{ color: 'var(--stone)' }}>{label}</span>
        <Icon className="w-4 h-4" style={{ color: 'var(--muted)' }} />
      </div>
      <div className="serif-display text-[28px] mt-2 leading-none" style={{ color: 'var(--ink)' }}>{value}</div>
      <div className="kicker mt-2" style={{ color: 'var(--muted)' }}>{en}</div>
    </div>
  );
}

function Panel({ title, en, children }: { title: string; en: string; children: React.ReactNode }) {
  return (
    <section className="paper-sheet">
      <div className="flex items-center justify-between px-5 pt-4 pb-2.5 border-b" style={{ borderColor: 'var(--hairline-soft)' }}>
        <h3 className="serif-display text-base" style={{ color: 'var(--ink)' }}>{title}</h3>
        <span className="kicker" style={{ color: 'var(--muted)' }}>{en}</span>
      </div>
      <div className="px-5 py-2">
        {children}
        <div className="h-2" />
      </div>
    </section>
  );
}

function Row({ left, right }: { left: any; right: any }) {
  return (
    <div className="flex gap-3 justify-between py-2 text-sm" style={{ borderBottom: '1px solid var(--hairline-soft)', color: 'var(--steel)' }}>
      <span className="truncate">{left}</span>
      <span className="shrink-0 text-[11px] font-mono" style={{ color: 'var(--stone)' }}>{right}</span>
    </div>
  );
}
