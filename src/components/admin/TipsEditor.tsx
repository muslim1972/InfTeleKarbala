import { useState, useEffect, useRef } from 'react';
import { Save, Loader2, CheckCircle, AlertCircle } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import toast from 'react-hot-toast';
import { NoticeDialog, useStartupNotice } from '../layout/StartupNotice';
import TipsMarquee from '../ui/TipsMarquee';
import { useAuth } from '../../context/AuthContext';
import { useGovernorate } from '../../context/GovernorateContext';
import { invalidateStaticCache, writeStaticCache } from '../../utils/staticDataCache';

interface TipsEditorProps {
    appName: string;
}

const TipsEditor = ({ appName }: TipsEditorProps) => {
    const { user } = useAuth();
    const { activeGovernorate } = useGovernorate();
    const [content, setContent] = useState('');
    const [originalContent, setOriginalContent] = useState('');
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [saveStatus, setSaveStatus] = useState<'idle' | 'success' | 'error'>('idle');
    const [tipId, setTipId] = useState<string | null>(null);
    const textareaRef = useRef<HTMLTextAreaElement>(null);

    useEffect(() => {
        if (saveStatus === 'idle') return;
        const timer = window.setTimeout(() => setSaveStatus('idle'), 3000);
        return () => window.clearTimeout(timer);
    }, [saveStatus]);

    useEffect(() => {
        // عزل صارم: لا جلب بدون محافظة محددة (لا يوجد fallback لكربلاء)
        const activeGov = activeGovernorate || user?.governorate || '';
        if (!activeGov) {
            setLoading(false);
            return;
        }

        const fetchTip = async () => {
            setLoading(true);
            try {
                const { data, error } = await supabase
                    .from('admin_tips')
                    .select('*')
                    .eq('app_name', appName)
                    .eq('governorate', activeGov)
                    .order('created_at', { ascending: false })
                    .limit(1)
                    .maybeSingle();

                if (error) {
                    console.error('Error fetching tip:', error);
                } else if (data) {
                    setContent(data.content);
                    setOriginalContent(data.content);
                    setTipId(data.id);
                } else {
                    setContent('');
                    setOriginalContent('');
                    setTipId(null);
                }
            } catch (err) {
                console.error('Exception fetching tip:', err);
            } finally {
                setLoading(false);
            }
        };

        fetchTip();
    }, [appName, activeGovernorate, user?.governorate]);

    const handleSave = async () => {
        if (!user?.id || content === originalContent) return;

        setSaving(true);
        setSaveStatus('idle');

        const activeGov = activeGovernorate || user?.governorate || '';
        if (!activeGov) {
            toast.error('لا يمكن الحفظ: لم يتم تحديد المحافظة');
            setSaving(false);
            return;
        }

        try {
            if (tipId) {
                // .select() forces Supabase to return the updated row(s).
                // If RLS silently blocks the UPDATE, data will be empty.
                const { data: updatedRows, error } = await supabase
                    .from('admin_tips')
                    .update({
                        content,
                        updated_at: new Date().toISOString()
                    })
                    .eq('id', tipId)
                    .select();

                if (error) throw error;
                if (!updatedRows || updatedRows.length === 0) {
                    throw new Error('لم يتم تحديث أي سجل. تحقق من صلاحيات RLS على جدول admin_tips (يجب السماح بـ UPDATE).');
                }
            } else {
                const { data, error } = await supabase
                    .from('admin_tips')
                    .insert({
                        app_name: appName,
                        content,
                        governorate: activeGov,
                        created_by: user.id
                    })
                    .select()
                    .single();

                if (error) throw error;
                if (data) setTipId(data.id);
            }

            // D252: مسح جميع مفاتيح الكاش القديمة والجديدة والكتابة في v2 مع بث فوري للنافذة والتبويبات الأخرى
            const cacheKey = `admin_tips_v2_${appName}_${activeGov}`;
            const parsedTips = content.split('\n').map((t) => t.trim()).filter(Boolean);
            invalidateStaticCache('admin_tips_');
            if (parsedTips.length > 0) {
                writeStaticCache(cacheKey, parsedTips, 10 * 60 * 1000);
            }
            window.dispatchEvent(new CustomEvent('admin-tips-updated', {
                detail: { appName, governorate: activeGov, tips: parsedTips }
            }));
            try {
                if (typeof BroadcastChannel !== 'undefined') {
                    const bc = new BroadcastChannel('admin-tips-sync');
                    bc.postMessage({ appName, governorate: activeGov, tips: parsedTips });
                    bc.close();
                }
            } catch {
                // Ignore unsupported BroadcastChannel environments
            }

            setOriginalContent(content);
            setSaveStatus('success');
            toast.success('تم حفظ الأخبار بنجاح ✅');
        } catch (err: any) {
            console.error('Error saving tip:', err);
            alert(`فشل الحفظ: ${err.message || JSON.stringify(err)}`);
            setSaveStatus('error');
        } finally {
            setSaving(false);
        }
    };

    const charCount = content.length;
    const maxChars = 5000;
    const hasChanges = content !== originalContent;

    if (loading) {
        return (
            <div className="flex items-center justify-center py-12">
                <Loader2 className="animate-spin text-brand-green" size={32} />
            </div>
        );
    }

    return (
        <div className="space-y-4">
            <div className="bg-white/50 dark:bg-black/20 p-4 rounded-xl border border-gray-200 dark:border-white/5 shadow-sm">
                <h3 className="text-gray-700 dark:text-white/70 font-bold mb-2 text-sm">محتوى شريط الاخبار</h3>
                <div className="relative">
                    <textarea
                        ref={textareaRef}
                        value={content}
                        onChange={(e) => {
                            if (e.target.value.length <= maxChars) {
                                setContent(e.target.value);
                            }
                        }}
                        placeholder="اكتب الاخبار هنا...\nمثال: اعلان هام للموظفين\nتحديث جديد للنظام"
                        className="w-full h-40 p-4 bg-white/80 dark:bg-slate-900/50 border border-gray-300 dark:border-white/10 rounded-xl 
                         text-gray-900 dark:text-white placeholder-gray-400 dark:placeholder-gray-500 resize-none focus:outline-none focus:ring-1 
                         focus:ring-brand-green/50 focus:border-brand-green/50 transition-all
                         text-base leading-relaxed"
                        dir="rtl"
                    />
                    <div className="absolute bottom-3 left-3 text-xs text-gray-500 dark:text-white/30">
                        {charCount} / {maxChars}
                    </div>
                </div>

                <div className="flex justify-between items-center mt-3">
                    <div className="flex items-center gap-2">
                        {saveStatus === 'success' && <span className="text-brand-green text-xs flex items-center gap-1"><CheckCircle size={14} /> تم الحفظ</span>}
                        {saveStatus === 'error' && <span className="text-red-500 dark:text-red-400 text-xs flex items-center gap-1"><AlertCircle size={14} /> خطأ في الحفظ</span>}
                    </div>

                    <button
                        onClick={handleSave}
                        disabled={saving || !hasChanges}
                        className={`
                            flex items-center justify-center gap-2 px-6 py-2 rounded-lg font-bold text-sm transition-all
                            ${hasChanges
                                ? 'bg-brand-green hover:bg-brand-green-hover text-white shadow-lg shadow-brand-green/20'
                                : 'bg-gray-200 dark:bg-white/5 text-gray-400 dark:text-gray-500 cursor-not-allowed'
                            }
                        `}
                    >
                        {saving ? <Loader2 className="animate-spin" size={16} /> : <Save size={16} />}
                        {saving ? 'جاري الحفظ...' : 'حفظ التغييرات'}
                    </button>
                </div>
            </div>

            <div className="bg-white/50 dark:bg-black/20 p-4 rounded-xl border border-gray-200 dark:border-white/5 shadow-sm">
                <h3 className="text-gray-700 dark:text-white/70 font-bold mb-2 text-sm">معاينة الشريط</h3>
                <div className="relative h-12 rounded-lg overflow-hidden border border-gray-200 dark:border-white/10">
                    <TipsMarquee
                        appName={appName}
                        className="border-none h-full"
                        manualTips={content.split('\n').filter(Boolean)}
                    />
                </div>
            </div>
            {user?.role === 'admin' && user.governorate && (!activeGovernorate || activeGovernorate === user.governorate) &&
                <StartupEditor key={user.governorate + user.id} gov={user.governorate} user={user.id} />}
        </div>
    );
};

