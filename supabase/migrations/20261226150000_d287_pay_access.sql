-- D287: الرواتب والسجل الإداري. كانت 12 سياسة متراكبة على financial_records تُجمع بـ«أو»، وإحداها تفتحها قراءةً وكتابةً وحذفاً لكل مشرف.
-- الآن: الموظف يقرأ صفه. المطور والمشرف العام كل المحافظات. الموارد والمالية محافظتهما. البصمة والإعلام لا شيء.
begin;
set local lock_timeout = '3s';

drop policy if exists "Admins can manage all financial records" on public.financial_records;
drop policy if exists "financial_records_write_policy" on public.financial_records;
drop policy if exists "Financial records insert" on public.financial_records;
drop policy if exists "financial_records_insert_policy" on public.financial_records;
drop policy if exists "Financial records delete" on public.financial_records;
drop policy if exists "financial_records_delete_policy" on public.financial_records;
drop policy if exists "Employees can view own financial records" on public.financial_records;
drop policy if exists "Financial records read" on public.financial_records;
drop policy if exists "Users can view their own financial records" on public.financial_records;
drop policy if exists "financial_records_select_policy" on public.financial_records;
drop policy if exists "Financial records update" on public.financial_records;
drop policy if exists "financial_records_update_policy" on public.financial_records;
drop policy if exists pay_read on public.financial_records;
drop policy if exists pay_insert on public.financial_records;
drop policy if exists pay_update on public.financial_records;
create policy pay_read on public.financial_records for select to authenticated
  using (user_id = (select auth.uid()) or (select public.my_staff_scope()) = '*' or governorate = (select public.my_staff_scope()));
create policy pay_insert on public.financial_records for insert to authenticated
  with check ((select public.my_staff_scope()) = '*' or governorate = (select public.my_staff_scope()));
create policy pay_update on public.financial_records for update to authenticated
  using ((select public.my_staff_scope()) = '*' or governorate = (select public.my_staff_scope())) with check ((select public.my_staff_scope()) = '*' or governorate = (select public.my_staff_scope()));
-- لا شاشة تحذف سجلاً مالياً مباشرة: حذف الموظف وتفعيل النسخ عبر دوال الخادم
revoke all on public.financial_records from public, anon;
revoke delete, truncate on public.financial_records from authenticated;

drop policy if exists "yearly_records_write_policy" on public.yearly_records;
drop policy if exists "yearly_records_insert_policy" on public.yearly_records;
drop policy if exists "yearly_records_delete_policy" on public.yearly_records;
drop policy if exists "yearly_records_read" on public.yearly_records;
drop policy if exists "yearly_records_select_policy" on public.yearly_records;
drop policy if exists "yearly_records_update_policy" on public.yearly_records;
drop policy if exists staff_read on public.yearly_records;
drop policy if exists staff_write on public.yearly_records;
drop policy if exists staff_update on public.yearly_records;
drop policy if exists staff_delete on public.yearly_records;
create policy staff_read on public.yearly_records for select to authenticated using (user_id = (select auth.uid()) or (select public.my_staff_scope()) = '*' or user_id in (select id from public.profiles where governorate = (select public.my_staff_scope())));
create policy staff_write on public.yearly_records for insert to authenticated with check ((select public.my_staff_scope()) = '*' or user_id in (select id from public.profiles where governorate = (select public.my_staff_scope())));
create policy staff_update on public.yearly_records for update to authenticated using ((select public.my_staff_scope()) = '*' or user_id in (select id from public.profiles where governorate = (select public.my_staff_scope()))) with check ((select public.my_staff_scope()) = '*' or user_id in (select id from public.profiles where governorate = (select public.my_staff_scope())));
revoke all on public.yearly_records from public, anon;
revoke delete, truncate on public.yearly_records from authenticated;

drop policy if exists "administrative_summary_insert_policy" on public.administrative_summary;
drop policy if exists "administrative_summary_delete_policy" on public.administrative_summary;
drop policy if exists "administrative_summary_read" on public.administrative_summary;
drop policy if exists "administrative_summary_select_policy" on public.administrative_summary;
drop policy if exists "administrative_summary_update_policy" on public.administrative_summary;
drop policy if exists staff_read on public.administrative_summary;
drop policy if exists staff_write on public.administrative_summary;
drop policy if exists staff_update on public.administrative_summary;
drop policy if exists staff_delete on public.administrative_summary;
create policy staff_read on public.administrative_summary for select to authenticated using (user_id = (select auth.uid()) or (select public.my_staff_scope()) = '*' or user_id in (select id from public.profiles where governorate = (select public.my_staff_scope())));
create policy staff_write on public.administrative_summary for insert to authenticated with check ((select public.my_staff_scope()) = '*' or user_id in (select id from public.profiles where governorate = (select public.my_staff_scope())));
create policy staff_update on public.administrative_summary for update to authenticated using ((select public.my_staff_scope()) = '*' or user_id in (select id from public.profiles where governorate = (select public.my_staff_scope()))) with check ((select public.my_staff_scope()) = '*' or user_id in (select id from public.profiles where governorate = (select public.my_staff_scope())));
revoke all on public.administrative_summary from public, anon;
revoke delete, truncate on public.administrative_summary from authenticated;

