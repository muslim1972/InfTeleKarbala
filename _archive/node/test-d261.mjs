// Run the actual component callbacks against synthetic camera frames and a private-upload stub.
import ts from 'typescript';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import assert from 'node:assert/strict';
const source=readFileSync('src/features/attendance/components/AttendanceCheckInOut.tsx','utf8');
const tree=ts.createSourceFile('screen.tsx',source,ts.ScriptTarget.Latest,true);
const callbacks=[];
function visit(node){
  if(ts.isVariableDeclaration(node) && ['startFaceDetection','captureAndUpload','completeAction'].includes(node.name.getText(tree))) {
    callbacks.push('const '+node.name.getText(tree)+' = '+node.initializer.arguments[0].getText(tree)+';');
  }
  ts.forEachChild(node,visit);
}
visit(tree);
assert.equal(callbacks.length,3);
const js=ts.transpileModule(callbacks.join('\n')+"\nstartFaceDetection('punch')",{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
async function trial(scores,fail=false,cancel=false) {
  const saved=[], failures=[], uploads=[];
  const noop=()=>{}, attempt={current:1};
  let count=0;
  const globals={
    cameraDeadline:async p=>p, CAMERA_TIMEOUT_S:45,UPLOAD_TIMEOUT_MS:18000, FACE_REVIEW_NOTE:'review',
    isEnrolled:true,attempt,videoRef:{current:{readyState:4,videoWidth:300,videoHeight:300}},
    user:{face_descriptor:Array.from({length:3},()=>Array(128).fill(.25))},
    setCameraState:noop, loadModels:async()=>{},getAverageBrightness:()=>120,
    window:{setTimeout,clearTimeout,setInterval:()=>1},clearTimeout,clearInterval:noop,
    countdownIntervalRef:{},capturedRef:{current:false},debugStatsRef:{current:{matchFrames:0}},
    document:{createElement:()=>({getContext(){return {drawImage:()=>{this.id=++count}}}})},
    detectFaceInFrame:async frame=>({detection:true,distance:scores[frame.id-1]??.99,ear:.35}),
    showDebugAlert:noop,setProcessing:noop,setCapturingAction:noop,handleStopCamera:noop,
    captureFrame:async (_,matched)=>matched.id,uploadSnapshot:async id=>{uploads.push(id);return {url:fail?null:'snapshot-'+id}},
    uploadFailure:()=> 'F08',reportPunchFailure:code=>failures.push(code),
    setReceiptState:noop,abortPunchRef:{},hasAcknowledgedTimeOffRef:{},bypassDutyWarningRef:{},
    submitPunch:async (url,notes)=>saved.push([url,notes]),toast:{success:noop},setAlertInfo:noop,
    onAttendanceUpdate:noop,loadLeaveContext:noop
  };
  await runInNewContext(js,globals);
  if(cancel)attempt.current++;
  await new Promise(r=>setTimeout(r,850));
  return {saved,failures,uploads};
}
const [one,two,weak,failed,cancelled]=await Promise.all([
  trial([.4,.7,.7]),trial([.44,.39,.5]),trial([.45,.65,.8]),trial([.37],true),trial([.41],false,true)
]);
assert.deepEqual(one.saved,[['snapshot-1',undefined]]);
assert.deepEqual(two.saved,[['snapshot-2',undefined]]);
assert.deepEqual(weak.saved,[['snapshot-1','review']]);
assert.deepEqual(failed.saved,[]);
assert.deepEqual(failed.failures,['F08']);
assert.deepEqual(cancelled.uploads,[]);
console.log('PASS one valid match, strongest frame, flagged review, mandatory upload, cancel');
