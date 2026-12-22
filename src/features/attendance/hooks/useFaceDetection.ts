import { cameraDeadline } from './useCamera';
import { useState, useCallback, useRef, useEffect } from 'react';

// Global singleton state so model loading is shared across component mounts and instant on repeat calls
let globalFaceApi: any = null;
let globalDetectionModelsLoaded = false;
let globalEnrollmentModelsLoaded = false;
let globalLoadingPromise: Promise<void> | null = null;

export const useFaceDetection = () => {
  const [_modelsLoaded, setModelsLoaded] = useState(globalDetectionModelsLoaded);
  const [isProcessing, setIsProcessing] = useState(false);
  
  // We keep a ref to the dynamically loaded library
  const faceApiRef = useRef<any>(globalFaceApi);

  useEffect(() => {
    if (globalDetectionModelsLoaded) {
      setModelsLoaded(true);
      faceApiRef.current = globalFaceApi;
    }
  }, []);

  const loadModels = useCallback(async (forEnrollment = false) => {
    if (globalDetectionModelsLoaded && (!forEnrollment || globalEnrollmentModelsLoaded)) {
      setModelsLoaded(true);
      faceApiRef.current = globalFaceApi;
      return;
    }

    setIsProcessing(true);
    try {
      if (!globalDetectionModelsLoaded && !globalLoadingPromise) {
        const prepare = async () => {
          const api = globalFaceApi ?? await import('@vladmandic/face-api');
          if (globalLoadingPromise !== pending) return;
          globalFaceApi = api;
          await api.tf?.ready?.();
          if (globalLoadingPromise !== pending) return;
          const { tinyFaceDetector, faceLandmark68Net, faceRecognitionNet } = api.nets;
          // A truncated binary can arrive with HTTP 200. Retry only the failed
          // model, once, inside the shared preload (never duplicate the others).
          const models = [tinyFaceDetector, faceLandmark68Net, faceRecognitionNet];
          const results = await Promise.allSettled(models.filter(net => !net.isLoaded).map(async net => {
            try {
              await net.loadFromUri('/models/face-api');
            } catch (error) {
              if (!navigator.onLine || globalLoadingPromise !== pending) throw error;
              await new Promise(resolve => window.setTimeout(resolve, 600 + Math.random() * 400));
              if (globalLoadingPromise === pending && !net.isLoaded) await net.loadFromUri('/models/face-api');
            }
          }));
          if (globalLoadingPromise !== pending) return;
          const failure = results.find(result => result.status === 'rejected');
          if (failure?.status === 'rejected') throw failure.reason;
          if (!models.every(net => net.isLoaded)) throw new Error('Incomplete face models');
          // Warm up TinyFaceDetector + ResNet-34 shaders before camera countdown starts.
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = 320;
          try {
            await cameraDeadline(api.detectSingleFace(
              canvas, new api.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.1 })
            ).withFaceLandmarks().withFaceDescriptor(), 6000, 'Face warm-up timed out');
          } catch { /* detection on the empty canvas is optional */ }
          try {
            const smallCanvas = document.createElement('canvas');
            smallCanvas.width = smallCanvas.height = 160;
            await cameraDeadline(api.computeFaceDescriptor(smallCanvas), 6000, 'Descriptor warm-up timed out');
          } catch { /* shader warm-up on empty canvas is optional */ }
          if (globalLoadingPromise === pending) globalDetectionModelsLoaded = true;
        };
        const pending: Promise<void> = cameraDeadline(Promise.resolve().then(prepare), 60000, 'Face models timed out')
          .finally(() => { if (globalLoadingPromise === pending) globalLoadingPromise = null; });
        globalLoadingPromise = pending;
      }
      await globalLoadingPromise;
      if (forEnrollment && !globalEnrollmentModelsLoaded) {
        await cameraDeadline(globalFaceApi.nets.ssdMobilenetv1.loadFromUri('/models/face-api'), 30000, 'Enrollment timed out');
        globalEnrollmentModelsLoaded = true;
      }
      faceApiRef.current = globalFaceApi;
      setModelsLoaded(true);
    } finally {
      setIsProcessing(false);
    }
  }, []);

  const extractFaceDescriptor = useCallback(async (input: HTMLVideoElement | HTMLCanvasElement) => {
    const faceapi = faceApiRef.current || globalFaceApi;
    if (!faceapi || (!globalDetectionModelsLoaded && !globalEnrollmentModelsLoaded)) {
      throw new Error('Models not loaded');
    }

    let detection = await faceapi.detectSingleFace(
      input,
      new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.45 })
    ).withFaceLandmarks().withFaceDescriptor();

    if (!detection) {
      detection = await faceapi.detectSingleFace(
        input,
        new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.35 })
      ).withFaceLandmarks().withFaceDescriptor();
    }

    if (!detection) return null;
    return Array.from(detection.descriptor);
  }, []);

  const getEAR = (eye: any[]) => {
    const v1 = Math.hypot(eye[1].x - eye[5].x, eye[1].y - eye[5].y);
    const v2 = Math.hypot(eye[2].x - eye[4].x, eye[2].y - eye[4].y);
    const h = Math.hypot(eye[0].x - eye[3].x, eye[0].y - eye[3].y);
    return (v1 + v2) / (2.0 * h);
  };

  const detectFaceInFrame = useCallback(async (
    videoElement: HTMLVideoElement | HTMLCanvasElement,
    referenceDescriptors: Float32Array[],
    inputSize = 320
  ) => {
    const faceapi = faceApiRef.current || globalFaceApi;
    if (!faceapi || !globalDetectionModelsLoaded) throw new Error('Models not loaded');

    // Use TinyFaceDetector for live frame checking (inputSize 320/224 optimized for mobile speed & reliability)
    const detection = await faceapi.detectSingleFace(
      videoElement,
      new faceapi.TinyFaceDetectorOptions({ inputSize, scoreThreshold: 0.35 })
    ).withFaceLandmarks().withFaceDescriptor();

    if (!detection) return { detection: null, distance: 999, ear: 999 };

    // Calculate minimum distance across all provided reference descriptors
    let minDistance = 999;
    if (referenceDescriptors && referenceDescriptors.length > 0) {
      for (const ref of referenceDescriptors) {
        const dist = faceapi.euclideanDistance(detection.descriptor, ref);
        if (dist < minDistance) minDistance = dist;
      }
    } else {
      console.warn("No reference descriptors provided to detectFaceInFrame.");
    }
    
    const leftEye = detection.landmarks.getLeftEye();
    const rightEye = detection.landmarks.getRightEye();
    const ear = (getEAR(leftEye) + getEAR(rightEye)) / 2.0;

    return { detection, distance: minDistance, ear };
  }, []);

  return {
    modelsLoaded: globalDetectionModelsLoaded,
    isProcessing,
    loadModels,
    extractFaceDescriptor,
    detectFaceInFrame
  };
};
