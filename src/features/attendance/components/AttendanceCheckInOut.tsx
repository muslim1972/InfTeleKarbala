'use client';

import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useAttendance } from '../hooks/useAttendance';
import { getLocalDateStr, isSameDevice, FACE_REVIEW_NOTE } from '../services/attendanceService';
import { geofenceService } from '../services/geofenceService';
import { geolocationManager } from '../../../utils/GeolocationManager';
import { uploadSnapshot } from '../utils/snapshotStorage';
import {
  getLeaveContext,
  hasLeaveOvertimeNote,
  type DayLeaveInfo,
  type TimeLeaveInfo
} from '../services/leaveIntegrationService';
// ─── المحرك الذكي: تمييز الواجب/الإيفاد عن الإجازات الصارمة في البانرات ───
import { OFFICIAL_DUTY_TYPES } from '../services/attendanceRequestEngine';
import { hasLeaveConflictNote } from '../utils/attendanceCalc';
import { useNavigate } from 'react-router-dom';
import type { AttendanceRecord, WorkLocation } from '../types';
import {
  LogIn, LogOut, MapPin, CheckCircle,
  AlertTriangle, RefreshCw, Camera,
  ShieldCheck, X, User, Clock, XCircle,
  ChevronDown, ChevronUp, Radio, Laptop, Smartphone, FileText, Trash2, Fingerprint
} from 'lucide-react';
import { toast } from 'react-hot-toast';
import { supabase } from '../../../lib/supabase';
import { type LocationTelemetryResult } from '../../../utils/antiSpoofing';
import { useAuth } from '../../../context/AuthContext';
import { isEmployeeDetached, isEmployeeDeceased, getDetachedBlockMessage, getAdministrativeStatusLabel } from '../../../utils/employeeStatusHelpers';
import { DeceasedAlertModal } from '../../../components/ui/DeceasedAlertModal';
import { FaceEnrollment } from './FaceEnrollment';
import { cameraDeadline, useCamera } from '../hooks/useCamera';
import { useFaceDetection } from '../hooks/useFaceDetection';
import { getAverageBrightness, triggerScreenFlash } from '../utils/imageEnhancement';
import { formatArabicErrorMessage } from '../../../utils/errorMessageFormatter';
import { getDeviceFingerprint } from '../../../utils/deviceFingerprint';
import { determineShiftType, validateEarlyCheckIn, getBaghdadDate } from '../utils/shiftRules';
import { getServerNow } from '../services/serverTimeService';
import { useServerTime } from '../hooks/useServerTime';

import { AttendanceReceiptModal } from './AttendanceReceiptModal';

import { removePendingSnapshot, savePendingSnapshot } from '../utils/pendingSnapshotStorage';
import { useSilentPhotoSync } from '../hooks/useSilentPhotoSync';
import {
  loadDutyContext,
  evaluateOfficialDutyStatus,
  type DutyContext
} from '../utils/dutyScheduleValidator';
import { OutsideDutyConfirmModal } from './OutsideDutyConfirmModal';

// ============================================
// Manual Capture Variables
// ============================================
const CAMERA_TIMEOUT_S = 45;

interface CameraState {
  capturing: boolean;
  message: string;
  countdown: number;
}


// ============================================
// Main Component
// ============================================
interface AttendanceCheckInOutProps {
  employeeId: string;
  todayAttendance: AttendanceRecord | null;
  loading: boolean;
  onAttendanceUpdate: () => void;
}

