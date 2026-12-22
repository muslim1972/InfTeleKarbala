// Synthetic location fixtures and the real React callback. No network or employee data.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const source = readFileSync('src/features/attendance/components/AttendanceCheckInOut.tsx', 'utf8');
const tree = ts.createSourceFile('screen.tsx', source, ts.ScriptTarget.Latest, true);
const options = { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } };
const transpile = code => ts.transpileModule(code, options).outputText;
const callbacks = {};
function visit(node) {
  if (ts.isVariableDeclaration(node) && ['verifyLocationAndGeofence', 'submitPunch'].includes(node.name.getText(tree))) {
    callbacks[node.name.getText(tree)] = transpile('(' + node.initializer.arguments[0].getText(tree) + ')');
  }
  ts.forEachChild(node, visit);
}
visit(tree);
const now = Date.now();
const fix = (delay, latitude = 12, accuracy = 7) => ({
  coords: { latitude, longitude: 10, accuracy }, timestamp: now - 5000 + delay
});
const initial = fix(0);
const newer = fix(1000, 12.000002);
const same = fix(500);
const noop = () => {};
const queue = [];
const geo = {
  getCurrentPosition() {
    const [ok, fail] = arguments;
    const fixture = queue.shift();
    if (fixture?.code) return fail(fixture);
    if (fixture) ok(fixture);
  }
};
const utils = {};
runInNewContext(transpile(readFileSync('src/utils/antiSpoofing.ts', 'utf8')), {
  exports: utils, window: { innerWidth: 375 },
  navigator: { userAgent: 'Android', geolocation: geo, maxTouchPoints: 5 },
  setTimeout: (fn, ms) => setTimeout(fn, ms < 1000 ? 0 : 20), clearTimeout
});
const analyze = utils.analyzeLocationTelemetry;
const reject = async (code, position, ...readings) => {
  queue.push(...readings);
  await assert.rejects(analyze(position), err => {
    assert.equal(err.reason, code);
    assert.ok(utils.locationFailureMessage(err).includes('الطرفي'));
    return true;
  });
  assert.equal(queue.length, 0);
};

queue.push(newer);
assert.equal((await analyze(initial)).telemetry.confirmation, 'confirmed');
queue.push(same, newer);
const recovered = await analyze(initial);
assert.equal(recovered.position, newer);
assert.equal(recovered.telemetry.confirmation, 'retried');
assert.equal(recovered.telemetry.latitude, newer.coords.latitude);
assert.equal(queue.length, 0);
await reject('G07', initial, same, fix(1000));
await reject('G06', initial, initial, initial);
await reject('G06', initial, same, fix(0, 12.000001));
await reject('G06', fix(-50000));
await reject('G09', fix(0, NaN));
await reject('G13', initial, fix(500, 12.000002, 50));
await reject('G01', initial, { code: 1 });
await reject('G08', initial, same);
await reject('G08', initial, { code: 3 });
geo.getCurrentPosition = noop;
await reject('G05', fix(0, 12, 100));

const approvedLocation = { current: null };
const locationRequest = { current: 0 };
const lastLocationCheckTimeRef = { current: 0 };
let error, sent, firstInBounds = true, allowed = true;
const screen = {
  ...utils, approvedLocation, locationRequest, lastLocationCheckTimeRef,
  window: { isSecureContext: true }, cameraDeadline: async p => p,
  setLoadingLocation: noop, setLocationError: msg => { error = msg; },
  setGeofenceChecked: noop, setTelemetry: noop, setNearestLoc: noop,
  setNearestDistance: noop, setIsAllowed: noop, isCooldownActiveRef: { current: false },
  geolocationManager: { getCurrentPositionWithTelemetry: async () => recovered },
  geofenceService: {
    checkEmployeeGeofence: async (_, lat) => {
      assert.equal(lat, newer.coords.latitude);
      return { allowed, nearestLocation: { name: 'Office' } };
    },
    isWithinGeofence: lat => {
      assert.equal(lat, initial.coords.latitude);
      return firstInBounds;
    }
  },
  employeeId: 'one', attempt: { current: 1 }, targetSlotRef: {},
  getDeviceFingerprint: async () => 'test', writing: { current: false },
  AbortController, setSubmitting: noop,
  registerPunch: async place => { sent = place; return {}; }
};
const verify = runInNewContext(callbacks.verifyLocationAndGeofence, screen);
screen.verifyLocationAndGeofence = verify;
const submit = runInNewContext(callbacks.submitPunch, screen);
assert.equal(await verify(), true);
await submit('snapshot');
assert.match(sent, /12\.000002/);
sent = null;
firstInBounds = false;
assert.equal(await verify(), false);
assert.match(error, /G12/);
await assert.rejects(submit('snapshot'), { reason: 'G14' });
firstInBounds = true;
allowed = false;
assert.equal(await verify(), false);
assert.equal(approvedLocation.current, null);
allowed = true;
assert.equal(await verify(), true);
lastLocationCheckTimeRef.current = Date.now() - 91000;
allowed = false;
await assert.rejects(submit('snapshot'), { reason: 'G14' });
assert.equal(sent, null);
assert.ok(!source.includes('Fake GPS'));
console.log('PASS D264 fresh, repeat/retry, timeout, integrity, stale, invalid, inaccurate, denied, initial and final fence, safe submission');
