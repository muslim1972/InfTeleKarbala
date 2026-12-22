// D201. Single fail-closed entry point shared by Git, build and the approved uploader.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {candidate} from './security/verdict.mjs';

process.chdir(fileURLToPath(new URL('../../',import.meta.url)));
const mode=process.argv[2];
if (!['preflight','build','built','deploy','postdeploy','pre-commit','pre-push'].includes(mode)) throw Error('Unknown gate mode');
const folder='_archive/data/release';
fs.mkdirSync(folder,{recursive:true});
const now=new Date().toISOString();
const dest=folder+'/'+now.replace(/[:.]/g,'-')+'-'+mode+'.json';
const report={mode,started:now,ok:false,checks:[]};
const stamp=folder+'/build.json';
// Build attempts do not consume numbers. Only a published VPS marker advances the counter.
function nextRelease(){
  const remote=spawnSync('C:\\Program Files\\PuTTY\\plink.exe',
    ['-batch','-pw',process.env.VPS_PW,'muslim@10.56.3.3',
      'cd /home/muslim/inftelekarbala/dist && if test -f version.json; then cat version.json; elif test -f index.html && ! grep -q app-release index.html; then echo null; else exit 1; fi'],
    {encoding:'utf8',timeout:30000,windowsHide:true});
  if(remote.status!==0) throw Error('Cannot read published release');
  const last=JSON.parse(remote.stdout);
  const value=last===null ? 0 : last.sequence;
  const display=n=>Math.floor(n/100)+'.'+String(n%100).padStart(2,'0');
  if(!Number.isSafeInteger(value) || value<0 || (last!==null && last.version!==display(value)))
    throw Error('Invalid published release');
  return {sequence:value+1,version:display(value+1)};
}
function distHash(){
  const h=createHash('sha256');
  const walk=dir=>{
    for(const name of fs.readdirSync(dir).sort()){
      const f=path.join(dir,name);
      const st=fs.lstatSync(f);
      if(st.isSymbolicLink()) throw Error('Unexpected link in dist');
      if(st.isDirectory()) walk(f);
      else h.update(JSON.stringify([f,createHash('sha256').update(fs.readFileSync(f)).digest('hex')]));
    }
  };
  if (!fs.existsSync('dist/index.html')) throw Error('Missing dist/index.html');
  walk('dist');
  return h.digest('hex');
}
function check(name,args,live=false){
  console.log('[gate]',name);
  const env={...process.env};
  if (!live) delete env.VPS_PW;
  const r=spawnSync(process.execPath,args,{encoding:'utf8',env,timeout:240000,maxBuffer:8*1024*1024});
  const output=(r.stdout+'\n'+r.stderr).trim().replaceAll(process.env.VPS_PW || '\u0000','[redacted]');
  console.log(output);
  report.checks.push({name,exit:r.status,output});
  if(r.error || r.status!==0) throw Error(name+' failed');
}
try {
  report.candidate=candidate();
  if(mode==='built'){
    const pre=JSON.parse(fs.readFileSync(stamp,'utf8'));
    if(pre.phase!=='building' || pre.candidate!==report.candidate) throw Error('Source changed during build');
    if(JSON.stringify(JSON.parse(fs.readFileSync('dist/version.json','utf8')))!==JSON.stringify(pre.release))
      throw Error('Build release mismatch');
    fs.writeFileSync(stamp,JSON.stringify({phase:'ready',candidate:report.candidate,dist:distHash(),release:pre.release}));
  } else {
    if(!process.env.VPS_PW && process.platform==='win32'){
      const r=spawnSync('powershell.exe',['-NoProfile','-Command',"[Environment]::GetEnvironmentVariable('VPS_PW','User')"],{encoding:'utf8'});
      if(r.status===0) process.env.VPS_PW=r.stdout.trim();
    }
    check('OPS-03',['scripts/verify-bricks.mjs']);
    check('OPS-03 DB',['scripts/verify-bricks.mjs','--db',...((mode==='preflight'||(mode==='build' && process.env.BRICK_BEFORE_D196==='1'))?['--before-d196']:[])],true);
    check('OPS-04 sandbox',['scripts/verify-cyber-attacks.mjs','--sandbox']);
    check('OPS-04 local release',['scripts/verify-cyber-attacks.mjs']);
    check('OPS-05',['scripts/verify-traffic-governance.mjs','--live'],true);
    check('TypeScript',['node_modules/typescript/bin/tsc','--noEmit','-p','tsconfig.app.json']);
    if(candidate()!==report.candidate) throw Error('Source changed during checks');
    if(mode==='build') {
      const release=nextRelease();
      console.log('Next VPS release',release.version);
      fs.writeFileSync(stamp,JSON.stringify({phase:'building',candidate:report.candidate,release}));
    }
    if(mode==='deploy'||mode==='postdeploy'){
      const pre=JSON.parse(fs.readFileSync(stamp,'utf8'));
      if(pre.phase!=='ready' || pre.candidate!==report.candidate || pre.dist!==distHash())
        throw Error('Build missing or stale. Run npm run build');
    }
  }
  report.ok=true;
} catch(e){
  report.error=e.message;
  console.error('STOP:',report.error);
  process.exitCode=1;
} finally {
  report.finished=new Date().toISOString();
  fs.writeFileSync(dest,JSON.stringify(report,null,2));
  console.log(report.ok?'PASS':'BLOCKED',dest);
}
