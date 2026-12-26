// يبني اختبار D285 نفسه بنسختين: كما هو، وبعد استبدال أسماء vite.config.ts ذاته
import {build} from 'esbuild'; import fs from 'node:fs'; const out=process.argv[2];
await build({entryPoints:['_archive/tests/d285-gateway/src.mjs'],bundle:true,platform:'node',format:'esm',outfile:out+'/test.mjs',external:['ws','bufferutil','utf-8-validate'],banner:{js:''},logLevel:'error'});
const cfg=fs.readFileSync('vite.config.ts','utf8'), NAMES=eval(cfg.match(/const NAMES[^=]*= (\[[\s\S]*?\n\])/)[1]);
let s=fs.readFileSync(out+'/test.mjs','utf8').replaceAll('\\/functions\\/v1','\\/api\\/run').replaceAll('\\/storage\\/v1','\\/api\\/files');
// نطاق الفحص نفسه يذكر الأسماء عمداً
s=s.replaceAll('supabase|pgrst|postgres','supa[b]ase|pgr[s]t|postgres');
for(const [a,b] of NAMES)s=s.replace(a,b); fs.writeFileSync(out+'/neutral.mjs',s);
