import { useState } from 'react';
import { Edit2 } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { supabase } from '../../lib/supabase';
import { EmployeeSearch } from '../shared/EmployeeSearch';

type Props = {
    department: { id: string; name: string; inquiry_recipient_id?: string | null };
    name?: string;
    governorate: string;
    highlighted: boolean;
    onSaved: (id: string | null) => void;
};

export function InquiryRecipient({ department, name, governorate, highlighted, onSaved }: Props) {
    const [editing, setEditing] = useState(false);
    const [busy, setBusy] = useState(false);
    const current = department.inquiry_recipient_id;
    async function save(id: string | null) {
        if (busy) return;
        setBusy(true);
        try {
            const query = supabase.from('departments')
                .update({ inquiry_recipient_id: id, updated_at: new Date().toISOString() })
                .eq('id', department.id).eq('governorate', governorate);
            const { data, error } = await (current ? query.eq('inquiry_recipient_id', current)
                : query.is('inquiry_recipient_id', null)).select('id').maybeSingle();
            if (error) throw error;
            if (!data) {
                toast.error('تغيّر التكليف أو لا تملك الصلاحية. أعد تحميل الهيكلية.');
                return;
            }
            onSaved(id);
            setEditing(false);
            toast.success(id ? 'تم تعيين الإداري' : 'تمت إزالة التكليف');
        } catch {
            toast.error('تعذّر حفظ التكليف. تحقق من الاتصال واختر موظفاً غير متقاعد من المحافظة نفسها.');
        } finally {
            setBusy(false);
        }
    }
    return (
        <div className="flex items-center gap-2 min-w-0 sm:col-span-2 text-[11px] font-bold">
            <span className="text-gray-500 dark:text-gray-400">إداري</span>
            {editing ? (
                <div className="flex-1 min-w-0">
                    <EmployeeSearch autoFocus disabled={busy} governorate={governorate}
                        placeholder="ابحث بالاسم أو الرقم الوظيفي" onSelect={user => save(user.id)} />
                    <div className="flex gap-4">
                        {current && <button type="button" disabled={busy} className="py-2 text-red-500" onClick={() => save(null)}>إزالة التكليف</button>}
                        <button type="button" disabled={busy} className="py-2" onClick={() => setEditing(false)}>إلغاء</button>
                    </div>
                </div>
            ) : (
                <button type="button" id={`emp-rec-${department.id}-${current}`}
                    aria-label={`تغيير إداري ${department.name}، ${name || 'غير محدد'}`}
                    className={`flex min-w-0 items-center gap-2 min-h-7 rounded ${highlighted ? 'bg-amber-200 text-black' : ''}`}
                    onClick={() => setEditing(true)}>
                    <span className="truncate">{name || (current ? 'الاسم غير متاح' : 'غير محدد')}</span>
                    <Edit2 className="w-3.5 h-3.5 shrink-0 text-violet-500" />
                </button>
            )}
        </div>
    );
}
