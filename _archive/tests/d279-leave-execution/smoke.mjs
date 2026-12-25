import {boot} from './base.mjs'; const db=await boot();
console.log('loaded',(await db.query("select count(*) n from pg_proc where proname like 'lvx\\_%'")).rows); process.exit(0)
