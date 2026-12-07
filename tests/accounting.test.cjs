const test = require('node:test');
const assert = require('node:assert/strict');
const { buildCompletedMonths, expectedPerMember, dhakaYearMonth, monthIndexFromKey } = require('../functions/accounting');

test('December 2026 is not counted before it ends in Bangladesh time', () => {
  const beforeMidnight = new Date('2026-12-31T17:59:59.000Z');
  const months = buildCompletedMonths(beforeMidnight);
  assert.equal(months.length, 20);
  assert.equal(expectedPerMember(beforeMidnight), 10400);
  assert.equal(months.at(-1).key, 'nov26');
});

test('December 2026 becomes the 21st completed month at Bangladesh midnight', () => {
  const bangladeshMidnight = new Date('2026-12-31T18:00:00.000Z');
  const months = buildCompletedMonths(bangladeshMidnight);
  assert.equal(months.length, 21);
  assert.equal(expectedPerMember(bangladeshMidnight), 10900);
  assert.deepEqual(months.at(-1), { key: 'dec26', amount: 500 });
});

test('the agreed rate boundaries are applied to each month', () => {
  const months = buildCompletedMonths(new Date('2027-01-01T00:00:00.000Z'));
  assert.equal(months.find(m => m.key === 'oct25').amount, 200);
  assert.equal(months.find(m => m.key === 'nov25').amount, 1000);
  assert.equal(months.find(m => m.key === 'mar26').amount, 1000);
  assert.equal(months.find(m => m.key === 'apr26').amount, 500);
});

test('Dhaka date and legacy month keys are parsed consistently', () => {
  assert.deepEqual(dhakaYearMonth(new Date('2026-12-31T18:00:00.000Z')), { year: 2027, month: 1 });
  assert.equal(monthIndexFromKey('dec26'), 2026 * 12 + 11);
  assert.equal(monthIndexFromKey('bad26'), null);
});
