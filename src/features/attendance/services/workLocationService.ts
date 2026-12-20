import { supabase } from '../../../lib/supabase';
import type { WorkLocation } from '../types';

export const workLocationService = {
  /**
   * Fetches all work locations (optionally filtered by active governorate)
   */
  async getAllLocations(governorate?: string): Promise<WorkLocation[]> {
    let query = supabase
      .from('work_locations')
      .select('*')
      .order('name');
    if (governorate && governorate !== 'all') {
      query = query.eq('governorate', governorate);
    }
    const { data, error } = await query;
    if (error) throw error;
    return data as WorkLocation[];
  },

  /**
   * Creates a new work location
   */
  async createLocation(location: Omit<WorkLocation, 'id' | 'created_at' | 'updated_at'>): Promise<WorkLocation> {
    const { data, error } = await supabase
      .from('work_locations')
      .insert(location)
      .select()
      .single();
    if (error) throw error;
    return data as WorkLocation;
  },

  /**
   * Updates an existing work location
   */
  async updateLocation(id: string, updates: Partial<WorkLocation>): Promise<WorkLocation> {
    const { data, error } = await supabase
      .from('work_locations')
      .update(updates)
      .eq('id', id)
      .select()
      .single();
    if (error) throw error;
    return data as WorkLocation;
  },

  /**
   * Deletes a work location
   */
  async deleteLocation(id: string): Promise<void> {
    const { error } = await supabase
      .from('work_locations')
      .delete()
      .eq('id', id);
    if (error) throw error;
  },

  /**
   * Toggles a work location's active status
   */
  async toggleLocationActive(id: string, isActive: boolean): Promise<WorkLocation> {
    const { data, error } = await supabase
      .from('work_locations')
      .update({ is_active: isActive })
      .eq('id', id)
      .select()
      .single();
    if (error) throw error;
    return data as WorkLocation;
  },

  /**
   * Fetches all employees assigned to a specific work location
   */
  async getLocationEmployees(locationId: string): Promise<any[]> {
    const { data, error } = await supabase
      .from('work_location_employees')
      .select(`
        id,
        location_id,
        employee_id,
        shift_start,
        shift_end,
        employee:profiles (
          id,
          full_name,
          job_number,
          role,
          work_schedule_id,
          work_schedule:work_schedules!profiles_work_schedule_id_fkey (
            id,
            name,
            type,
            valid_from,
            valid_until
          )
        )
      `)
      .eq('location_id', locationId);
      
    if (error) throw error;
    return data as any[];
  },

  /**
   * Alias for getLocationEmployees
   */
  async getAssignedEmployees(locationId: string): Promise<any[]> {
    return this.getLocationEmployees(locationId);
  },

  /**
   * Finds the assigned location of an employee (returns the latest assigned location if multiple exist)
   */
  async getEmployeeLocation(employeeId: string): Promise<string | null> {
    const { data, error } = await supabase
      .from('work_location_employees')
      .select('location_id')
      .eq('employee_id', employeeId)
      .order('created_at', { ascending: false })
      .limit(1);
    if (error) throw error;
    return (data && data.length > 0) ? data[0].location_id : null;
  },

  /**
   * Assigns an employee to a work location and optionally sets their work schedule.
   * Enforces strict single-location policy: removes any prior location assignments before linking to the new one.
   */
  async assignEmployee(locationId: string, employeeId: string, workScheduleId?: string | null): Promise<void> {
    // 1. Remove any previous location assignments to prevent duplicate or conflicting links
    const { error: delError } = await supabase
      .from('work_location_employees')
      .delete()
      .eq('employee_id', employeeId);
    if (delError) throw delError;

    // 2. Link to the new location
    const { error: locError } = await supabase
      .from('work_location_employees')
      .insert({
        location_id: locationId,
        employee_id: employeeId
      });
    if (locError) throw locError;

    // 3. Set work schedule in profiles if provided
    if (workScheduleId !== undefined) {
      const { error: profError } = await supabase
        .from('profiles')
        .update({ work_schedule_id: workScheduleId })
        .eq('id', employeeId);
      if (profError) throw profError;
    }
  },

  /**
   * Updates an employee's work schedule
   */
  async updateEmployeeSchedule(employeeId: string, workScheduleId: string | null): Promise<void> {
    const { error } = await supabase
      .from('profiles')
      .update({ work_schedule_id: workScheduleId })
      .eq('id', employeeId);
    if (error) throw error;
  },

  /**
   * Removes an employee's assignment from a work location
   */
  async removeEmployee(locationId: string, employeeId: string): Promise<void> {
    const { error } = await supabase
      .from('work_location_employees')
      .delete()
      .eq('location_id', locationId)
      .eq('employee_id', employeeId);
    if (error) throw error;
  },

  /**
   * Searches for profiles by name or job number, scoped to the active governorate
   */
  async searchEmployees(query: string, governorate?: string | null): Promise<any[]> {
    if (!query || query.trim() === '') return [];

    let req = supabase
      .from('profiles')
      .select('id, full_name, job_number, role');
    if (governorate && governorate !== 'all') {
      req = req.eq('governorate', governorate);
    }
    const { data, error } = await req
      .or(`full_name.ilike.%${query}%,job_number.ilike.%${query}%`)
      .limit(10);

    if (error) throw error;
    return data || [];
  }
};
