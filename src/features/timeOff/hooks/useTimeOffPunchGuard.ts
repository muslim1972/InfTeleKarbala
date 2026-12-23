import { useState, useCallback } from 'react';
import type { TimeLeaveInfo } from '../../attendance/services/leaveIntegrationService';
import {
  evaluateMorningPunchAgainstTimeOff,
  type MorningPunchAction,
} from '../policy/timeOffPolicy';

export type PunchGuardPrompt = Exclude<MorningPunchAction, { kind: 'allow' }>;

export function useTimeOffPunchGuard() {
  const [prompt, setPrompt] = useState<PunchGuardPrompt | null>(null);

  const checkMorningPunch = useCallback(
    (
      nowMinutes: number,
      hasCheckIn: boolean,
      realPunchesCount: number,
      timeLeaves: TimeLeaveInfo[]
    ): boolean => {
      const action = evaluateMorningPunchAgainstTimeOff(
        nowMinutes,
        hasCheckIn,
        realPunchesCount,
        timeLeaves.map(l => ({
          id: l.id,
          subtype: l.subtype,
          status: l.status,
          minutes: l.minutes,
          startTime: l.startTime,
          endTime: l.endTime,
          reason: l.reason,
        }))
      );
      if (action.kind === 'allow') {
        return false;
      }
      setPrompt(action);
      return true;
    },
    []
  );

  const dismissPrompt = useCallback(() => setPrompt(null), []);

  return { prompt, checkMorningPunch, dismissPrompt };
}
