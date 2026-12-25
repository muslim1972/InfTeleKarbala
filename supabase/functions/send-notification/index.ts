// @ts-nocheck
// D275: المتصفح لا يرسل مستلماً ولا نصاً. الخادم يستخرج ما أحدثه المستخدم للتو (push_flush) ويرسله مرة واحدة.
// جسم الطلب يُهمل كله عدا { test: true } و{ ticket } (مهام القاعدة، D279)، فتبقى نسخ الهواتف القديمة تعمل من دون أن يُقبل نصها.
const corsHeaders = {
  'Access-Control-Allow-Origin': 'https://khr-itpc.egov.iq',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })

const APP_ID = Deno.env.get('VITE_ONESIGNAL_APP_ID') || 'beae0757-7abe-46a8-b223-8f6c65e47fb5'

async function deliver(restKey, group) {
  const { kind, title, body, path, ref, recipients } = group
  const isBuzz = kind === 'buzz'
  const conversation = path.startsWith('/chat/') ? path.slice(6) : undefined
  const response = await fetch('https://api.onesignal.com/notifications', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': restKey.startsWith('os_v2_app_') ? `Key ${restKey}` : `Basic ${restKey}` },
    body: JSON.stringify({
      app_id: APP_ID,
      include_aliases: { external_id: recipients },
      target_channel: 'push',
      contents: { en: body, ar: body },
      headings: { en: isBuzz ? '🚨 ALERT 🚨' : title, ar: isBuzz ? '🚨 تنبيه عاجل 🚨' : title },
      url: `https://khr-itpc.egov.iq${path}`,
      data: { path, type: kind === 'call' ? 'voice_call' : kind, isBuzz, conversationId: conversation, ...(kind === 'call' ? { callId: ref } : {}) },
      android_channel_id: '3baae7ba-ec2d-483a-8c60-8aaefcd2ff08',
      android_category: kind === 'call' ? 'call' : 'msg',
      content_available: true,
      ...(isBuzz ? { android_sound: 'buzz', ios_sound: 'buzz.wav', android_vibration_pattern: [200, 100, 200, 100, 1000], web_push_topic: 'urgent_call' } : {}),
      ttl: kind === 'call' ? 45 : 3600,
      priority: 10,
      android_visibility: 1,
      ios_badgeType: 'Increase',
      ios_badgeCount: 1,
      android_group: conversation || 'chat',
      thread_id: conversation || 'chat',
    }),
    signal: AbortSignal.timeout(2000), // لا يعلق العامل إن تعذر الوصول إلى OneSignal
  })
  const result = await response.json()
  return Boolean(response.ok && result?.id)
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json(405, { error: 'Method not allowed' })
  try {
    const url = Deno.env.get('SUPABASE_URL') ?? ''
    const anon = Deno.env.get('SUPABASE_ANON_KEY') ?? ''
    const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    const rpc = (name, args) => fetch(`${url}/rest/v1/rpc/${name}`, {
      method: 'POST',
      headers: { apikey: service, Authorization: `Bearer ${service}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
    })
    const body = await req.json().catch(() => ({}))
    const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim()
    let actor = null
    if (token) {
      const meRes = await fetch(`${url}/auth/v1/user`, { headers: { apikey: anon, Authorization: `Bearer ${token}` } })
      actor = meRes.ok ? (await meRes.json())?.id : null
    } else if (/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(String(body?.ticket ?? ''))) {
      // D279: مهمة دورية في القاعدة. التذكرة عشوائية، لمرة واحدة، وتنتهي بعد دقيقتين
      const ticketRes = await rpc('lvx_redeem_ticket', { p_ticket: body.ticket })
      actor = ticketRes.ok ? await ticketRes.json() : null
    }
    if (!actor) return json(401, { error: 'Unauthorized' })

    const res = await rpc('push_flush', { p_actor: actor, p_test: Boolean(token) && body?.test === true })
    if (!res.ok) { console.error('push_flush', res.status); return json(503, { delivered: false }) }
    const rows = await res.json()
    if (!rows.length) return json(200, { delivered: false })

    const restKey = (Deno.env.get('ONESIGNAL_REST_API_KEY') || '').replace(/^Basic /, '')
    if (!restKey) { console.error('OneSignal: REST API key missing'); return json(503, { delivered: false }) }

    // المحتوى الواحد طلب واحد لكل مستلميه
    const groups = new Map()
    for (const r of rows) {
      const key = JSON.stringify([r.kind, r.title, r.body, r.path])
      if (!groups.has(key)) groups.set(key, { ...r, recipients: [] })
      groups.get(key).recipients.push(r.recipient_id)
    }
    const sent = await Promise.allSettled([...groups.values()].map((g) => deliver(restKey, g)))
    const delivered = sent.some((s) => s.status === 'fulfilled' && s.value)
    console.log(`push: actor ${actor}, ${rows.length} recipients, ${groups.size} groups, delivered=${delivered}`)
    return json(200, { delivered })
  } catch (error) {
    console.error('push error:', error)
    return json(500, { delivered: false })
  }
})
