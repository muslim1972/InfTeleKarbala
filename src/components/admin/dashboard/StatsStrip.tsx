import { ServerSecurityMonitorModal } from './ServerSecurityMonitorModal';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';

export function StatsStrip({ children, gov, scope: _scope, theme }: {
  children: ReactNode; gov: string; scope: string; theme: 'dark' | 'light';
}) {
  const { user } = useAuth();
  const allowed = ['developer','it_supervisor','general'].includes(user?.admin_role || '');
  const strip = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const [monitorOpen, setMonitorOpen] = useState(false);
  const light = theme === 'light';
  const surface = light ? 'bg-white/80 text-slate-900' : 'bg-slate-800 text-white';
  useEffect(() => {
    const el = strip.current!;
    const measure = () => setEdges({
      left: el.scrollWidth - el.clientWidth + el.scrollLeft > 1,
      right: el.scrollLeft < -1
    });
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    el.addEventListener('scroll', measure, { passive: true });
    return () => { observer.disconnect(); el.removeEventListener('scroll', measure); };
  }, [allowed]);
  return <div dir="rtl">
    <div className="relative">
      <div ref={strip} className="flex gap-2.5 overflow-x-auto snap-x px-1 py-2 [scrollbar-width:none] [&>*]:shrink-0 [&>*]:snap-start [&>*:not(dialog)]:w-[max(148px,calc((100%-40px)/5))]">
        {children}
        {allowed && <button onClick={() => setMonitorOpen(true)}
          className={surface + ' rounded-2xl shadow-md flex items-center px-3 py-2 text-right hover:ring-2 ring-emerald-500'}>
          <span className="text-[11px] font-bold">مراقبة الخادم والأمان
            <strong className="block text-base sm:text-xl mt-0.5 text-emerald-600 dark:text-emerald-400">مباشر</strong>
          </span>
        </button>}
      </div>
      {(['right','left'] as const).map(side => {
        const right = side === 'right';
        return edges[side] && <button key={side} aria-label={right ? 'تحريك لليمين' : 'تحريك لليسار'}
          className={'absolute top-1/2 -translate-y-1/2 rounded-full p-2 shadow-lg bg-white text-emerald-800 border ' + (right ? '-right-3' : '-left-3')}
          onClick={() => strip.current?.scrollBy({left: (right ? 1 : -1) * (strip.current.clientWidth * .8), behavior:'smooth'})}>
          {right ? <ChevronRight/> : <ChevronLeft/>}
        </button>;
      })}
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
