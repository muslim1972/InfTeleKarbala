import { useState, useCallback } from 'react';
import type { TimeLeaveInfo } from '../../attendance/services/leaveIntegrationService';
import {
  evaluateMorningPunchAgainstTimeOff,
  type MorningPunchAction,
} from '../policy/timeOffPolicy';

export type PunchGuardPrompt = Exclude<MorningPunchAction, { kind: 'allow' }>;

export function useTimeOffPunchGuard() {
  const [prompt, setPrompt] = useState<PunchGuardPrompt | null>(null);

  const checkPunch = useCallback(
    (
      nowMinutes: number,
      hasCheckIn: boolean,
      realPunchesCount: number,
      timeLeaves: TimeLeaveInfo[],
      isRoster = false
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
        })),
        isRoster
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

  return { prompt, checkPunch, dismissPrompt };
}
