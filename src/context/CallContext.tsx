/**
 * CallContext.tsx
 * 
 * نظام المكالمات المحدث باستخدام LiveKit لضمان جودة عالية للاتصال الصوتي والمرئي
 */

import React, { createContext, useContext, useState, useEffect, useCallback, useRef, useMemo, Suspense } from 'react';
import { supabase } from '../lib/supabase';
import { useAuth } from './AuthContext';
import { toast } from 'react-hot-toast';
const CallOverlayWrapper = React.lazy(() => import('../components/call/CallOverlayWrapper').then(m => ({ default: m.CallOverlayWrapper })));
import { globalAudioManager } from '../services/GlobalAudioManager';
import { RingbackToneGenerator } from '../services/RingbackToneGenerator';
import { flushPush } from '../services/notifications';

// صفحة https لا تفتح قناة ws غير المشفرة، فلا نرنّ على زميل بمكالمة لا يمكن أن تكتمل
const LIVEKIT_URL: string | undefined = import.meta.env.VITE_LIVEKIT_URL;
const callsReachable = () => Boolean(LIVEKIT_URL) && (window.location.protocol !== 'https:' || LIVEKIT_URL!.startsWith('wss:'));

export type CallStatus = 'idle' | 'ringing' | 'active' | 'ended';

interface CallContextType {
  callId: string | null;
  status: CallStatus;
  isIncoming: boolean;
  isVideoCall: boolean;
  remotePeer: { id: string, name: string, avatar?: string } | null;
  startCall: (recipientId: string, conversationId: string, isVideo?: boolean) => Promise<void>;
  acceptCall: () => Promise<void>;
  endCall: () => Promise<void>;
  livekitToken: string | null;
}

const CallContext = createContext<CallContextType | undefined>(undefined);

