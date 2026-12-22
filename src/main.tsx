import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router-dom';
import App from './App.tsx';
import { ReleaseNotice } from './components/layout/ReleaseNotice';
import './index.css';
import { ThemeProvider } from './context/ThemeContext';
import { AccessibilityProvider } from './context/AccessibilityContext';
import { ChatSettingsProvider } from './context/ChatSettingsContext';

// 🛡️ تنظيف الكونسول: إخفاء رسائل الديباغ وإبقاء رسائل الخطأ فقط
if (typeof window !== 'undefined') {
  console.log = () => {};
  console.info = () => {};
  console.debug = () => {};
  // سنبقي على console.error و console.warn للضرورة
}

(window as Window & { appEntryReady?: boolean }).appEntryReady = true;

// إنشاء عميل react-query مع إعدادات محسنة
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30000, // 30 ثانية قبل اعتبار البيانات قديمة
      gcTime: 5 * 60 * 1000, // 5 دقائق في الذاكرة
      refetchOnWindowFocus: false,
      retry: 2,
    },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <AccessibilityProvider>
          <ChatSettingsProvider>
            <BrowserRouter>
              <App />
              {import.meta.env.PROD && <ReleaseNotice />}
            </BrowserRouter>
          </ChatSettingsProvider>
        </AccessibilityProvider>
      </ThemeProvider>
    </QueryClientProvider>
  </StrictMode>,
);
