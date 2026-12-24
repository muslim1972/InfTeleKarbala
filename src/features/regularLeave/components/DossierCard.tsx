import React, { useState } from 'react';
import { toast } from 'react-hot-toast';
import { CheckCircle, Loader2, Printer } from 'lucide-react';
import { formatArabicErrorMessage } from '../../../utils/errorMessageFormatter';
import { approveDossier, printDossier } from '../services/regularLeaveService';

interface Props {
  step: 'finance' | 'print';
  requestId: string;
  onDone: () => void;
}

/** إشعار الإضبارة: «موافق وتُطبع» للقسم المالي والإداري، و«طباعة الاستمارة» لموظف الطابعة */
export const DossierCard: React.FC<Props> = ({ step, requestId, onDone }) => {
  const [busy, setBusy] = useState(false);
  const act = async () => {
    setBusy(true);
    try {
      if (step === 'finance') toast.success(await approveDossier(requestId));
      else if (await printDossier(requestId, true)) toast.success('وُثّقت الطباعة، وأُشعر مدير القسم المالي والإداري للتوقيع');
      else return;
      onDone();
    } catch (e) {
      toast.error(formatArabicErrorMessage(e, step === 'finance' ? 'تعذرت الموافقة' : 'تعذرت الطباعة'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" disabled={busy} onClick={() => void act()}
      className={`w-full mt-2 py-2.5 px-4 text-white rounded-xl text-xs font-bold transition flex items-center justify-center gap-2 disabled:opacity-60 ${step === 'finance' ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-indigo-600 hover:bg-indigo-700'}`}>
      {busy ? <Loader2 size={16} className="animate-spin" /> : step === 'finance' ? <CheckCircle size={16} /> : <Printer size={16} />}
      {step === 'finance' ? 'موافق وتُطبع' : 'طباعة الاستمارة'}
    </button>
  );
};

/** إعادة الطباعة من سجل الإشعارات: لا تغيّر الحالة ولا ترسل إشعاراً */
export const DossierReprintButton: React.FC<{ requestId: string }> = ({ requestId }) => {
  const [busy, setBusy] = useState(false);
  const act = async () => {
    setBusy(true);
    try { await printDossier(requestId, false); }
    catch (e) { toast.error(formatArabicErrorMessage(e, 'تعذرت إعادة الطباعة')); }
    finally { setBusy(false); }
  };
  return (
    <button type="button" disabled={busy} onClick={() => void act()}
      className="flex items-center gap-1.5 px-3 py-1 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-bold transition disabled:opacity-60">
      <Printer size={13} />{busy ? 'جارٍ التجهيز...' : 'إعادة طباعة'}
    </button>
  );
};
