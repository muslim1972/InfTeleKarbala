// يولّد أيقونة التطبيق من شعار الوزارة المتجهي نفسه. maskable بهامش يتحمل قص أندرويد الدائري. node icons.mjs
import {chromium} from 'playwright-core'; import fs from 'fs'; import path from 'path';
const root=path.resolve(import.meta.dirname,'../../..'),src=fs.readFileSync(path.join(root,'src/components/visual/MocEmblem.tsx'),'utf8');
const svg=src.match(/<svg[\s\S]*<\/svg>/)[0].replace(/\{\/\*[\s\S]*?\*\/\}/g,'').replace(/className=\{className\}/,'');
const br=await chromium.launch({channel:'msedge'});
for(const [name,w] of [["app-icon",84],["app-icon-maskable",62]])for(const n of [192,512]){const p=await br.newPage({viewport:{width:n,height:n}});
 await p.setContent(`<body style="margin:0;background:#fff;display:grid;place-items:center;height:100vh"><style>svg{width:${w}vw;height:auto}</style>${svg}</body>`);
 await p.screenshot({path:path.join(root,`public/${name}-${n}.png`)});await p.close()}
await br.close();
