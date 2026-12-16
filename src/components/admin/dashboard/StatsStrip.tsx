import { ServerSecurityMonitorModal } from './ServerSecurityMonitorModal';
import { useState } from 'react';
import { useAuth } from '../../../context/AuthContext';

export function StatsStrip({ todayLogins, onActivity, gov, theme }: {
  todayLogins: number;
  onActivity: () => void;
  gov: string;
  theme: 'dark' | 'light';
}) {
  const { user } = useAuth();
  const allowed = ['developer','it_supervisor','general'].includes(user?.admin_role || '');
  const [monitorOpen, setMonitorOpen] = useState(false);
  const button = 'flex flex-wrap items-center justify-center gap-x-1.5 rounded-xl shadow-sm px-1 min-h-10 text-[11px] sm:text-sm font-bold hover:ring-2 ring-emerald-500 ' +
    (theme === 'light' ? 'bg-white/80 text-slate-900' : 'bg-slate-800 text-white');
  const value = theme === 'light' ? 'text-emerald-700' : 'text-emerald-400';

  return <div dir="rtl">
    <div className={allowed ? 'grid grid-cols-[auto_1fr] min-[420px]:grid-cols-2 gap-2' : 'grid'}>
      <button type="button" className={button + ' px-3'} onClick={onActivity}>
        نشاط اليوم <strong className={value}>{todayLogins} دخول</strong>
      </button>
      {allowed && (
        <button type="button" className={button} onClick={() => setMonitorOpen(true)}>
          مراقبة الخادم والأمان <strong className={value}>مباشر</strong>
        </button>
      )}
    </div>
    {allowed && (
      <ServerSecurityMonitorModal
        isOpen={monitorOpen}
        onClose={() => setMonitorOpen(false)}
        gov={gov}
        theme={theme}
      />
    )}
  </div>;
}
