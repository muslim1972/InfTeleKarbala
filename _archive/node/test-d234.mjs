import fs from 'node:fs';
import assert from 'node:assert/strict';
import ts from 'typescript';
import vm from 'node:vm';
const dir='src/features/attendance/';
const service=fs.readFileSync(dir+'services/attendanceService.ts','utf8');
const c=fs.readFileSync(dir+'components/AttendanceCheckInOut.tsx','utf8');
const code=ts.transpile(service.slice(service.indexOf('export const FACE_REVIEW_NOTE')).replaceAll('export ','')+'\n'+c.slice(c.indexOf('    let isDetecting = true;'),c.indexOf('    const detectLoop = async'))+'\nglobalThis.review=needsFaceReview;globalThis.note=FACE_REVIEW_NOTE;', {target:ts.ScriptTarget.ES2022});
for (const mode of ['success','noFace','camera','upload','cancel','late','stale','matched']){
 const calls=[];const state={TERMINAL_MESSAGE:c.match(/const TERMINAL_MESSAGE = '([^']+)'/)[1],cameraDeadline:p=>p,expiresAt:Date.now()-1,session:1,attempt:{current:1},remaining:1,capturedRef:{current:mode==='matched'},countdownIntervalRef:{current:0},window:{setInterval(fn){state.tick=fn}},document:{createElement:()=>({})},setCameraState(){},handleStopCamera(){},setProcessing(){},setCapturingAction(){},referenceDescriptors:[],action:'punch',toast:{error(){calls.push('error')}},captureFrame:async()=>{if(mode==='camera')throw Error();return 'frame'},detectFaceInFrame:async()=>{if(mode==='cancel')state.attempt.current++;return {detection:mode!=='noFace'}},uploadSnapshot:async img=>{assert.equal(img,'frame');calls.push('upload');if(mode==='late')state.attempt.current++;return {url:mode==='upload'?null:'stored'}},completeAction:async(a,r)=>{assert.equal(r.url,'stored');assert.equal(r.notes,state.note);calls.push('registered')}};
 vm.runInNewContext(code,state);if(mode==='stale')state.attempt.current++;
 state.tick();state.tick();await new Promise(r=>setImmediate(r));
 assert.deepEqual(calls,({success:['upload','registered'],noFace:['error'],camera:['error'],upload:['upload','error'],late:['upload']})[mode]||[]);
 assert.ok(state.review({raw_punches:[{}, {notes:state.note}]}));assert.ok(state.review({notes:state.note}));assert.ok(!state.review({notes:'normal'}));
 console.log(mode,'PASS');
}
assert.ok(c.includes('if (session !== attempt.current || !isDetecting || capturedRef.current) return;'));
assert.ok(!c.includes('registerPunch(locationText, deviceId, false, undefined'));
