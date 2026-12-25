// @ts-nocheck
// D275: المتصفح لا يرسل مستلماً ولا نصاً. الخادم يستخرج ما أحدثه المستخدم للتو (push_flush) ويرسله مرة واحدة.
// جسم الطلب يُهمل كله عدا { test: true } و{ ticket } (مهام القاعدة، D279) و{ check } (حالة جهاز صاحب الجلسة، D280)،
// فتبقى نسخ الهواتف القديمة تعمل من دون أن يُقبل نصها.
const corsHeaders = {
  'Access-Control-Allow-Origin': 'https://khr-itpc.egov.iq',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })

const APP_ID = Deno.env.get('VITE_ONESIGNAL_APP_ID') || 'beae0757-7abe-46a8-b223-8f6c65e47fb5'

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const authorization = (restKey) => restKey.startsWith('os_v2_app_') ? `Key ${restKey}` : `Basic ${restKey}`

// سبب النتيجة لكل مستلم، برموز ثابتة لا بنص الخدمة الخارجية. accepted تعني قبول OneSignal، لا ظهور الإشعار على الشاشة.
// accepted_some: إشعار واحد لعدة مستلمين قُبل لبعضهم، وOneSignal لا تحدد من تعذر.
function outcomes(response, result, recipients) {
  const errors = result?.errors
  // مع رقم إشعار (id) قد تذكر OneSignal الحساب في invalid_aliases رغم أنها أرسلت لأجهزته (قياس 2026-12-26)، فلا يُعد مجهولاً
  const unknown = new Set(result?.id ? [] : errors?.invalid_aliases?.external_id ?? [])
  const reason = !response.ok ? `http_${response.status}`
    : result?.id ? (recipients.length > 1 ? 'accepted_some' : 'accepted')
    : JSON.stringify(errors ?? '').includes('not subscribed') ? 'not_subscribed' : 'rejected'
  return recipients.map((id) => ({ id, result: unknown.has(id) ? 'unknown_user' : reason }))
}

// حالة جهاز واحد ضمن حساب صاحب الجلسة: active | disabled | missing | unknown
async function deviceState(restKey, actor, subscription) {
  const response = await fetch(`https://api.onesignal.com/apps/${APP_ID}/users/by/external_id/${actor}`, {
    headers: { 'Authorization': authorization(restKey) }, signal: AbortSignal.timeout(4000),
  })
  if (response.status === 404) return 'missing'
  if (!response.ok) { console.error('OneSignal user', response.status); return 'unknown' }
  const own = ((await response.json())?.subscriptions ?? []).find((s) => s.id === subscription)
  return !own ? 'missing' : own.enabled && own.notification_types > 0 && own.token ? 'active' : 'disabled'
}

async function deliver(restKey, group) {
  const { kind, title, body, path, ref, recipients } = group
  const isBuzz = kind === 'buzz'
  const conversation = path.startsWith('/chat/') ? path.slice(6) : undefined
  const response = await fetch('https://api.onesignal.com/notifications', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': authorization(restKey) },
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
      ttl: kind === 'call' ? 45 : 86400, // هاتف مطفأ أو بلا إنترنت: يصله خلال يوم لا ساعة
      priority: 10,
      android_visibility: 1,
      ios_badgeType: 'Increase',
      ios_badgeCount: 1,
      android_group: conversation || 'chat',
      thread_id: conversation || 'chat',
    }),
    signal: AbortSignal.timeout(2000), // لا يعلق العامل إن تعذر الوصول إلى OneSignal
  })
  return outcomes(response, await response.json().catch(() => null), recipients)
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
    } else if (UUID.test(String(body?.ticket ?? ''))) {
      // D279: مهمة دورية في القاعدة. التذكرة عشوائية، لمرة واحدة، وتنتهي بعد دقيقتين
      const ticketRes = await rpc('lvx_redeem_ticket', { p_ticket: body.ticket })
      actor = ticketRes.ok ? await ticketRes.json() : null
    }
    if (!actor) return json(401, { error: 'Unauthorized' })

    const restKey = (Deno.env.get('ONESIGNAL_REST_API_KEY') || '').replace(/^Basic /, '')
    if (token && body?.check !== undefined) {
      if (!UUID.test(String(body.check))) return json(400, { error: 'Bad request' })
      return json(200, { state: restKey ? await deviceState(restKey, actor, body.check).catch(() => 'unknown') : 'unknown' })
    }

    const res = await rpc('push_flush', { p_actor: actor, p_test: Boolean(token) && body?.test === true })
    if (!res.ok) { console.error('push_flush', res.status); return json(503, { delivered: false }) }
    const rows = await res.json()
    if (!rows.length) return json(200, { delivered: false })

    if (!restKey) { console.error('OneSignal: REST API key missing'); return json(503, { delivered: false }) }

    // المحتوى الواحد طلب واحد لكل مستلميه
    const groups = new Map()
    for (const r of rows) {
      const key = JSON.stringify([r.kind, r.title, r.body, r.path])
      if (!groups.has(key)) groups.set(key, { ...r, recipients: [], refs: [] })
      groups.get(key).recipients.push(r.recipient_id)
      groups.get(key).refs.push(r.ref)
    }
    const sent = await Promise.allSettled([...groups.values()].map((g) => deliver(restKey, g)))
    // نتيجة كل حدث في سجله (push_log). تعذر التسجيل لا يوقف الإرسال
    const log = [...groups.values()].flatMap((g, i) => {
      const s = sent[i]
      const each = s.status === 'fulfilled' ? s.value : g.recipients.map((id) => ({ id, result: s.reason?.name === 'TimeoutError' ? 'timeout' : 'network' }))
      return each.map(({ id, result }, n) => ({ kind: g.kind, ref: g.refs[n], recipient_id: id, result }))
    })
    const saved = await rpc('push_result', { p_actor: actor, p_rows: log }).catch(() => null)
    if (!saved?.ok) console.error('push_result', saved?.status)
    const delivered = log.some((r) => r.result.startsWith('accepted'))
    const counts = log.reduce((c, r) => ({ ...c, [r.result]: (c[r.result] ?? 0) + 1 }), {})
    console.log(`push: actor ${actor}, ${rows.length} recipients, ${groups.size} groups, ${JSON.stringify(counts)}`)
    return json(200, { delivered, ...(body?.test === true && token ? { reason: log[0]?.result } : {}) })
  } catch (error) {
    console.error('push error:', error)
    return json(500, { delivered: false })
  }
})
