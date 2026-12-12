// @ts-nocheck
const ALLOWED_ORIGIN = 'https://khr-itpc.egov.iq'
const COOKIE_NAME = 'khr_mfa_rt'
const MAX_TTL_SECONDS = 48 * 60 * 60 // 172800s = 48 hours

function buildCorsHeaders(req: Request) {
  const origin = req.headers.get('origin') || ''
  const allowOrigin = origin === ALLOWED_ORIGIN ? ALLOWED_ORIGIN : ALLOWED_ORIGIN
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
  }
}

const textEnc = new TextEncoder()
const textDec = new TextDecoder()

function toBase64Url(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(str: string): Uint8Array {
  const pad = '='.repeat((4 - (str.length % 4)) % 4)
  const b64 = (str + pad).replace(/-/g, '+').replace(/_/g, '/')
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', textEnc.encode(input))
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('')
}

async function getAesKey(secret: string): Promise<CryptoKey> {
  const keyMaterial = await crypto.subtle.digest('SHA-256', textEnc.encode(`${secret}:khr-mfa-48h-cookie`))
  return crypto.subtle.importKey('raw', keyMaterial, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
}

async function encryptPayload(secret: string, obj: unknown): Promise<string> {
  const key = await getAesKey(secret)
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const plaintext = textEnc.encode(JSON.stringify(obj))
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext))
  return `${toBase64Url(iv)}.${toBase64Url(ct)}`
}

async function decryptPayload(secret: string, token: string): Promise<any | null> {
  try {
    const parts = token.split('.')
    if (parts.length !== 2) return null
    const iv = fromBase64Url(parts[0])
    const ct = fromBase64Url(parts[1])
    const key = await getAesKey(secret)
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct)
    return JSON.parse(textDec.decode(new Uint8Array(pt)))
  } catch {
    return null
  }
}

function parseCookie(req: Request, name: string): string | null {
  const raw = req.headers.get('cookie') || ''
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=')
    if (idx === -1) continue
    const k = part.slice(0, idx).trim()
    if (k === name) return part.slice(idx + 1).trim()
  }
  return null
}

function buildCookieHeader(value: string, maxAge: number): string {
  return `${COOKIE_NAME}=${value}; HttpOnly; Secure; SameSite=Strict; Path=/functions/v1/mfa-session; Max-Age=${Math.max(0, Math.floor(maxAge))}`
}

function decodeJwtPayload(jwt: string): any | null {
  try {
    const parts = jwt.split('.')
    if (parts.length !== 3) return null
    return JSON.parse(textDec.decode(fromBase64Url(parts[1])))
  } catch {
    return null
  }
}

