import React, { useEffect, useState } from 'react';
import { AlertCircle, ChevronDown, ChevronUp, List, Printer, Search } from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import { supabase } from '../../../lib/supabase';
import { smoothScrollToId } from '../../../hooks/useSmoothScroll';
import { DateInput } from '../../../components/ui/DateInput';
import { formatDate } from '../../../utils/formatDate';

/** قائمة إجازات الموظف السابقة وطباعتها — مشتركة بين نماذج الإجازات */
export const LeaveArchiveList: React.FC<{ kind: 'regular' | 'sick' }> = ({ kind }) => {
  const { user } = useAuth();
  const [isArchiveExpanded, setIsArchiveExpanded] = useState(false);
  const [archiveStartDate, setArchiveStartDate] = useState('');
  const [archiveEndDate, setArchiveEndDate] = useState('');
  const [isLoadingArchive, setIsLoadingArchive] = useState(false);
  const [archiveRecords, setArchiveRecords] = useState<any[]>([]);
  const [hasSearched, setHasSearched] = useState(false);

  useEffect(() => {
    if (isArchiveExpanded) {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          smoothScrollToId('leave-request-archive-header', 15);
        });
      });
    }
  }, [isArchiveExpanded]);

  // عزل النتائج بين الاعتيادية والمرضية
  useEffect(() => {
    setArchiveRecords([]);
    setHasSearched(false);
  }, [kind]);

  const handleArchiveSearch = async () => {
    if (!user) return;
    setIsLoadingArchive(true);
    setHasSearched(true);

    try {
      const relevantTypes = kind === 'sick' ? ['sick', 'long_sick'] : ['regular', 'long_regular'];

      let query = supabase
        .from('leave_requests')
        .select(`
          id, start_date, end_date, days_count, status, cancellation_status, created_at, unpaid_days, with_pay, leave_type,
          leave_history(new_balance, action_type)
        `)
        .eq('user_id', user.id)
        .in('leave_type', relevantTypes)
        .in('status', ['approved', 'canceled']);

      if (archiveStartDate) query = query.gte('start_date', archiveStartDate);
      if (archiveEndDate) query = query.lte('start_date', archiveEndDate);
      query = query.order('start_date', { ascending: false });

      const { data, error } = await query;

      if (error) throw error;
      setArchiveRecords(data || []);
    } catch (err) {
      console.error("Error fetching personal archive", err);
    } finally {
      setIsLoadingArchive(false);
    }
  };

  const handlePrintList = async () => {
    try {
      setIsLoadingArchive(true);
      const { generateArchiveListPDF } = await import('../../../utils/pdfListGenerator');
      const pdfBlobUrl = await generateArchiveListPDF(
          user?.full_name || 'غير معروف',
          archiveStartDate,
          archiveEndDate
      );
      
      // Use a temporary download link instead of window.open to avoid popup blocker
      const link = document.createElement('a');
      link.href = pdfBlobUrl as unknown as string;
      link.download = `قائمة_اجازات_${user?.full_name || 'موظف'}.pdf`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch (e: any) {
      console.error('PDF generation error:', e);
      alert(`حدث خطأ أثناء إنشاء ملف PDF: ${e?.message || 'خطأ غير معروف'}`);
    } finally {
      setIsLoadingArchive(false);
    }
  };

  return (
    <div className="bg-white dark:bg-slate-800 rounded-2xl shadow-sm border border-gray-100 dark:border-slate-700 overflow-hidden">
        <button
            id="leave-request-archive-header"
            onClick={() => setIsArchiveExpanded(!isArchiveExpanded)}
            className="w-full flex items-center justify-between p-5 focus:outline-none hover:bg-gray-50/50 dark:hover:bg-slate-700/30 transition-colors print:hidden"
        >
            <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-emerald-500 to-teal-600 flex items-center justify-center text-white shadow-md shadow-emerald-500/20">
                    <List size={18} />
                </div>
                <div className="text-right">
                    <h2 className="text-base font-bold text-gray-800 dark:text-white">
                      {kind === 'sick' ? 'قائمة إجازاتك المرضية' : 'قائمة إجازاتك'}
                    </h2>
                    <p className="text-xs text-gray-500 dark:text-gray-400">
                      {kind === 'sick'
                        ? 'ابحث عن إجازاتك المرضية السابقة واطبعها كقائمة'
                        : 'ابحث عن إجازاتك السابقة واطبعها كقائمة'}
                    </p>
                </div>
            </div>
            <div className={`p-2 rounded-full transition-all duration-300 ${isArchiveExpanded ? 'bg-emerald-100 dark:bg-emerald-900/30 text-emerald-600' : 'bg-gray-100 dark:bg-slate-700 text-gray-500'}`}>
                {isArchiveExpanded ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
            </div>
        </button>

        {(isArchiveExpanded || (typeof window !== 'undefined' && window.matchMedia('print').matches)) && (
            <div className="mt-6 animate-in slide-in-from-top-4 duration-300">
                {/* Date Filters + Search Button */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6 bg-gray-50 dark:bg-slate-900/50 p-4 rounded-2xl border border-gray-100 dark:border-slate-700 print:hidden">
                    <div>
                        <label className="block text-xs font-bold text-gray-600 dark:text-gray-400 mb-1">من تاريخ</label>
                        <DateInput
                            value={archiveStartDate}
                            onChange={isoDate => setArchiveStartDate(isoDate)}
                            className="w-full text-sm border-gray-200 dark:border-slate-600 rounded-lg p-2.5 focus:ring-blue-500 focus:border-blue-500 bg-white dark:bg-slate-800 text-gray-900 dark:text-gray-100 outline-none transition"
                        />
                    </div>
                    <div>
                        <label className="block text-xs font-bold text-gray-600 dark:text-gray-400 mb-1">إلى تاريخ</label>
                        <DateInput
                            value={archiveEndDate}
                            onChange={isoDate => setArchiveEndDate(isoDate)}
                            className="w-full text-sm border-gray-200 dark:border-slate-600 rounded-lg p-2.5 focus:ring-blue-500 focus:border-blue-500 bg-white dark:bg-slate-800 text-gray-900 dark:text-gray-100 outline-none transition"
                        />
                    </div>
                </div>

                <div className="flex flex-col sm:flex-row gap-3 mb-8 print:hidden">
                    <button
                        type="button"
                        onClick={handleArchiveSearch}
                        disabled={isLoadingArchive}
                        className="flex-1 bg-blue-600 hover:bg-blue-700 text-white py-2.5 rounded-xl font-bold transition shadow-md shadow-blue-500/20 disabled:opacity-50 flex justify-center items-center gap-2"
                    >
                        {isLoadingArchive ? <AlertCircle size={18} className="animate-spin" /> : <Search size={18} />}
                        بحث
                    </button>
                    <button
                        type="button"
                        onClick={handlePrintList}
                        disabled={archiveRecords.length === 0}
                        className="flex-1 bg-slate-800 dark:bg-slate-700 hover:bg-slate-900 dark:hover:bg-slate-600 text-white py-2.5 rounded-xl font-bold transition shadow-md disabled:opacity-50 flex justify-center items-center gap-2"
                    >
                        <Printer size={18} /> طباعة القائمة
                    </button>
                </div>

                {/* Archive Table Preview */}
                <div className="archive-preview-section mt-4">
                    {hasSearched && archiveRecords.length === 0 && !isLoadingArchive ? (
                        <div className="text-center py-8 text-gray-500 bg-gray-50 dark:bg-slate-900/30 rounded-xl border border-dashed border-gray-300 dark:border-slate-700">
                            لا توجد إجازات بهذه المعايير
                        </div>
                    ) : null}

                    {archiveRecords.length > 0 && (
                        <div className="overflow-x-hidden w-full">
                            <table id="archive-table" className="w-full text-sm text-right text-black border-2 border-black" style={{ tableLayout: 'fixed' }}>
                                <thead className="text-sm text-black font-bold uppercase bg-gray-100 border-b-2 border-black">
                                    <tr>
                                        <th scope="col" className="px-2 py-3 border-l-2 border-black text-center" style={{ width: '18%' }}>تاريخ البداية</th>
                                        <th scope="col" className="px-2 py-3 border-l-2 border-black text-center" style={{ width: '18%' }}>تاريخ النهاية</th>
                                        <th scope="col" className="px-2 py-3 border-l-2 border-black text-center" style={{ width: '13%' }}>عدد الأيام</th>
                                        <th scope="col" className="px-2 py-3 border-l-2 border-black text-center" style={{ width: '13%' }}>بدون راتب</th>
                                        <th scope="col" className="px-2 py-3 border-l-2 border-black text-center" style={{ width: '15%' }}>الحالة</th>
                                        <th scope="col" className="px-2 py-3 text-center" style={{ width: '23%' }}>الرصيد المتبقي (وقتها)</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {archiveRecords.map((record) => {
                                        const isCancelled = record.cancellation_status === 'approved';
                                        // Find the balance at the exact time of approval
                                        const approvalHistory = record.leave_history?.find((h: any) => h.action_type === 'leave_approved');
                                        const historicBalance = approvalHistory?.new_balance ?? '-';
                                        const isUnpaid = (record.unpaid_days && record.unpaid_days > 0) || record.with_pay === false || record.leave_type === 'unpaid';

                                        return (
                                            <tr key={record.id} className="bg-white border-b-2 border-black hover:bg-gray-50">
                                                <td className="px-2 py-4 font-mono dir-ltr text-center font-bold border-l-2 border-black text-black">{formatDate(record.start_date)}</td>
                                                <td className="px-2 py-4 font-mono dir-ltr text-center font-bold border-l-2 border-black text-black">{formatDate(record.end_date)}</td>
                                                <td className="px-2 py-4 font-bold border-l-2 border-black text-center text-black text-lg">{record.days_count}</td>
                                                <td className="px-2 py-4 border-l-2 border-black text-center text-black font-bold">
                                                    {isUnpaid ? (
                                                        <span className="text-red-700 font-bold">نعم</span>
                                                    ) : (
                                                        <span className="text-black font-bold">كلا</span>
                                                    )}
                                                </td>

                                                <td className="px-2 py-4 border-l-2 border-black text-center">
                                                    {isCancelled ? (
                                                        <span className="text-black font-bold">ملغاة</span>
                                                    ) : (
                                                        <span className="text-black font-bold">معتمد</span>
                                                    )}
                                                </td>
                                                <td className="px-2 py-4 text-center font-bold text-black text-lg">
                                                    {historicBalance}
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                    )}
                </div>
            </div>
        )}
    </div>
  );
};
