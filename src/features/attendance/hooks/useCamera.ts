import { useRef, useState, useCallback } from 'react';

// Caller must discard late results. A timeout cannot stop underlying browser work.
export async function cameraDeadline<T>(work: PromiseLike<T>, ms: number, message: string): Promise<T> {
  let timer: number | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => reject(new Error(message)), ms);
    })]);
  } finally {
    window.clearTimeout(timer);
  }
}

export const useCamera = () => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRequest = useRef(0);
  const streamRef = useRef<MediaStream | null>(null);
  const [isCameraOpen, setIsCameraOpen] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);

  const startCamera = useCallback(async (
    constraints: MediaStreamConstraints = { video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } } }
  ) => {
    const request = ++streamRequest.current;
    try {
      setCameraError(null);
      const pending = navigator.mediaDevices.getUserMedia(constraints).then(stream => {
        if (request !== streamRequest.current) {
          stream.getTracks().forEach(track => track.stop());
          throw new Error('Camera request superseded');
        }
        return stream;
      });
      const stream = await cameraDeadline(pending, 20000, 'Camera permission timed out');
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
      }
      setIsCameraOpen(true);
      return stream;
    } catch (err: any) {
      if (request !== streamRequest.current) throw err;
      streamRequest.current++;
      console.error('Camera Error:', err);
      let notes = 'تعذر فتح الكاميرا لخلل تقني';
      if (err.name === 'NotAllowedError') notes = 'اسمح للتطبيق باستخدام الكاميرا من الإعدادات';
      else if (err.message === 'Camera permission timed out') notes = 'انتهت مهلة فتح الكاميرا. تحقق من الإذن ثم أعد المحاولة';
      else if (err.name === 'NotFoundError') notes = 'لا توجد كاميرا في الجهاز';
      else if (err.name === 'NotReadableError') notes = 'الكاميرا مستخدمة من تطبيق آخر';
      
      setCameraError(notes);
      setIsCameraOpen(false);
      const issue = new Error(notes);
      issue.name = err.message === 'Camera permission timed out' ? 'CameraTimeout' : err.name;
      throw issue;
    }
  }, []);

  const stopCamera = useCallback(() => {
    streamRequest.current++;
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setIsCameraOpen(false);
  }, []);

  // انتظار جاهزية بث الفيديو — التقاط قبل الجاهزية ينتج لوحة 0×0 وصورة فارغة
  const waitForVideoReady = (video: HTMLVideoElement, timeoutMs = 3000): Promise<void> =>
    new Promise((resolve, reject) => {
      if (video.readyState >= 2 && video.videoWidth > 0) return resolve();
      const startedAt = Date.now();
      const timer = window.setInterval(() => {
        if (video.readyState >= 2 && video.videoWidth > 0) {
          window.clearInterval(timer);
          resolve();
        } else if (Date.now() - startedAt > timeoutMs) {
          window.clearInterval(timer);
          reject(new Error('لم تكتمل جاهزية الكاميرا (إطار فارغ)'));
        }
      }, 100);
    });

  const captureFrame = useCallback(async (canvasEl: HTMLCanvasElement, matchedFrame?: HTMLCanvasElement): Promise<string> => {
    const video = matchedFrame ?? videoRef.current;
    if (!video) throw new Error('Video not active');

    // لا نرسم قبل وصول أول إطار حقيقي من الكاميرا
    if (video instanceof HTMLVideoElement) await waitForVideoReady(video);

    const ctx = canvasEl.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Could not get canvas context');

    const MAX_DIM = 300;
    let targetWidth = video instanceof HTMLVideoElement ? video.videoWidth : video.width;
    let targetHeight = video instanceof HTMLVideoElement ? video.videoHeight : video.height;

    if (targetWidth > MAX_DIM || targetHeight > MAX_DIM) {
      if (targetWidth > targetHeight) {
        targetHeight = Math.floor(targetHeight * (MAX_DIM / targetWidth));
        targetWidth = MAX_DIM;
      } else {
        targetWidth = Math.floor(targetWidth * (MAX_DIM / targetHeight));
        targetHeight = MAX_DIM;
      }
    }

    if (targetWidth < 16 || targetHeight < 16) {
      throw new Error(`أبعاد الإطار غير صالحة (${targetWidth}×${targetHeight})`);
    }

    canvasEl.width = targetWidth;
    canvasEl.height = targetHeight;
    ctx.drawImage(video, 0, 0, targetWidth, targetHeight);

    // منع فخ Safari iOS: المتصفح لا يدعم WebP في Canvas ويسقط صامتاً إلى PNG غير مضغوط (~115KB)
    // لذا نتحقق صراحةً من الناتج ونسقط إلى JPEG مضغوط (~8-12KB) لتقليص الباندويث بنسبة 90%
    let dataUrl = canvasEl.toDataURL('image/webp', 0.78);
    if (!dataUrl.startsWith('data:image/webp')) {
      dataUrl = canvasEl.toDataURL('image/jpeg', 0.65);
    }
    // "data:," (لوحة فارغة) قيمة نصية صحيحة لكنها ليست صورة — نرفضها صراحة
    if (!/^data:image\/[a-z+]+;base64,.{100,}/i.test(dataUrl)) {
      throw new Error('الصورة الملتقطة فارغة أو غير صالحة');
    }
    return dataUrl;
  }, []);

  return {
    videoRef,
    streamRef,
    isCameraOpen,
    cameraError,
    startCamera,
    stopCamera,
    captureFrame
  };
};
