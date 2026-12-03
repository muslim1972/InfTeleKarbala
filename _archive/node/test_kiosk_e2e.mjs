import { createClient } from '@supabase/supabase-js';

const URL = 'https://khr-itpc.egov.iq';
const ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiIsImlzcyI6InN1cGFiYXNlIiwiaWF0IjoxNzg0MjUzNTAxLCJleHAiOjIwOTk2MTM1MDF9.J6epEjJZoyDL5GM_PNLoh3P2j18CCP4WeLrfAejCaew';
const CODE = 'KSK-D6BC994EDF';

const client = createClient(URL, ANON_KEY, {
  auth: { persistSession: false, autoRefreshToken: false }
});

async function run() {
  console.log('1) Testing kiosk_device_check as anon...');
  const c1 = await client.rpc('kiosk_device_check', { p_code: CODE });
  console.log('   result:', c1.data, c1.error?.message);

  console.log('2) Testing kiosk_get_authorized_supervisors as anon...');
  const c2 = await client.rpc('kiosk_get_authorized_supervisors', { p_code: CODE });
  console.log('   error:', c2.error?.message || 'none', 'count:', c2.data?.supervisors?.length);
  const firstSup = c2.data?.supervisors?.[0];
  console.log('   firstSup:', firstSup?.id, firstSup?.full_name);

  console.log('3) Testing signInWithPassword(ksk-000000@inftele.com, DEFAULT_KIOSK_PASSWORD)...');
  const auth = await client.auth.signInWithPassword({
    email: 'ksk-000000@inftele.com',
    password: 'InfTele#KioskKarbala2026'
  });
  console.log('   auth error:', auth.error?.message || 'none', 'user:', auth.data?.user?.id);

  if (!auth.error && firstSup) {
    console.log('4) Testing kiosk_activate...');
    const c4 = await client.rpc('kiosk_activate', { p_code: CODE, p_supervisor_id: firstSup.id });
    console.log('   activate error:', c4.error?.message || 'none', 'success:', c4.data?.success, 'msg:', c4.data?.message);

    console.log('5) Testing kiosk_get_employees...');
    const c5 = await client.rpc('kiosk_get_employees', { p_code: CODE });
    console.log('   employees error:', c5.error?.message || 'none', 'success:', c5.data?.success, 'count:', c5.data?.employees?.length);
  }
}

run().catch(console.error);
