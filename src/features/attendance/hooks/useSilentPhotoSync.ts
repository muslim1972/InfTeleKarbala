/**
 * خطاف للمزامنة الصامتة للقطات الحضور المعلقة في IndexedDB
 * Silent sync hook for attendance snapshots in background
 */

import { useEffect, useRef } from 'react';
import { supabase } from '../../../lib/supabase';
import { getPendingSnapshots, savePendingSnapshot, removePendingSnapshot } from '../utils/pendingSnapshotStorage';
import { uploadSnapshot } from '../utils/snapshotStorage';

export const useSilentPhotoSync = () => {
  const isSyncingRef = useRef(false);

  useEffect(() => {
    const runSync = async () => {
      if (isSyncingRef.current || !navigator.onLine) return;
      isSyncingRef.current = true;

      try {
        const pending = await getPendingSnapshots();
        if (!pending || pending.length === 0) {
          isSyncingRef.current = false;
          return;
        }

        // رفع بطيء ومتقطع لتفادي إجهاد السيرفر
        for (const item of pending) {
          const {data:{session}} = await supabase.auth.getSession();
          if (!session || session.user.id !== item.userId || Date.now()-Date.parse(item.timestamp)<30000) continue;
          await new Promise(resolve => setTimeout(resolve, 600));
          const {data: state,error: readError}=await supabase.rpc('snapshot_recovery_state',{p_at:item.timestamp});
          if (readError) continue;
          if (state==='complete') { await removePendingSnapshot(item.id); continue; }
          if (state!=='missing') continue;
          const url=item.uploadedUrl || (await uploadSnapshot(item.base64Data, 'recovery_'+item.userId)).url;
          if (!url) continue;
          if (!item.uploadedUrl) await savePendingSnapshot({...item,uploadedUrl:url});
          const {data:linked,error}=await supabase.rpc('link_recovered_snapshot',{
            p_user_id:item.userId,p_snapshot_url:url,p_timestamp:item.timestamp,
          });
          if (!error && linked===true) await removePendingSnapshot(item.id);

        }
      } catch (err) {
        console.warn('[SilentPhotoSync] Sync loop caught error:', err);
      } finally {
        isSyncingRef.current = false;
      }
    };

    // تشغيل عند أول فتح، وعند استعادة اتصال الإنترنت
    void runSync();
    const timer=window.setTimeout(runSync,45000);
    window.addEventListener('online', runSync);

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('online', runSync);
    };
  }, []);
};
