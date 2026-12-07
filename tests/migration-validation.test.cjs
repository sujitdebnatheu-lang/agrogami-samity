const test = require('node:test');
const assert = require('node:assert/strict');
const { validateLegacyMembers, validateAndSelectCompletedMonths } = require('../functions/migration-validation');

const members = Array.from({ length: 27 }, (_, i) => ({ id: i + 1 }));

test('accepts exactly 27 unique member IDs from 1 through 27', () => {
  assert.equal(validateLegacyMembers(members).length, 27);
});

test('rejects missing, duplicate, out-of-range, and malformed member IDs', () => {
  assert.throws(() => validateLegacyMembers(members.slice(0, 26)), /exactly 27/);
  assert.throws(() => validateLegacyMembers(members.map((m, i) => i === 26 ? { id: 26 } : m)), /unique integers/);
  assert.throws(() => validateLegacyMembers(members.map((m, i) => i === 26 ? { id: 28 } : m)), /unique integers/);
  assert.throws(() => validateLegacyMembers(members.map((m, i) => i === 26 ? { id: 'x' } : m)), /unique integers/);
});

test('imports only completed months and preserves current/future entries outside selection', () => {
  const date = new Date('2026-12-15T00:00:00.000Z');
  const selected = validateAndSelectCompletedMonths({ nov26: 500, dec26: 500, jan27: 500 }, 'member01', date);
  assert.deepEqual(selected, { nov26: 500 });
});

test('rejects invalid month keys, pre-start months, unscheduled completed months, and bad amounts', () => {
  const date = new Date('2026-12-15T00:00:00.000Z');
  assert.throws(() => validateAndSelectCompletedMonths({ bad26: 10 }, 'member01', date), /invalid month key/);
  assert.throws(() => validateAndSelectCompletedMonths({ mar25: 10 }, 'member01', date), /invalid month key/);
  assert.throws(() => validateAndSelectCompletedMonths({ nov26: -1 }, 'member01', date), /invalid amount/);
  assert.throws(() => validateAndSelectCompletedMonths({ nov26: 'not-money' }, 'member01', date), /invalid amount/);
  assert.throws(() => validateAndSelectCompletedMonths({ oct26: 1, nov26: 1 }, 'member01', date), /outside completed schedule/);
});

test('rejects array-shaped month records', () => {
  assert.throws(() => validateAndSelectCompletedMonths([], 'member01'), /months must be an object/);
});
