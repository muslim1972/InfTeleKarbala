import { useState, useEffect, useCallback, useMemo } from 'react';
import { fetchMyTimeOffHistory, type TofHistoryRow } from '../services/timeOffService';

export function useTimeOffHistory(userId: string | undefined) {
  const todayStr = useMemo(
    () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baghdad' }).format(new Date()),
    []
  );
  const monthStartStr = useMemo(() => `${todayStr.slice(0, 7)}-01`, [todayStr]);

  const [fromDate, setFromDate] = useState(monthStartStr);
  const [toDate, setToDate] = useState(todayStr);
  const [rows, setRows] = useState<TofHistoryRow[]>([]);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    if (!userId) return;
    setLoading(true);
    try {
      const data = await fetchMyTimeOffHistory(fromDate, toDate);
      setRows(data);
    } catch (e) {
      console.error('useTimeOffHistory:', e);
    } finally {
      setLoading(false);
    }
  }, [userId, fromDate, toDate]);

  useEffect(() => {
    load();
  }, [load]);

  return {
    fromDate,
    setFromDate,
    toDate,
    setToDate,
    rows,
    loading,
    reload: load,
  };
}
