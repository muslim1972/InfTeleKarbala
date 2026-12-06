import { supabase } from '../../../lib/supabase';
import type { WorkLocation } from '../types';

// كاش في الذاكرة لمدة 10 دقائق لمواقع الموظف مع إزالة تكرار الطلبات المتزامنة (يخفض ~95% من استعلامات النطاق الجغرافي في الذروة)
const LOCATIONS_CACHE_TTL_MS = 10 * 60 * 1000;
const employeeLocationsCache = new Map<string, { fetchedAt: number; locations: WorkLocation[] }>();
const inflightLocationsMap = new Map<string, Promise<WorkLocation[]>>();

export function invalidateEmployeeLocationsCache(employeeId?: string) {
  if (employeeId) {
    employeeLocationsCache.delete(employeeId);
  } else {
    employeeLocationsCache.clear();
  }
}

export const geofenceService = {
  /**
   * Calculates the distance between two geographical points using the Haversine formula
   * Returns distance in meters
   */
  calculateDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
    const R = 6371e3; // Earth's radius in meters
    const phi1 = (lat1 * Math.PI) / 180;
    const phi2 = (lat2 * Math.PI) / 180;
    const deltaPhi = ((lat2 - lat1) * Math.PI) / 180;
    const deltaLambda = ((lon2 - lon1) * Math.PI) / 180;

    const a =
      Math.sin(deltaPhi / 2) * Math.sin(deltaPhi / 2) +
      Math.cos(phi1) * Math.cos(phi2) * Math.sin(deltaLambda / 2) * Math.sin(deltaLambda / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

    return R * c; // Distance in meters
  },

  /**
   * Checks if user coordinates are within the radius of a specific work location
   */
  isWithinGeofence(userLat: number, userLon: number, location: WorkLocation): boolean {
    const distance = this.calculateDistance(userLat, userLon, location.latitude, location.longitude);
    return distance <= location.radius_meters;
  },

  /**
   * Fetches all work locations assigned to an employee (cached 10 mins per employee)
   */
  async getEmployeeLocations(employeeId: string, forceRefresh = false): Promise<WorkLocation[]> {
    const now = Date.now();
    if (!forceRefresh) {
      const cached = employeeLocationsCache.get(employeeId);
      if (cached && now - cached.fetchedAt < LOCATIONS_CACHE_TTL_MS) {
        return cached.locations;
      }
      const inflight = inflightLocationsMap.get(employeeId);
      if (inflight) return inflight;
    }

    const request = (async () => {
      try {
        const { data, error } = await supabase
          .from('work_location_employees')
          .select('*, location:work_locations(*)')
          .eq('employee_id', employeeId);

        if (error) throw error;

        const valid = (data as any[])
          .map(item => item.location)
          .filter((loc): loc is WorkLocation => loc !== null && loc.is_active === true);

        employeeLocationsCache.set(employeeId, { fetchedAt: Date.now(), locations: valid });
        return valid;
      } finally {
        inflightLocationsMap.delete(employeeId);
      }
    })();

    inflightLocationsMap.set(employeeId, request);
    return request;
  },

  /**
   * Checks if the employee is within any of their assigned geofences
   */
  async checkEmployeeGeofence(
    employeeId: string,
    userLat: number,
    userLon: number,
    accuracy?: number
  ): Promise<{
    allowed: boolean;
    nearestLocation?: WorkLocation;
    distance?: number;
    isAccuracyAcceptable?: boolean;
    accuracyWarning?: string;
  }> {
    try {
      const locations = await this.getEmployeeLocations(employeeId);
      
      if (locations.length === 0) {
        // If employee has no assigned locations, they are not allowed to check in anywhere
        return { allowed: false, isAccuracyAcceptable: true };
      }

      let nearestLocation: WorkLocation | undefined = undefined;
      let minDistance = Infinity;

      for (const loc of locations) {
        const distance = this.calculateDistance(userLat, userLon, loc.latitude, loc.longitude);
        if (distance < minDistance) {
          minDistance = distance;
          nearestLocation = loc;
        }
        
        // If user is within this location's radius, they are allowed
        if (distance <= loc.radius_meters) {
          const isAccuracyAcceptable = accuracy === undefined || accuracy <= 65;
          const accuracyWarning = !isAccuracyAcceptable
            ? `دقة الموقع ضعيفة (±${Math.round(accuracy || 0)}م). قد تكون الإشارة تقديرية من شبكة الإنترنت.`
            : undefined;

          return {
            allowed: true,
            nearestLocation: loc,
            distance,
            isAccuracyAcceptable,
            accuracyWarning
          };
        }
      }

      return {
        allowed: false,
        nearestLocation,
        distance: Math.round(minDistance),
        isAccuracyAcceptable: accuracy === undefined || accuracy <= 65
      };
    } catch (error) {
      console.error('Error checking employee geofence:', error);
      return { allowed: false, isAccuracyAcceptable: false };
    }
  }
};
