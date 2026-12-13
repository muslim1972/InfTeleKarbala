import { morningLeaveLimits, parseTimeToMinutes, type ResolvedDutyWindows } from './shiftScheduleUtils';

type Day = {start_time?:string|null; end_time?:string|null; is_rest_day?:boolean};
type Leave = Parameters<typeof morningLeaveLimits>[1][number];

// One set of boundaries for the punch and its alerts. Never infer an exception from job title.
export function resolveMorningDuty(base: ResolvedDutyWindows, special: boolean, day?: Day|null) {
  if (!special || day?.is_rest_day) return base;
  const start = parseTimeToMinutes(day?.start_time,-1);
  const end = parseTimeToMinutes(day?.end_time,-1);
  if (start<0 || end<=start || end>=1440) return null;
  return {...base, morningStart:day!.start_time!.slice(0,5), morningEnd:day!.end_time!.slice(0,5),
    morningStartMinutes:start,morningEndMinutes:end,morningOnTimeLimitMinutes:start,
    morningEarlyLeaveLimitMinutes:end,morningEarlyPunchMinMinutes:Math.max(0,start-120),
    morningCheckInWindowStartMinutes:Math.max(0,start-30),morningCheckoutMaxMinutes:end+60};
}

export function coveredDeparture(w:ResolvedDutyWindows,leaves:readonly Leave[],minute:number) {
  if (leaves.some(l=>l.status==='approved' && l.leave_type==='dispatch')) return true;
  return minute >= morningLeaveLimits(w,leaves).departure;
}