Deno.serve(async (req: Request) => {
  const corsHeaders = buildCorsHeaders(req)

  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405, headers: corsHeaders })
  }

  try {
    const URL = Deno.env.get('SUPABASE_URL') ?? ''
    const ANON = Deno.env.get('SUPABASE_ANON_KEY') ?? ''
    const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    const COOKIE_SECRET = Deno.env.get('MFA_COOKIE_SECRET') || SERVICE

    if (!URL || !ANON || !SERVICE || !COOKIE_SECRET) {
      return new Response(JSON.stringify({ error: 'Server misconfigured' }), { status: 500, headers: corsHeaders })
    }

    const body = await req.json().catch(() => ({}))
    const action = String(body?.action || '').trim()

    // ------------------------------------------------------------------
    // 1. ISSUE: Exchange AAL2 session for a 48h HttpOnly encrypted cookie
    // ------------------------------------------------------------------
    if (action === 'issue') {
      const authHeader = req.headers.get('authorization') || ''
      const accessToken = authHeader.replace(/^Bearer\s+/i, '').trim()
      const refreshToken = String(body?.refresh_token || '').trim()

      if (!accessToken || !refreshToken) {
        return new Response(JSON.stringify({ error: 'Missing tokens' }), { status: 400, headers: corsHeaders })
      }

      // Verify user token against GoTrue
      const userRes = await fetch(`${URL}/auth/v1/user`, {
        headers: { apikey: ANON, Authorization: `Bearer ${accessToken}` },
      })
      if (!userRes.ok) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: corsHeaders })
      }
      const authUser = await userRes.json()
      const claims = decodeJwtPayload(accessToken)
      if (!authUser?.id || claims?.aal !== 'aal2') {
        return new Response(JSON.stringify({ error: 'AAL2 verification required' }), { status: 403, headers: corsHeaders })
      }

      // Rotate refresh_token immediately on server so the old RT cannot be reused
      const rotRes = await fetch(`${URL}/auth/v1/token?grant_type=refresh_token`, {
        method: 'POST',
        headers: { apikey: ANON, 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: refreshToken }),
      })
      if (!rotRes.ok) {
        return new Response(JSON.stringify({ error: 'Token rotation failed' }), { status: 401, headers: corsHeaders })
      }
      const rotData = await rotRes.json()
      if (!rotData?.access_token || !rotData?.refresh_token) {
        return new Response(JSON.stringify({ error: 'Invalid rotation response' }), { status: 500, headers: corsHeaders })
      }

      const rotated = decodeJwtPayload(rotData.access_token)
      if (!claims.session_id || rotated?.session_id !== claims.session_id ||
          rotated?.sub !== authUser.id || rotated?.aal !== 'aal2') {
        return new Response(JSON.stringify({error:'session_mismatch'}),{status:401,headers:corsHeaders})
      }
      const sidBytes = crypto.getRandomValues(new Uint8Array(32))
      const sid = toBase64Url(sidBytes)
      const tokenHash = await sha256Hex(sid)
      const expiresAt = new Date(Date.now() + MAX_TTL_SECONDS * 1000).toISOString()

      const insRes = await fetch(`${URL}/rest/v1/mfa_trusted_sessions`, {
        method: 'POST',
        headers: {
          apikey: SERVICE,
          Authorization: `Bearer ${SERVICE}`,
          'Content-Type': 'application/json',
          Prefer: 'return=minimal',
        },
        body: JSON.stringify({
          user_id: authUser.id,
          auth_session_id: claims.session_id,
          token_hash: tokenHash,
          expires_at: expiresAt,
        }),
      })

      if (!insRes.ok) {
        return new Response(JSON.stringify({ error: 'Failed to persist trusted session' }), { status: 500, headers: corsHeaders })
      }

      const encryptedCookie = await encryptPayload(COOKIE_SECRET, {
        uid: authUser.id,
        sid,
        rt: rotData.refresh_token,
      })

      return new Response(
        JSON.stringify({
          success: true,
          access_token: rotData.access_token,
          expires_in: rotData.expires_in,
          expires_at: rotData.expires_at,
          user: rotData.user,
          trusted_until: expiresAt,
        }),
        {
          status: 200,
          headers: {
            ...corsHeaders,
            'Set-Cookie': buildCookieHeader(encryptedCookie, MAX_TTL_SECONDS + 3600),
          },
        }
      )
    }

    // ------------------------------------------------------------------
    // 2. REFRESH: Read HttpOnly cookie, verify 48h DB lock, return new AT only
    // ------------------------------------------------------------------
    if (action === 'refresh') {
      const cookieVal = parseCookie(req, COOKIE_NAME)
      if (!cookieVal) {
        return new Response(JSON.stringify({ error: 'no_cookie' }), { status: 401, headers: corsHeaders })
      }

      const payload = await decryptPayload(COOKIE_SECRET, cookieVal)
      if (!payload?.uid || !payload?.sid || !payload?.rt) {
        return new Response(JSON.stringify({ error: 'invalid_cookie' }), {
          status: 401,
          headers: { ...corsHeaders, 'Set-Cookie': buildCookieHeader('', 0) },
        })
      }

      const tokenHash = await sha256Hex(String(payload.sid))
      const checkRes = await fetch(`${URL}/rest/v1/rpc/app_cookie_window`, {
        method: 'POST',
        headers: {
          apikey: SERVICE,
          Authorization: `Bearer ${SERVICE}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ p_user: payload.uid, p_hash: tokenHash, p_view: body.view_id ?? null }),
      })

      if (!checkRes.ok) {
        return new Response(JSON.stringify({ error: 'session_check_failed' }), { status: 500, headers: corsHeaders })
      }

      const seconds = Number(await checkRes.json())
      if (!Number.isInteger(seconds) || seconds === 0 || seconds < -1) {
        return new Response(JSON.stringify({ error: 'session_expired_48h' }), {
          status: 401,
          headers: { ...corsHeaders, 'Set-Cookie': buildCookieHeader('', 0) },
        })
      }

      const rotRes = await fetch(`${URL}/auth/v1/token?grant_type=refresh_token`, {
        method: 'POST',
        headers: { apikey: ANON, 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: payload.rt }),
      })

      if (!rotRes.ok) {
        // Refresh token invalidated or rotated elsewhere -> clear cookie
        await fetch(`${URL}/rest/v1/mfa_trusted_sessions?token_hash=eq.${tokenHash}`, {
          method: 'PATCH',
          headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ revoked_at: new Date().toISOString() }),
        }).catch(() => {})

        return new Response(JSON.stringify({ error: 'refresh_rejected' }), {
          status: 401,
          headers: { ...corsHeaders, 'Set-Cookie': buildCookieHeader('', 0) },
        })
      }

      const rotData = await rotRes.json()
      const newClaims = decodeJwtPayload(rotData?.access_token || '')
      if (!rotData?.access_token || !rotData?.refresh_token || newClaims?.aal !== 'aal2' || newClaims?.sub !== payload.uid) {
        return new Response(JSON.stringify({ error: 'invalid_refreshed_session' }), {
          status: 401,
          headers: { ...corsHeaders, 'Set-Cookie': buildCookieHeader('', 0) },
        })
      }

      const remaining = Math.max(0, Math.min(MAX_TTL_SECONDS, seconds))
      const nextCookie = await encryptPayload(COOKIE_SECRET, {
        uid: payload.uid,
        sid: payload.sid,
        rt: rotData.refresh_token,
      })

      return new Response(
        JSON.stringify({
          success: true,
          access_token: rotData.access_token,
          expires_in: rotData.expires_in,
          expires_at: rotData.expires_at,
          user: rotData.user,
          remaining_seconds: remaining,
        }),
        {
          status: 200,
          headers: {
            ...corsHeaders,
            'Set-Cookie': buildCookieHeader(nextCookie, remaining + 3600),
          },
        }
      )
    }

    // ------------------------------------------------------------------
    // 3. REVOKE: Clear HttpOnly cookie and mark trusted session revoked
    // ------------------------------------------------------------------
    if (action === 'revoke') {
      const cookieVal = parseCookie(req, COOKIE_NAME)
      if (cookieVal) {
        const payload = await decryptPayload(COOKIE_SECRET, cookieVal)
        if (payload?.sid) {
          const tokenHash = await sha256Hex(String(payload.sid))
          await fetch(`${URL}/rest/v1/mfa_trusted_sessions?token_hash=eq.${tokenHash}`, {
            method: 'PATCH',
            headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ revoked_at: new Date().toISOString() }),
          }).catch(() => {})
        }
      }

      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { ...corsHeaders, 'Set-Cookie': buildCookieHeader('', 0) },
      })
    }

    return new Response(JSON.stringify({ error: 'Invalid action' }), { status: 400, headers: corsHeaders })
  } catch (err) {
    return new Response(JSON.stringify({ error: String(err?.message || err) }), { status: 500, headers: corsHeaders })
  }
})
