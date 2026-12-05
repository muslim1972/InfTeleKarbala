import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Printer, X, Loader2, FileSpreadsheet, Users } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { formatDate } from '../../utils/formatDate';
import { fetchAllPollResponses, fetchProfilesByIds } from '../../hooks/usePolls';
import { getSmartTripleName } from '../../utils/profileUtils';

interface PollMatrixPrintModalProps {
  pollId: string;
  onClose: () => void;
}

interface QuestionItem {
  id: string;
  question_text: string;
  order_index: number;
}

interface MatrixRow {
  employeeId: string;
  fullName: string;
  jobNumber: string;
  answers: Record<string, string>;
}

export const PollMatrixPrintModal: React.FC<PollMatrixPrintModalProps> = ({ pollId, onClose }) => {
  const [loading, setLoading] = useState(true);
  const [poll, setPoll] = useState<any>(null);
  const [questions, setQuestions] = useState<QuestionItem[]>([]);
  const [matrix, setMatrix] = useState<MatrixRow[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    let isMounted = true;

    async function loadPollMatrix() {
      try {
        setLoading(true);
        setErrorMsg(null);

        // 1. جلب بيانات الاستطلاع الأساسية
        const { data: pollData, error: pollErr } = await supabase
          .from('polls')
          .select('*')
          .eq('id', pollId)
          .single();

        if (pollErr) throw pollErr;

        // 2. جلب الأسئلة مرتبة حسب تسلسلها
        const { data: qData, error: qErr } = await supabase
          .from('poll_questions')
          .select('id, question_text, order_index')
          .eq('poll_id', pollId)
          .order('order_index', { ascending: true });

        if (qErr) throw qErr;

        const qIds = (qData || []).map(q => q.id);
        const optionsMap = new Map<string, string>();

        // 3. جلب خيارات الإجابات بالاعتماد على معرّفات الأسئلة التابعة
        if (qIds.length > 0) {
          const { data: optData, error: optErr } = await supabase
            .from('poll_options')
            .select('id, question_id, option_text, order_index')
            .in('question_id', qIds)
            .order('order_index', { ascending: true });

          if (optErr) throw optErr;

          (optData || []).forEach(opt => {
            optionsMap.set(opt.id, opt.option_text);
          });
        }

        // 4. جلب كافة إجابات الموظفين (مع تجاوز حد الـ 1000 صف في PostgREST)
        const respData = await fetchAllPollResponses<{ id: string; user_id: string; question_id: string; option_id: string }>(
          pollId,
          'id, user_id, question_id, option_id'
        );

        // 5. جلب بيانات الموظفين المشاركين على دفعات آمنة
        const userIds = Array.from(new Set(respData.map(r => r.user_id)));
        const profilesMap = new Map<string, { id: string; full_name: string; job_number?: string }>();

        if (userIds.length > 0) {
          try {
            const profData = await fetchProfilesByIds(userIds, 'id, full_name, job_number');
            profData.forEach(p => profilesMap.set(p.id, p));
          } catch (profErr) {
            console.error('Failed to fetch poll participant profiles:', profErr);
          }
        }

        // 6. بناء مصفوفة التقاطع (الموظف × الأسئلة)
        const userAnswersMap = new Map<string, Record<string, string>>();
        respData.forEach(r => {
          if (!userAnswersMap.has(r.user_id)) {
            userAnswersMap.set(r.user_id, {});
          }
          const answerText = optionsMap.get(r.option_id) || 'تمت الإجابة';
          const existing = userAnswersMap.get(r.user_id)![r.question_id];
          userAnswersMap.get(r.user_id)![r.question_id] = existing ? `${existing}، ${answerText}` : answerText;
        });

        const rows: MatrixRow[] = userIds.map(uid => {
          const prof = profilesMap.get(uid);
          const tripleName = getSmartTripleName(prof?.full_name || '');
          return {
            employeeId: uid,
            fullName: tripleName || prof?.full_name?.trim() || 'موظف مشارك',
            jobNumber: prof?.job_number || '-',
            answers: userAnswersMap.get(uid) || {}
          };
        });

        // 7. ترتيب الموظفين أبجدياً تصاعدياً حسب الحروف (أ، ب، ت...)
        rows.sort((a, b) => a.fullName.localeCompare(b.fullName, 'ar'));

        if (isMounted) {
          setPoll(pollData);
          setQuestions(qData || []);
          setMatrix(rows);
        }
      } catch (err: any) {
        console.error('Failed to load poll matrix:', err);
        if (isMounted) {
          setErrorMsg(err.message || 'حدث خطأ أثناء تحميل بيانات تقرير الاستطلاع');
        }
      } finally {
        if (isMounted) setLoading(false);
      }
    }

    loadPollMatrix();

    return () => {
      isMounted = false;
    };
  }, [pollId]);

  // إغلاق المودال بمفتاح Escape
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const handlePrint = () => {
    window.print();
  };

  const COLS_PER_ROW = 6;
  const questionChunks: QuestionItem[][] = [];
  for (let i = 0; i < questions.length; i += COLS_PER_ROW) {
    questionChunks.push(questions.slice(i, i + COLS_PER_ROW));
  }
  const rowsPerEmployee = Math.max(1, questionChunks.length);

  return createPortal(
    <div id="poll-matrix-portal-root" className="fixed inset-0 z-[99999] bg-black/80 backdrop-blur-md flex flex-col p-2 sm:p-4 overflow-y-auto">
      {/* Stylesheet الخاصة بالطباعة العرضية A4 Landscape */}
      <style>{`
        @media print {
          @page {
            size: A4 landscape;
            margin: 8mm 6mm;
          }
          html, body {
            visibility: visible !important;
            background: white !important;
            color: black !important;
            height: auto !important;
            overflow: visible !important;
            margin: 0 !important;
            padding: 0 !important;
          }
          #root {
            display: none !important;
          }
          #poll-matrix-portal-root,
          #poll-matrix-portal-root * {
            visibility: visible !important;
          }
          #poll-matrix-portal-root,
          #poll-matrix-modal-card,
          #poll-matrix-scroll-wrap {
            position: static !important;
            inset: auto !important;
            display: block !important;
            width: 100% !important;
            max-width: 100% !important;
            height: auto !important;
            max-height: none !important;
            overflow: visible !important;
            margin: 0 !important;
            padding: 0 !important;
            background: white !important;
            box-shadow: none !important;
            border: none !important;
            border-radius: 0 !important;
          }
          #poll-matrix-print-area {
            position: static !important;
            width: 100% !important;
            max-width: 100% !important;
            margin: 0 !important;
            padding: 0 !important;
            background: white !important;
            color: black !important;
            box-shadow: none !important;
            border: none !important;
          }
          #poll-matrix-portal-root .no-print,
          #poll-matrix-portal-root .no-print * {
            display: none !important;
            visibility: hidden !important;
          }
          table {
            border-collapse: collapse !important;
            width: 100% !important;
            table-layout: fixed !important;
            font-size: 10.5px !important;
          }
          thead {
            display: table-header-group !important;
          }
          tbody.employee-block {
            break-inside: avoid !important;
            page-break-inside: avoid !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
          tbody.employee-block.employee-alt {
            background-color: #f8fafc !important;
          }
          tr {
            break-inside: avoid !important;
            page-break-inside: avoid !important;
          }
          th, td {
            border: 1px solid #cbd5e1 !important;
            padding: 3px 5px !important;
            color: black !important;
            word-wrap: break-word !important;
          }
          th {
            background-color: #f1f5f9 !important;
            border-color: #64748b !important;
            border-bottom: 2px solid #1e293b !important;
            font-weight: bold !important;
          }
          tbody.employee-block tr:first-child td,
          tbody.employee-block td[rowspan] {
            border-top: 2.5px solid #1e3a8a !important;
          }
          tbody.employee-block tr:last-child td,
          tbody.employee-block td[rowspan] {
            border-bottom: 2.5px solid #1e3a8a !important;
          }
        }
      `}</style>

      <div id="poll-matrix-modal-card" className="bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-800 w-full max-w-[98vw] sm:max-w-7xl mx-auto my-auto flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-200">
        
        {/* شريط الإجراءات العلوي الثابت — واضح ومميز */}
        <div className="sticky top-0 z-30 p-3 sm:px-6 bg-slate-100 dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-3 no-print shadow-sm">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-purple-600/10 text-purple-600 dark:text-purple-400 flex items-center justify-center border border-purple-500/20">
              <FileSpreadsheet className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-bold text-sm sm:text-base text-slate-900 dark:text-white flex items-center gap-2">
                <span>تقرير نواتج الاستطلاع الرسمي</span>
                <span className="text-[11px] px-2.5 py-0.5 rounded-full bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300 font-bold">
                  ورقة A4 عرضية (Landscape)
                </span>
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 hidden sm:block">
                مصفوفة تقاطع أسماء الموظفين مرتبين أبجدياً مع أسئلة وإجابات الاستطلاع
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={handlePrint}
              disabled={loading || matrix.length === 0}
              className="flex items-center gap-2 px-4 py-2 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white rounded-xl font-bold text-xs sm:text-sm shadow-md shadow-blue-500/25 transition-all cursor-pointer disabled:opacity-50 active:scale-95"
            >
              <Printer className="w-4 h-4" />
              <span>طباعة التقرير / حفظ PDF</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs sm:text-sm font-bold text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-900/20 hover:bg-red-100 dark:hover:bg-red-900/40 border border-red-200 dark:border-red-800/40 transition-colors cursor-pointer active:scale-95"
              title="إغلاق التقرير والرجوع"
            >
              <X className="w-4 h-4" />
              <span>إغلاق (رجوع)</span>
            </button>
          </div>
        </div>

        {/* جسم المعاينة والطباعة */}
        <div id="poll-matrix-scroll-wrap" className="flex-1 overflow-auto p-4 sm:p-6 bg-slate-100/60 dark:bg-slate-950/60">
          {loading ? (
            <div className="py-20 text-center">
              <Loader2 className="w-10 h-10 animate-spin mx-auto text-purple-600 mb-4" />
              <p className="text-sm font-bold text-slate-600 dark:text-slate-400">
                جاري جلب إجابات الموظفين وبناء مصفوفة الاستطلاع الأبجدية...
              </p>
            </div>
          ) : errorMsg ? (
            <div className="p-8 text-center text-red-500 bg-red-50 dark:bg-red-950/20 rounded-2xl border border-red-200">
              <p className="font-bold">{errorMsg}</p>
            </div>
          ) : matrix.length === 0 ? (
            <div className="py-16 text-center text-slate-500 bg-white dark:bg-slate-800 rounded-2xl border border-slate-200 dark:border-slate-700">
              <Users className="w-12 h-12 text-slate-400 mx-auto mb-3" />
              <h4 className="font-bold text-base">لا توجد إجابات مسجلة بعد</h4>
              <p className="text-xs text-slate-400 mt-1">لم يقم أي موظف بالمشاركة في هذا الاستطلاع حتى الآن.</p>
            </div>
          ) : (
            <div
              id="poll-matrix-print-area"
              className="bg-white text-slate-900 p-6 rounded-2xl shadow-sm border border-slate-200 mx-auto max-w-full font-tajawal"
            >
              {/* ترويسة التقرير الرسمية المدمجة */}
              <div className="border-b-2 border-slate-800 pb-2 mb-2.5">
                <div className="flex items-center justify-between gap-3">
                  <div className="text-center space-y-0.5 leading-tight shrink-0">
                    <p className="text-[11px] font-bold text-slate-600">وزارة الاتصالات</p>
                    <p className="text-[11px] font-bold text-slate-800">الشركة العامة للاتصالات والمعلوماتية</p>
                    <p className="text-xs font-black text-blue-900 whitespace-nowrap">مديرية اتصالات ومعلوماتية كربلاء المقدسة</p>
                    <p className="text-[10px] font-bold text-slate-500">شعبة العلاقات والإعلام</p>
                  </div>

                  <div className="text-center flex-1 min-w-0 px-2">
                    <div className="inline-block px-4 py-1 bg-slate-100 rounded-xl border border-slate-300">
                      <h2 className="text-sm sm:text-base font-black text-slate-900">
                        كشف نواتج وتفاصيل استطلاع الرأي
                      </h2>
                    </div>
                    <p className="text-xs sm:text-sm font-bold text-purple-900 mt-1 max-w-xl mx-auto">
                      {poll?.title}
                    </p>
                  </div>

                  <div className="text-left text-[11px] space-y-0.5 text-slate-600 leading-tight shrink-0">
                    <p><span className="font-bold">تاريخ الاستطلاع:</span> {formatDate(poll?.created_at)}</p>
                    <p><span className="font-bold">تاريخ استخراج التقرير:</span> {formatDate(new Date().toISOString())}</p>
                  </div>
                </div>
              </div>

              {/* دليل الأسئلة المرجعي الديناميكي مع إجمالي المشاركين وعدد الأسئلة في نفس السطر */}
              {questions.length > 0 && (
                <div className="mb-2.5 p-2.5 rounded-xl bg-slate-50 border border-slate-300">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 mb-1.5 border-b border-slate-200">
                    <span className="text-[11px] font-black text-slate-800">
                      دليل أسئلة الاستطلاع
                    </span>
                    <div className="flex items-center gap-4 text-[11px] font-bold text-slate-700">
                      <span><span className="text-blue-900">إجمالي المشاركين:</span> {matrix.length} موظف</span>
                      <span><span className="text-blue-900">عدد الأسئلة:</span> {questions.length} سؤال</span>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-3 gap-y-1 text-[10px] leading-snug text-slate-700">
                    {questions.map((q, idx) => (
                      <div key={q.id} className="flex items-start gap-1">
                        <span className="font-black text-blue-900 shrink-0">س{idx + 1}:</span>
                        <span className="break-words">{q.question_text}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* جدول المصفوفة الديناميكي متعدد الأسطر (6 أسئلة متساوية العرض لكل سطر أمام كل منتسب) */}
              <div className="w-full">
                <table className="w-full text-right border-collapse border border-slate-400 text-xs table-fixed">
                  <colgroup>
                    <col style={{ width: '4%' }} />
                    <col style={{ width: '15%' }} />
                    {Array.from({ length: COLS_PER_ROW }).map((_, colIdx) => (
                      <col key={`col-${colIdx}`} style={{ width: '13.5%' }} />
                    ))}
                  </colgroup>
                  <thead>
                    <tr className="bg-slate-100 text-slate-900 border-b-2 border-slate-500 font-bold">
                      <th className="p-1.5 border border-slate-400 text-center">ت</th>
                      <th className="p-1.5 border border-slate-400">
                        اسم الموظف الثلاثي (أبجدياً)
                      </th>
                      <th
                        colSpan={COLS_PER_ROW}
                        className="p-1.5 border border-slate-400 text-center"
                      >
                        إجابات الاستطلاع ({questions.length} سؤال — موزعة بواقع {Math.min(COLS_PER_ROW, questions.length)} أسئلة في كل سطر)
                      </th>
                    </tr>
                  </thead>
                  {matrix.map((row, rIdx) => {
                    const isAlt = rIdx % 2 === 1;
                    const rowBg = isAlt ? 'bg-slate-50/90 employee-alt' : 'bg-white';
                    return (
                      <tbody key={row.employeeId} className={`employee-block ${rowBg}`}>
                        {questionChunks.map((chunk, cIdx) => {
                          const isFirstChunk = cIdx === 0;
                          const isLastChunk = cIdx === rowsPerEmployee - 1;
                          const topEdgeClass = isFirstChunk ? 'border-t-[2.5px] border-t-blue-900' : '';
                          const bottomEdgeClass = isLastChunk ? 'border-b-[2.5px] border-b-blue-900' : '';
                          return (
                            <tr
                              key={`${row.employeeId}-chunk-${cIdx}`}
                            >
                              {isFirstChunk && (
                                <>
                                  <td
                                    rowSpan={rowsPerEmployee}
                                    className="p-1.5 border border-slate-200 border-t-[2.5px] border-t-blue-900 border-b-[2.5px] border-b-blue-900 text-center font-bold text-slate-700 align-middle text-[11px]"
                                  >
                                    {rIdx + 1}
                                  </td>
                                  <td
                                    rowSpan={rowsPerEmployee}
                                    className="p-1.5 border border-slate-200 border-t-[2.5px] border-t-blue-900 border-b-[2.5px] border-b-blue-900 font-bold text-slate-900 align-middle break-words text-[11px] leading-snug"
                                  >
                                    {row.fullName}
                                  </td>
                                </>
                              )}
                              {chunk.map((q, qSubIdx) => {
                                const qNumber = cIdx * COLS_PER_ROW + qSubIdx + 1;
                                const ans = row.answers[q.id];
                                const hasAnswer = Boolean(ans);
                                return (
                                  <td
                                    key={q.id}
                                    className={`p-1.5 border border-slate-200 ${topEdgeClass} ${bottomEdgeClass} text-right align-top text-[11px] leading-snug`}
                                  >
                                    <span className="font-black text-blue-900 ml-1">س{qNumber}:</span>
                                    <span className={hasAnswer ? 'font-medium text-slate-800' : 'text-slate-400 italic'}>
                                      {hasAnswer ? ans : '—'}
                                    </span>
                                  </td>
                                );
                              })}
                              {/* إكمال الخلايا الفارغة في السطر الأخير إذا لم يكن العدد من مضاعفات 6 */}
                              {Array.from({ length: COLS_PER_ROW - chunk.length }).map((_, emptyIdx) => (
                                <td
                                  key={`empty-${emptyIdx}`}
                                  className={`p-1.5 border border-slate-200 ${topEdgeClass} ${bottomEdgeClass} bg-slate-50/40`}
                                />
                              ))}
                            </tr>
                          );
                        })}
                      </tbody>
                    );
                  })}
                </table>
              </div>

              {/* تذييل التقرير وتوقيعات الاعتماد */}
              <div className="mt-8 pt-4 border-t border-slate-300 flex items-center justify-between text-xs font-bold text-slate-700">
                <div className="text-center w-48">
                  <p>إعداد وتنظيم</p>
                  <p className="mt-8">مسؤول شعبة العلاقات والإعلام</p>
                </div>
                <div className="text-center text-[10px] text-slate-400">
                  <p>نظام الإدارة الموحد — مديرية اتصالات ومعلوماتية كربلاء المقدسة</p>
                  <p>تم استخراج الوثيقة إلكترونياً وتوثيقها وفق إطار B.R.I.C.K المعماري</p>
                </div>
                <div className="text-center w-48">
                  <p>مُصادقة</p>
                  <p className="mt-8">مدير مديرية اتصالات ومعلوماتية كربلاء</p>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* شريط الإجراءات السفلي (لا يظهر في الطباعة) */}
        <div className="p-3 sm:px-6 bg-slate-50 dark:bg-slate-800/80 border-t border-slate-200 dark:border-slate-700 flex items-center justify-between gap-3 no-print">
          <span className="text-xs font-bold text-slate-500 dark:text-slate-400">
            إجمالي المشاركين: {matrix.length} موظفاً
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handlePrint}
              disabled={loading || matrix.length === 0}
              className="flex items-center gap-1.5 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold transition-all disabled:opacity-50 cursor-pointer shadow-sm active:scale-95"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>طباعة / حفظ PDF</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="flex items-center gap-1 px-3.5 py-2 bg-slate-200 dark:bg-slate-700 hover:bg-slate-300 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-200 rounded-xl text-xs font-bold transition-colors cursor-pointer active:scale-95"
            >
              <X className="w-3.5 h-3.5" />
              <span>إغلاق (رجوع)</span>
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};
