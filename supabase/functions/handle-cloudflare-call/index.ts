// D275: أُلغيت. كانت تعمل بلا تحقق من هوية المتصل، ولم تُنشر على خادم الوزارة، ولا يستدعيها التطبيق.
Deno.serve(() => new Response('{"error":"Gone"}', { status: 410, headers: { 'Content-Type': 'application/json' } }))
