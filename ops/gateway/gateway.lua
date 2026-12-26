-- D285: قواعد القبول وتنقية الأخطاء. لا يسجل أجساماً ولا رموزاً ولا أسماء حسابات
local cjson = require "cjson.safe"
cjson.decode_array_with_array_mt(true)

local M = {}
local ORIGIN = "https://khr-itpc.egov.iq"
-- 127.0.0.1 لفحص التشغيل من الخادم نفسه (runtime-check.sh)
local HOSTS = { ["khr-itpc.egov.iq"] = true, ["127.0.0.1"] = true, ["localhost"] = true }
local ROLES = { anon = true, authenticated = true }
-- المفتاح العام يضيفه الخادم، فلا يحمله المتصفح. "app" هو ما ترسله المكتبة مكانه
local PUBLIC_KEY = os.getenv("GATEWAY_PUBLIC_KEY") or ""
local PLACEHOLDER = "app"
local LOGIN_ENFORCE = os.getenv("GATEWAY_LOGIN_LIMIT") == "enforce"
local LOGIN_WINDOW, PER_ACCOUNT, PER_IP = 600, 10, 100
local TEXT = {
  [400] = "bad request", [401] = "unauthorized", [403] = "forbidden", [404] = "not found", [405] = "method not allowed",
  [408] = "request timeout", [413] = "request too large", [429] = "too many requests",
}

local function generic(status)
  return cjson.encode({ code = "HTTP_" .. status, message = TEXT[status] or (status >= 500 and "service unavailable" or "bad request") })
end

local function deny(status, why, body)
  ngx.ctx.own = true
  ngx.var.why = why
  ngx.status = status
  ngx.header["Content-Type"] = "application/json; charset=utf-8"
  ngx.header["Cache-Control"] = "no-store"
  ngx.print(body or generic(status))
  return ngx.exit(ngx.HTTP_OK)
end

function M.refuse(why) return deny(404, why) end

function M.error_page()
  local s = ngx.status
  if s >= 494 and s <= 497 then s = 400 end
  ngx.status = s
  ngx.header["Content-Type"] = "application/json; charset=utf-8"
  ngx.header["Cache-Control"] = "no-store"
  ngx.print(generic(s))
end

-- nginx يطابق المسار بعد فك ترميزه ثم يمرر الأصل كما ورد؛ نرفض كل صيغة قد يقرؤها Kong بشكل مختلف
local function clean_path()
  local raw = ngx.var.request_uri:match("^[^?]*"):lower()
  return raw:sub(1, 1) == "/" and not (raw:find("//", 1, true) or raw:find("\\", 1, true) or raw:find("%2f", 1, true) or raw:find("%5c", 1, true)
    or raw:find("%2e", 1, true) or raw:find("%00", 1, true) or raw:find("%25", 1, true) or raw:find("/%.%.?/") or raw:find("/%.%.?$"))
end

