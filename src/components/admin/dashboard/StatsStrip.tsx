import { ServerSecurityMonitor } from './ServerSecurityMonitorModal';
import { useState, type ReactNode } from 'react';
import { useAuth } from '../../../context/AuthContext';

export function StatsStrip({ children, todayLogins, onActivity, gov, theme }: {
  children: ReactNode;
  todayLogins: number;
  onActivity: () => void;
  gov: string;
  theme: 'dark' | 'light';
}) {
  const { user } = useAuth();
  const allowed = ['developer','it_supervisor','general','director'].includes(user?.admin_role || '');
  const [monitorOpen, setMonitorOpen] = useState(false);
  const button = 'flex flex-wrap items-center justify-center gap-x-1.5 rounded-xl shadow-sm px-1 min-h-10 text-[11px] sm:text-sm font-bold hover:ring-2 ring-emerald-500 ' +
    (theme === 'light' ? 'bg-white/80 text-slate-900' : 'bg-slate-800 text-white');
  const value = theme === 'light' ? 'text-emerald-700' : 'text-emerald-400';

  return <div dir="rtl" className="space-y-3">
    <div className={allowed ? 'grid grid-cols-[auto_1fr] min-[420px]:grid-cols-2 gap-2' : 'grid'}>
      <button type="button" className={button + ' px-3'} onClick={onActivity}>
        نشاط اليوم <strong className={value}>{todayLogins} دخول</strong>
      </button>
      {allowed && (
        <button type="button" className={button} aria-expanded={monitorOpen} aria-controls="server-monitor" onClick={() => setMonitorOpen(open => !open)}>
          مراقبة الخادم والأمان <strong className={value}>مباشر</strong>
        </button>
      )}
    </div>
    {allowed && monitorOpen ? (
      <ServerSecurityMonitor gov={gov} theme={theme} onClose={() => setMonitorOpen(false)} />
    ) : children}
  </div>;
}