export function CallProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  
  // States
  const [callId, setCallId] = useState<string | null>(null);
  const [status, setStatus] = useState<CallStatus>('idle');
  const [isIncoming, setIsIncoming] = useState(false);
  const [isVideoCall, setIsVideoCall] = useState(false);
  const [remotePeer, setRemotePeer] = useState<{ id: string, name: string, avatar?: string } | null>(null);
  const [livekitToken, setLivekitToken] = useState<string | null>(null);

  // Refs
  const ringbackRef = useRef<RingbackToneGenerator | null>(null);
  const callIdRef = useRef<string | null>(null);
  const answeringRef = useRef(false); // هذا الجهاز هو من يرد، فلا يُغلق عند وصول تحديث «active»
  const statusRef = useRef<CallStatus>(status);
  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  const cleanupCall = useCallback(() => {
    globalAudioManager.stopAllAudio();
    if (ringbackRef.current) {
      ringbackRef.current.stop();
      ringbackRef.current = null;
    }
    setStatus('idle');
    setCallId(null);
    callIdRef.current = null;
    answeringRef.current = false;
    setRemotePeer(null);
    setIsIncoming(false);
    setIsVideoCall(false);
    setLivekitToken(null);
  }, []);

  const fetchToken = async (roomId: string) => {
    if (!user) return null;
    try {
      const { data, error } = await supabase.functions.invoke('livekit-token', {
        body: { callId: roomId } // الهوية والاسم من الجلسة، والغرفة لطرفي المكالمة فقط
      });
      if (error) throw error;
      return data.token;
    } catch (err) {
      console.error('Error fetching LiveKit token:', err);
      return null;
    }
  };

  const userId = user?.id;
  useEffect(() => {
    if (!userId || userId === 'visitor-id') return;

    // BRICK_DEFERRED_WS (OPS-05): تأجيل فتح WebSocket المكالمات بتوزيع زمني عشوائي (4.5–10 ثوانٍ)
    // حتى لا يتسبب دخول مئات الموظفين لثوانٍ في ذروة البصمة بعاصفة اتصالات 101 WebSocket
    let channel: ReturnType<typeof supabase.channel> | null = null;
    const wsDelayMs = 4500 + Math.floor(Math.random() * 5500);
    const timer = window.setTimeout(() => {
      channel = supabase
        .channel(`hr-calls-inbound-${userId}`)
        .on(
          'postgres_changes',
          { event: 'INSERT', schema: 'public', table: 'hr_audio_calls', filter: `recipient_id=eq.${userId}` },
          async (payload) => {
            const newCall = payload.new;
            if (newCall.status === 'calling' && newCall.id !== callIdRef.current && statusRef.current === 'idle') {
              setCallId(newCall.id);
              callIdRef.current = newCall.id;
              setIsIncoming(true);
              setIsVideoCall(newCall.metadata?.is_video || false);
              setStatus('ringing');

              globalAudioManager.startAlert().catch(() => console.warn('Autoplay blocked'));

              const { data: profiles } = await supabase.rpc('get_available_profiles_by_ids', { profile_ids: [newCall.sender_id] });
              const profile = profiles?.[0];
              setRemotePeer({
                id: newCall.sender_id,
                name: profile?.username || 'زميل',
                avatar: profile?.avatar_url
              });
            }
          }
        )
        .subscribe();
    }, wsDelayMs);

    return () => {
      window.clearTimeout(timer);
      if (channel) supabase.removeChannel(channel);
    };
  }, [userId]);

  useEffect(() => {
    if (!callId || !user) return;

    const statusChannel = supabase
      .channel(`hr-call-status-${callId}`)
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'hr_audio_calls', filter: `id=eq.${callId}` },
        async (payload) => {
          const updated = payload.new;
          if (['ended', 'missed', 'rejected'].includes(updated.status)) {
            cleanupCall();
            return;
          }

          // Caller sees that recipient accepted
          if (!isIncoming && updated.status === 'active' && status !== 'active') {
            if (ringbackRef.current) ringbackRef.current.stop();
            const token = await fetchToken(callId);
            if (token) {
              setLivekitToken(token);
              setStatus('active');
            } else {
              toast.error('فشل الاتصال بخادم LiveKit');
              cleanupCall();
            }
          }

          // Receiver sees that the call was accepted (by another tab/device of the same user)
          if (isIncoming && updated.status === 'active' && status === 'ringing' && !answeringRef.current) {
            // This tab was ringing, but another tab/device answered it.
            globalAudioManager.stopAllAudio();
            cleanupCall();
          }
        }
      )
      .subscribe();

    return () => { supabase.removeChannel(statusChannel); };
  }, [callId, user, isIncoming, status, cleanupCall]);

  const startCall = useCallback(async (recipientId: string, conversationId: string, isVideo = false) => {
    if (!user || status !== 'idle') return;
    if (!callsReachable()) {
      toast.error('خدمة المكالمات غير مفعّلة حالياً');
      return;
    }

    try {
      setStatus('ringing');
      setIsIncoming(false);
      setIsVideoCall(isVideo);
      
      const { data: profiles } = await supabase.rpc('get_available_profiles_by_ids', { profile_ids: [recipientId] });
      const profile = profiles?.[0];
      setRemotePeer({ id: recipientId, name: profile?.username || 'زميل', avatar: profile?.avatar_url });

      const ringback = new RingbackToneGenerator();
      ringbackRef.current = ringback;
      ringback.start();

      // الخادم يستخرج الطرف الآخر من المحادثة ويضبط عدد المحاولات
      const { data: newCallId, error: dbError } = await supabase.rpc('call_start', { p_conversation: conversationId, p_video: isVideo });
      if (dbError) throw dbError;
      setCallId(newCallId);
      callIdRef.current = newCallId;
      void flushPush();

    } catch (err: any) {
      toast.error('فشل بدء المكالمة');
      cleanupCall();
    }
  }, [user, status, cleanupCall]);

  const acceptCall = useCallback(async () => {
    if (!callId || !user) return;

    try {
      globalAudioManager.stopAllAudio();
      answeringRef.current = true;

      // الرد أولاً: التذكرة لا تُمنح للمستلم إلا بعد تسجيله
      const { data: answered, error } = await supabase.rpc('call_answer', { p_call: callId });
      if (error || !answered) throw error ?? new Error('Call no longer available');

      const token = await fetchToken(callId);
      if (!token) throw new Error('Token generation failed');

      setLivekitToken(token);
      setStatus('active');

    } catch (err: any) {
      toast.error('فشل قبول المكالمة');
      void supabase.rpc('call_end', { p_call: callId }).then();
      cleanupCall();
    }
  }, [callId, user, cleanupCall]);

  const endCall = useCallback(async () => {
    const currentId = callIdRef.current;
    cleanupCall();
    if (currentId) {
      await supabase.rpc('call_end', { p_call: currentId });
    }
  }, [cleanupCall]);

  const value = useMemo(() => ({
    callId, status, isIncoming, isVideoCall, remotePeer, livekitToken,
    startCall, acceptCall, endCall
  }), [callId, status, isIncoming, isVideoCall, remotePeer, livekitToken, startCall, acceptCall, endCall]);

  return (
    <CallContext.Provider value={value}>
      {children}
      {status !== 'idle' && (
        <Suspense fallback={null}>
          <CallOverlayWrapper />
        </Suspense>
      )}
    </CallContext.Provider>
  );
}

export const useCall = () => {
  const context = useContext(CallContext);
  if (!context) throw new Error('useCall must be used within CallProvider');
  return context;
};
