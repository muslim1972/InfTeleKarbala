import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BellRing, Check, Loader2, X } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { AppFooter } from './AppFooter';

type Copy = { title: string; content: string };
type Publication = Copy & { id: string; is_active: boolean; user_acknowledgments: { user_id: string }[] };
const key = (gov: string, user: string) => ['startup-notice', gov, user] as const;
const seenThisLaunch = new Set<string>();

export function useStartupNotice(gov: string, user: string) {
    return useQuery({
        queryKey: key(gov, user),
        enabled: Boolean(gov && user),
        staleTime: Infinity,
        retry: 1,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
        queryFn: async () => {
            // Keep the left join scoped even for admins. A stopped latest edition must hide older editions.
            const { data, error } = await supabase.from('media_content')
                .select('id,title,content,is_active,user_acknowledgments(user_id)')
                .eq('type', 'startup_notice').eq('governorate', gov)
                .eq('user_acknowledgments.user_id', user)
                .order('created_at', { ascending: false }).order('id', { ascending: false })
                .limit(1).maybeSingle();
            if (error) throw error;
            return data as Publication | null;
        },
    });
}

export function NoticeDialog({ notice, onClose, acknowledge, preview = false }: {
    notice: Copy; onClose: () => void; acknowledge?: () => Promise<void>; preview?: boolean;
}) {
    const dialog = useRef<HTMLDialogElement>(null);
    const [remember, setRemember] = useState(true);
    const [busy, setBusy] = useState(false);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        const el = dialog.current!;
        el.showModal();
        return () => el.close();
    }, []);

    const confirm = async () => {
        if (busy) return;
        if (remember && acknowledge) {
            setBusy(true);
            setFailed(false);
            try { await acknowledge(); }
            catch { setFailed(true); setBusy(false); return; }
        }
        onClose();
    };

    const [intro, ...details] = notice.content.split(/\n+/).map(s => s.trim()).filter(Boolean);
    return <dialog ref={dialog} dir="rtl" aria-labelledby="startup-title"
        onCancel={e => { e.preventDefault(); onClose(); }}
        className="m-auto w-[calc(100%-1.5rem)] max-w-md rounded-3xl border-0 bg-white p-0 text-slate-900 shadow-2xl backdrop:bg-slate-950/60 backdrop:backdrop-blur-sm dark:bg-slate-900 dark:text-white">
        <div className="flex max-h-[88dvh] flex-col overflow-hidden">
            <header className="relative flex shrink-0 items-center justify-between overflow-hidden bg-gradient-to-l from-teal-900 to-emerald-700 px-5 py-4 text-white">
                <span aria-hidden className="absolute -left-8 -top-20 size-48 rounded-full border-[18px] border-white/10 ring-[18px] ring-white/5" />
                <div className="flex items-center gap-3">
                    <span className="rounded-2xl bg-white/15 p-2.5"><BellRing size={22}/></span>
                    <div><p className="text-sm font-bold">{preview ? 'معاينة التنويه' : 'ما الجديد؟'}</p>
                        <p className="mt-0.5 text-xs text-emerald-100">تطبيق المديرية · الإصدار <bdi>{__APP_VERSION__}</bdi></p>
                    </div>
                </div>
                <button type="button" onClick={onClose} aria-label="إغلاق مؤقت" className="relative rounded-full p-2 hover:bg-white/15"><X size={21}/></button>
            </header>
            <section tabIndex={0} className="overflow-y-auto overscroll-contain px-5 py-5 text-right [overflow-wrap:anywhere] sm:px-6">
                <h2 id="startup-title" className="text-lg font-extrabold leading-8">{notice.title}</h2>
                <p className="mt-2 text-sm leading-7 text-slate-600 dark:text-slate-300">{intro}</p>
                {details.length > 0 && <ul className="mt-4 space-y-3">
                    {details.map((line, i) => <li key={i} className="flex items-start gap-3 text-sm leading-7">
                        <span aria-hidden className="mt-2.5 size-2 shrink-0 rounded-full bg-emerald-500 ring-4 ring-emerald-500/10" />
                        <span className="min-w-0">{line}</span>
                    </li>)}
                </ul>}
            </section>
            <div className="shrink-0 border-t border-slate-100 bg-slate-50 px-5 pb-4 pt-3 dark:border-white/10 dark:bg-slate-800">
                {acknowledge && <label className="mb-3 flex cursor-pointer items-center gap-2 py-1 text-sm">
                    <input type="checkbox" className="size-5 rounded accent-emerald-700" disabled={busy}
                        checked={remember} onChange={e => setRemember(e.target.checked)} />
                    لا تعرض هذا التنويه مرة أخرى
                </label>}
                {failed && <p role="alert" className="mb-2 text-sm text-red-700 dark:text-red-300">تعذّر حفظ الاطّلاع. أعد المحاولة أو أغلق التنويه مؤقتاً.</p>}
                <button type="button" onClick={confirm} disabled={busy}
                    className="flex w-full items-center justify-center gap-2 rounded-2xl bg-emerald-700 py-3 font-bold text-white hover:bg-emerald-800 disabled:opacity-60">
                    {busy ? <Loader2 className="animate-spin" size={19}/> : <Check size={19}/>}
                    {preview ? 'العودة للتحرير' : busy ? 'جارٍ الحفظ…' : 'اطّلعت'}
                </button>
            </div>
        </div>
    </dialog>;
}

export function StartupFooter({ gov, user, onDeveloperClick }: {
    gov: string; user: string; onDeveloperClick: () => void;
}) {
    const client = useQueryClient();
    const { data } = useStartupNotice(gov, user);
    const [open, setOpen] = useState(false);
    const active = data?.is_active && data.title && data.content ? data : null;
    const acknowledged = active?.user_acknowledgments.some(row => row.user_id === user);
    const launch = gov + '/' + user;
    const interrupted = useRef(false);

    useEffect(() => {
        const interrupt = () => { interrupted.current = true; };
        window.addEventListener('pointerdown', interrupt, true);
        window.addEventListener('keydown', interrupt, true);
        return () => {
            window.removeEventListener('pointerdown', interrupt, true);
            window.removeEventListener('keydown', interrupt, true);
        };
    }, []);

    useEffect(() => {
        if (!active || acknowledged || seenThisLaunch.has(launch)) return;
        const show = () => {
            if (interrupted.current || document.hidden || document.querySelector('video,dialog[open],[role="dialog"]')) return;
            const release = document.querySelector('[data-release]');
            if (release?.getAttribute('data-release') === 'done') {
                timer = window.setTimeout(show, 350);
                return;
            }
            if (release) return;
            seenThisLaunch.add(launch);
            setOpen(true);
        };
        let timer = window.setTimeout(show, 250);
        return () => window.clearTimeout(timer);
    }, [launch, active, acknowledged]);

    const acknowledge = async () => {
        if (!active) return;
        const { error } = await supabase.from('user_acknowledgments').insert({ user_id: user, content_id: active.id });
        if (error && error.code !== '23505') throw error;
        client.setQueryData<Publication>(key(gov, user), current => current?.id === active.id
            ? { ...current, user_acknowledgments: [{ user_id: user }] } : current);
    };
    return <>
        <AppFooter onDeveloperClick={onDeveloperClick} onNoticeClick={active ? () => setOpen(true) : undefined} />
        {open && active && <NoticeDialog key={active.id} notice={active} onClose={() => setOpen(false)}
            acknowledge={acknowledged ? undefined : acknowledge} />}
    </>;
}
