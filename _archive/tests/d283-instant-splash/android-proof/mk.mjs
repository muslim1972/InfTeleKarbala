import {chromium} from 'file:///D:/InfTeleKarbala/node_modules/playwright-core/index.mjs'; import fs from 'fs';
const svg=fs.readFileSync('D:/InfTeleKarbala/src/components/visual/MocEmblem.tsx','utf8').match(/<svg[\s\S]*<\/svg>/)[0].replace(/\{\/\*[\s\S]*?\*\/\}/g,'').replace('className={className}','');
const b=await chromium.launch({channel:'msedge'}),p=await b.newPage({viewport:{width:864,height:864}});
await p.setContent(`<body style="margin:0;display:grid;place-items:center;height:100vh"><style>svg{width:456px;height:auto}</style>${svg}`);await p.screenshot({path:'res/drawable-nodpi/moc.png',omitBackground:true});await b.close();
