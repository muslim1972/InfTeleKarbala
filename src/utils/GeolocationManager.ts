/**
 * GeolocationManager.ts
 * 
 * مدير خدمات الموقع الجغرافي.
 * يضمن عدم استدعاء خدمات الموقع إلا عند الضرورة القصوى،
 * ويوفر آلية موحدة لتنظيف جميع المستمعين (Watches) عند تسجيل الخروج أو تبديل التبويبة.
 */

import {
    analyzeLocationTelemetry,
    isDesktopDevice,
    MAX_ACCEPTABLE_ACCURACY_METERS,
    type LocationTelemetryResult
} from './antiSpoofing';

class GeolocationManager {
    private static instance: GeolocationManager;
    private activeWatches: number[] = [];

    private constructor() {}

    public static getInstance(): GeolocationManager {
        if (!GeolocationManager.instance) {
            GeolocationManager.instance = new GeolocationManager();
        }
        return GeolocationManager.instance;
    }

    public registerWatchId(id: number) {
        if (!this.activeWatches.includes(id)) {
            this.activeWatches.push(id);
        }
    }

    /**
     * الحصول على الموقع الحالي مرة واحدة، مع نافذة تحسين تلقائية عبر watchPosition
     * إذا كانت القراءة الأولى تقديراً شبكياً ضعيف الدقة (> 65م) على الهاتف.
     */
    public async getCurrentPosition(): Promise<GeolocationPosition> {
        const initialPosition = await this.getSinglePosition();

        // على الكمبيوتر المكتبي أو إذا كانت الدقة مقبولة (<= 65م)، نعتمد القراءة فوراً
        if (isDesktopDevice() || initialPosition.coords.accuracy <= MAX_ACCEPTABLE_ACCURACY_METERS) {
            return initialPosition;
        }

        // إذا كانت القراءة الأولى تقديراً شبكياً (مثل 500-5000م)، ننتظر حتى 7 ثوانٍ لقراءة GPS أدق
        return this.refinePositionWithWatch(initialPosition, 7000);
    }

    private getSinglePosition(): Promise<GeolocationPosition> {
        return new Promise((resolve, reject) => {
            if (!navigator.geolocation) {
                reject(new Error('خدمة الموقع غير مدعومة في هذا المتصفح'));
                return;
            }

            let settled = false;
            const hardTimeout = setTimeout(() => {
                if (!settled) {
                    settled = true;
                    reject(new Error('انتهت مهلة استجابة خدمة الموقع الجغرافي'));
                }
            }, 8500);

            navigator.geolocation.getCurrentPosition(
                (position) => {
                    if (!settled) {
                        settled = true;
                        clearTimeout(hardTimeout);
                        resolve(position);
                    }
                },
                (error) => {
                    if (!settled) {
                        settled = true;
                        clearTimeout(hardTimeout);
                        reject(error);
                    }
                },
                {
                    enableHighAccuracy: true,
                    timeout: 8000,
                    maximumAge: 0
                }
            );
        });
    }

    private refinePositionWithWatch(
        initialPosition: GeolocationPosition,
        maxWaitMs: number
    ): Promise<GeolocationPosition> {
        if (!navigator.geolocation) {
            return Promise.resolve(initialPosition);
        }

        return new Promise((resolve) => {
            let bestPosition = initialPosition;
            let settled = false;
            let watchId = -1;

            const finish = () => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                if (watchId !== -1) {
                    navigator.geolocation.clearWatch(watchId);
                    this.activeWatches = this.activeWatches.filter(id => id !== watchId);
                }
                resolve(bestPosition);
            };

            const timer = setTimeout(finish, maxWaitMs);

            watchId = navigator.geolocation.watchPosition(
                (pos) => {
                    if (pos.coords.accuracy < bestPosition.coords.accuracy) {
                        bestPosition = pos;
                    }
                    if (pos.coords.accuracy <= MAX_ACCEPTABLE_ACCURACY_METERS) {
                        finish();
                    }
                },
                () => {
                    finish();
                },
                {
                    enableHighAccuracy: true,
                    timeout: maxWaitMs,
                    maximumAge: 0
                }
            );

            this.registerWatchId(watchId);
        });
    }

    /**
     * الحصول على الموقع الحالي مع إجراء فحص التيليميتري ومكافحة التزييف
     */
    public async getCurrentPositionWithTelemetry(): Promise<{
        position: GeolocationPosition;
        telemetry: LocationTelemetryResult;
    }> {
        const position = await this.getCurrentPosition();
        const telemetry = await analyzeLocationTelemetry(position);
        return { position, telemetry };
    }

    /**
     * بدء تتبع الموقع (مع حفظ المعرف لإغلاقه لاحقاً)
     */
    public watchPosition(
        onSuccess: PositionCallback,
        onError?: PositionErrorCallback
    ): number {
        if (!navigator.geolocation) return -1;

        const watchId = navigator.geolocation.watchPosition(
            onSuccess,
            onError,
            {
                enableHighAccuracy: true,
                timeout: 10000,
                maximumAge: 0
            }
        );

        this.activeWatches.push(watchId);
        return watchId;
    }

    /**
     * إيقاف مستمع معين
     */
    public clearWatch(watchId: number) {
        if (watchId === -1) return;
        navigator.geolocation.clearWatch(watchId);
        this.activeWatches = this.activeWatches.filter(id => id !== watchId);
    }

    /**
     * إيقاف جميع المستمعين النشطين فوراً
     */
    public clearAllWatches() {
        if (this.activeWatches.length === 0) return;
        
        this.activeWatches.forEach(id => {
            navigator.geolocation.clearWatch(id);
        });
        this.activeWatches = [];
    }
}

export const geolocationManager = GeolocationManager.getInstance();
