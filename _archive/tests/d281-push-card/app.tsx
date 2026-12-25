import { createRoot } from 'react-dom/client';
import { EnablePushCard } from '../../../src/components/notifications/EnablePushCard';
const w = window as any;
w.mount = () => createRoot(document.getElementById('root')!).render(
  <div className="min-h-screen bg-background p-2 font-tajawal text-foreground" dir="rtl">
    <EnablePushCard userId="u1" />
    <button id="punch" className="mx-1 h-28 rounded-2xl border border-slate-300 bg-slate-100 text-sm text-slate-500 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-400" style={{ width: 'calc(100% - 8px)', height: 110 }} onClick={() => { w.punched = true; }}>منطقة البصمة (مكان توضيحي)</button>
  </div>);
