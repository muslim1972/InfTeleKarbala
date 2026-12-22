// Isolated mobile model-loading regression test. No camera, images, network or accounts.
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';
import ts from 'typescript';
const source = readFileSync('src/features/attendance/hooks/useFaceDetection.ts', 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS
}});
function fixture(failures, online = true) {
  const net = (remaining = 0) => ({
    calls: 0, isLoaded: false,
    async loadFromUri() {
      this.calls++;
      if (remaining-- > 0) throw Error('Truncated weights');
      this.isLoaded = true;
    }
  });
  const nets = { tinyFaceDetector: net(), faceLandmark68Net: net(), faceRecognitionNet: net(failures) };
  const api = {
    nets, TinyFaceDetectorOptions: class {},
    detectSingleFace: () => ({ withFaceLandmarks: () => ({ withFaceDescriptor: async () => null }) }),
    computeFaceDescriptor: async () => null
  };
  const hooks = { useEffect: () => {}, useState: v => [v, () => {}], useRef: current => ({ current }), useCallback: fn => fn };
  const modules = { 'react': hooks, '@vladmandic/face-api': api, './useCamera': { cameraDeadline: work => work } };
  const exports = {};
  runInNewContext(outputText, {
    exports, require: name => modules[name], navigator: { onLine: online },
    document: { createElement: () => ({}) }, window: { setTimeout: f => queueMicrotask(f) }
  });
  return { load: () => exports.useFaceDetection().loadModels(), calls: () => Object.values(nets).map(n => n.calls) };
}
const shared = fixture(1);
await Promise.all([shared.load(), shared.load(), shared.load()]);
await shared.load();
assert.deepEqual(shared.calls(), [1,1,2]);
const offline = fixture(1, false);
await assert.rejects(offline.load(), /Truncated weights/);
assert.deepEqual(offline.calls(), [1,1,1]);
const failed = fixture(2);
await assert.rejects(failed.load(), /Truncated weights/);
assert.deepEqual(failed.calls(), [1,1,2]);
await failed.load();
assert.deepEqual(failed.calls(), [1,1,3]);
console.log('D258 PASS: shared preload, targeted retry, offline, bounded failure, recovery');
