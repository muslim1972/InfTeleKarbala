# BE-CORE-02 — الهوية والمصادقة

| الحقل | القيمة |
|---|---|
| الحالة | مجرود |
| المسؤولية | تسجيل الدخول، كلمات السر، 2FA، مزامنة `profiles` ↔ `auth.users`، تحديد المعدل |
| يعتمد على | BE-CORE-03، BE-HR-01 (profiles) |

## الواجهة العامة
| الدالة | anon | الاستخدام |
|---|---|---|
| `get_login_profile(username, password)` | نعم (لازم) | AuthContext — الدخول |
| `authenticate_user(job_number, password)` | نعم (لازم) | دخول قديم |
| `check_rate_limit` / `update_rate_limit` | نعم (لازم) | AuthContext — منع التخمين |
| `rpc_handle_forgot_password(username, confirm)` | نعم (لازم) | نسيان كلمة السر ← إشعار المسؤول |
| `secure_change_password(new)` | authenticated | يغيّر كلمة سر المستخدم نفسه |
| `change_password(user, old, new)` | عبر Edge `auth-change-password` | |
| `rpc_sync_user_auth(user, email, pw)` | authenticated (كان anon حتى 2026-10-09) | useEmployeeManager — إداري |
| `rpc_delete_user_robust(user)` | authenticated | useEmployeeManager — إداري |
| `rpc_admin_get_user_mfa_status(user)` | authenticated (`developer`/`it_supervisor`/`general`) | TabManageEmployees — فحص حالة 2FA للموظف (D193) |
| `rpc_admin_reset_user_mfa(user)` | authenticated (`developer`/`it_supervisor`/`general`) | TabManageEmployees — إلغاء تفعيل 2FA وإسقاط جلسات الهدف دون المساس بكلمة المرور (D193) |
| `core_validate_strong_password(pw)` | service_role / داخلي | فرض سياسة كلمة المرور القوية خادمياً: 8+ مراتب، حرف، رقم، رمز خاص (D195) |
| `hash_password` / `verify_password` | نعم | ⚠ يجب ألا تكون مكشوفة لـ anon (مراجعة) |
| `check_user_exists` / `check_employee_exists_global` | نعم | ⚠ تسمح بتعداد أسماء المستخدمين (مراجعة) |
| مشغل `fn_sync_profile_password_to_auth` | — | profiles → auth.users |

Edge: `auth-login`، `auth-change-password`، `auth-verify-2fa`، `send-2fa-email`، `admin-sync-auth`، `bulk-create-users`.
الجداول: `login_logs`، `rate_limits`، `api_rate_limits`، `_encryption_keys`، `_internal_keys` (RLS مفعّل بلا سياسات = مغلقة للعميل ✓).

## القواعد القائمة
- **R1** الدخول باسم المستخدم + كلمة السر عبر `get_login_profile` ثم جلسة Supabase Auth.
- **R2** تحديد المعدل لكل (معرّف، نقطة نهاية) قبل وبعد المحاولة.
- **R3** كلمة السر تُخزّن مشفّرة bcrypt (`crypt` + `gen_salt('bf')`).
- **R4** تعديل كلمة سر/حذف حساب موظف آخر: للأدوار الإدارية فقط (⚠ غير مُطبّق داخل DB بعد — انظر BE-CORE-03 المرحلة 2).

## اختبارات العقد
| # | السيناريو | المتوقع | يغطي |
|---|---|---|---|
| T1 | دخول صحيح | جلسة + سطر login_logs | R1 |
| T2 | 10 محاولات خاطئة | حظر مؤقت | R2 |
| T3 | فحص `encrypted_password` يبدأ بـ `$2` | نعم | R3 |
| T4 | موظف عادي يستدعي `rpc_sync_user_auth` لغيره | رفض | R4 |

### D196 — التحقق من كلمة المرور والتسجيل الإشرافي
- 20261212203000_password_gate.sql يملك password_gate وpassword_request_guard وinvalidate_password_assessment وsecurity_stats وجدولي password_assessments وpassword_rollout_sessions.
- يتطلب D194 وD195 وفحص عدم تعارض db_pre_request. يختص الحارس بـ PostgREST. لا تُعرض كلمات المرور أو بصماتها في الإحصاءات. الجلسات القديمة تبقى حتى تسجيل الدخول التالي ما لم تتغير الكلمة أو تثبت عدم مطابقتها.

### D201 — جلسة المستند
- app_session_presence وapp_session_window وapp_cookie_window ترتبط بجلسة المصادقة. يعيد الخادم تقييم مدة الثقة ولا يحق لمستند جديد استرجاعها بعد 48 ساعة. راجع [ملحق القياس](../SECURITY-ASSURANCE.md).
- حالات lifetime.initial وlifetime.open وlifetime.newView وlifetime.closed وlifetime.untrusted في المشغل المعزول. تبقى الواجهات الخارجية ضمن مراجعة مستقلة.