export default function AttendanceCheckInOut({
  employeeId,
  todayAttendance,
  loading,
  onAttendanceUpdate
}: AttendanceCheckInOutProps) {
  const { registerPunch } = useAttendance(employeeId);
  const { user } = useAuth();
  const { isTampered, tamperInfo, forceSync } = useServerTime();
  const [showEnrollment, setShowEnrollment] = useState(false);
  const isEnrolled = !!user?.face_descriptor;

  // ─── تكامل الإجازات: حالة إجازات اليوم ───
  const [leaveCtx, setLeaveCtx] = useState<{ dayLeave: DayLeaveInfo | null; timeLeaves: TimeLeaveInfo[] }>({
    dayLeave: null,
    timeLeaves: []
  });
  // بصمة معلّقة بانتظار تأكيد الموظف (يوم عطلة/استراحة/إجازة أو قبل الدوام الرسمي)
  const [pendingLeavePunch, setPendingLeavePunch] = useState<{ snapshotResult: { url?: string; notes?: string; tempId?: string }; warningMessage?: string; leaveType?: string } | null>(null);
  const navigate = useNavigate();
  const [confirmingPunch, setConfirmingPunch] = useState(false);
  const [pendingTimeOffWarning, setPendingTimeOffWarning] = useState(false);
  const [conflictingTimeOff, setConflictingTimeOff] = useState<TimeLeaveInfo | null>(null);
  const [overrideReason, setOverrideReason] = useState('');
  const [showReasonInput, setShowReasonInput] = useState(false);
  const [cancellingTimeOff, setCancellingTimeOff] = useState(false);
  const hasAcknowledgedTimeOffRef = useRef(false);
  const userOverrideReasonRef = useRef<string>('');
  const abortPunchRef = useRef(false);

  // ─── سياق أوقات وشفتات الدوام الرسمي (المرحلة A) ───
  const [dutyCtx, setDutyCtx] = useState<DutyContext | null>(null);
  const [outsideDutyModal, setOutsideDutyModal] = useState<{ isOpen: boolean; reason: string; badgeText: string } | null>(null);
  const bypassDutyWarningRef = useRef<boolean>(false);

  // ─── محرك التوجيه الذكي للبصمات (فصل الخانات بدقة واعتراض ذكي) ───
  type TargetSlotType = 'check_in' | 'time_leave_out' | 'time_leave_return' | 'check_out' | 'update_check_out' | undefined;
  const targetSlotRef = useRef<TargetSlotType>(undefined);
  const [, setSelectedTargetSlot] = useState<TargetSlotType>(undefined);


  // ─── مهلة الأمان (3 دقائق = 180 ثانية) بين البصمات لمنع التكرار العرضي ───
  const [nowTick, setNowTick] = useState(Date.now());

  // ─── المزامنة الصامتة للقطات المعلقة في الخلفية ───
  useSilentPhotoSync();

  // ─── مودال إيصال وتأكيد البصمة الذكي (امتصاص زمني 10 ثوانٍ) ───
  const [receiptState, setReceiptState] = useState<{
    isOpen: boolean;
    punchTime: string;
    locationName: string;
    shiftName?: string;
    isUploading: boolean;
  }>({
    isOpen: false,
    punchTime: '',
    locationName: '',
    shiftName: '',
    isUploading: false,
  });

  const lastPunchTime = useMemo(() => {
    if (!todayAttendance?.raw_punches || !Array.isArray(todayAttendance.raw_punches) || todayAttendance.raw_punches.length === 0) {
      return 0;
    }
    const nowRef = Date.now();
    // تصفية البصمات: استبعاد البصمات الافتراضية واستبعاد أية بصمات مستقبلية
    const realPastPunches = todayAttendance.raw_punches.filter((p: any) => {
      if (p.is_virtual || p.notes?.includes('افتراضي')) return false;
      const punchMs = new Date(p.time).getTime();
      return !isNaN(punchMs) && punchMs <= nowRef + 60_000;
    });
    if (realPastPunches.length === 0) return 0;
    const last = realPastPunches[realPastPunches.length - 1];
    return last?.time ? new Date(last.time).getTime() : 0;
  }, [todayAttendance?.raw_punches]);

  // تشغيل عدّاد الثانية فقط أثناء نشاط مهلة الأمان (3 دقائق) لتفادي إعادة رسم الشجرة الكاملة كل ثانية أثناء تشغيل الكاميرا والذكاء الاصطناعي
  useEffect(() => {
    const needsTick = lastPunchTime > 0 && (Date.now() - lastPunchTime < 185_000);
    if (!needsTick) return;
    setNowTick(Date.now());
    const timer = window.setInterval(() => {
      const now = Date.now();
      setNowTick(now);
      if (now - lastPunchTime >= 185_000) {
        window.clearInterval(timer);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [lastPunchTime]);

  const cooldownRemaining = useMemo(() => {
    if (!lastPunchTime) return 0;
    const elapsed = Math.floor((nowTick - lastPunchTime) / 1000);
    // حماية قاطعة: إذا كان الفارق الزمني سالباً أو تجاوز المهلة (3 دقائق = 180 ثانية)، فالمهلة صفر
    const cooldownDuration = 180;
    if (elapsed < 0 || elapsed >= cooldownDuration) return 0;
    return cooldownDuration - elapsed;
  }, [lastPunchTime, nowTick]);

  const isCooldownActive = cooldownRemaining > 0;

  // ─── حاجز تسوية الدقيقة الأخيرة 23:59 لمنع التعارض مع الفحص المجدول ───
  const isCloseoutMinute = useMemo(() => {
    const bDate = getBaghdadDate(getServerNow());
    return bDate.getHours() === 23 && bDate.getMinutes() === 59;
  }, [nowTick]);

  // ─── التحقق من اعتماد الجهاز الحالي وإدارة طلبات اعتماد الأجهزة البديلة ───
  const [isCurrentDeviceAuthorized, setIsCurrentDeviceAuthorized] = useState<boolean | null>(null);
  const [currentDeviceId, setCurrentDeviceId] = useState<string>('');
  const [primaryDeviceName, setPrimaryDeviceName] = useState<string>('');
  const [pendingDeviceRequest, setPendingDeviceRequest] = useState<any | null>(null);
  const [isSubmittingDeviceRequest, setIsSubmittingDeviceRequest] = useState(false);

  const [reviewers,setReviewers] = useState('');
  useEffect(() => {
    let active=true;
    setReviewers('');
    if (!pendingDeviceRequest?.id) return;
    void Promise.resolve(supabase.rpc('device_reviewers')).then(({data,error})=>{
      if(active && !error && typeof data==='string') setReviewers(data);
    }).catch(()=>{});
    return ()=>{active=false};
  },[pendingDeviceRequest?.id,employeeId]);
  const checkCurrentDevice = useCallback(async () => {
    try {
      const dev = await getDeviceFingerprint();
      setCurrentDeviceId(dev);
      const { data: prof } = await supabase
        .from('profiles')
        .select('primary_device_id')
        .eq('id', employeeId)
        .maybeSingle();

      setPrimaryDeviceName(prof?.primary_device_id || '');

      if (!prof?.primary_device_id) {
        setIsCurrentDeviceAuthorized(true);
        setPendingDeviceRequest(null);
      } else {
        const isAuth = isSameDevice(prof.primary_device_id, dev);
        setIsCurrentDeviceAuthorized(isAuth);

        if (!isAuth) {
          const { data: pendingReq } = await supabase
            .from('device_change_requests')
            .select('*')
            .eq('employee_id', employeeId).eq('new_device_id', dev)
            .eq('status', 'pending')
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle();

          setPendingDeviceRequest(pendingReq || null);
        } else {
          setPendingDeviceRequest(null);
        }
      }
    } catch (e) {
      console.warn('Error checking device authorization:', e);
      setIsCurrentDeviceAuthorized(true);
    }
  }, [employeeId]);

  const handleRequestDeviceApproval = async () => {
    if (!currentDeviceId || isSubmittingDeviceRequest) return;
    setIsSubmittingDeviceRequest(true);
    try {
      const { error } = await supabase.rpc('submit_device_change_request', {
        p_employee_id: employeeId,
        p_old_device_id: primaryDeviceName || 'unknown',
        p_new_device_id: currentDeviceId
      });

      if (error) throw error;

      toast.success('تم إرسال طلب اعتماد هذا الجهاز إلى مسؤول البصمة بنجاح');

      const { data: pendingReq } = await supabase
        .from('device_change_requests')
        .select('*')
        .eq('employee_id', employeeId).eq('new_device_id', currentDeviceId)
        .eq('status', 'pending')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      setPendingDeviceRequest(pendingReq || null);
    } catch (err: any) {
      console.error('Error submitting device change request:', err);
      toast.error(err?.message || 'تعذر إرسال طلب اعتماد الجهاز');
    } finally {
      setIsSubmittingDeviceRequest(false);
    }
  };

  const lastDeviceCheckRef = useRef<number>(0);

  useEffect(() => {
    lastDeviceCheckRef.current = Date.now();
    checkCurrentDevice();

    const handleFocus = () => {
      // تهدئة الفحص عند العودة للتبويبة (مرة كل دقيقتين) حتى لا يضرب قاعدة البيانات مع كل نافذة إذن كاميرا/GPS
      if (Date.now() - lastDeviceCheckRef.current < 120_000) return;
      lastDeviceCheckRef.current = Date.now();
      checkCurrentDevice();
    };
    window.addEventListener('focus', handleFocus);

    // اشتراك لحظي لمزامنة اعتماد الجهاز فور موافقة المشرف
    const channel = supabase
      .channel(`device_auth_${employeeId}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'device_change_requests',
        filter: `employee_id=eq.${employeeId}`
      }, () => {
        checkCurrentDevice();
        onAttendanceUpdate?.();
      })
      .on('postgres_changes', {
        event: 'UPDATE',
        schema: 'public',
        table: 'profiles',
        filter: `id=eq.${employeeId}`
      }, () => {
        checkCurrentDevice();
      })
      .subscribe();

    return () => {
      window.removeEventListener('focus', handleFocus);
      supabase.removeChannel(channel).catch(() => {});
    };
  }, [checkCurrentDevice, todayAttendance, employeeId, onAttendanceUpdate]);

  // حظر تسجيل البصمة فوراً من البداية إذا كان الجهاز غير معتمد للموظف
  const isBlockedByUnapprovedDevice = Boolean(
    isCurrentDeviceAuthorized === false || todayAttendance?.is_device_pending
  );

  // تاريخ محلي — toISOString() يرجع UTC فيظل «أمس» حتى 03:00 صباحاً بغداد
  // فتُعرض بانرات إجازات اليوم السابق خطأً بعد منتصف الليل
  const todayStr = getLocalDateStr();

  const loadLeaveContext = useCallback(async () => {
    const ctx = await getLeaveContext(employeeId, todayStr);
    setLeaveCtx(ctx);
  }, [employeeId, todayStr]);

  const loadDutyContextData = useCallback(async () => {
    try {
      const ctx = await loadDutyContext(employeeId, todayStr);
      setDutyCtx(ctx);
    } catch (err) {
      console.warn('[DutyScheduleValidator] تعذر تحميل سياق الدوام:', err);
    }
  }, [employeeId, todayStr]);

  useEffect(() => {
    loadLeaveContext().catch(err => console.warn('[LeaveIntegration] تعذر جلب إجازات اليوم:', err));
    loadDutyContextData().catch(err => console.warn('[DutyScheduleValidator] تعذر جلب سياق الدوام:', err));
  }, [loadLeaveContext, loadDutyContextData]);

  const debugStatsRef = useRef({
    frames: 0,
    faces: 0,
    minDistance: 999,
    minEar: 999,
    lastDistance: 999,
    lastEar: 999,
    matchFrames: 0
  });

  const showDebugAlert = useCallback(() => {
    if (!isEnrolled) return;
    const stats = debugStatsRef.current;
    const msg = `📊 تقرير الفحص (Debug):
- اللقطات المعالجة: ${stats.frames}
- مرات رصد الوجه: ${stats.faces}
- إطارات التطابق المستمرة: ${stats.matchFrames}
- أفضل مسافة (التطابق): ${stats.minDistance === 999 ? 'N/A' : stats.minDistance.toFixed(3)} (المطلوب <= 0.48)
- آخر مسافة مقاسة: ${stats.lastDistance === 999 ? 'N/A' : stats.lastDistance.toFixed(3)}
- أفضل رمشة (EAR): ${stats.minEar === 999 ? 'N/A' : stats.minEar.toFixed(3)} (المطلوب < 0.30)
- آخر EAR: ${stats.lastEar === 999 ? 'N/A' : stats.lastEar.toFixed(3)}`;
    if (import.meta.env.DEV) {
      console.log(msg);
    }
  }, [isEnrolled]);

  // Location & Geofencing
  const [loadingLocation, setLoadingLocation] = useState(false);
  const [locationText, setLocationText] = useState('');
  const [geofenceChecked, setGeofenceChecked] = useState(false);
  const [isAllowed, setIsAllowed] = useState(false);
  const [nearestLoc, setNearestLoc] = useState<WorkLocation | undefined>(undefined);
  const [nearestDistance, setNearestDistance] = useState<number | null>(null);
  const [telemetry, setTelemetry] = useState<LocationTelemetryResult | null>(null);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [showAccuracyWarning, setShowAccuracyWarning] = useState(false);
  const lastLocationCheckTimeRef = useRef<number>(0);
  const isAllowedRef = useRef(isAllowed);
  const isCooldownActiveRef = useRef(isCooldownActive);
  useEffect(() => {
    isAllowedRef.current = isAllowed;
  }, [isAllowed]);
  useEffect(() => {
    isCooldownActiveRef.current = isCooldownActive;
  }, [isCooldownActive]);

  // Camera & Face Detection
  const [capturingAction, setCapturingAction] = useState<'punch' | null>(null);
  const [processing, setProcessing] = useState(false);
  const attempt = useRef(0);
  const writing = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const [alertInfo, setAlertInfo] = useState<{ show: boolean; action: 'punch' | null }>({
    show: false,
    action: null
  });
  const [cameraState, setCameraState] = useState<CameraState>({
    capturing: false,
    message: 'يرجى وضع وجهك داخل الدائرة واضغط على زر التقاط الصورة',
    countdown: CAMERA_TIMEOUT_S
  });
  
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const countdownIntervalRef = useRef<number | null>(null);
  const capturedRef = useRef(false);

  const { videoRef, isCameraOpen: cameraOpen, startCamera, stopCamera, captureFrame } = useCamera();
  const { loadModels, detectFaceInFrame } = useFaceDetection();
  const screenFlashCleanupRef = useRef<(() => void) | null>(null);

  // ---- Preload Face Models Silently on Mount ----
  useEffect(() => {
    loadModels(false).catch(err => {
      console.warn('Silent background face models preload:', err);
    });
  }, [loadModels]);

  // ---- Geofence Logic with Anti-Spoofing & Telemetry ----
  const verifyLocationAndGeofence = useCallback(async (showToast = false): Promise<boolean> => {
    // أثناء مهلة الأمان (3 دقائق)، لا يُعاد فحص الموقع ولا تُستنزف الموارد أبداً
    if (isCooldownActiveRef.current) {
      setLoadingLocation(false);
      return isAllowedRef.current;
    }

    setLoadingLocation(true);
    setGeofenceChecked(false);
    try {

      if (showToast) toast.loading('جاري فحص وتدقيق إحداثيات الموقع الجغرافي...', { id: 'geo-verify' });
      const { position, telemetry: telResult } = await cameraDeadline(geolocationManager.getCurrentPositionWithTelemetry(), 20000, 'Position timeout');
      setTelemetry(telResult);

      const { latitude, longitude } = position.coords;
      const geofenceResult = await cameraDeadline(geofenceService.checkEmployeeGeofence(
        employeeId,
        latitude,
        longitude,
        telResult.accuracy
      ), 12000, 'Geofence timeout');
      
      setNearestLoc(geofenceResult.nearestLocation);
      setNearestDistance(geofenceResult.distance ?? null);
      
      const locName = geofenceResult.nearestLocation?.name || 'موقع غير محدد';
      
      // كشف التزييف البرمجي الصريح (Fake GPS / Tamper)
      if (telResult.source === 'mock_suspected') {
        setIsAllowed(false);
        setLocationText(`${latitude.toFixed(6)}, ${longitude.toFixed(6)} - اشتباه تزييف موقع (Fake GPS)`);
        if (showToast) toast.error('تم رصد تزييف للموقع الجغرافي (Fake GPS)! البصمة مرفوضة.', { id: 'geo-verify' });
        setGeofenceChecked(true);
        return false;
      } else if (geofenceResult.allowed) {
        setIsAllowed(true);
        lastLocationCheckTimeRef.current = Date.now();
        const deviceNote = telResult.isDesktop ? 'كمبيوتر' : 'هاتف';
        setLocationText(`${latitude.toFixed(6)}, ${longitude.toFixed(6)} - ${locName} (دقة: ±${telResult.accuracy}م, ${deviceNote})`);
        
        if (showToast) {
          if (telResult.isDesktop) {
            toast('أنت داخل النطاق، ولكن الإشارة تقديرية من كمبيوتر مكتبي — يرجى الانتباه', { icon: '⚠️', id: 'geo-verify' });
          } else if (!telResult.isAccuracyValid) {
            toast('أنت داخل النطاق، ولكن دقة الـ GPS ضعيفة — يرجى تفعيل الموقع الدقيق', { icon: '⚠️', id: 'geo-verify' });
          } else {
            toast.success(`أنت الآن داخل النطاق المسموح لـ: ${locName}`, { id: 'geo-verify' });
          }
        }
        setGeofenceChecked(true);
        return true;
      } else {
        setIsAllowed(false);
        setLocationText(`${latitude.toFixed(6)}, ${longitude.toFixed(6)} - خارج النطاق المسموح`);
        if (showToast) toast.error('أنت خارج النطاق الجغرافي المسموح لتسجيل الحضور!', { id: 'geo-verify' });
        setGeofenceChecked(true);
        return false;
      }
    } catch (err: any) {
      console.error('Error fetching position:', err);
      setLocationText('تعذر تحديد الموقع الجغرافي');
      setIsAllowed(false);
      setGeofenceChecked(true);
      
      const isUnsecureHTTP = window.location.protocol === 'http:' && window.location.hostname !== 'localhost';
      const msg = isUnsecureHTTP
        ? 'يتطلب GPS رابطاً آمناً (HTTPS). يرجى الوصول عبر HTTPS أو تفعيل استثناء الرابط في المتصفح.'
        : 'تعذر تحديد موقعك. يرجى التأكد من تفعيل GPS وإذن الوصول للموقع.';

      if (showToast) toast.error(msg, { id: 'geo-verify' });
      return false;
    } finally {
      setLoadingLocation(false);
    }
  }, [employeeId]);

  // فحص الموقع الأولي عند تحميل الواجهة
  useEffect(() => {
    verifyLocationAndGeofence(false);
  }, [verifyLocationAndGeofence]);

  // إعادة الفحص الدوري كل 30 ثانية فقط في حال كان الموظف خارج النطاق (وفق المخطط الانسيابي)
  useEffect(() => {
    if (isAllowed || isCooldownActive || !geofenceChecked) return;

    const intervalId = window.setInterval(() => {
      if (!isCooldownActiveRef.current && !isAllowedRef.current) {
        verifyLocationAndGeofence(false);
      }
    }, 30000);

    return () => clearInterval(intervalId);
  }, [isAllowed, isCooldownActive, geofenceChecked, verifyLocationAndGeofence]);

  // إعادة فحص هادئة للموقع عند العودة للتبويبة بعد غياب طويل (إذا لم تكن مهلة الأمان نشطة)
  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && !isCooldownActiveRef.current) {
        const elapsed = Date.now() - lastLocationCheckTimeRef.current;
        if (elapsed > 90 * 1000) {
          verifyLocationAndGeofence(false);
        }
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, [verifyLocationAndGeofence]);

  // ---- Camera Cleanup ----
  const handleStopCamera = useCallback(() => {
    if (countdownIntervalRef.current) {
      clearInterval(countdownIntervalRef.current);
      countdownIntervalRef.current = null;
    }
    if (screenFlashCleanupRef.current) {
      screenFlashCleanupRef.current();
      screenFlashCleanupRef.current = null;
    }
    stopCamera();
  }, [stopCamera]);

  // Cleanup on unmount
  useEffect(() => {
    return () => { attempt.current++; handleStopCamera(); };
  }, [handleStopCamera]);

  // ---- Capture Frame & Upload (مع معمارية التأخير الذكي وتفادي الذروة) ----
  const captureAndUpload = useCallback(async (session: number): Promise<{ url?: string; notes?: string; tempId?: string }> => {
    try {
      if (!canvasRef.current) return { notes: '(فشل تقني في التقاط الصورة: لا توجد لوحة رسم)' };

      setProcessing(true);

      let base64Data: string;
      try {
        base64Data = await captureFrame(canvasRef.current);
        if (session !== attempt.current) return {};
      } catch (capErr: any) {
        if (session !== attempt.current) return {};
        console.error('captureFrame failed:', capErr);
        handleStopCamera();
        return { notes: `(فشل التقاط الصورة من الكاميرا: ${capErr?.message || capErr})` };
      }
      handleStopCamera();

      // الحصول على الوقت الحالي والبيئة
      const baghdadNow = getBaghdadDate();
      const timeStr = baghdadNow.toLocaleTimeString('ar-IQ', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true });
      const currentLoc = locationText || 'مقر العمل المعتمد';

      // حفظ الصورة احتياطياً في مخزن الطوارئ الدائم IndexedDB تحسباً لانقطاع الشبكة
      const tempId = `snap_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
      let savedLocally = false;
      if (user?.id) {
        await cameraDeadline(savePendingSnapshot({
          id: tempId,
          userId: user.id,
          base64Data,
          timestamp: new Date().toISOString(),
          punchTimeText: timeStr,
          locationText: currentLoc,
          attempts: 0,
        }), 4000, 'IndexedDB timed out').then(() => { savedLocally = true; }).catch(() => {});
      }

      // محاولة الرفع الهادئة بمهلة 9 ثوانٍ لتتزامن مع واجهة التطمين
      if (session !== attempt.current) return {};
      const upload = await cameraDeadline(uploadSnapshot(base64Data, 'snapshot'), 9000, 'Upload timeout')
        .catch(() => ({ url: null, error: 'تم ترحيل الرفع للخلفية لضمان سرعة الاستجابة' }));
      if (session !== attempt.current) return {};


      return upload.url
        ? { url: upload.url, tempId }
        : { tempId: savedLocally ? tempId : undefined, notes: `(حفظ مؤقت في الجهاز — ${upload.error || 'جاري المزامنة'})` };
    } catch (err: any) {
      if (session !== attempt.current) return {};
      console.error('Error inside captureAndUpload:', err);
      handleStopCamera();
      return { notes: `(خطأ تقني أثناء التقاط الصورة: ${err.message || err})` };
    }
  }, [captureFrame, handleStopCamera, locationText, user?.id]);

  const cancelPunchProcess = useCallback(() => {
    if (writing.current) return;
    setReceiptState(prev => ({ ...prev, isOpen: false, isUploading: false }));
    setProcessing(false);
    attempt.current++;
    setCapturingAction(null);
    capturedRef.current = false;
    bypassDutyWarningRef.current = false;
    handleStopCamera();
    toast('تم إلغاء عملية تثبيت البصمة', { icon: '🛑' });
  }, [handleStopCamera]);

  // Once submission begins, never offer a blind retry or claim cancellation.
  const submitPunch = useCallback(async (url: string | undefined, notes: string | undefined, bypass: boolean) => {
    if (writing.current) throw new Error('طلب البصمة قيد التثبيت');
    writing.current = true;
    setSubmitting(true);
    const controller = new AbortController();
    try {
      const session = attempt.current;
      const deviceId = await cameraDeadline(getDeviceFingerprint(), 7000, 'تعذر قراءة معرّف الجهاز');
      if (session !== attempt.current) throw new Error('أُلغيت محاولة التسجيل');
      const result = registerPunch(locationText, deviceId, false, url, notes, bypass, targetSlotRef.current, controller.signal);
      const saved = await cameraDeadline(result, 30000, 'تعذر تأكيد تسجيل البصمة. تحقق من السجل قبل أي محاولة أخرى');
      if (session !== attempt.current || !url || notes?.includes(FACE_REVIEW_NOTE)) return;
      // Show a receipt only for an acknowledged snapshot. Never present local capture time as server time.
      const punch = Array.isArray(saved?.raw_punches)
        ? saved.raw_punches.find((p: {snapshot_url?: string}) => p?.snapshot_url === url)
        : undefined;
      if (punch?.time && Number.isFinite(Date.parse(punch.time))) {
        const punchTime = getBaghdadDate(new Date(punch.time)).toLocaleTimeString('ar-IQ', {
          hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true
        });
        setReceiptState({ isOpen: true, punchTime, locationName: locationText || 'مقر العمل المعتمد', isUploading: false });
      }
    } finally {
      controller.abort();
      writing.current = false;
      setSubmitting(false);
    }
  }, [locationText, registerPunch]);

  const completeAction = useCallback(async (_currentAction: 'punch', snapshotResult: { url?: string; notes?: string; tempId?: string }) => {
    if (!snapshotResult.url && !snapshotResult.tempId) {
      handleStopCamera();
      setReceiptState(prev => ({ ...prev, isOpen: false, isUploading: false }));
      setProcessing(false);
      setCapturingAction(null);
      toast.error('لم تُسجّل البصمة لتعذر حفظ الصورة. أعد المحاولة أو استخدم جهاز FingerTec');
      return;
    }
    if (abortPunchRef.current) {
        abortPunchRef.current = false;
        return;
    }
    setProcessing(true);
    try {
      try {
        let finalNotes = snapshotResult.notes;
        if (hasAcknowledgedTimeOffRef.current) {
          const reasonStr = userOverrideReasonRef.current?.trim() || 'وضع طارئ';
          const warningText = ` (تثبيت بطلب الموظف: ${reasonStr})`;
          finalNotes = finalNotes ? finalNotes + warningText : warningText;
        }
        const shouldBypassWarning = Boolean(bypassDutyWarningRef.current);
        await submitPunch(snapshotResult.url, finalNotes, shouldBypassWarning);
        bypassDutyWarningRef.current = false;
      } catch (err: any) {
        // تحذير يوم الإجازة أو العطلة أو قبل الدوام الرسمي: يوقف التثبيت ويعرض مودال التأكيد
        setReceiptState(prev => ({ ...prev, isOpen: false, isUploading: false }));
        if (err?.isLeaveDayWarning) {
          setPendingLeavePunch({
            snapshotResult,
            warningMessage: err.warningMessage,
            leaveType: err.leaveType
          });
          return;
        }
        throw err;
      }
      if (snapshotResult.url && snapshotResult.tempId) void removePendingSnapshot(snapshotResult.tempId);
      // نجاح تسجيل البصمة — لا رسالة سلبية إذا كانت الصورة في طور المزامنة
      if (snapshotResult.notes?.includes(FACE_REVIEW_NOTE)) {
        setAlertInfo({ show: true, action: _currentAction });
      } else if (snapshotResult.url) {
        toast.success('تم تثبيت البصمة وتأمين السجل بنجاح');
      } else {
        toast.success('تم تسجيل البصمة بنجاح وجاري المزامنة');
      }

      onAttendanceUpdate();
      loadLeaveContext();
    } catch (err: any) {
      toast.error(formatArabicErrorMessage(err, 'فشل تنفيذ عملية البصمة'));
    } finally {
      setProcessing(false);
      setCapturingAction(null);
      capturedRef.current = false;
    }
  }, [submitPunch, handleStopCamera, onAttendanceUpdate, loadLeaveContext]);

  // ---- تأكيد البصمة في يوم الإجازة ("تثبيت البصمة رغم ذلك") ----
  const confirmLeaveDayPunch = useCallback(async () => {
    if (!pendingLeavePunch || writing.current) return;
    setConfirmingPunch(true);
    try {
      await submitPunch(pendingLeavePunch.snapshotResult.url, pendingLeavePunch.snapshotResult.notes, true);
      if (pendingLeavePunch.snapshotResult.url && pendingLeavePunch.snapshotResult.tempId) void removePendingSnapshot(pendingLeavePunch.snapshotResult.tempId);
      if (pendingLeavePunch.snapshotResult.notes?.includes(FACE_REVIEW_NOTE)) {
        setAlertInfo({ show: true, action: 'punch' });
      } else if (pendingLeavePunch.leaveType === 'before_six_am') {
        toast.success('تم تثبيت البصمة قبل الدوام الرسمي وإشعار المسؤول المباشر والبديل');
      } else if (pendingLeavePunch.snapshotResult.url) {
        toast.success('تم تثبيت البصمة — سيُحتسب الدوام إضافياً وإشعار المسؤول المباشر والبديل');
      } else {
        toast('تم تسجيل البصمة، لكن تعذر حفظ الصورة — يرجى إبلاغ المسؤول', { icon: '⚠️', duration: 6000 });
      }
      onAttendanceUpdate();
      loadLeaveContext();
    } catch (err: any) {
      toast.error(formatArabicErrorMessage(err, 'فشل تنفيذ عملية البصمة'));
    } finally {
      setConfirmingPunch(false);
      setPendingLeavePunch(null);
    }
  }, [pendingLeavePunch, submitPunch, onAttendanceUpdate, loadLeaveContext]);

  // ---- Manual Capture Action ----
  const handleManualCapture = useCallback(() => {
    if (capturedRef.current || !capturingAction) return;
    capturedRef.current = true;
    
    // Clear auto-close timeout
    if (countdownIntervalRef.current) {
      window.clearInterval(countdownIntervalRef.current);
    }
    
    setCameraState(prev => ({ ...prev, capturing: true, message: 'ابتسم! جاري التقاط الصورة...' }));
    
    const session = attempt.current;
    // 1 second delay to allow user to look at lens
    window.setTimeout(async () => {
      try {
        if (session !== attempt.current) return;
        const result = await captureAndUpload(session);
        if (session === attempt.current) await completeAction(capturingAction, result);
      } catch (err: any) {
        console.error('Error in manual capture:', err);
        toast.error('فشل التقاط الصورة بسبب خلل غير متوقع');
        setProcessing(false);
        setCapturingAction(null);
      }
    }, 1000);
  }, [capturingAction, captureAndUpload, completeAction]);

  // ---- Open Camera & Start Process ----
  const startFaceDetection = useCallback(async (action: 'punch') => {
    const session = attempt.current;
    if (!videoRef.current || !isEnrolled || !user?.face_descriptor) return;
    
    try {
      setCameraState(prev => ({ ...prev, message: 'جارٍ تجهيز نماذج الوجه. تحقق من اتصالك بالشبكة' }));
      if (session !== attempt.current) return;
      await loadModels();
      if (session !== attempt.current) return;
      setCameraState(prev => ({ ...prev, message: 'يرجى وضع وجهك داخل الدائرة ورمش العينين' }));
    } catch (err) {
      if (session !== attempt.current) return;
      toast.error('تعذر تجهيز نماذج الوجه. تحقق من الاتصال وأعد المحاولة أو استخدم FingerTec');
      handleStopCamera();
      setProcessing(false);
      setCapturingAction(null);
      return;
    }
    
    // Determine if we have a single descriptor or an array of descriptors
    let referenceDescriptors: Float32Array[] = [];
    if (Array.isArray(user.face_descriptor)) {
      if (Array.isArray(user.face_descriptor[0])) {
        // Multiple descriptors
        referenceDescriptors = user.face_descriptor.map(d => new Float32Array(d));
      } else {
        // Single descriptor
        referenceDescriptors = [new Float32Array(user.face_descriptor)];
      }
    } else {
      toast.error('بيانات بصمة الوجه غير صالحة');
      handleStopCamera();
      setProcessing(false);
      setCapturingAction(null);
      return;
    }

    // Check for low light and activate flash if needed
    if (videoRef.current) {
      const brightness = getAverageBrightness(videoRef.current);
      if (brightness < 60) {
        toast('تم تفعيل إضاءة الشاشة نظراً لضعف الإضاءة', { icon: '💡' });
        screenFlashCleanupRef.current = triggerScreenFlash();
      }
    }

    // Start interaction countdown NOW (full countdown duration dedicated to actual face interaction)
    let remaining = CAMERA_TIMEOUT_S;
    if (countdownIntervalRef.current) {
      window.clearInterval(countdownIntervalRef.current);
    }
    setCameraState(prev => ({ ...prev, countdown: remaining }));
    const expiresAt = Date.now() + CAMERA_TIMEOUT_S * 1000;
    let isDetecting = true;
    // Review the frozen frame itself. Do not queue an unlinked review photo for later sync.
    const submitForReview = async () => {
      try {
        const frame = document.createElement('canvas');
        const image = await captureFrame(frame);
        if (session !== attempt.current) return;
        handleStopCamera();
        setProcessing(true);
        const { detection } = await cameraDeadline(detectFaceInFrame(frame, referenceDescriptors), 10000, 'Review detection timeout');
        if (session !== attempt.current) return;
        if (!detection) throw new Error('No face in review frame');
        const { url } = await cameraDeadline(uploadSnapshot(image, 'snapshot'), 15000, 'Review upload timeout');
        if (session !== attempt.current) return;
        if (!url) throw new Error('Review upload failed');
        await completeAction(action, { url, notes: FACE_REVIEW_NOTE });
      } catch {
        if (session !== attempt.current) return;
        handleStopCamera();
        setProcessing(false);
        setCapturingAction(null);
        toast.error('لم تُسجّل البصمة. تعذّر حفظ لقطة يظهر فيها الوجه. أعد المحاولة أو استخدم جهاز FingerTec');
      }
    };
    countdownIntervalRef.current = window.setInterval(() => {
      if (session !== attempt.current || capturedRef.current) return;
      remaining = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
      setCameraState(prev => ({ ...prev, countdown: remaining }));
      if (remaining <= 0) {
        isDetecting = false;
        capturedRef.current = true;
        if (countdownIntervalRef.current) clearInterval(countdownIntervalRef.current);
        void submitForReview();
      }
    }, 1000);

    let errors = 0;
    let activeInputSize = 320;
    let isFirstInference = true;
    const detectLoop = async () => {
      if (session !== attempt.current || capturedRef.current || !videoRef.current || !isDetecting) return;

      try {
        debugStatsRef.current.frames++;
        const inferenceBudgetMs = isFirstInference ? 18000 : 10000;
        isFirstInference = false;

        const { detection, distance, ear } = await cameraDeadline(
          detectFaceInFrame(videoRef.current, referenceDescriptors, activeInputSize),
          inferenceBudgetMs,
          'Face inference timeout'
        );
        errors = 0;
        if (Date.now() >= expiresAt) return;
        if (session !== attempt.current || !isDetecting || capturedRef.current) return;

        if (detection) {
          debugStatsRef.current.faces++;
          debugStatsRef.current.minDistance = Math.min(debugStatsRef.current.minDistance, distance);
          debugStatsRef.current.lastDistance = distance;
          
          if (distance <= 0.45) {
            debugStatsRef.current.matchFrames++;
            setCameraState(prev => ({ ...prev, message: 'تم رصد الوجه! يرجى الثبات أو رمش العينين...' }));
            
            debugStatsRef.current.minEar = Math.min(debugStatsRef.current.minEar, ear);
            debugStatsRef.current.lastEar = ear;

            const isPerfectMatch = distance <= 0.38 && debugStatsRef.current.matchFrames >= 3;
            const isGoodMatchWithBlink = distance <= 0.42 && ear < 0.28;
            const isGoodMatchWithHold = distance <= 0.45 && debugStatsRef.current.matchFrames >= 15;

            if (isPerfectMatch || isGoodMatchWithBlink || isGoodMatchWithHold) {
              isDetecting = false;
              if (capturedRef.current) return;
              capturedRef.current = true;
              
              setCameraState(prev => ({ ...prev, message: 'تم التحقق بنجاح! جاري تثبيت البصمة...' }));
              showDebugAlert();
              
              try {
                const result = await captureAndUpload(session);
                if (session === attempt.current) await completeAction(action, result);
              } catch (actErr: any) {
                console.error('Face verification action failed:', actErr);
                toast.error(formatArabicErrorMessage(actErr, 'تعذر تثبيت البصمة'));
                setProcessing(false);
                setCapturingAction(null);
                capturedRef.current = false;
              }
              return; // Stop loop
            }
          } else {
            // Reset match frames if face distance exceeds threshold
            debugStatsRef.current.matchFrames = 0;
            setCameraState(prev => ({ ...prev, message: 'وجهك غير متطابق بدقة كافية. يرجى الاقتراب وتعديل الإضاءة' }));
          }
        } else {
          setCameraState(prev => ({ ...prev, message: 'يرجى وضع وجهك داخل الإطار البيضاوي' }));
        }
      } catch (err: any) {
        if (session !== attempt.current || !isDetecting || capturedRef.current) return;
        if (err?.message === 'Face inference timeout' && activeInputSize > 224) {
          activeInputSize = 224;
          window.setTimeout(detectLoop, 150);
          return;
        }
        if (++errors >= 3 || err?.message === 'Face inference timeout') {
          isDetecting = false;
          handleStopCamera();
          setProcessing(false);
          setCapturingAction(null);
          toast.error('تعذّر تشغيل مطابقة الوجه. أعد المحاولة أو استخدم جهاز FingerTec');
          return;
        }
      }

      // Continue loop with a short interval to give processing time
      if (!capturedRef.current && isDetecting) {
        window.setTimeout(detectLoop, 150);
      }
    };
    
    // Start detection loop immediately
    detectLoop();

    return () => { isDetecting = false; };
  }, [user?.id, user?.face_descriptor, isEnrolled, captureAndUpload, completeAction, showDebugAlert, loadModels, detectFaceInFrame, videoRef, handleStopCamera, captureFrame]);

  const openCamera = useCallback(async (action: 'punch') => {
    // 0. التحقق من اعتماد الجهاز: منع البصمة نهائياً من أي جهاز غير معتمد
    if (isBlockedByUnapprovedDevice) {
      toast.error('لا يمكن تسجيل البصمة من جهاز غير معتمد. يرجى مراجعة مسؤول البصمة لاعتماد جهازك أولاً.', {
        id: 'device-block',
        duration: 5000
      });
      return;
    }

    if (writing.current || cameraOpen || processing || capturingAction) return;
    const session = ++attempt.current;
    // 1. فحص حداثة وصلاحية الموقع الجغرافي (TTL: 90 ثانية)
    // لمنع التحايل في حال ترك الموظف الشاشة مفتوحة في الصباح وغادر للمنزل (حالة A)
    const LOCATION_TTL_MS = 90 * 1000;
    const isLocationStale = !lastLocationCheckTimeRef.current || (Date.now() - lastLocationCheckTimeRef.current > LOCATION_TTL_MS);

    let currentAllowed = isAllowed;
    if (isLocationStale || !geofenceChecked) {
      currentAllowed = await verifyLocationAndGeofence(true);
      if (session !== attempt.current) return;
    }

    if (!currentAllowed) {
      toast.error('لا يمكن التنفيذ: يجب أن تكون متواجداً في نطاق الدائرة ومطابقاً للشروط', { id: 'geo-verify' });
      return;
    }

    const hasExistingPunch = Boolean(todayAttendance?.check_in);

    try {
      const freshCtx = await cameraDeadline(getLeaveContext(employeeId, todayStr), 9000, 'Leave check timeout');
      if (session !== attempt.current) return;
      setLeaveCtx(freshCtx);

      // تراتبية وأولوية البصمة:
      // 1. إذا لم يكن للموظف بصمة حضور للشفت (Check-in)، فالبصمة الحالية هي بصمة دوام أصلية للشفت!
      //    ولا يُفحص التعارض إلا إذا كانت الإجازة الزمنية من نوع بداية الدوام (shift_start - نوع A).
      // 2. أما إجازات وسط الدوام (mid_shift - نوع B) أو نهاية الدوام (shift_end - نوع C) فيُفحص تعارضها
      //    فقط بعد أن يكون الموظف قد أثبت حضور دوامه بالفعل (hasExistingPunch = true).
      const applicableTimeLeaves = freshCtx.timeLeaves.filter(l => {
        const isShiftStart = (l as any).time_off_subtype === 'shift_start' || l.reason?.includes('بداية الدوام');
        if (!hasExistingPunch) {
          return isShiftStart;
        }
        return !isShiftStart;
      });

      if (applicableTimeLeaves.length > 0 && !hasAcknowledgedTimeOffRef.current) {
        let bypassWarning = false;
        let conflictItem: TimeLeaveInfo | null = null;

        // استخراج الوقت الحالي بالساعات والدقائق بتوقيت بغداد المعتمد
        const baghdadTimeStr = new Intl.DateTimeFormat('en-GB', {
          timeZone: 'Asia/Baghdad',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false
        }).format(getServerNow());
        const [curH, curM] = baghdadTimeStr.split(':').map(Number);
        const nowMinutes = curH * 60 + curM;

        for (const l of applicableTimeLeaves) {
            conflictItem = l;
            const outMatch = l.reason?.match(/ساعة الخروج:\s*(\d{2}:\d{2})/);
            const returnMatch = l.reason?.match(/(?:ساعة العودة|نهاية الدوام):\s*(\d{2}:\d{2})/);
            
            if (outMatch) {
                const [h, m] = outMatch[1].split(':').map(Number);
                const outMins = h * 60 + m;
                if (Math.abs(nowMinutes - outMins) <= 5) {
                    bypassWarning = true;
                    break;
                }
            }
            if (returnMatch) {
                const [h, m] = returnMatch[1].split(':').map(Number);
                const retMins = h * 60 + m;
                if (Math.abs(nowMinutes - retMins) <= 5) {
                    bypassWarning = true;
                    break;
                }
            }
        }
        
        if (!bypassWarning) {
            setConflictingTimeOff(conflictItem);
            setPendingTimeOffWarning(true);
            return;
        } else {
            hasAcknowledgedTimeOffRef.current = true;
        }
      }
    } catch (err) {
      if (session !== attempt.current) return;
      console.warn('Failed to fetch fresh leave context:', err);
    }

    if (isTampered) {
      toast(tamperInfo.message, { icon: '⚠️', duration: 5000 });
    }

    // تحديد نوع الدوام بدقة استناداً إلى سياق الدوام المحمل (Roster/Shifts vs Morning)
    const effectiveWorkScheduleId = (user as any)?.work_schedule_id;
    const shiftType = dutyCtx?.shiftType || determineShiftType(
      { work_schedule_id: effectiveWorkScheduleId, work_schedule: (user as any)?.work_schedule },
      null
    );

    if (!hasExistingPunch && !effectiveWorkScheduleId) {
      if (shiftType === 'morning') {
        const nowServer = getServerNow();
        const bDate = getBaghdadDate(nowServer);
        if (bDate.getHours() < 6) {
          toast.error('الدوام الصباحي يبدأ على أقل تقدير عند الساعة 6:00 صباحاً');
          return;
        }
      } else {
        const earlyCheck = validateEarlyCheckIn(shiftType, getServerNow());
        if (!earlyCheck.allowed) {
          toast.error(earlyCheck.message || 'لا يسمح بتثبيت الحضور قبل 6:30ص');
          return;
        }
      }
    }

    // Reset debug stats for a new session
    debugStatsRef.current = {
      frames: 0,
      faces: 0,
      minDistance: 999,
      minEar: 999,
      lastDistance: 999,
      lastEar: 999,
      matchFrames: 0
    };

    capturedRef.current = false;
    setCapturingAction(action);
    setProcessing(true);
    setCameraState({
      capturing: false,
      message: 'جارٍ تشغيل الكاميرا...',
      countdown: 0,
    });

    try {
      const stream = await startCamera();
      if (session !== attempt.current) return;
      const ready = new Promise<HTMLVideoElement>((resolve, reject) => {
        const until = Date.now() + 3000;
        const poll = () => {
          if (session !== attempt.current || Date.now() >= until) return reject(new Error('Camera view unavailable'));
          if (videoRef.current) resolve(videoRef.current);
          else window.setTimeout(poll, 50);
        };
        poll();
      });
      const video = await ready;
      if (session !== attempt.current) return;
      video.srcObject = stream;
      await cameraDeadline(video.play(), 8000, 'Video playback timeout');
      if (session !== attempt.current) return;
      setProcessing(false);
      if (isEnrolled) {
        await startFaceDetection(action);
      } else {
        setCameraState(prev => ({ ...prev, countdown: CAMERA_TIMEOUT_S, message: 'يرجى وضع وجهك داخل الدائرة واضغط التقاط' }));
        const until = Date.now() + CAMERA_TIMEOUT_S * 1000;
        countdownIntervalRef.current = window.setInterval(() => {
          if (session !== attempt.current || capturedRef.current) return;
          const countdown = Math.max(0, Math.ceil((until - Date.now()) / 1000));
          setCameraState(prev => ({ ...prev, countdown }));
          if (countdown === 0) {
            capturedRef.current = true;
            handleStopCamera();
            toast.error('تم إلغاء العملية لعدم التفاعل');
            setProcessing(false);
            setCapturingAction(null);
          }
        }, 1000);
      }
    } catch {
      if (session !== attempt.current) return;
      handleStopCamera();
      setProcessing(false);
      setCapturingAction(null);
      toast.error('تعذر فتح الكاميرا. لم تُسجّل البصمة. تحقق من الإذن أو استخدم جهاز FingerTec');
    }
  }, [isAllowed, cameraOpen, processing, capturingAction, isEnrolled, startCamera, videoRef, startFaceDetection, handleStopCamera, verifyLocationAndGeofence, geofenceChecked, isBlockedByUnapprovedDevice]);

  // ---- Cancel Camera ----
  const cancelCamera = useCallback(() => {
    setProcessing(false);
    capturedRef.current = true; // prevent further captures
    bypassDutyWarningRef.current = false;
    attempt.current++;
    handleStopCamera();
    setCapturingAction(null);
  }, [handleStopCamera]);

  // ---- النقر على زر تثبيت البصمة الأخضر مع التحقق المسبق من أوقات وشفتات الدوام الرسمي (المرحلة A) ----
  const handlePunchButtonClick = useCallback(() => {
    targetSlotRef.current = undefined;
    setSelectedTargetSlot(undefined);

    // 0. حظر مباشر من البداية إذا كان الجهاز غير معتمد
    if (isBlockedByUnapprovedDevice) {
      toast.error('لا يمكن تسجيل البصمة من جهاز غير معتمد. يرجى مراجعة مسؤول البصمة أولاً.', { id: 'device-block' });
      return;
    }

    // 0.1 حاجز دقيقة التسوية اليومية في السيرفر 23:59 لمنع التعارض
    if (isCloseoutMinute) {
      toast.error('تجري الآن عملية المعالجة المجدولة لنهاية اليوم (23:59). يُرجى الانتظار دقيقة واحدة حتى 00:00 لبدء تسجيل بصمة اليوم الجديد.', {
        id: 'closeout-lock',
        duration: 5000
      });
      return;
    }

    // 1. التحقق اللحظي المسبق من أوقات وشفتات الدوام الرسمي قبل لمس الكاميرا (0ms Latency من الذاكرة)
    if (!bypassDutyWarningRef.current) {
      const dutyEval = evaluateOfficialDutyStatus(dutyCtx, getServerNow());
      if (!dutyEval.isWithinOfficialDuty) {
        setOutsideDutyModal({
          isOpen: true,
          reason: dutyEval.reason,
          badgeText: dutyEval.badgeText
        });
        return;
      }
    }

    // 2. إذا كان ضمن الدوام الرسمي أو تم تأكيد التخطي
    openCamera('punch');
  }, [isBlockedByUnapprovedDevice, isCloseoutMinute, dutyCtx, openCamera]);


  // ---- Helpers ----
  const formatTime = (timeString?: string) => {
    if (!timeString) return '--:--';
    return new Date(timeString).toLocaleTimeString('ar-SA', {
      hour: '2-digit',
      minute: '2-digit'
    });
  };

  if (isEmployeeDeceased(user)) {
    return <DeceasedAlertModal open inline employee={user} />;
  }

  // 🛑 بطاقة المنسب / مجاز 5 سنوات / إجازة معيل اعتباراً من تاريخ الانفكاك
  if (isEmployeeDetached(user, getLocalDateStr())) {
    return (
      <div className="w-full max-w-2xl mx-auto p-6 md:p-8 bg-gradient-to-br from-indigo-50 via-white to-indigo-50/40 dark:from-zinc-900 dark:via-zinc-900/90 dark:to-indigo-950/20 rounded-3xl border-2 border-indigo-300/80 dark:border-indigo-600/40 shadow-xl text-center space-y-4 animate-in fade-in zoom-in-95 duration-300 my-6">
        <div className="space-y-1.5">
          <h2 className="text-xl md:text-2xl font-black text-indigo-950 dark:text-indigo-300 font-tajawal">
            الحساب في حالة: {getAdministrativeStatusLabel(user?.administrative_status)}
          </h2>
          <p className="text-sm font-bold text-zinc-800 dark:text-zinc-200">
            {user?.full_name}
          </p>
        </div>
        <div className="p-4 bg-indigo-100/70 dark:bg-indigo-900/20 rounded-2xl border border-indigo-200 dark:border-indigo-800/50 text-xs md:text-sm text-indigo-950 dark:text-indigo-200 leading-relaxed font-semibold">
          {getDetachedBlockMessage(user)}
        </div>
      </div>
    );
  }

  // 🎖️ بطاقة تكريم المتقاعد: إذا كان الموظف محالاً للتقاعد وتاريخ اليوم >= تاريخ التقاعد
  if (user?.is_retired) {
    const todayStr = getLocalDateStr();
    const isPastOrToday = !user.retirement_date || todayStr >= user.retirement_date;
    if (isPastOrToday) {
      return (
        <div className="w-full max-w-2xl mx-auto p-6 md:p-8 bg-gradient-to-br from-amber-50 via-white to-amber-50/40 dark:from-zinc-900 dark:via-zinc-900/90 dark:to-amber-950/20 rounded-3xl border-2 border-amber-300/80 dark:border-amber-600/40 shadow-xl text-center space-y-5 animate-in fade-in zoom-in-95 duration-500 my-6">
          <div className="w-20 h-20 mx-auto rounded-full bg-gradient-to-tr from-amber-500 to-yellow-400 p-1 shadow-lg shadow-amber-500/20 flex items-center justify-center">
            <div className="w-full h-full rounded-full bg-white dark:bg-zinc-900 flex items-center justify-center text-3xl">
              🎖️
            </div>
          </div>

          <div className="space-y-2">
            <h2 className="text-xl md:text-2xl font-black text-amber-900 dark:text-amber-300 font-tajawal">
              تحية شكر وتقدير وامتنان
            </h2>
            <p className="text-sm md:text-base font-bold text-zinc-800 dark:text-zinc-200">
              الأخ / الأخت: <span className="text-emerald-700 dark:text-emerald-400 font-black">{user.full_name}</span> المحترم
            </p>
          </div>

          <div className="p-4 bg-amber-100/60 dark:bg-amber-900/20 rounded-2xl border border-amber-200 dark:border-amber-800/50 text-xs md:text-sm text-amber-950 dark:text-amber-200 leading-relaxed font-medium">
            تثمّن إدارة وملاكات مديرية اتصالات ومعلوماتية كربلاء عطاءكم الثر وجهودكم المخلصة وتفانيكم طوال سنوات خدمتكم الوظيفية.
            <div className="mt-2 font-bold text-amber-800 dark:text-amber-300">
              أنتم اليوم في شرف التقاعد ومعفون رسمياً من نظام البصمة الإلكترونية. نتمنى لكم دوام الصحة والعافية والتوفيق.
            </div>
          </div>

          <div className="flex flex-wrap justify-center items-center gap-3 pt-2 text-xs text-zinc-600 dark:text-zinc-400">
            {user.retirement_date && (
              <span className="px-3 py-1.5 rounded-xl bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 font-bold">
                📅 تاريخ الإحالة: <span className="font-mono text-zinc-900 dark:text-zinc-100">{user.retirement_date}</span>
              </span>
            )}
            {user.retirement_note && (
              <span className="px-3 py-1.5 rounded-xl bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 font-bold">
                📜 الأمر الإداري: <span className="text-zinc-900 dark:text-zinc-100">{user.retirement_note}</span>
              </span>
            )}
          </div>
        </div>
      );
    }
  }

  return (
    <div className="space-y-4">
      {/* ========== Actions Card ========== */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.1 }}
        className="bg-white dark:bg-slate-800 rounded-2xl shadow-lg border border-slate-100 dark:border-slate-700/50 p-6 md:p-8"
      >
        {/* Processing Indicator */}
        {processing ? (
          <div className="mb-6 bg-slate-50 border border-slate-200 dark:bg-slate-900 dark:border-slate-700 rounded-2xl p-6 flex flex-col items-center justify-center gap-4">
            <div className="flex items-center gap-3">
              <RefreshCw className="w-8 h-8 animate-spin text-emerald-600" />
              <p className="font-bold text-base text-slate-800 dark:text-slate-200">
                {submitting ? 'جارٍ تأكيد التسجيل من الخادم...' : capturingAction && !capturedRef.current ? 'جارٍ تشغيل الكاميرا...' : 'جارٍ حفظ الصورة...'}
              </p>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 text-center">
              يرجى الانتظار ثوانٍ معدودة لحفظ وتوثيق الحركة
            </p>
            <button
              type="button"
              disabled={submitting}
              hidden={submitting}
              onClick={cancelPunchProcess}
              className="mt-1 px-5 py-2.5 bg-red-50 hover:bg-red-100 dark:bg-red-950/40 dark:hover:bg-red-900/60 text-red-600 dark:text-red-400 text-sm font-bold rounded-xl border border-red-200 dark:border-red-800/50 transition-all flex items-center gap-2 shadow-sm active:scale-95 cursor-pointer"
            >
              <XCircle className="w-4 h-4" />
              <span>إلغاء ومقاطعة العملية</span>
            </button>
          </div>
        ) : !isEnrolled ? (
          <div className="flex flex-col items-center justify-center p-6 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl text-center">
            <ShieldCheck className="w-12 h-12 text-brand-green mb-4" />
            <h3 className="font-bold text-lg text-slate-800 dark:text-white mb-2">تسجيل الوجه مطلوب</h3>
            <p className="text-sm text-slate-600 dark:text-slate-400 mb-6 max-w-sm">
              لتمكين ميزة تسجيل الحضور الذكية، يجب أولاً توثيق بصمة وجهك بإشراف المسؤول.
            </p>
            <button
              onClick={() => setShowEnrollment(true)}
              className="bg-brand-green hover:bg-emerald-600 text-white font-bold py-3 px-6 rounded-xl transition-all shadow-lg hover:shadow-emerald-500/30 flex items-center gap-2"
            >
              <User className="w-5 h-5" />
              توثيق بصمة الوجه (يتطلب مسؤول)
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            {/* شارة مهلة الأمان (3 دقائق) لمنع البصمات المزدوجة العرضية */}
            {isCooldownActive && (
              <div className="rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-800 p-3.5 flex flex-col sm:flex-row items-center justify-between gap-3 text-amber-900 dark:text-amber-200">
                <div className="flex items-center gap-2.5">
                  <div className="w-10 h-10 rounded-full bg-amber-500 text-white flex items-center justify-center font-mono font-bold shrink-0 text-xs shadow-sm">
                    {Math.floor(cooldownRemaining / 60)}:{String(cooldownRemaining % 60).padStart(2, '0')}
                  </div>
                  <div>
                    <p className="font-bold text-xs">
                      مهلة الأمان بين البصمات نشطة (متبقي {Math.floor(cooldownRemaining / 60)} د و {cooldownRemaining % 60} ث)
                    </p>
                    <p className="text-[11px] text-amber-700/90 dark:text-amber-300/90 mt-0.5">
                      تم تسجيل بصمتك بنجاح. لمنع البصمات المزدوجة العرضية، يُرجى الانتظار 3 دقائق قبل أية بصمة جديدة.
                    </p>
                  </div>
                </div>
              </div>
            )}

            {/* تنبيه ذكي عند محاولة البصمة من جهاز غير معتمد مع وجود بصمات سابقة أو قيد الانتظار */}
            {isBlockedByUnapprovedDevice && (
              <div className="rounded-2xl border-2 border-rose-300 bg-rose-50 dark:bg-rose-950/40 dark:border-rose-800 p-4 text-rose-900 dark:text-rose-200 flex flex-col gap-3 shadow-sm">
                <div className="flex items-start gap-3">
                  <AlertTriangle className="w-6 h-6 text-rose-600 shrink-0 mt-0.5" />
                  <div className="space-y-1 text-right flex-1">
                    <h4 className="font-bold text-sm text-rose-900 dark:text-rose-100">
                      {todayAttendance?.is_device_pending
                        ? '⛔ تسجيل البصمة مقفل من هذا الجهاز'
                        : '📱 جهاز مختلف عن جهازك الأساسي المعتمد'}
                    </h4>
                    <p className="text-xs leading-relaxed text-rose-800 dark:text-rose-200">
                      {todayAttendance?.is_device_pending
                        ? 'تم قبول بصمتك الأولى استثنائياً باللون الأحمر لحفظ وقت الحضور. لمنع تسجيل الحضور بالنيابة، يشترط النظام مراجعة مسؤول البصمة لاعتماد هذا الجهاز رسمياً قبل السماح لك بتسجيل أي بصمة أخرى (انصراف أو استراحة).'
                        : 'لديك بصمات مسجلة اليوم من جهازك الأساسي المعتمد. لحماية أمان البصمة ومنع التبصيم بالنيابة، لا يمكن تسجيل البصمة من هذا الجهاز في نفس اليوم إلا بعد اعتماد مسؤول البصمة له.'}
                    </p>
                  </div>
                </div>

                {/* حالة الطلب المعلق أو زر الإرسال للمشرف */}
                {pendingDeviceRequest ? (
                  <div className="p-3 bg-amber-100/90 dark:bg-amber-900/50 border border-amber-300 dark:border-amber-700 rounded-xl flex items-center justify-between gap-2 text-amber-900 dark:text-amber-200 shadow-inner">
                    <div className="flex items-center gap-2 text-xs font-bold">
                      <Clock className="w-4 h-4 animate-spin text-amber-600 shrink-0" />
                      <span>طلب اعتماد هذا الجهاز قيد المراجعة حالياً لدى مسؤول البصمة{reviewers ? ' ('+reviewers+')' : ''}.</span>
                    </div>
                    <button
                      onClick={checkCurrentDevice}
                      title="تحديث الحالة"
                      className="p-1 hover:bg-amber-200 dark:hover:bg-amber-800 rounded-lg transition"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <div className="pt-2 border-t border-rose-200 dark:border-rose-900/50 flex flex-col sm:flex-row items-center justify-between gap-3">
                    <p className="text-[11px] text-rose-700 dark:text-rose-300 font-medium">
                      هل تعطل جهازك الأساسي أو نفد شحنه وترغب باعتماد هذا الجهاز لإكمال الدوام؟
                    </p>
                    <button
                      onClick={handleRequestDeviceApproval}
                      disabled={isSubmittingDeviceRequest || !currentDeviceId}
                      className="w-full sm:w-auto px-4 py-2 bg-indigo-600 hover:bg-indigo-700 active:scale-95 text-white rounded-xl text-xs font-bold shadow-md hover:shadow-lg transition-all flex items-center justify-center gap-1.5 shrink-0 disabled:opacity-50"
                    >
                      <Smartphone className="w-4 h-4" />
                      {isSubmittingDeviceRequest ? 'جارٍ إرسال الطلب...' : 'إرسال طلب اعتماد هذا الجهاز للمسؤول'}
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* تنبيه حاجز التسوية اليومية 23:59 لمنع التعارض مع الفحص المجدول */}
            {isCloseoutMinute && (
              <div className="rounded-2xl border-2 border-amber-300 bg-amber-50 dark:bg-amber-950/40 dark:border-amber-800 p-3.5 text-amber-900 dark:text-amber-200 flex items-center gap-2.5 shadow-sm">
                <Clock className="w-5 h-5 text-amber-600 shrink-0 animate-spin" />
                <div className="text-xs leading-relaxed font-bold">
                  تجري الآن المعالجة المجدولة لنهاية اليوم في السيرفر (23:59). سيتوفر تسجيل بصمة اليوم الجديد فوراً عند الساعة 00:00.
                </div>
              </div>
            )}

            {/* الأزرار الذكية: تثبيت البصمة وإعادة تثبيت الوجه في سطر واحد */}
            {(() => {
              const isBaseDisabled = loading || processing || cameraOpen || loadingLocation || !geofenceChecked || !isAllowed;
              const isActionDisabled = isBaseDisabled || (isCooldownActive) || isBlockedByUnapprovedDevice || isCloseoutMinute;

              return (
                <div className={`grid gap-2 ${isEnrolled ? 'grid-cols-1 min-[420px]:grid-cols-5' : 'grid-cols-1'}`}>
                  {/* زر تثبيت البصمة */}
                  <button
                    onClick={handlePunchButtonClick}
                    disabled={isActionDisabled}
                    className={`${isEnrolled ? 'min-[420px]:col-span-3' : 'w-full'} py-3.5 px-4 rounded-2xl font-bold text-white transition-all duration-300 flex items-center justify-center gap-2 hover:scale-[1.01] active:scale-[0.98] ${
                      !isActionDisabled
                        ? 'bg-emerald-600 hover:bg-emerald-700 shadow-md hover:shadow-lg shadow-emerald-600/25 ring-2 ring-emerald-100 dark:ring-emerald-900/30'
                        : isBlockedByUnapprovedDevice
                          ? 'bg-rose-100 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-2 border-rose-300 dark:border-rose-800 cursor-not-allowed pointer-events-none text-xs'
                          : isCloseoutMinute
                            ? 'bg-amber-100 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-2 border-amber-300 dark:border-amber-800 cursor-not-allowed pointer-events-none text-xs font-bold'
                            : 'bg-slate-300 dark:bg-slate-700 text-slate-400 dark:text-slate-500 cursor-not-allowed pointer-events-none'
                    }`}
                  >
                    <Fingerprint className={`w-6 h-6 shrink-0 ${!isActionDisabled ? 'animate-pulse' : ''}`} />
                    <span className="text-sm sm:text-base whitespace-nowrap">
                      {isCooldownActive 
                        ? `مهلة الأمان (${Math.floor(cooldownRemaining / 60)}:${String(cooldownRemaining % 60).padStart(2, '0')})` 
                        : isBlockedByUnapprovedDevice
                          ? 'جهاز غير معتمد'
                          : isCloseoutMinute
                            ? 'تسوية نهاية اليوم (23:59)'
                            : 'تثبيت البصمة'}
                    </span>
                  </button>

                  {/* زر إعادة تثبيت الوجه بجانبه مباشرة */}
                  {isEnrolled && (
                    <button
                      onClick={() => setShowEnrollment(true)}
                      disabled={loading || processing || cameraOpen}
                      className="min-[420px]:col-span-2 py-3.5 px-2.5 rounded-2xl border-2 border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 text-slate-700 dark:text-slate-200 font-bold hover:bg-slate-100 dark:hover:bg-slate-700 transition-all flex items-center justify-center gap-1.5 text-xs sm:text-sm active:scale-95 shadow-sm"
                      title="إعادة تثبيت الوجه بحضور المسؤول"
                    >
                      <RefreshCw className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      <span className="whitespace-nowrap">إعادة تثبيت الوجه</span>
                    </button>
                  )}
                </div>
              );
            })()}
          </div>
        )}
      </motion.div>


      {/* ========== Camera Overlay with Face Detection ========== */}
      <AnimatePresence>
        {cameraOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[1000] bg-black/80 flex flex-col items-center justify-center p-4 pb-28 md:pb-32 overflow-y-auto"
          >
            {/* Close Button */}
            <button
              onClick={cancelCamera}
              className="absolute top-4 left-4 z-10 bg-white/20 hover:bg-white/30 backdrop-blur-sm rounded-full p-2 text-white transition-colors"
            >
              <X className="w-6 h-6" />
            </button>

            {/* Camera Preview */}
            <div className="relative w-full max-w-sm aspect-[3/4] rounded-3xl overflow-hidden bg-black shadow-2xl">
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                className="w-full h-full object-cover scale-x-[-1]"
              />
              
              {/* Oval Guide Overlay */}
              <div className="absolute inset-0 pointer-events-none">
                <svg width="100%" height="100%" viewBox="0 0 300 400" preserveAspectRatio="xMidYMid slice">
                  {/* Dark mask with transparent oval hole */}
                  <defs>
                    <mask id="faceMask">
                      <rect width="300" height="400" fill="white" />
                      <ellipse cx="150" cy="180" rx="85" ry="115" fill="black" />
                    </mask>
                  </defs>
                  <rect width="300" height="400" fill="rgba(0,0,0,0.5)" mask="url(#faceMask)" />
                  {/* Oval border */}
                  <ellipse
                    cx="150" cy="180" rx="85" ry="115"
                    fill="none"
                    stroke={cameraState.capturing ? '#22c55e' : '#ffffff'}
                    strokeWidth="3"
                    strokeDasharray={cameraState.capturing ? 'none' : '8 4'}
                    className="transition-all duration-300"
                  />
                </svg>
              </div>

              {/* Face Icon Hint */}
              {!cameraState.capturing && (
                <div className="absolute top-[22%] left-1/2 -translate-x-1/2 opacity-30 pointer-events-none">
                  <User className="w-16 h-16 text-white" />
                </div>
              )}
            </div>

            {/* Status Message */}
            <div className="mt-6 text-center">
              <p className={`text-lg font-bold transition-colors duration-300 ${cameraState.capturing ? 'text-emerald-400' : 'text-white'}`}>
                {cameraState.message}
              </p>
              <p className="text-sm text-white/60 mt-2">
                تثبيت البصمة — {cameraState.countdown > 0 && !cameraState.capturing ? `متبقي ${cameraState.countdown} ثانية` : 'جاري المعالجة...'}
              </p>
            </div>

            {/* Manual Capture Button: متاح لغير المسجلين فقط لمنع تخطي البصمة الحية للمسجلين */}
            {!isEnrolled && (
              <div className="mt-6 w-full max-w-sm">
                <button
                  onClick={handleManualCapture}
                  disabled={cameraState.capturing || cameraState.countdown === 0}
                  className="w-full py-4 rounded-2xl bg-emerald-500 hover:bg-emerald-600 active:scale-[0.98] transition-all text-white font-bold text-xl flex items-center justify-center gap-3 disabled:opacity-50 disabled:pointer-events-none shadow-[0_4px_20px_-4px_rgba(16,185,129,0.5)]"
                >
                  <Camera className="w-6 h-6" />
                  {cameraState.capturing ? 'جاري الالتقاط...' : 'التقاط الصورة'}
                </button>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Hidden canvas for frame capture */}
      <canvas ref={canvasRef} className="hidden" />

      {/* ========== Clock Tampering Security Alert ========== */}
      {isTampered && (
        <motion.div
          initial={{ opacity: 0, y: -10 }}
          animate={{ opacity: 1, y: 0 }}
          className="rounded-2xl shadow-lg border border-red-300 bg-red-50 dark:bg-red-950/30 dark:border-red-800 p-5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4"
        >
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-full bg-red-500 text-white flex items-center justify-center shrink-0 mt-0.5">
              <Clock className="w-5 h-5" />
            </div>
            <div>
              <h4 className="font-bold text-red-800 dark:text-red-300 text-base">
                تنبيه أمني: عدم تطابق ساعة الجهاز مع التوقيت الرسمي للشبكة
              </h4>
              <p className="text-sm mt-1 text-red-700/90 dark:text-red-400/90 leading-relaxed">
                {tamperInfo.message}
              </p>
              <p className="text-xs mt-1.5 text-slate-600 dark:text-slate-400">
                لحماية دقة سجلاتك ومنع التلاعب، يتم تسجيل البصمة بالتوقيت المعتمد الرسمي حصراً.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => forceSync()}
            className="text-xs bg-white dark:bg-slate-800 border border-red-300 dark:border-red-700 px-3.5 py-2 rounded-xl font-bold text-red-700 dark:text-red-300 hover:bg-red-50 transition-all shadow-sm shrink-0 flex items-center gap-1.5 active:scale-95"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            إعادة مزامنة التوقيت
          </button>
        </motion.div>
      )}

      {/* ========== Geofence Status Header Card ========== */}
      <motion.div
        initial={{ opacity: 0, y: -10 }}
        animate={{ opacity: 1, y: 0 }}
        className={`rounded-2xl shadow-sm border p-3.5 sm:p-5 flex items-center justify-between gap-3 transition-colors ${
          isCooldownActive
            ? 'bg-amber-50/70 border-amber-200 dark:bg-amber-950/20 dark:border-amber-900/30'
            : loadingLocation 
              ? 'bg-slate-50 border-slate-200 dark:bg-slate-800/40 dark:border-slate-700' 
              : isAllowed
                ? 'bg-emerald-50 border-emerald-200 dark:bg-emerald-950/20 dark:border-emerald-900/30'
                : 'bg-rose-50 border-rose-200 dark:bg-rose-950/20 dark:border-rose-900/30'
        }`}
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className={`w-10 h-10 sm:w-11 sm:h-11 shrink-0 rounded-full flex items-center justify-center ${
            isCooldownActive
              ? 'bg-amber-500 text-white shadow-md shadow-amber-500/20'
              : loadingLocation
                ? 'bg-slate-200 text-slate-500 animate-pulse'
                : isAllowed
                  ? 'bg-emerald-500 text-white'
                  : 'bg-rose-500 text-white'
          }`}>
            {isCooldownActive ? (
              <ShieldCheck className="w-5 h-5 sm:w-6 sm:h-6" />
            ) : loadingLocation ? (
              <RefreshCw className="w-5 h-5 sm:w-6 sm:h-6 animate-spin" />
            ) : isAllowed ? (
              <CheckCircle className="w-5 h-5 sm:w-6 sm:h-6" />
            ) : (
              <AlertTriangle className="w-5 h-5 sm:w-6 sm:h-6" />
            )}
          </div>
          <div className="min-w-0">
            <h3 className="font-bold text-sm sm:text-base md:text-lg leading-tight text-slate-900 dark:text-slate-100 truncate sm:whitespace-normal">
              {isCooldownActive
                ? 'الموقع الجغرافي موثق (مهلة الأمان نشطة)'
                : loadingLocation 
                  ? 'جاري التحقق من موقعك الحالي...' 
                  : telemetry?.source === 'mock_suspected'
                    ? '⛔ تم رصد تزييف للموقع الجغرافي (Fake GPS)'
                    : isAllowed 
                      ? `أنت الآن في: ${nearestLoc?.name || 'موقع العمل'}` 
                      : 'أنت خارج نطاق العمل المسموح'}
            </h3>
            {/* الشرح التوضيحي يظهر فقط في الحالات الاستثنائية/خارج النطاق، وحُذف سطر الشرح تماماً في حالة المطابقة الطبيعية */}
            {!isAllowed && (
              <p className="text-xs sm:text-sm mt-1 text-slate-500 dark:text-slate-400">
                {isCooldownActive
                  ? `تم تسجيل حركتك بنجاح وموقعك معتمد. يُرجى انتظار انتهاء مهلة الأمان (${cooldownRemaining} ثانية) قبل أية محاولة جديدة.`
                  : loadingLocation 
                    ? 'يرجى الانتظار لحين تحديد الإحداثيات...' 
                    : telemetry?.source === 'mock_suspected'
                      ? 'تم رصد إحداثيات مصمتة غير طبيعية تشير إلى استخدام تطبيق Fake GPS. تم حظر تثبيت البصمة تلقائياً.'
                      : nearestLoc
                        ? `أقرب موقع عمل لك هو "${nearestLoc.name}" ويبعد عنك بمسافة ${nearestDistance && nearestDistance >= 1000 ? (nearestDistance / 1000).toFixed(2) + ' كيلومتر' : Math.round(nearestDistance || 0) + ' متر'}. (النطاق المطلوب: ${nearestLoc.radius_meters} متر)`
                        : 'لم يتم ربطك بأي موقع عمل بعد. يرجى مراجعة المشرف العام.'}
              </p>
            )}
          </div>
        </div>

        <button
          onClick={() => verifyLocationAndGeofence(true)}
          disabled={loadingLocation || (isCooldownActive)}
          className="shrink-0 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 font-bold py-1.5 px-3 sm:px-4 rounded-xl shadow-sm transition-all flex items-center gap-1.5 hover:scale-[1.02] active:scale-[0.98] disabled:opacity-50 text-xs sm:text-sm text-slate-700 dark:text-slate-300 whitespace-nowrap"
        >
          <RefreshCw className={`w-3.5 h-3.5 sm:w-4 sm:h-4 ${loadingLocation ? 'animate-spin' : ''}`} />
          <span>تحديث الموقع</span>
        </button>
      </motion.div>

      {/* ========== Telemetry & Anti-Spoofing Diagnostic Panel ========== */}
      {telemetry && (() => {
        const hasAccuracyWarning = Boolean(telemetry.isDesktop || !telemetry.isAccuracyValid || telemetry.warningMessage);
        return (
          <motion.div
            initial={{ opacity: 0, y: -5 }}
            animate={{ opacity: 1, y: 0 }}
            className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/70 dark:bg-slate-900/60 backdrop-blur-sm p-4 text-xs text-slate-600 dark:text-slate-300 shadow-sm"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="flex items-center gap-1 font-bold text-slate-800 dark:text-slate-200">
                  <Radio className="w-4 h-4 text-indigo-500 animate-pulse" />
                  بيانات التتبع الجغرافي والأمان:
                </span>
                <span className="font-mono dir-ltr bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded text-slate-700 dark:text-slate-300 font-semibold">
                  {telemetry.latitude.toFixed(6)}, {telemetry.longitude.toFixed(6)}
                </span>
                <a
                  href={`https://www.google.com/maps?q=${telemetry.latitude},${telemetry.longitude}`}
                  target="_blank"
                  rel="noreferrer"
                  className="text-indigo-600 dark:text-indigo-400 hover:underline flex items-center gap-0.5"
                >
                  (عرض في الخريطة)
                </a>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {/* Badge: Accuracy (مع سهم طي/عرض الشرح الفني عند وجود تنبيه) */}
                {hasAccuracyWarning ? (
                  <button
                    type="button"
                    onClick={() => setShowAccuracyWarning(prev => !prev)}
                    className={`px-2.5 py-1 rounded-full font-bold flex items-center gap-1 transition-all cursor-pointer hover:opacity-90 active:scale-95 ${
                      telemetry.accuracy <= 30
                        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                        : telemetry.accuracy <= 65
                          ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300'
                          : 'bg-rose-100 text-rose-800 dark:bg-rose-950/40 dark:text-rose-300'
                    }`}
                    title="اضغط لعرض أو طي التنبيه الفني"
                  >
                    <span>دقة الإشارة: ±{telemetry.accuracy} متر</span>
                    <span>{telemetry.accuracy <= 30 ? ' (GPS عالي الدقة)' : ' (تقدير تقريبي)'}</span>
                    {showAccuracyWarning ? (
                      <ChevronUp className="w-3.5 h-3.5 mr-0.5" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5 mr-0.5" />
                    )}
                  </button>
                ) : (
                  <span className={`px-2.5 py-1 rounded-full font-bold flex items-center gap-1 ${
                    telemetry.accuracy <= 30
                      ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                      : telemetry.accuracy <= 65
                        ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300'
                        : 'bg-rose-100 text-rose-800 dark:bg-rose-950/40 dark:text-rose-300'
                  }`}>
                    <span>دقة الإشارة: ±{telemetry.accuracy} متر</span>
                    <span>{telemetry.accuracy <= 30 ? ' (GPS عالي الدقة)' : ' (تقدير تقريبي)'}</span>
                  </span>
                )}

                {/* Badge: Device */}
                <span className={`px-2.5 py-1 rounded-full font-bold flex items-center gap-1 ${
                  telemetry.isDesktop
                    ? 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                    : 'bg-blue-100 text-blue-800 dark:bg-blue-950/40 dark:text-blue-300'
                }`}>
                  {telemetry.isDesktop ? <Laptop className="w-3.5 h-3.5" /> : <Smartphone className="w-3.5 h-3.5" />}
                  <span>{telemetry.isDesktop ? 'كمبيوتر مكتبي (شبكي)' : 'هاتف ذكي'}</span>
                </span>

                {/* Toggle details */}
                <button
                  type="button"
                  onClick={() => setShowDiagnostics(prev => !prev)}
                  className="text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 p-1"
                  title="تفاصيل تقرير الأمان"
                >
                  {showDiagnostics ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {/* Warning banner: مطوي داخل البطاقة ويظهر فقط عند النقر على سهم البطاقة */}
            <AnimatePresence>
              {hasAccuracyWarning && showAccuracyWarning && (
                <motion.div
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: 'auto' }}
                  exit={{ opacity: 0, height: 0 }}
                  className="overflow-hidden mt-3"
                >
                  <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 flex items-start gap-2.5">
                    <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                    <div className="leading-relaxed">
                      <p className="font-bold">تنبيه فني بشأن دقة ومصدر الموقع الجغرافي:</p>
                      <p className="text-xs mt-0.5 opacity-90">
                        {telemetry.warningMessage || (
                          telemetry.isDesktop
                            ? 'أجهزة الحاسوب المكتبية لا تحتوي على شريحة أقمار صناعية حقيقية (GPS)، ويتم استنتاج الإحداثيات عبر راوتر الـ Wi-Fi أو مزود الإنترنت بهامش خطأ. لضمان التواجد الفعلي داخل الدائرة بدون أي التباس، يوصى بالبصمة من الهاتف الذكي.'
                            : `هامش الخطأ في موقعك الحالي (±${telemetry.accuracy}م) أعلى من المعتاد. يرجى تفعيل الموقع الدقيق في هاتفك.`
                        )}
                      </p>
                    </div>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

          {/* Collapsible details */}
          {showDiagnostics && (
            <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800 grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
              <div>
                <span className="text-slate-400 block">مصدر الإشارة:</span>
                <span className="font-semibold">{telemetry.sourceLabelAr}</span>
              </div>
              <div>
                <span className="text-slate-400 block">مؤشر التذبذب الطبيعي:</span>
                <span className={`font-semibold ${telemetry.isJitterValid ? 'text-emerald-600' : 'text-rose-600'}`}>
                  {telemetry.isJitterValid ? 'طبيعي وموثوق' : 'غير طبيعي (اشتباه Fake GPS)'}
                </span>
              </div>
              <div>
                <span className="text-slate-400 block">سلامة بروتوكول المتصفح:</span>
                <span className={`font-semibold ${!telemetry.isPrototypeTampered ? 'text-emerald-600' : 'text-rose-600'}`}>
                  {!telemetry.isPrototypeTampered ? 'أصلي (Native)' : 'معدل (Tampered)'}
                </span>
              </div>
              <div>
                <span className="text-slate-400 block">المسافة لأقرب موقع:</span>
                <span className="font-semibold font-mono">
                  {nearestDistance !== null ? `${nearestDistance} متر` : 'غير محدد'}
                </span>
              </div>
            </div>
          )}
        </motion.div>
      );
    })()}

      {/* ========== تكامل الإجازات: بانرات حالة اليوم (ذكية حسب نوع الطلب) ========== */}
      {/* إجازة يوم كامل قبل أول بصمة: صارمة (أحمر) / واجب رسمي (أخضر) */}
      {leaveCtx.dayLeave && !todayAttendance?.check_in && (() => {
        const dl = leaveCtx.dayLeave!;
        const isOfficialDuty = OFFICIAL_DUTY_TYPES.includes(dl.leaveType);
        const isStrict = !isOfficialDuty;
        return (
          <motion.div
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            className={isStrict
              ? "rounded-2xl shadow-lg border border-red-300 bg-red-50 dark:bg-red-950/20 dark:border-red-900/40 p-5 flex items-start gap-3"
              : "rounded-2xl shadow-lg border border-emerald-300 bg-emerald-50 dark:bg-emerald-950/20 dark:border-emerald-900/40 p-5 flex items-start gap-3"}
          >
            <div className={isStrict
              ? "w-10 h-10 rounded-full bg-red-500 text-white flex items-center justify-center shrink-0"
              : "w-10 h-10 rounded-full bg-emerald-500 text-white flex items-center justify-center shrink-0"}>
              <Clock className="w-5 h-5" />
            </div>
            <div>
              <p className={isStrict ? "font-bold text-red-800 dark:text-red-300" : "font-bold text-emerald-800 dark:text-emerald-300"}>
                {dl.warningMessage}
              </p>
              <p className={`text-sm mt-1 leading-relaxed ${isStrict ? "text-red-700/90 dark:text-red-400/90" : "text-emerald-700/90 dark:text-emerald-400/90"}`}>
                {isStrict
                  ? 'إن ثبتت البصمة رغم ذلك لن تُقبل إلا بعد موافقة المشرف من إشعاراته: تثبت بالأحمر في الجدول وساعات عمل هذه البصمة غير محتسبة ضمن دوامك.'
                  : `بصمتك اليوم تُسجل كبصمة دوام رسمية في يوم «${dl.label}» دون أي إنذار.`}
              </p>
            </div>
          </motion.div>
        );
      })()}

      {/* تأكيد ما بعد البصمة: تعارض مع طلب (أحمر — أولوية) أو دوام إضافي (برتقالي) */}
      {todayAttendance?.check_in && hasLeaveConflictNote(todayAttendance.notes) && (
        <div className="rounded-2xl border border-red-300 bg-red-50 dark:bg-red-950/20 dark:border-red-900/40 p-4 flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-red-500 shrink-0 mt-0.5" />
          <div>
            <p className="text-sm font-bold text-red-800 dark:text-red-300">
              بصمة اليوم متعارضة مع طلب إجازة — تم إبلاغ المشرف بذلك.
            </p>
            <p className="text-xs mt-0.5 text-red-700/90 dark:text-red-400/90">
              ساعات هذه البصمة غير محتسبة ضمن دوامك، ويلزم مراجعة الإدارة لحل الاشكال واحتساب البصمة أصلياً.
            </p>
          </div>
        </div>
      )}
      {todayAttendance?.check_in && hasLeaveOvertimeNote(todayAttendance.notes) && !hasLeaveConflictNote(todayAttendance.notes) && (
        <div className="rounded-2xl border border-orange-300 bg-orange-50 dark:bg-orange-950/20 dark:border-orange-900/40 p-4 flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-orange-500 shrink-0 mt-0.5" />
          <p className="text-sm font-bold text-orange-800 dark:text-orange-300">
            دوام اليوم مسجَّل كدوام إضافي في يوم إجازتك.
          </p>
        </div>
      )}

      {/* إجازات زمنية معتمدة اليوم: تعليمات بصمات الخروج/العودة */}
      {leaveCtx.timeLeaves.length > 0 && !todayAttendance?.check_out && (
        <motion.div
          initial={{ opacity: 0, y: -10 }}
          animate={{ opacity: 1, y: 0 }}
          className="rounded-2xl shadow-lg border border-indigo-200 bg-indigo-50 dark:bg-indigo-950/20 dark:border-indigo-900/40 p-5 flex items-start gap-3"
        >
          <div className="w-10 h-10 rounded-full bg-indigo-500 text-white flex items-center justify-center shrink-0">
            <Clock className="w-5 h-5" />
          </div>
          <div className="space-y-1.5">
            {leaveCtx.timeLeaves.map(l => (
              <div key={l.id}>
                <p className="font-bold text-indigo-800 dark:text-indigo-300">
                  إجازة زمنية معتمدة ({l.minutes} دقيقة){l.subtype === 'mid_shift' ? ' — وسط الدوام' : l.subtype === 'shift_start' ? ' — بداية الدوام' : l.subtype === 'shift_end' ? ' — نهاية الدوام' : ''}
                </p>
                <p className="text-sm text-indigo-700/90 dark:text-indigo-400/90 leading-relaxed">
                  {l.subtype === 'shift_start'
                    ? 'الدخول المتأخر مرخّص لك اليوم؛ سجّل بصمة الحضور عند وصولك للدوام.'
                    : l.subtype === 'shift_end'
                      ? 'الخروج المبكر مرخّص لك اليوم؛ سجّل بصمة الانصراف عند مغادرتك.'
                      : 'عند مغادرتك سجّل بصمة خروج زمني وعند عودتك بصمة عودة، وإلا يظهر تنبيه «لم يثبت بصمة خروج/عودة» في السجلات والتقارير.'}
                </p>
              </div>
            ))}
          </div>
        </motion.div>
      )}

      {/* تذكير حي: خارج الدوام حالياً (خروج زمني) — يظهر فقط عند وجود إجازة زمنية معتمدة وسط الدوام */}
      {dutyCtx?.shiftType !== 'shift' &&
        leaveCtx.timeLeaves.some(l => !(l as any).time_off_subtype || (l as any).time_off_subtype === 'mid_shift') &&
        todayAttendance?.time_leave_out &&
        !todayAttendance?.time_leave_return &&
        !todayAttendance?.time_leave_return_2 &&
        !todayAttendance?.check_out && (
        <div className="rounded-2xl border border-amber-300 bg-amber-50 dark:bg-amber-950/20 dark:border-amber-900/40 p-4 flex items-start gap-3">
          <LogIn className="w-5 h-5 text-amber-500 shrink-0 mt-0.5" />
          <p className="text-sm font-bold text-amber-800 dark:text-amber-300">
            أنت خارج الدوام حالياً (خروج زمني) — لا تنسَ تسجيل بصمة العودة عند رجوعك، وإلا يظهر تنبيه في السجلات والتقارير.
          </p>
        </div>
      )}

      {/* ========== Current Status Cards ========== */}
      <motion.div
        initial={{ opacity: 0, scale: 0.95 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ delay: 0.05 }}
        className="bg-white dark:bg-slate-800 rounded-2xl shadow-lg border border-slate-100 dark:border-slate-700/50 p-6 md:p-8"
      >
        <h2 className="text-xl font-bold text-gray-800 dark:text-white mb-6 border-b dark:border-slate-700 pb-3">حالة البصمة لليوم</h2>

        {todayAttendance?.is_device_pending ? (
          <div className="mb-6 bg-red-50 border border-red-200 text-red-800 rounded-xl p-4 flex items-start gap-3 dark:bg-red-900/20 dark:border-red-900/50 dark:text-red-200">
            <AlertTriangle className="w-6 h-6 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold mb-1">تنبيه: جهاز غير معتمد</p>
              <p className="text-sm">
                تم تسجيل بصمتك الأولى باللون الأحمر نظراً لاستخدامك جهازاً جديداً غير معتمد. تم توجيه إشعار لمشرف البصمة، ويشترط مراجعة المسؤول لاعتماده قبل السماح بتسجيل أي بصمة لاحقة (انصراف أو استراحة).
              </p>
            </div>
          </div>
        ) : null}

        {(() => {
          const isVirtualIn = todayAttendance?.notes?.includes('دخول اولي افتراضي');
          const isVirtualOut = todayAttendance?.notes?.includes('خروج نهائي افتراضي');

          return (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
              {/* 1. Main Check-In */}
              <div className={`p-4 rounded-xl border transition-all ${
                todayAttendance?.check_in
                  ? (todayAttendance.is_device_pending || isVirtualIn)
                      ? 'border-red-400 bg-red-50/70 dark:bg-red-950/30'
                      : 'border-emerald-300 bg-emerald-50/60 dark:bg-emerald-950/20'
                  : 'border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-800/40'
              }`}>
                <div className="flex items-center justify-between mb-1.5 text-xs">
                  <div className="flex items-center gap-1.5">
                    <LogIn className={`w-4 h-4 ${
                      todayAttendance?.check_in 
                        ? (todayAttendance.is_device_pending || isVirtualIn) ? 'text-red-500' : 'text-emerald-500'
                        : 'text-slate-400'
                    }`} />
                    <span className="font-bold text-slate-700 dark:text-slate-300">حضور</span>
                  </div>
                  {isVirtualIn && (
                    <span className="text-[10px] bg-red-100 text-red-700 font-bold px-1.5 py-0.5 rounded">
                      افتراضي
                    </span>
                  )}
                </div>
                <div className={`text-xl font-extrabold font-mono ${
                  todayAttendance?.check_in
                    ? (todayAttendance.is_device_pending || isVirtualIn) ? 'text-red-600 dark:text-red-400' : 'text-emerald-700 dark:text-emerald-300'
                    : 'text-slate-400 dark:text-slate-500'
                }`}>
                  {formatTime(todayAttendance?.check_in)}
                </div>
              </div>

              {/* 2. Break 1 Out */}
              <div className={`p-4 rounded-xl border transition-all ${
                todayAttendance?.time_leave_out
                  ? 'border-amber-300 bg-amber-50/60 dark:bg-amber-950/20'
                  : 'border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-800/40'
              }`}>
                <div className="flex items-center gap-1.5 mb-1.5 text-xs">
                  <LogOut className={`w-4 h-4 ${todayAttendance?.time_leave_out ? 'text-amber-500' : 'text-slate-400'}`} />
                  <span className="font-bold text-slate-700 dark:text-slate-300">إثبات 1</span>
                </div>
                <div className={`text-xl font-extrabold font-mono ${
                  todayAttendance?.time_leave_out ? 'text-amber-700 dark:text-amber-300' : 'text-slate-400 dark:text-slate-500'
                }`}>
                  {formatTime(todayAttendance?.time_leave_out)}
                </div>
              </div>

              {/* 3. Break 1 Return */}
              <div className={`p-4 rounded-xl border transition-all ${
                todayAttendance?.time_leave_return
                  ? 'border-indigo-300 bg-indigo-50/60 dark:bg-indigo-950/20'
                  : 'border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-800/40'
              }`}>
                <div className="flex items-center gap-1.5 mb-1.5 text-xs">
                  <LogIn className={`w-4 h-4 ${todayAttendance?.time_leave_return ? 'text-indigo-500' : 'text-slate-400'}`} />
                  <span className="font-bold text-slate-700 dark:text-slate-300">إثبات 2</span>
                </div>
                <div className={`text-xl font-extrabold font-mono ${
                  todayAttendance?.time_leave_return ? 'text-indigo-700 dark:text-indigo-300' : 'text-slate-400 dark:text-slate-500'
                }`}>
                  {formatTime(todayAttendance?.time_leave_return)}
                </div>
              </div>

              {/* 4. Break 2 Out */}
              <div className={`p-4 rounded-xl border transition-all ${
                todayAttendance?.time_leave_out_2
                  ? 'border-amber-300 bg-amber-50/60 dark:bg-amber-950/20'
                  : 'border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-800/40'
              }`}>
                <div className="flex items-center gap-1.5 mb-1.5 text-xs">
                  <LogOut className={`w-4 h-4 ${todayAttendance?.time_leave_out_2 ? 'text-amber-500' : 'text-slate-400'}`} />
                  <span className="font-bold text-slate-700 dark:text-slate-300">إثبات 3</span>
                </div>
                <div className={`text-xl font-extrabold font-mono ${
                  todayAttendance?.time_leave_out_2 ? 'text-amber-700 dark:text-amber-300' : 'text-slate-400 dark:text-slate-500'
                }`}>
                  {formatTime(todayAttendance?.time_leave_out_2)}
                </div>
              </div>

              {/* 5. Break 2 Return */}
              <div className={`p-4 rounded-xl border transition-all ${
                todayAttendance?.time_leave_return_2
                  ? 'border-indigo-300 bg-indigo-50/60 dark:bg-indigo-950/20'
                  : 'border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-800/40'
              }`}>
                <div className="flex items-center gap-1.5 mb-1.5 text-xs">
                  <LogIn className={`w-4 h-4 ${todayAttendance?.time_leave_return_2 ? 'text-indigo-500' : 'text-slate-400'}`} />
                  <span className="font-bold text-slate-700 dark:text-slate-300">إثبات 4</span>
                </div>
                <div className={`text-xl font-extrabold font-mono ${
                  todayAttendance?.time_leave_return_2 ? 'text-indigo-700 dark:text-indigo-300' : 'text-slate-400 dark:text-slate-500'
                }`}>
                  {formatTime(todayAttendance?.time_leave_return_2)}
                </div>
              </div>

              {/* 6. Main Check-Out */}
              <div className={`p-4 rounded-xl border transition-all ${
                todayAttendance?.check_out
                  ? (todayAttendance.is_device_pending || isVirtualOut)
                      ? 'border-red-400 bg-red-50/70 dark:bg-red-950/30'
                      : 'border-teal-300 bg-teal-50/60 dark:bg-teal-950/20'
                  : 'border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-800/40'
              }`}>
                <div className="flex items-center justify-between mb-1.5 text-xs">
                  <div className="flex items-center gap-1.5">
                    <LogOut className={`w-4 h-4 ${
                      todayAttendance?.check_out 
                        ? (todayAttendance.is_device_pending || isVirtualOut) ? 'text-red-500' : 'text-teal-500'
                        : 'text-slate-400'
                    }`} />
                    <span className="font-bold text-slate-700 dark:text-slate-300">خروج</span>
                  </div>
                  {isVirtualOut && (
                    <span className="text-[10px] bg-red-100 text-red-700 font-bold px-1.5 py-0.5 rounded">
                      افتراضي
                    </span>
                  )}
                </div>
                <div className={`text-xl font-extrabold font-mono ${
                  todayAttendance?.check_out
                    ? (todayAttendance.is_device_pending || isVirtualOut) ? 'text-red-600 dark:text-red-400' : 'text-teal-700 dark:text-teal-300'
                    : 'text-slate-400 dark:text-slate-500'
                }`}>
                  {formatTime(todayAttendance?.check_out)}
                </div>
              </div>
            </div>
          );
        })()}

        {/* Location if available */}
        {todayAttendance?.check_in_location ? (
          <div className="mt-6 p-4 bg-slate-50 dark:bg-slate-900 border border-slate-100 dark:border-slate-800 rounded-xl">
            <div className="flex items-start gap-2.5 text-slate-600 dark:text-slate-400">
              <MapPin className="w-5 h-5 text-blue-500 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold text-sm text-slate-800 dark:text-slate-300">موقع تسجيل الحضور المعين:</p>
                <p className="text-xs font-mono font-bold mt-1 text-slate-600 dark:text-slate-400">{todayAttendance.check_in_location}</p>
              </div>
            </div>
          </div>
        ) : null}
      </motion.div>

      {/* ========== Custom Alert Modal (Unverified Registration) ========== */}
      <AnimatePresence>
        {alertInfo.show && (
          <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 pb-28 md:pb-32 overflow-y-auto">
            <motion.div
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.9 }}
              className="bg-white dark:bg-slate-800 rounded-3xl p-8 max-w-sm w-full text-center shadow-2xl border border-slate-100 dark:border-slate-700 max-h-[calc(100vh-9rem)] overflow-y-auto"
            >
              <div className="mx-auto w-16 h-16 bg-amber-50 dark:bg-amber-950/30 rounded-full flex items-center justify-center mb-6 text-amber-500">
                <AlertTriangle className="w-8 h-8" />
              </div>
              <h3 className="text-xl font-bold text-slate-800 dark:text-white mb-3">
                سُجّل الوقت مع صورة للمراجعة
              </h3>
              <p className="text-sm text-slate-500 dark:text-slate-400 mb-6 leading-relaxed">
                {FACE_REVIEW_NOTE}
              </p>
              <button
                onClick={() => setAlertInfo({ show: false, action: null })}
                className="w-full py-3.5 bg-amber-500 hover:bg-amber-600 text-white font-bold rounded-2xl shadow-lg shadow-amber-500/20 hover:shadow-amber-500/30 active:scale-[0.98] transition-all"
              >
                موافق
              </button>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* ========== مودال تأكيد البصمة في يوم الإجازة (تكامل الإجازات) ========== */}
      <AnimatePresence>
        {pendingLeavePunch && (
          <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 pb-28 md:pb-32 overflow-y-auto">
            <motion.div
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.9 }}
              className="bg-white dark:bg-slate-800 rounded-3xl p-8 max-w-sm w-full text-center shadow-2xl border border-orange-200 dark:border-orange-900/40 max-h-[calc(100vh-9rem)] overflow-y-auto"
            >
              <div className="mx-auto w-16 h-16 bg-orange-50 dark:bg-orange-950/30 rounded-full flex items-center justify-center mb-6 text-orange-500">
                <Clock className="w-8 h-8" />
              </div>
              <h3 className="text-xl font-bold text-slate-800 dark:text-white mb-3 leading-snug">
                {pendingLeavePunch.warningMessage || leaveCtx.dayLeave?.warningMessage || 'أنت خارج أوقات الدوام الرسمي، فهل تريد تثبيت البصمة على أية حال؟'}
              </h3>
              <p className="text-sm text-slate-500 dark:text-slate-400 mb-6 leading-relaxed">
                {pendingLeavePunch.leaveType === 'before_six_am'
                  ? 'سيتم تثبيت بصمة الحضور وإرسال إشعار فوري للمسؤول المباشر والبديل للاطلاع والاعتماد.'
                  : `إذا ثبّت البصمة الآن سيُسجَّل دوامك كـ«دوام إضافي» ويتم إشعار المسؤول المباشر والبديل بالاطلاع.`
                }
              </p>
              <div className="grid grid-cols-2 gap-3">
                <button
                  onClick={() => setPendingLeavePunch(null)}
                  disabled={confirmingPunch}
                  className="py-3.5 rounded-2xl border-2 border-slate-200 dark:border-slate-600 text-slate-600 dark:text-slate-300 font-bold hover:bg-slate-50 dark:hover:bg-slate-700 transition-all disabled:opacity-50"
                >
                  إلغاء
                </button>
                <button
                  onClick={confirmLeaveDayPunch}
                  disabled={confirmingPunch}
                  className="py-3.5 bg-orange-500 hover:bg-orange-600 text-white font-bold rounded-2xl shadow-lg shadow-orange-500/20 hover:shadow-orange-500/30 active:scale-[0.98] transition-all disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  {confirmingPunch ? <RefreshCw className="w-4 h-4 animate-spin" /> : null}
                  تثبيت البصمة على أية حال
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* ========== مودال تنبيه التدقيق الذكي: تعارض مع إجازة زمنية ========== */}
      <AnimatePresence>
        {pendingTimeOffWarning && (
          <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 pb-28 md:pb-32 overflow-y-auto">
            <motion.div
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.9 }}
              className="bg-white dark:bg-slate-800 rounded-3xl p-6 sm:p-8 max-w-md w-full text-center shadow-2xl border border-amber-200 dark:border-amber-900/40 max-h-[calc(100vh-6rem)] overflow-y-auto font-tajawal"
            >
              <div className="mx-auto w-16 h-16 bg-amber-50 dark:bg-amber-950/30 rounded-full flex items-center justify-center mb-4 text-amber-500">
                <AlertTriangle className="w-8 h-8" />
              </div>
              <h3 className="text-lg sm:text-xl font-bold text-slate-800 dark:text-white mb-2 font-tajawal">
                تنبيه التدقيق الذكي: تعارض مع إجازة زمنية
              </h3>

              {conflictingTimeOff && (
                <div className="mb-4 p-3 rounded-2xl bg-amber-500/10 border border-amber-500/20 text-right text-xs leading-relaxed font-tajawal text-slate-700 dark:text-slate-300">
                  <div className="font-bold text-amber-600 dark:text-amber-400 mb-1 flex items-center justify-between">
                    <span>بيانات الإجازة الزمنية المسجلة اليوم:</span>
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/20 font-bold">
                      {conflictingTimeOff.status === 'approved' ? 'معتمدة' : 'قيد الانتظار'}
                    </span>
                  </div>
                  <p className="font-medium text-slate-800 dark:text-slate-200">
                    {conflictingTimeOff.reason || `المدة: ${conflictingTimeOff.minutes} دقيقة`}
                  </p>
                </div>
              )}

              <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 mb-6 leading-relaxed font-tajawal">
                توقيت بصمتك الحالي يختلف عن وقت الإجازة الزمنية بفارق يتجاوز 5 دقائق.
                <br />
                يمكنك الانتقال لإلغاء الإجازة أو تعديل وقتها في صفحة الطلبات (وفي كلتا الحالتين تتطلب انتظار موافقة المسؤول)، أو المتابعة وتثبيت البصمة الآن كدوام اعتيادي.
              </p>

              <div className="grid gap-2.5 font-tajawal">
                {/* 1. الانتقال المباشر لتبويبة الطلبات في لوحة الموظف */}
                <button
                  onClick={() => {
                    setPendingTimeOffWarning(false);
                    window.dispatchEvent(new CustomEvent('switch_admin_view_mode', { detail: { mode: 'user' } }));
                    window.dispatchEvent(new CustomEvent('switch_dashboard_tab', { detail: { tab: 'requests' } }));
                    window.dispatchEvent(new CustomEvent('navigate_to_user_requests', { detail: { type: 'time_off' } }));
                    navigate('/?mode=user&tab=requests', {
                      replace: true,
                      state: { adminViewMode: 'user', tab: 'requests', openSubtype: 'time_off' }
                    });
                  }}
                  className="w-full py-3 bg-amber-500 hover:bg-amber-600 text-white font-bold rounded-2xl shadow-lg shadow-amber-500/20 hover:shadow-amber-500/30 active:scale-[0.98] transition-all text-xs sm:text-sm flex items-center justify-center gap-2"
                >
                  <FileText className="w-4 h-4" />
                  <span>تعديل أو إلغاء الإجازة (في تبويبة الطلبات)</span>
                </button>

                {/* 2. إلغاء الإجازة الزمنية مباشرة بنقرة واحدة */}
                {conflictingTimeOff?.id && (
                  <button
                    disabled={cancellingTimeOff}
                    onClick={async () => {
                      if (!window.confirm('هل أنت متأكد من إلغاء الإجازة الزمنية المسجلة لليوم؟')) return;
                      setCancellingTimeOff(true);
                      try {
                        const { error: rpcErr } = await supabase.rpc('modify_leave_request', {
                          p_request_id: conflictingTimeOff.id,
                          p_modification_type: 'canceled',
                          p_cancellation_reason: 'إلغاء مباشر من الموظف عند تسجيل البصمة'
                        });
                        if (rpcErr) throw rpcErr;
                        toast.success('تم إلغاء الإجازة الزمنية بنجاح — يمكنك تثبيت بصمتك الآن');
                        setPendingTimeOffWarning(false);
                        loadLeaveContext();
                      } catch (err: any) {
                        toast.error(err.message || 'تعذر إلغاء الإجازة');
                      } finally {
                        setCancellingTimeOff(false);
                      }
                    }}
                    className="w-full py-2.5 rounded-2xl border border-red-200 dark:border-red-900/40 text-red-600 dark:text-red-400 font-bold hover:bg-red-50 dark:hover:bg-red-950/30 transition-all text-xs flex items-center justify-center gap-1.5 disabled:opacity-50"
                  >
                    {cancellingTimeOff ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                    <span>إلغاء الإجازة الزمنية فوراً دون مغادرة الشاشة</span>
                  </button>
                )}

                {/* 3. تمشية البصمة على أية حال مع حقل كتابة السبب وتبرير الوضع الطارئ للمسؤول */}
                {!showReasonInput ? (
                  <button
                    onClick={() => setShowReasonInput(true)}
                    className="w-full py-3 rounded-2xl border-2 border-slate-200 dark:border-slate-600 text-slate-700 dark:text-slate-200 font-bold hover:bg-slate-100 dark:hover:bg-slate-700 transition-all text-xs sm:text-sm"
                  >
                    تمشية البصمة على أية حال (تثبيت بطلب الموظف)
                  </button>
                ) : (
                  <div className="p-3.5 rounded-2xl border-2 border-amber-300 dark:border-amber-700 bg-amber-50/70 dark:bg-amber-950/40 space-y-2 text-right">
                    <label className="block text-xs font-bold text-amber-800 dark:text-amber-200">
                      سبب تثبيت البصمة وتجاوز الزمنية (يُرفع للمسؤول في التقرير):
                    </label>
                    <input
                      type="text"
                      autoFocus
                      value={overrideReason}
                      onChange={(e) => setOverrideReason(e.target.value)}
                      placeholder="مثال: وضع طارئ، تكليف عاجل، إلغاء شفوي..."
                      className="w-full p-2.5 rounded-xl border border-amber-300 dark:border-amber-600 bg-white dark:bg-slate-800 text-xs font-medium text-slate-800 dark:text-slate-100 outline-none focus:ring-2 focus:ring-amber-500"
                    />
                    <div className="flex gap-2 pt-1">
                      <button
                        onClick={() => {
                          const reason = overrideReason.trim() || 'وضع طارئ';
                          userOverrideReasonRef.current = reason;
                          hasAcknowledgedTimeOffRef.current = true;
                          setPendingTimeOffWarning(false);
                          setShowReasonInput(false);
                          openCamera('punch');
                        }}
                        className="flex-1 py-2.5 bg-amber-600 hover:bg-amber-700 text-white font-bold rounded-xl shadow-md transition-all text-xs flex items-center justify-center gap-1.5"
                      >
                        <span>تثبيت البصمة مع التبرير</span>
                      </button>
                      <button
                        onClick={() => setShowReasonInput(false)}
                        className="px-3 py-2.5 rounded-xl border border-slate-300 dark:border-slate-600 text-slate-600 dark:text-slate-300 text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-700 transition"
                      >
                        إلغاء
                      </button>
                    </div>
                  </div>
                )}

                <button
                  onClick={() => {
                    setPendingTimeOffWarning(false);
                    setShowReasonInput(false);
                  }}
                  className="text-xs text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 underline underline-offset-2 mt-1 py-1"
                >
                  تراجع وإلغاء
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {showEnrollment && (
        <FaceEnrollment
          employeeId={employeeId}
          onClose={() => setShowEnrollment(false)}
          onSuccess={() => {
            // Need to reload window to fetch new profile with face_descriptor
            window.location.reload();
          }}
        />
      )}

      {/* مودال التحقق المسبق من أوقات وشفتات الدوام الرسمي (المرحلة A) */}
      <OutsideDutyConfirmModal
        isOpen={Boolean(outsideDutyModal?.isOpen)}
        reason={outsideDutyModal?.reason}
        badgeText={outsideDutyModal?.badgeText}
        onConfirm={() => {
          setOutsideDutyModal(null);
          bypassDutyWarningRef.current = true;
          openCamera('punch');
        }}
        onCancel={() => {
          setOutsideDutyModal(null);
          bypassDutyWarningRef.current = false;
        }}
      />

      {/* مودال إيصال الحضور الذكي والتأخير المريح (10 ثوانٍ) */}
      <AttendanceReceiptModal
        isOpen={receiptState.isOpen}
        employeeName={user?.full_name || 'المنتسب'}
        punchTime={receiptState.punchTime}
        locationName={receiptState.locationName}
        shiftName={receiptState.shiftName}
        isUploading={receiptState.isUploading}
        onClose={() => setReceiptState((prev) => ({ ...prev, isOpen: false }))}
        autoCloseSeconds={10}
      />
    </div>
  );
}
