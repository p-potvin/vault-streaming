// Jump to: a result plays from the start of the line it was found in, not from the middle of it (src/ipc/moments.ipc.js).
const assert = require('assert');
const Module = require('module');
const load = Module._load;
Module._load = function (id, ...rest) {
    return id === 'electron' ? { ipcMain: { handle() {} }, app: { getPath: () => require('os').tmpdir() } } : load.call(this, id, ...rest);
};
const { _lineOfHit: lineOfHit } = require('../src/ipc/moments.ipc.js');

const cues = [
    { idx: 0, start_ms: 10000, end_ms: 12000, text: 'Nobody move.' },
    { idx: 1, start_ms: 12500, end_ms: 16000, text: 'This is a robbery, everybody stay calm' },
    { idx: 2, start_ms: 17000, end_ms: 19000, text: 'and nobody gets hurt.' },
];
const hit = { t0: 10, t1: 19, text: 'Nobody move. This is a robbery, everybody stay calm and nobody gets hurt.' };

const found = lineOfHit(hit, cues, 'stay calm');
assert.ok(found, 'the line with the words is found');
assert.strictEqual(found.start, 12.5, 'its own start, not the window\'s');
assert.ok(lineOfHit(hit, [], 'stay calm') == null, 'no lines known: the window is used as it is');
console.log('test_jump_lines: OK');
