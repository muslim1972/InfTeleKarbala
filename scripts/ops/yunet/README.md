# D248 | فحص وجود الوجه على الخادم

يقرأ العامل صورة الهاتف من التخزين الخاص ويكتب عدد الوجوه في طابور داخلي. يحتفظ D246 بالتحقق من الملكية والحداثة والاستخدام الواحد. لا تحقق من الهوية أو الحيوية داخل YuNet. تُقبل نتيجة وجه واحد أو أكثر ويُرفض غياب الوجه أو الخطأ. عند عدم توفر نتيجة لعمل قيد التنفيذ ينتظر الخادم حتى نحو 750 مللي ثانية. لا حاجة لتغيير العميل. يستثني D246 الطرفية والتسجيل الإداري للآخرين.

## التشغيل

- الخادم Ubuntu 24.04، Python 3.12، x86_64. دليل التشغيل `/home/muslim/itpc-yunet-d248` خاص خارج الويب. الملفات المطلوبة Dockerfile و.dockerignore وworker.py ومجلد wheels المحتوي حصراً على الملفات أدناه. النموذج YuNet 2023mar من مختبر D247. لا تضع بيانات اعتماد داخل runtime أو صورة الحاوية.
- تهيئة دليل جديد نظيف بالمكتبات المحلية المتوافقة. أعد بناء الصورة عند تحديث Python أو المكتبات الأساسية. يعتمد الربط على مجلد التخزين المحلي للقراءة فقط وبنية اسم الملف ثم معرّف الإصدار.

```sh
set -eu
cd /home/muslim/itpc-yunet-d248
(cd wheels; printf '%s\n' '704d819265e5d1064d932968e9ee85fff2103ccc78c05b878c06943ba27b8507  numpy-2.5.5-cp312-cp312-manylinux_2_27_x86_64.manylinux_2_28_x86_64.whl
7d387d4a64abe0c737440d38b5a90822f9bbcc10c8ce06a35904d6ecf7a2fb30  opencv_python_headless-5.1.0.95-cp37-abi3-manylinux_2_28_x86_64.whl
14bcbcac0cab465d88b2581e43ec01af4b01c9833e663f1352e05cb41be19e44  psycopg_binary-3.2.10-cp312-cp312-manylinux2014_x86_64.manylinux_2_17_x86_64.whl
ab5caf09a9ec42e314a21f5216dbcceac528e0e05142e42eea83a3b28b320ac3  psycopg-3.2.10-py3-none-any.whl
f0fa19c6845758ab08074a0cfa8b7aecb71c999ca73d62883bc25cc018c4e548  typing_extensions-4.15.0-py3-none-any.whl
8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4  yunet.onnx' | sha256sum -c -)
test ! -e runtime
mkdir -p runtime/usr/bin runtime/usr/lib runtime/opt/deps
cp /usr/bin/python3.12 runtime/usr/bin/
cp -r /usr/lib/python3.12 runtime/usr/lib/
test "$(find wheels -name '*.whl' | wc -l)" -eq 5
for f in wheels/*.whl; do nice -n 15 python3 -I -B -m zipfile -e "$f" runtime/opt/deps;done
cp wheels/yunet.onnx runtime/opt/
ldd /usr/bin/python3.12 /usr/lib/python3.12/lib-dynload/*.so $(find runtime/opt/deps -type f -name '*.so*') 2>/dev/null | awk '/=> \/(usr\/)?lib/{print $3} /^\s*\/lib.*ld-linux/{print $1}' |sort -u |while read lib; do cp -L --parents "$lib" runtime;done
cp -L --parents /lib64/ld-linux-x86-64.so.2 /lib/x86_64-linux-gnu/libnss_dns.so.2 /lib/x86_64-linux-gnu/libnss_files.so.2 runtime
cd runtime
/usr/bin/python3.12 -I -B -c "import sys;sys.path.insert(0,'opt/deps');import cv2,psycopg;print(cv2.__version__,psycopg.__version__)"
du -sh .
cd ..
docker build --network=none -t itpc-yunet:d248 .
```

- بعد D246 شغّل ترحيل الطابور 20261221010500 مرة واحدة. جهّز دور itpc_yunet باعتماد مستقل عشوائي على الخادم وملف pgpass خاص بمالك الخدمة 1001 ووضع 0600 خارج الصورة والمستودع. لا تنقل كلمة مرور postgres إلى العامل. يتصل العامل باسم supabase-db على الشبكة الداخلية.
- شغّل الحاوية دون نشر منافذ. تحقّق من حالة healthy ومن وجود نتائج مكتملة في attendance_private.face_jobs قبل ترحيل البوابة 20261221011000. لا تُفعّل البوابة على تثبيت جديد من دون العامل. انتظر مرور ثلاث دقائق على بدء استقبال اللقطات لمنع قطع محاولات سابقة قيد الإرسال.

```sh
docker run -d --name itpc-yunet-d248 --restart unless-stopped --log-opt max-size=2m --log-opt max-file=2 --network supabase_default --user 1001:1001 --cap-drop ALL --security-opt no-new-privileges --read-only --tmpfs /tmp:rw,noexec,nosuid,size=2m --memory 384m --memory-swap 384m --cpus 0.75 --pids-limit 16 --ulimit core=0 -v /home/muslim/inftelekarbala/supabase/docker/volumes/storage/stub/stub/attendance-snapshots:/images:ro -v /home/muslim/itpc-yunet-d248/pgpass:/opt/pgpass:ro itpc-yunet:d248
docker inspect --format '{{.State.Health.Status}} {{.RestartCount}}' itpc-yunet-d248
```

## التحقق والاستعادة

اختبار معزول من جذر المشروع عبر `node _archive/node/test-d246.mjs --yunet`. راقب تأخر الطابور وحالة العامل. وصول قيمة سالبة يعني تعذر قراءة الصورة، والصفر يعني عدم رصد وجه. تُنظف الأعمال الأقدم من عشر دقائق عند وصول صورة جديدة. لا تتضمن السجلات التشغيلية صوراً أو أسماء موظفين.

```sql
SELECT count(*) FILTER (WHERE faces IS NULL) AS pending,
       count(*) FILTER (WHERE faces < 0) AS errors,
       count(*) FILTER (WHERE faces = 0) AS no_face,
       percentile_cont(0.95) WITHIN GROUP (ORDER BY finished_at - queued_at) AS p95
FROM attendance_private.face_jobs WHERE queued_at > now() - interval '10 minutes';
```

عند فشل العامل تظل الحركة مرفوضة وتظهر رسالة الطرفية. افحص صحة اتصال الدور ومجلد الصور وأعد تشغيل الحاوية عند الحاجة. تعطيل الحاوية وحده لا يعيد سلوك D246. في حال اعتماد المالك الرجوع إلى D246 تُسحب بوابة d248_require_face من attendance_private.snapshot_claims في معاملة منفصلة قبل إيقاف العامل. احتفظ بمشغّل D246 وسجلات الحضور كما هي.
