'use strict';

// HR Income Tax Overhaul (8 Dec 2026), approved plan section 8.D: configuration validation for the
// new six-group income tax shape (hrCore.js#validateSettings). Pure - no database - validateSettings
// is a synchronous function with no I/O; the DB-backed save/audit path around it (saveSettings) is
// already covered elsewhere (e.g. hrOwnerInsuranceDb.test.js for other setting keys).

const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../../services/hr/hrCore');
const P = require('../../services/hr/payrollEngine');

function clone(x) {
  return JSON.parse(JSON.stringify(x));
}

test('incomeTax: the default configuration (6 groups, A-F) validates and round-trips unchanged', () => {
  const clean = C.validateSettings({ incomeTax: P.DEFAULTS.incomeTax });
  assert.equal(clean.incomeTax.roundToNearest, 10);
  assert.deepEqual(clean.incomeTax.groups.map(g => g.id), ['A', 'B', 'C', 'D', 'E', 'F']);
  assert.deepEqual(clean.incomeTax, P.DEFAULTS.incomeTax);
});

test('incomeTax: a non-last group must have a numeric upper limit (never null, never missing)', () => {
  const bad = clone(P.DEFAULTS.incomeTax);
  bad.groups[0].maxAnnual = null;
  assert.throws(() => C.validateSettings({ incomeTax: bad }), /upper annual income limit/);
  const missing = clone(P.DEFAULTS.incomeTax);
  delete missing.groups[2].maxAnnual;
  assert.throws(() => C.validateSettings({ incomeTax: missing }), /upper annual income limit/);
});

test('incomeTax: only the LAST group may be the open-ended catch-all - a non-last group with no limit, or the last group WITH one, both reject', () => {
  const lastHasLimit = clone(P.DEFAULTS.incomeTax);
  lastHasLimit.groups[lastHasLimit.groups.length - 1].maxAnnual = 5000000;
  assert.throws(() => C.validateSettings({ incomeTax: lastHasLimit }), /catch-all/);
});

test('incomeTax: group thresholds must strictly increase - equal or decreasing thresholds reject', () => {
  const equal = clone(P.DEFAULTS.incomeTax);
  equal.groups[1].maxAnnual = equal.groups[0].maxAnnual; // B's limit == A's limit
  assert.throws(() => C.validateSettings({ incomeTax: equal }), /must increase/);
  const decreasing = clone(P.DEFAULTS.incomeTax);
  decreasing.groups[2].maxAnnual = decreasing.groups[0].maxAnnual - 1; // C's limit < A's limit
  assert.throws(() => C.validateSettings({ incomeTax: decreasing }), /must increase/);
});

test('incomeTax: every group needs an id', () => {
  const noId = clone(P.DEFAULTS.incomeTax);
  noId.groups[3].id = '';
  assert.throws(() => C.validateSettings({ incomeTax: noId }), /needs an id/);
});

test('incomeTax: bracket limits within a group must strictly increase (no overlapping or duplicate brackets)', () => {
  const dup = clone(P.DEFAULTS.incomeTax);
  dup.groups[0].brackets[2][0] = dup.groups[0].brackets[1][0]; // duplicate limit
  assert.throws(() => C.validateSettings({ incomeTax: dup }), /must increase/);
  const overlap = clone(P.DEFAULTS.incomeTax);
  overlap.groups[0].brackets[2][0] = overlap.groups[0].brackets[1][0] - 1; // overlapping (decreasing)
  assert.throws(() => C.validateSettings({ incomeTax: overlap }), /must increase/);
});

test('incomeTax: bracket rates must be 0-100, never negative', () => {
  const negative = clone(P.DEFAULTS.incomeTax);
  negative.groups[0].brackets[1][1] = -5;
  assert.throws(() => C.validateSettings({ incomeTax: negative }), /between 0 and 100/);
  const tooHigh = clone(P.DEFAULTS.incomeTax);
  tooHigh.groups[0].brackets[1][1] = 150;
  assert.throws(() => C.validateSettings({ incomeTax: tooHigh }), /between 0 and 100/);
});

test('incomeTax: every group needs at least one bracket', () => {
  const empty = clone(P.DEFAULTS.incomeTax);
  empty.groups[0].brackets = [];
  assert.throws(() => C.validateSettings({ incomeTax: empty }), /brackets are required/);
});

test('incomeTax: at least one group is required, and roundToNearest must be a positive number', () => {
  assert.throws(() => C.validateSettings({ incomeTax: { roundToNearest: 10, groups: [] } }), /At least one income tax group/);
  assert.throws(() => C.validateSettings({ incomeTax: { roundToNearest: 0, groups: P.DEFAULTS.incomeTax.groups } }), /rounding step/);
  assert.throws(() => C.validateSettings({ incomeTax: { roundToNearest: -10, groups: P.DEFAULTS.incomeTax.groups } }), /rounding step/);
});

test('incomeTax: a structurally valid but DIFFERENT shape validates - fewer groups, a group with a different bracket count - proving the engine does not assume today\'s 6-group/6-bracket shape', () => {
  // A simplified, hypothetical future law: two groups, the first with only two brackets.
  const simplified = {
    roundToNearest: 100,
    groups: [
      { id: 'LOW', maxAnnual: 500000, brackets: [[100000, 0], [null, 15]] },
      { id: 'HIGH', maxAnnual: null, brackets: [[null, 20]] },
    ],
  };
  const clean = C.validateSettings({ incomeTax: simplified });
  assert.deepEqual(clean.incomeTax, simplified);
  // And the engine itself computes against it correctly (not just validation accepting the shape).
  const detail = P.incomeTaxDetail(600000, clean.incomeTax);
  assert.equal(detail.incomeGroup, 'HIGH');
  assert.equal(detail.total, 600000 * 0.2);
});

test('incomeTax: rejects a non-object, and an unrelated unknown setting key still rejects as before', () => {
  assert.throws(() => C.validateSettings({ incomeTax: 'not an object' }), /Income tax configuration is required/);
  assert.throws(() => C.validateSettings({ incomeTax: [1, 2, 3] }), /Income tax configuration is required/);
  assert.throws(() => C.validateSettings({ notARealSetting: 1 }), /Unknown setting/);
});
