import { useCallback, useEffect, useState } from 'react';
import { fetchDecisionState, type DecisionState } from '../services/decisionStateService';

const DAY_MS = 86_400_000;

/** قراءة واحدة عند الفتح، وثانية عند حلول الموعد إن بقيت النافذة مفتوحة. بلا استطلاع دوري. */
export function useDecisionState(requestId: string, enabled: boolean) {
  const [state, setState] = useState<DecisionState | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [round, setRound] = useState(0);
  const refresh = useCallback(() => setRound(n => n + 1), []);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void fetchDecisionState(requestId).then(next => {
      if (!alive) return;
      setState(next);
      setLoading(false);
      const wait = next?.next_change_ms;
      if (wait && wait < DAY_MS) timer = setTimeout(refresh, wait + 1000);
    });
    return () => { alive = false; clearTimeout(timer); };
  }, [requestId, enabled, round, refresh]);

  return { state, loading, refresh };
}
