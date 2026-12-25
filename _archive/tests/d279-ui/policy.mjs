import * as esbuild from 'esbuild'; import path from 'path'; const here=path.resolve('_archive/tests/d279-ui');
await esbuild.build({entryPoints:[path.join(here,'policy.ts')],bundle:true,platform:'node',format:'esm',outfile:path.join(here,'policy.out.mjs'),logLevel:'error',define:{'import.meta.env':'{"VITE_SUPABASE_URL":"http://x","VITE_SUPABASE_ANON_KEY":"x"}'},
 plugins:[{name:'m',setup(b){b.onResolve({filter:/lib\/supabase$/},()=>({path:path.resolve('_archive/tests/d273-ui/mock-supabase.ts')}))}}],loader:{'.png':'dataurl'}});
globalThis.location??={hash:''};await import('./policy.out.mjs');process.exit(0);