drop policy if exists "Admins manage five_year_leaves" on public.five_year_leaves;
drop policy if exists "Users view own five_year_leaves" on public.five_year_leaves;
drop policy if exists staff_read on public.five_year_leaves;
drop policy if exists staff_write on public.five_year_leaves;
drop policy if exists staff_update on public.five_year_leaves;
drop policy if exists staff_delete on public.five_year_leaves;
create policy staff_read on public.five_year_leaves for select to authenticated using (user_id = (select auth.uid()) or (select public.my_staff_scope()) = '*' or user_id in (select id from public.profiles where governorate = (select public.my_staff_scope())));
create policy staff_write on public.five_year_leaves for insert to authenticated with check ((select public.my_staff_scope()) = '*' or user_id in (select id from public.profiles where governorate = (select public.my_staff_scope())));
create policy staff_update on public.five_year_leaves for update to authenticated using ((select public.my_staff_scope()) = '*' or user_id in (select id from public.profiles where governorate = (select public.my_staff_scope()))) with check ((select public.my_staff_scope()) = '*' or user_id in (select id from public.profiles where governorate = (select public.my_staff_scope())));
revoke all on public.five_year_leaves from public, anon;
revoke delete, truncate on public.five_year_leaves from authenticated;

drop policy if exists "Admins manage thanks" on public.thanks_details;
drop policy if exists "Users view own thanks" on public.thanks_details;
drop policy if exists staff_read on public.thanks_details;
drop policy if exists staff_write on public.thanks_details;
drop policy if exists staff_update on public.thanks_details;
drop policy if exists staff_delete on public.thanks_details;
create policy staff_read on public.thanks_details for select to authenticated using (user_id = (select auth.uid()) or (select public.my_staff_scope()) = '*' or user_id in (select id from public.profiles where governorate = (select public.my_staff_scope())));
create policy staff_write on public.thanks_details for insert to authenticated with check ((select public.my_staff_scope()) = '*' or user_id in (select id from public.profiles where governorate = (select public.my_staff_scope())));
create policy staff_update on public.thanks_details for update to authenticated using ((select public.my_staff_scope()) = '*' or user_id in (select id from public.profiles where governorate = (select public.my_staff_scope()))) with check ((select public.my_staff_scope()) = '*' or user_id in (select id from public.profiles where governorate = (select public.my_staff_scope())));
create policy staff_delete on public.thanks_details for delete to authenticated using ((select public.my_staff_scope()) = '*' or user_id in (select id from public.profiles where governorate = (select public.my_staff_scope())));
revoke all on public.thanks_details from public, anon;

drop policy if exists "Admins manage committees" on public.committees_details;
drop policy if exists "Users view own committees" on public.committees_details;
drop policy if exists staff_read on public.committees_details;
drop policy if exists staff_write on public.committees_details;
drop policy if exists staff_update on public.committees_details;
drop policy if exists staff_delete on public.committees_details;
create policy staff_read on public.committees_details for select to authenticated using (user_id = (select auth.uid()) or (select public.my_staff_scope()) = '*' or user_id in (select id from public.profiles where governorate = (select public.my_staff_scope())));
create policy staff_write on public.committees_details for insert to authenticated with check ((select public.my_staff_scope()) = '*' or user_id in (select id from public.profiles where governorate = (select public.my_staff_scope())));
create policy staff_update on public.committees_details for update to authenticated using ((select public.my_staff_scope()) = '*' or user_id in (select id from public.profiles where governorate = (select public.my_staff_scope()))) with check ((select public.my_staff_scope()) = '*' or user_id in (select id from public.profiles where governorate = (select public.my_staff_scope())));
create policy staff_delete on public.committees_details for delete to authenticated using ((select public.my_staff_scope()) = '*' or user_id in (select id from public.profiles where governorate = (select public.my_staff_scope())));
revoke all on public.committees_details from public, anon;

drop policy if exists "Admins manage penalties" on public.penalties_details;
drop policy if exists "Users view own penalties" on public.penalties_details;
drop policy if exists staff_read on public.penalties_details;
drop policy if exists staff_write on public.penalties_details;
drop policy if exists staff_update on public.penalties_details;
drop policy if exists staff_delete on public.penalties_details;
create policy staff_read on public.penalties_details for select to authenticated using (user_id = (select auth.uid()) or (select public.my_staff_scope()) = '*' or user_id in (select id from public.profiles where governorate = (select public.my_staff_scope())));
create policy staff_write on public.penalties_details for insert to authenticated with check ((select public.my_staff_scope()) = '*' or user_id in (select id from public.profiles where governorate = (select public.my_staff_scope())));
create policy staff_update on public.penalties_details for update to authenticated using ((select public.my_staff_scope()) = '*' or user_id in (select id from public.profiles where governorate = (select public.my_staff_scope()))) with check ((select public.my_staff_scope()) = '*' or user_id in (select id from public.profiles where governorate = (select public.my_staff_scope())));
create policy staff_delete on public.penalties_details for delete to authenticated using ((select public.my_staff_scope()) = '*' or user_id in (select id from public.profiles where governorate = (select public.my_staff_scope())));
revoke all on public.penalties_details from public, anon;
commit;
notify pgrst, 'reload schema';
