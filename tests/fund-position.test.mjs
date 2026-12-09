import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateFundPosition } from '../fund-position.mjs';

test('five members: 500 subscription each; 80 office cost each, fund advances 400', () => {
  const result = calculateFundPosition({
    subscriptionCollected: 2500,
    openingOfficeAdvance: 0,
    officeBillsPaid: 400,
    officeCollected: 0
  });
  assert.equal(result.currentFund, 2100);
  assert.equal(result.temporaryOfficeAdvance, 400);
  assert.equal(result.expectedCash, 2100);
});

test('later recovery of the 400 office advance restores fund but is not new subscription', () => {
  const result = calculateFundPosition({
    subscriptionCollected: 2500,
    openingOfficeAdvance: 0,
    officeBillsPaid: 400,
    officeCollected: 400
  });
  assert.equal(result.currentFund, 2500);
  assert.equal(result.temporaryOfficeAdvance, 0);
});

test('subscription arrears remain outside office advance and office-cost collection', () => {
  const result = calculateFundPosition({
    subscriptionCollected: 2500,
    openingOfficeAdvance: 400,
    officeBillsPaid: 0,
    officeCollected: 0
  });
  assert.equal(result.currentFund, 2100);
  assert.equal(result.temporaryOfficeAdvance, 400);
});

test('old office advance is restored when members pay the separate office dues', () => {
  const result = calculateFundPosition({
    subscriptionCollected: 2500,
    openingOfficeAdvance: 400,
    officeBillsPaid: 0,
    officeCollected: 400
  });
  assert.equal(result.currentFund, 2500);
  assert.equal(result.temporaryOfficeAdvance, 0);
});

test('vehicle asset, income, repair expense and bank are reconciled once', () => {
  const result = calculateFundPosition({
    subscriptionCollected: 10400,
    vehicleCost: 5000,
    vehicleIncome: 1200,
    vehicleExpense: 300,
    bankBalance: 2000
  });
  assert.equal(result.vehicleNet, 900);
  assert.equal(result.currentFund, 6300);
  assert.equal(result.expectedCash, 4300);
});

test('rejects negative or non-finite ledger amounts', () => {
  assert.throws(() => calculateFundPosition({ officeBillsPaid: -1 }), TypeError);
  assert.throws(() => calculateFundPosition({ bankBalance: Infinity }), TypeError);
});