function StartupEditor({ gov, user }: { gov: string; user: string }) {
    const { data, isLoading, isError, refetch } = useStartupNotice(gov, user);
    const [title, setTitle] = useState('');
    const [content, setContent] = useState('');
    const [preview, setPreview] = useState(false);
    const [saving, setSaving] = useState(false);
    const draft = { title: title.trim(), content: content.trim() };
    const disabled = !draft.title || !draft.content || saving || isLoading || isError;
    const publish = async (stop: boolean) => {
        if (saving || (stop ? !data?.is_active : disabled)) return;
        if (!window.confirm(stop ? 'إيقاف عرض التنويه الحالي عند فتح التطبيق؟' : 'نشر تنويه جديد لمستخدمي محافظتك عند فتح التطبيق؟')) return;
        setSaving(true);
        try {
            // Each publication gets its own ID. A pause never deletes an acknowledgment.
            const result = stop
                ? await supabase.from('media_content').update({ is_active: false, updated_by: user })
                    .eq('id', data!.id).eq('governorate', gov).eq('type', 'startup_notice').select('id').single()
                : await supabase.from('media_content').insert({ ...draft, type: 'startup_notice',
                    governorate: gov, updated_by: user, is_active: true }).select('id').single();
            if (result.error) throw result.error;
            if (!stop) { setTitle(''); setContent(''); }
            toast.success(stop ? 'أُوقف عرض التنويه' : 'نُشر التنويه للفتح القادم');
            await refetch();
        } catch { toast.error('تعذّر حفظ التنويه. تحقّق من الاتصال وصلاحية النشر.'); }
        finally { setSaving(false); }
    };

    return <section dir="rtl" className="space-y-3 rounded-2xl border border-emerald-500/25 bg-emerald-500/5 p-4 text-right text-sm dark:text-white">
        <h3 className="font-bold">تنويه بداية التطبيق</h3>
        <p className="leading-6">يظهر آخر تنويه فقط عند فتح التطبيق. لكل نشر إقرار مستقل. ضع المقدمة في السطر الأول وكل توجيه في سطر جديد.</p>
        {isError && <button type="button" onClick={() => refetch()}>تعذّر جلب التنويه. إعادة المحاولة</button>}
        {data?.is_active && <div className="flex flex-wrap items-center justify-between gap-2">
            <details className="min-w-0 flex-1 [overflow-wrap:anywhere]"><summary className="cursor-pointer font-bold">الحالي · {data.title}</summary>
                <p className="whitespace-pre-line py-2 leading-7">{data.content}</p>
            </details>
            <button type="button" className="rounded-lg px-3 py-2 text-red-700 dark:text-red-300" disabled={saving} onClick={() => publish(true)}>إيقاف العرض</button>
        </div>}
        <input aria-label="عنوان التنويه الجديد" placeholder="عنوان التنويه الجديد" maxLength={90} disabled={saving}
            className="w-full rounded-xl border p-3 dark:bg-slate-900" value={title} onChange={e => setTitle(e.target.value)} />
        <textarea aria-label="نص التنويه" placeholder="نص التنويه" rows={5} maxLength={1500} disabled={saving}
            className="w-full rounded-xl border p-3 leading-7 dark:bg-slate-900" value={content} onChange={e => setContent(e.target.value)} />
        <div className="flex flex-wrap gap-2 font-bold">
            <button type="button" className="rounded-xl border px-4 py-2 disabled:opacity-50" disabled={disabled} onClick={() => setPreview(true)}>معاينة</button>
            <button type="button" className="rounded-xl bg-emerald-700 px-4 py-2 text-white disabled:opacity-50" disabled={disabled} onClick={() => publish(false)}>نشر تنويه جديد</button>
        </div>
        {preview && <NoticeDialog preview notice={draft} onClose={() => setPreview(false)} />}
    </section>;
}

export default TipsEditor;
