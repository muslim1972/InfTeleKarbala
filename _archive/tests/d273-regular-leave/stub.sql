-- أعمدة وجداول حية لا يحتويها أساس D272
alter table profiles add column if not exists job_number text, add column if not exists gender text, add column if not exists dept_text text, add column if not exists section_text text,
 add column if not exists unit_text text, add column if not exists has_printer_access boolean, add column if not exists is_printer_operator boolean,
 add column if not exists admin_status_entity text, add column if not exists admin_status_detachment_date date;
alter table leave_requests add column if not exists decided_by uuid, add column if not exists tof_deputy_id uuid, add column if not exists hr_cut_status text, add column if not exists cut_reason text,
 add column if not exists is_read_by_hr boolean, add column if not exists hr_assigned_to uuid, add column if not exists hr_completed_at timestamptz, add column if not exists finance_reviewer_id uuid;
alter table leave_requests alter column modification_type set default 'none', alter column cancellation_status set default 'none', alter column cut_status set default 'none', alter column is_archived set default false;
alter table leave_requests drop constraint if exists dc; alter table leave_requests add constraint dc check(days_count>0);
alter table leave_history add column if not exists id uuid default gen_random_uuid();
create table if not exists employee_weekly_exemptions(id uuid, employee_id uuid, day_of_week int, valid_until date);
create table if not exists yearly_records(user_id uuid, year int, leaves_taken int, updated_at timestamptz, last_modified_at timestamptz);
create or replace function is_employee_detached(a text,b date,c date) returns boolean language sql as $$select a is not null and a<>'' and coalesce(b,c)<=c$$;
drop function if exists process_leave_modification_approval(uuid,text); drop function if exists submit_typed_leave_request; drop trigger if exists trg_fanout_duty_notif_to_deputy on system_notifications;
drop trigger if exists protect_lr on leave_requests;
