// @ts-nocheck
const corsHeaders = {
  'Access-Control-Allow-Origin': 'https://khr-itpc.egov.iq',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function sanitizeNotificationUrl(rawUrl: unknown): string | undefined {
  if (typeof rawUrl !== 'string') return undefined;
  const trimmed = rawUrl.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed;
  }
  if (trimmed.startsWith('https://khr-itpc.egov.iq/')) {
    return trimmed;
  }
  return undefined;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const URL = Deno.env.get('SUPABASE_URL') ?? ''
    const ANON = Deno.env.get('SUPABASE_ANON_KEY') ?? ''
    const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''

    const authHeader = req.headers.get('Authorization') || ''
    const token = authHeader.replace(/^Bearer\s+/i, '').trim()
    if (!token) {
      return new Response(
        JSON.stringify({ error: 'Unauthorized: missing bearer token' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    const meRes = await fetch(`${URL}/auth/v1/user`, {
      headers: { 'apikey': ANON, 'Authorization': `Bearer ${token}` }
    })
    if (!meRes.ok) {
      return new Response(
        JSON.stringify({ error: 'Unauthorized: invalid token' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }
    const me = await meRes.json()
    if (!me?.id) {
      return new Response(
        JSON.stringify({ error: 'Unauthorized: user not found' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // Fetch caller profile and reject kiosk / visitor service accounts
    const profRes = await fetch(
      `${URL}/rest/v1/profiles?select=id,role,admin_role,governorate&id=eq.${encodeURIComponent(me.id)}&limit=1`,
      { headers: { 'apikey': SERVICE, 'Authorization': `Bearer ${SERVICE}` } }
    )
    const profArr = await profRes.json()
    const caller = Array.isArray(profArr) && profArr[0] ? profArr[0] : null
    const callerRole = caller?.role ?? null
    if (!callerRole || callerRole === 'kiosk' || callerRole === 'visitor') {
      return new Response(
        JSON.stringify({ error: 'Forbidden: caller role not allowed to send notifications' }),
        { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    const { recipientId, subjectId, title, message, url, data, isBuzz, type } = await req.json()

    if (!recipientId || !message || typeof recipientId !== 'string' || typeof message !== 'string') {
      return new Response(
        JSON.stringify({ error: 'Missing recipientId or message' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    const cleanRecipientId = recipientId.trim();
    if (!UUID_RE.test(cleanRecipientId)) {
      return new Response(
        JSON.stringify({ error: 'Invalid recipientId format' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // Verify recipient exists and enforce governorate isolation (C10)
    const recRes = await fetch(
      `${URL}/rest/v1/profiles?select=id,governorate&id=eq.${encodeURIComponent(cleanRecipientId)}&limit=1`,
      { headers: { 'apikey': SERVICE, 'Authorization': `Bearer ${SERVICE}` } }
    )
    const recArr = await recRes.json()
    const recipient = Array.isArray(recArr) && recArr[0] ? recArr[0] : null
    if (!recipient?.id) {
      return new Response(
        JSON.stringify({ error: 'Recipient not found' }),
        { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    const isGlobalAdmin = caller.admin_role === 'developer' || caller.admin_role === 'general';
    if (!isGlobalAdmin && caller.governorate && recipient.governorate && caller.governorate !== recipient.governorate) {
      return new Response(
        JSON.stringify({ error: 'Forbidden: cross-governorate notification denied' }),
        { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // Apply the same Baghdad-day exemption as the inbox before sending a staff alert.
    // Keep private communication independent of attendance.
    if (!['chat', 'call', 'buzz'].includes(type)) {
      const decision = await fetch(`${URL}/rest/v1/rpc/can_deliver_employee_notice`, {
        method: 'POST',
        headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ p_recipient: cleanRecipientId, p_subject: subjectId ?? me.id }),
      })
      if (!decision.ok || await decision.json() !== true) {
        return new Response(JSON.stringify({ delivered: false }), {
          status: decision.ok ? 200 : 503, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        })
      }
    }

    const safeMessage = message.trim().slice(0, 500);
    if (!safeMessage) {
      return new Response(
        JSON.stringify({ error: 'Empty message' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }
    const safeTitle = typeof title === 'string' && title.trim() ? title.trim().slice(0, 120) : undefined;
    const safeUrl = sanitizeNotificationUrl(url);

    const appId = Deno.env.get('VITE_ONESIGNAL_APP_ID') || "beae0757-7abe-46a8-b223-8f6c65e47fb5";
    let restKey = Deno.env.get('ONESIGNAL_REST_API_KEY');

    if (!restKey) {
      console.error('OneSignal: REST API Key is missing in environment variables');
      return new Response(
        JSON.stringify({ error: 'OneSignal REST API Key not configured' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    if (restKey.startsWith('Basic ')) {
      restKey = restKey.replace('Basic ', '');
    }

    console.log(`OneSignal: User ${me.id} notifying recipient ${cleanRecipientId} [Type: ${type || 'default'}]`);

    const androidCategory = type === 'call' ? 'call' : 'msg';

    // Timeout of 2000ms prevents worker isolate hangs if OneSignal is unreachable
    const response = await fetch('https://api.onesignal.com/notifications', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': restKey.startsWith('os_v2_app_') ? `Key ${restKey}` : `Basic ${restKey}`
      },
      body: JSON.stringify({
        app_id: appId,
        include_aliases: { external_id: [cleanRecipientId] },
        target_channel: "push",
        contents: { en: safeMessage, ar: safeMessage },
        headings: {
          en: isBuzz ? "🚨 ALERT 🚨" : (safeTitle || "New Notification"),
          ar: isBuzz ? "🚨 تنبيه عاجل 🚨" : (safeTitle || "تنبيه جديد")
        },
        url: safeUrl,
        data: { ...(data || {}), isBuzz: !!isBuzz, type: type || 'default' },
        android_channel_id: "3baae7ba-ec2d-483a-8c60-8aaefcd2ff08",
        android_category: androidCategory,
        content_available: true,
        ...(isBuzz ? {
          android_sound: "buzz",
          ios_sound: "buzz.wav",
          android_vibration_pattern: [200, 100, 200, 100, 1000],
          ttl: 3600,
          web_push_topic: "urgent_call"
        } : {
          ttl: 3600,
        }),
        priority: 10,
        android_visibility: 1,
        ios_badgeType: "Increase",
        ios_badgeCount: 1,
        android_group: data?.conversationId || "chat",
        thread_id: data?.conversationId || "chat"
      }),
      signal: AbortSignal.timeout(2000)
    });

    const result = await response.json();
    return new Response(
      JSON.stringify(result),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )
  } catch (error) {
    console.error('OneSignal notification error:', error);
    return new Response(
      JSON.stringify({ error: 'Failed to send notification', details: String(error) }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )
  }
})
