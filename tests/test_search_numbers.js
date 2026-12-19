// tests/test_search_numbers.js — title search with numbers (Sat 19 Dec 2026): "Dune 2" is also searched as "Dune two",
// and a title holding every word of the query ("2" = "two" = "II") ranks before a well-known one holding only some.
//
//   node tests/test_search_numbers.js

const assert = require('assert');
const Module = require('module');
const origLoad = Module._load;
Module._load = function (request) {
    if (request === 'electron') return { app: { getPath: () => require('os').tmpdir(), isPackaged: false } };
    return origLoad.apply(this, arguments);
};
const raggae = require('../src/raggae');

let failed = 0;
const test = (name, fn) => {
    try { fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.message}`); }
};

test('small standalone numbers become words; years and other numbers stay', () => {
    assert.strictEqual(raggae._numbersToWords('Dune 2'), 'Dune two');
    assert.strictEqual(raggae._numbersToWords('Toy Story 3'), 'Toy Story three');
    assert.strictEqual(raggae._numbersToWords('ocean\'s 11'), 'ocean\'s eleven');
    assert.strictEqual(raggae._numbersToWords('Blade Runner 2049'), 'Blade Runner 2049');
    assert.strictEqual(raggae._numbersToWords('21 Jump Street'), '21 Jump Street');
    assert.strictEqual(raggae._numbersToWords('Se7en'), 'Se7en');
    assert.strictEqual(raggae._numbersToWords('S01E02 02'), 'S01E02 02');
});

test('coverage: 2 = two = II; all words > all but the number > less', () => {
    const cov = (title, q, original_title = '') => raggae._titleCoverage({ title, original_title }, q);
    assert.strictEqual(cov('Dune: Part Two', 'Dune 2'), 2);
    assert.strictEqual(cov('Dune: Part Two', 'dune two'), 2);
    assert.strictEqual(cov('Rocky II', 'Rocky 2'), 2);
    assert.strictEqual(cov('Dune', 'Dune 2'), 1);
    assert.strictEqual(cov('The Lord of the Rings: The Two Towers', 'Dune two'), 0);
    assert.strictEqual(cov('Apollo 13', 'apollo 13'), 2);
});

if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('\nall passed');
