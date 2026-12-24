const roster = location.hash === '#roster';
const ctx = { is_roster: roster, is_director: false, has_approver: true, anchor_label: 'قسم الصيانة', lead_name: 'علي حسين', alternate_name: 'زينب كريم', min_date: '2026-12-01', off_reason: null,
  shifts: roster ? [{ k: 'e', label: 'مسائي', days: 1, from: '14:30', to: '20:00', next_day: false, taken: false }, { k: 'n', label: 'خفر', days: 2, from: '20:00', to: '08:00', next_day: true, taken: false }] : [] };
const rows = [{ id: 'a', start_date: '2026-12-29', end_date: '2026-12-30', days_count: 2, leave_shifts: null, status: 'pending', substitute_id: null, substitute_status: null, cancellation_status: null }];
const chain: any = new Proxy(function () {}, { get: (_t, k) => k === 'then' ? (r: any) => Promise.resolve({ data: rows, error: null }).then(r) : () => chain, apply: () => chain });
export const supabase: any = { rpc: async (n: string) => ({ data: n === 'rlv_context' ? ctx : n === 'rlv_can_return' ? true : null, error: null }), from: () => chain, channel: () => ({ on() { return this; }, subscribe() { return this; } }), removeChannel: async () => {}, auth: { getSession: async () => ({ data: { session: null } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) }, storage: { from: () => ({}) } };
export const supabaseUrl='http://x'; export const supabaseAnonKey='x';
