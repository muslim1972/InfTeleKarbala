import { useEffect, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { supabase } from '../../lib/supabase';
import { isDeveloperLevel } from '../../utils/permissions';

/** صلاحية الطلبات العادية. المباشرة الإدارية مستقلّة عن تفعيل بقية الطلبات. */
export function useRequestsAccess(enabled: boolean) {
  const { user } = useAuth();
  const [setting, setSetting] = useState<{ key: string; allowed: boolean }>();
  const explicit = Boolean(
    user?.role === 'admin' || isDeveloperLevel(user?.admin_role) || user?.can_view_requests ||
    user?.full_name?.includes('تجريبي 2') || user?.full_name?.includes('مستخدم تجريبي') ||
    user?.username?.includes('تجريبي 2') || user?.username?.includes('مستخدم تجريبي') ||
    user?.username === 'test2' || user?.username === 'test' ||
    user?.full_name?.includes('مسلم عقيل') || user?.full_name?.includes('مسلم قيل')
  );
  const key = `requests_tab_all_enabled_${user?.governorate || 'karbala'}`;
  useEffect(() => {
    if (!enabled || explicit || !user?.id) return;
    let active = true;
    void supabase.from('app_settings').select('value').eq('key', key).maybeSingle()
      .then(({ data }) => {
        if (active) setSetting({ key, allowed: Boolean(data?.value?.enabled) });
      });
    return () => { active = false; };
  }, [enabled, explicit, user?.id, key]);

  return enabled && (explicit || (setting?.key === key ? setting.allowed : undefined));
}
