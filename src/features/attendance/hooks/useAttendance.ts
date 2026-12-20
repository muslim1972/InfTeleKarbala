import { useState, useCallback } from 'react';
import {
  attendanceRecordService
} from '../services/attendanceService';
import { webauthnService } from '../services/webauthnService';
import type { AttendanceRecord, AttendanceStats, BiometricVerificationResult } from '../types';

export function useAttendance(employeeId: string) {
  const [todayAttendance, setTodayAttendance] = useState<AttendanceRecord | null>(null);
  const [attendanceHistory, setAttendanceHistory] = useState<AttendanceRecord[]>([]);
  const [stats, setStats] = useState<AttendanceStats | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadTodayAttendance = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const record = await attendanceRecordService.getTodayByEmployeeId(employeeId);
      setTodayAttendance(record || null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'حدث خطأ');
    } finally {
      setLoading(false);
    }
  }, [employeeId]);

  const loadAttendanceHistory = useCallback(async (startDate?: string, endDate?: string) => {
    setLoading(true);
    setError(null);
    try {
      const records = await attendanceRecordService.getByEmployeeId(employeeId, startDate, endDate);
      setAttendanceHistory(records);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'حدث خطأ');
    } finally {
      setLoading(false);
    }
  }, [employeeId]);



  const loadStats = useCallback(async (startDate: string, endDate: string) => {
    setLoading(true);
    setError(null);
    try {
      const statistics = await attendanceRecordService.getStats(employeeId, startDate, endDate);
      setStats(statistics);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'حدث خطأ');
    } finally {
      setLoading(false);
    }
  }, [employeeId]);

  const checkIn = useCallback(async (location?: string, deviceId?: string, useBiometric: boolean = false, snapshotUrl?: string, notes?: string) => {
    setLoading(true);
    setError(null);
    try {
      let verifiedByBiometric = false;
      
      if (useBiometric) {
        const verification = await webauthnService.verify(employeeId);
        if (!verification.success) {
          throw new Error(verification.message || 'فشل التحقق البيومتري');
        }
        verifiedByBiometric = true;
      }

      const record = await attendanceRecordService.checkIn(employeeId, location, deviceId, verifiedByBiometric, snapshotUrl, notes);
      setTodayAttendance(record);
      return record;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'حدث خطأ');
      throw err;
    } finally {
      setLoading(false);
    }
  }, [employeeId]);

  const checkOut = useCallback(async (location?: string, deviceId?: string, useBiometric: boolean = false, snapshotUrl?: string, notes?: string) => {
    setLoading(true);
    setError(null);
    try {
      let verifiedByBiometric = false;
      
      if (useBiometric) {
        const verification = await webauthnService.verify(employeeId);
        if (!verification.success) {
          throw new Error(verification.message || 'فشل التحقق البيومتري');
        }
        verifiedByBiometric = true;
      }

      const record = await attendanceRecordService.checkOut(employeeId, location, deviceId, verifiedByBiometric, snapshotUrl, notes);
      setTodayAttendance(record);
      return record;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'حدث خطأ');
      throw err;
    } finally {
      setLoading(false);
    }
  }, [employeeId]);

  const registerPunch = useCallback(async (
    location?: string,
    deviceId?: string,
    useBiometric: boolean = false,
    snapshotUrl?: string,
    notes?: string,
    bypassLeaveWarning: boolean = false,
    targetSlot?: 'check_in' | 'time_leave_out' | 'time_leave_return' | 'check_out' | 'update_check_out',
    signal?: AbortSignal
  ) => {
    const release = () => setLoading(false);
    signal?.addEventListener('abort', release, { once: true });
    setLoading(true);
    setError(null);
    try {
      let verifiedByBiometric = false;
      if (useBiometric) {
        const verification = await webauthnService.verify(employeeId);
        if (!verification.success) throw new Error(verification.message || 'فشل التحقق البيومتري');
        verifiedByBiometric = true;
      }

      const record = await attendanceRecordService.registerPunch(
        employeeId,
        location,
        deviceId,
        verifiedByBiometric,
        snapshotUrl,
        notes,
        bypassLeaveWarning,
        targetSlot,
        { signal }
      );
      if (signal?.aborted) return record;
      setTodayAttendance(record);
      return record;
    } catch (err) {
      if (signal?.aborted) throw err;
      // تحذير يوم الإجازة يعالجه المكوّن بمودال تأكيد — لا يُعرض كخطأ عام
      const isLeaveDayWarning = (err as any)?.isLeaveDayWarning === true;
      if (!isLeaveDayWarning) {
        setError(err instanceof Error ? err.message : 'حدث خطأ');
      }
      throw err;
    } finally {
      signal?.removeEventListener('abort', release);
      if (!signal?.aborted) release();
    }
  }, [employeeId]);

  const timeLeaveOut = useCallback(async (location?: string, deviceId?: string, useBiometric: boolean = false) => {
    setLoading(true);
    setError(null);
    try {
      let verifiedByBiometric = false;
      if (useBiometric) {
        const verification = await webauthnService.verify(employeeId);
        if (!verification.success) throw new Error(verification.message || 'فشل التحقق البيومتري');
        verifiedByBiometric = true;
      }
      const record = await attendanceRecordService.timeLeaveOut(employeeId, location, deviceId, verifiedByBiometric);
      setTodayAttendance(record);
      return record;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'حدث خطأ');
      throw err;
    } finally {
      setLoading(false);
    }
  }, [employeeId]);

  const timeLeaveReturn = useCallback(async (location?: string, deviceId?: string, useBiometric: boolean = false) => {
    setLoading(true);
    setError(null);
    try {
      let verifiedByBiometric = false;
      if (useBiometric) {
        const verification = await webauthnService.verify(employeeId);
        if (!verification.success) throw new Error(verification.message || 'فشل التحقق البيومتري');
        verifiedByBiometric = true;
      }
      const record = await attendanceRecordService.timeLeaveReturn(employeeId, location, deviceId, verifiedByBiometric);
      setTodayAttendance(record);
      return record;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'حدث خطأ');
      throw err;
    } finally {
      setLoading(false);
    }
  }, [employeeId]);



  return {
    todayAttendance,
    attendanceHistory,
    stats,
    loading,
    error,
    loadTodayAttendance,
    loadAttendanceHistory,
    loadStats,
    checkIn,
    checkOut,
    registerPunch,
    timeLeaveOut,
    timeLeaveReturn
  };
}

export function useBiometricVerification() {
  const [isVerifying, setIsVerifying] = useState(false);
  const [result, setResult] = useState<BiometricVerificationResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const verify = useCallback(async (employeeId: string) => {
    setIsVerifying(true);
    setError(null);
    setResult(null);
    try {
      const result = await webauthnService.verify(employeeId);
      const verificationResult: BiometricVerificationResult = {
        success: result.success,
        confidence: result.success ? 1.0 : 0.0,
        message: result.message,
        employee_id: employeeId
      };
      setResult(verificationResult);
      return verificationResult;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'حدث خطأ');
      throw err;
    } finally {
      setIsVerifying(false);
    }
  }, []);

  return {
    isVerifying,
    result,
    error,
    verify,
    reset: () => {
      setResult(null);
      setError(null);
    }
  };
}
