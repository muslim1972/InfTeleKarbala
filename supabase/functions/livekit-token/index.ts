// @ts-nocheck
// D275: تذكرة دخول مكالمة. الهوية من الجلسة، والغرفة لا تُمنح إلا لطرفي مكالمة قائمة (call_ticket).
const corsHeaders = {
  'Access-Control-Allow-Origin': 'https://khr-itpc.egov.iq',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
const UUID_RE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const b64 = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const enc = new TextEncoder()

async function sign(claims, secret) {
  const head = `${b64(enc.encode('{"alg":"HS256","typ":"JWT"}'))}.${b64(enc.encode(JSON.stringify(claims)))}`
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return `${head}.${b64(new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(head))))}`
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json(405, { error: 'Method not allowed' })
  try {
    const url = Deno.env.get('SUPABASE_URL') ?? ''
    const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim()
    if (!token) return json(401, { error: 'Unauthorized' })
    const meRes = await fetch(`${url}/auth/v1/user`, { headers: { apikey: Deno.env.get('SUPABASE_ANON_KEY') ?? '', Authorization: `Bearer ${token}` } })
    const me = meRes.ok ? await meRes.json() : null
    if (!me?.id) return json(401, { error: 'Unauthorized' })

    const { callId } = await req.json().catch(() => ({}))
    if (typeof callId !== 'string' || !UUID_RE.test(callId)) return json(400, { error: 'Invalid call' })
    const res = await fetch(`${url}/rest/v1/rpc/call_ticket`, {
      method: 'POST',
      headers: { apikey: service, Authorization: `Bearer ${service}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_user: me.id, p_call: callId }),
    })
    const name = res.ok ? await res.json() : null
    if (typeof name !== 'string') return json(403, { error: 'Forbidden' })

    const key = Deno.env.get('LIVEKIT_API_KEY')?.trim(), secret = Deno.env.get('LIVEKIT_API_SECRET')?.trim()
    if (!key || !secret) return json(503, { error: 'Calls are not enabled' })
    const now = Math.floor(Date.now() / 1000)
    return json(200, {
      token: await sign({
        iss: key, sub: me.id, name, nbf: now - 10, exp: now + 120, // صلاحية الدخول فقط؛ المكالمة الجارية لا تنقطع
        video: { room: callId, roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: false },
      }, secret),
    })
  } catch (error) {
    console.error('livekit-token error:', error)
    return json(500, { error: 'Internal error' })
  }
})