-- المفاتيح الإدارية لا تأتي من الإنترنت أبداً: دوال الخادم تستخدمها داخل شبكة Docker مباشرة
local function privileged(token)
  if type(token) ~= "string" then return false end
  token = token:gsub("^[Bb]earer%s+", "")
  if token:find("^sb_secret_") then return true end
  local payload = token:match("^[%w_-]+%.([%w_-]+)%.[%w_-]*$")
  if not payload then return false end
  payload = payload:gsub("-", "+"):gsub("_", "/")
  local claims = cjson.decode(ngx.decode_base64(payload .. ("="):rep(-#payload % 4)) or "")
  return type(claims) == "table" and claims.role ~= nil and not ROLES[claims.role]
end

local function neutral(h, key, auth, q)
  if ngx.var.new ~= "1" then return end
  if not key or key == PLACEHOLDER then ngx.req.set_header("apikey", PUBLIC_KEY) end
  if ngx.var.svc == "ws" then
    if not q or q == PLACEHOLDER then
      local args = ngx.req.get_uri_args(20)
      args.apikey = PUBLIC_KEY
      ngx.req.set_uri_args(args)
    end
  elseif not auth or auth == "Bearer " .. PLACEHOLDER then
    ngx.req.set_header("Authorization", "Bearer " .. PUBLIC_KEY)
  end
  if type(h.accept) == "string" and h.accept:find("vnd.api", 1, true) then
    ngx.req.set_header("Accept", (h.accept:gsub("vnd%.api", "vnd.pgrst")))
  end
end

local function one(v) if type(v) == "table" then return nil, true end return v end

function M.access(methods)
  local method = ngx.req.get_method()
  if not HOSTS[ngx.var.host] then return deny(404, "host") end
  if not clean_path() then return deny(404, "path") end
  if not (" " .. methods .. " "):find(" " .. method .. " ", 1, true) then return deny(405, "method") end
  local h, truncated = ngx.req.get_headers(100)
  if truncated then return deny(400, "headers") end
  if h.origin and h.origin ~= ORIGIN then return deny(403, "origin") end
  local auth, twice = one(h.authorization)
  local key, twice2 = one(h.apikey)
  if twice or twice2 then return deny(400, "headers") end
  local q = ngx.var.arg_apikey
  if privileged(auth) or privileged(key) or privileged(q and ngx.unescape_uri(q)) then return deny(403, "role") end
  if ngx.var.svc == "rest" then
    -- التطبيق وband يستخدمان public وحده؛ غيره يكشف أسماء المخططات في رسالة الخطأ
    for _, n in ipairs({ "accept-profile", "content-profile" }) do
      if h[n] and h[n] ~= "public" then return deny(404, "schema") end
    end
  elseif ngx.var.svc == "ws" and ngx.var.ws == "" then return deny(404, "upgrade") end
  neutral(h, key, auth, q)
end

function M.login()
  M.access("POST OPTIONS")
  if ngx.req.get_method() ~= "POST" then return end
  local grant = ngx.var.arg_grant_type
  if grant == "refresh_token" then return end
  if grant ~= "password" then return deny(404, "grant") end
  ngx.req.read_body()
  local body = cjson.decode(ngx.req.get_body_data() or "")
  local email = type(body) == "table" and type(body.email) == "string" and body.email:lower() or "?"
  local ip, dict = ngx.var.binary_remote_addr, ngx.shared.login_fail
  -- الحساب مع العنوان لا الحساب وحده، وإلا أمكن لأي شخص قفل حساب موظف من الخارج
  ngx.ctx.login = { ip .. ngx.md5_bin(email), ip }
  if (dict:get(ngx.ctx.login[1]) or 0) >= PER_ACCOUNT or (dict:get(ip) or 0) >= PER_IP then
    if LOGIN_ENFORCE then
      ngx.ctx.login = nil
      ngx.header["Retry-After"] = LOGIN_WINDOW
      return deny(429, "login", '{"code":429,"error_code":"over_request_rate_limit","msg":"محاولات دخول كثيرة. انتظر عشر دقائق ثم أعد المحاولة."}')
    end
    ngx.var.why = "login_dry"
  end
end

function M.page()
  local method = ngx.req.get_method()
  if method ~= "GET" and method ~= "HEAD" then return deny(405, "method") end
  if not clean_path() then return deny(404, "path") end
end

-- نصوص PostgreSQL الجاهزة تحمل أسماء الجداول والأعمدة. البديل يبقي الكلمات التي تصنف بها الواجهة الخطأ
local PATTERNS = {
  { "row%-level security", "new row violates row-level security policy" },
  { "^permission denied for", "permission denied for resource" },
  { "^duplicate key value", "duplicate key value violates unique constraint" },
  { "violates foreign key", "violates foreign key constraint" },
  { "violates not%-null", "violates not-null constraint" },
  { "violates check", "violates check constraint" },
  { "violates exclusion", "violates exclusion constraint" },
  { "^record .*is not assigned", "record is not assigned yet" },
  { "^column .*does not exist", "column requested does not exist" },
  { "^record .*has no field", "column requested does not exist" },
  { "^relation .*does not exist", "relation requested does not exist" },
  { "^function .*does not exist", "function requested does not exist" },
  { "^schema .*does not exist", "relation requested does not exist" },
  { "^operator does not exist", "invalid input" },
  { "^invalid input", "invalid input" },
  { "^null value in column", "violates not-null constraint" },
  { "statement timeout", "canceling statement due to statement timeout" },
}

-- رموز PostgREST التي تقرؤها الواجهة وband. ما عداها يصير رمزاً محايداً
local KEEP = { PGRST116 = true, PGRST200 = true, PGRST300 = true, PGRST301 = true, PGRST302 = true, PGRST303 = true }

local function rest_message(code, msg)
  if type(msg) ~= "string" then return msg end
  code = tostring(code or "")
  if code == "PGRST116" then return "no single row" end
  if code:find("^PGRST30") then return msg:find("expired") and "JWT expired" or "JWT invalid" end
  if code:find("^PGRST") then return "column or relation requested does not exist" end
  if msg:find("[\216-\219][\128-\191]") then return msg end -- رسالة عربية من دوالنا
  for _, p in ipairs(PATTERNS) do if msg:find(p[1]) then return p[2] end end
  if code:find("^XX") or code:find("^5[3478]") or code:find("^08") then return "service unavailable" end
  return msg
end

local function clean_error(svc, status, text, fresh)
  local o = cjson.decode(text)
  if type(o) ~= "table" then return generic(status) end
  if o.request_id and o.message then return generic(status) end -- خطأ صادر من Kong
  if svc == "rest" then
    if o.code == nil and o.message == nil then return generic(status) end
    o.message = rest_message(o.code, o.message)
    -- إصدارات postgrest-js الأقدم (band) تبحث هنا عن "0 rows"
    if o.code ~= "PGRST116" then o.details = cjson.null end
    o.hint = cjson.null
    if tostring(o.code):find("^PGRST") and not KEEP[o.code] then o.code = "HTTP_" .. status end
    if fresh and type(o.code) == "string" then o.code = o.code:gsub("^PGRST", "API") end
  elseif svc == "auth" then
    if status >= 500 then o.msg, o.message = "service unavailable", nil end
    o.error_id = nil
  elseif svc == "functions" then
    local c = type(o.code) == "string" and o.code or ""
    if c:find("^Invalid") or c:find("^[Ww][Oo][Rr][Kk][Ee][Rr]") or c:find("^BOOT") then return generic(status) end
  elseif status >= 500 then return generic(status) end
  return cjson.encode(o) or generic(status)
end

function M.headers()
  local ctx, status = ngx.ctx, ngx.status
  if ctx.own then return end
  if ctx.login then
    local dict = ngx.shared.login_fail
    if status == 400 or status == 401 or status == 403 then
      dict:incr(ctx.login[1], 1, 0, LOGIN_WINDOW); dict:incr(ctx.login[2], 1, 0, LOGIN_WINDOW)
    elseif status == 200 then dict:delete(ctx.login[1]) end
  end
  local kind = ngx.header["Content-Type"]
  if ngx.var.new == "1" and type(kind) == "string" and kind:find("vnd.pgrst", 1, true) then
    ngx.header["Content-Type"] = (kind:gsub("vnd%.pgrst", "vnd.api"))
  end
  if status < 400 or ngx.req.get_method() == "HEAD" then return end
  ctx.scrub = { fresh = ngx.var.new == "1", svc = ngx.var.svc, status = status, n = 0 }
  ngx.header["Content-Length"] = nil
  ngx.header["ETag"] = nil
  ngx.header["Content-Type"] = "application/json; charset=utf-8"
end

function M.body()
  local c = ngx.ctx.scrub
  if not c then return end
  local chunk = ngx.arg[1]
  if chunk and #chunk > 0 and c.n + #chunk <= 262144 then
    c.n = c.n + #chunk
    c[#c + 1] = chunk
  elseif chunk and #chunk > 0 then c.over = true end
  ngx.arg[1] = nil
  if ngx.arg[2] and not c.done then
    c.done = true
    ngx.arg[1] = c.over and generic(c.status) or clean_error(c.svc, c.status, table.concat(c), c.fresh)
  end
end

return M
