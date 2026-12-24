// tests/test_web_devices.js — which device a web request belongs to (web/devices.js).
//
//   node tests/test_web_devices.js

const assert = require('assert');
const { deviceOf, isPerDevice } = require('../web/devices');

const req = (peer, realIp, device) => ({
    socket: { remoteAddress: peer },
    get: (h) => ({ 'x-real-ip': realIp, 'x-vw-device': device })[h.toLowerCase()],
});
let failed = 0;
const test = (name, fn) => { try { fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.message}`); } };

test('greencloud forwards the viewer: its X-Real-IP is the device', () => {
    assert.strictEqual(deviceOf(req('100.73.93.84', '100.101.5.7')), '100.101.5.7');
    assert.strictEqual(deviceOf(req('::ffff:127.0.0.1', '100.101.5.7')), '100.101.5.7');
});
test('a tailnet peer reaching the server directly is its own device; its header is not trusted', () => {
    assert.strictEqual(deviceOf(req('100.90.1.2', '100.101.5.7')), '100.90.1.2');
});
test('only this machine uses the shared data; an address that is not known is another device', () => {
    assert.strictEqual(deviceOf(req('127.0.0.1', undefined)), '');
    assert.strictEqual(deviceOf(req('100.73.93.84', '8.8.8.8')), 'other-8.8.8.8');
    assert.strictEqual(deviceOf(req('192.168.1.20', undefined)), 'other-192.168.1.20');
    assert.strictEqual(deviceOf(req(undefined, undefined)), 'other-unknown');
});
test('requests from this host own tailnet IP (direct or via greencloud) share the host data', () => {
    const selfIps = new Set(['100.71.101.21']);
    assert.strictEqual(deviceOf(req('100.71.101.21', undefined), selfIps), '');
    assert.strictEqual(deviceOf(req('100.73.93.84', '100.71.101.21'), selfIps), '');
    assert.strictEqual(deviceOf(req('100.73.93.84', '100.101.5.7'), selfIps), '100.101.5.7');
});
test('the iOS app names its own device, wherever it comes from; a malformed id is ignored', () => {
    assert.strictEqual(deviceOf(req('100.73.93.84', '100.101.5.7', 'ios-3F2A9C10-77B1')), 'app-ios-3F2A9C10-77B1');
    assert.strictEqual(deviceOf(req('127.0.0.1', undefined, 'ios-3F2A9C10-77B1')), 'app-ios-3F2A9C10-77B1');
    assert.strictEqual(deviceOf(req('100.73.93.84', '100.101.5.7', '../../etc')), '100.101.5.7');
    assert.strictEqual(deviceOf(req('127.0.0.1', undefined, 'abc')), 'other-127.0.0.1');
});
test('a new app device starts from its address\'s history; later ones keep their own', () => {
    const fs = require('fs'); const os = require('os'); const path = require('path');
    const { createDevices } = require('../web/devices');
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'vw-devices-'));
    const old = path.join(userData, 'devices', '100.101.5.7');
    fs.mkdirSync(old, { recursive: true });
    fs.writeFileSync(path.join(old, 'vault-settings.json'), '{"lang":"fr"}');
    fs.writeFileSync(path.join(old, 'watch-history.json'), '{"items":[1]}');
    const d = createDevices({ userData, loadSharedSettings: () => ({}), envExtras: () => ({}) });
    const log = console.log; console.log = () => {};
    try { d.route(req('100.73.93.84', '100.101.5.7', 'ios-3F2A9C10-77B1'), 'watch-history:get-all'); } finally { console.log = log; }
    const dir = path.join(userData, 'devices', 'app-ios-3F2A9C10-77B1');
    assert.strictEqual(fs.readFileSync(path.join(dir, 'watch-history.json'), 'utf8'), '{"items":[1]}');
    assert.strictEqual(fs.readFileSync(path.join(dir, 'vault-settings.json'), 'utf8'), '{"lang":"fr"}');
    d.flushAll();
    fs.rmSync(userData, { recursive: true, force: true });
});
test('settings, watch history and taste are per device', () => {
    assert.ok(isPerDevice('get-settings') && isPerDevice('save-settings') && isPerDevice('watch-history:set-progress') && isPerDevice('taste:events'));
    assert.ok(!isPerDevice('search-torrents') && !isPerDevice('moments:index-playback'));
});
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
