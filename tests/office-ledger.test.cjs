'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { allocateOfficeBill, calculateOfficeRentDue, summarizeOfficeBills } = require('../functions/office-ledger');

test('splits actual rent and electricity equally across the members for that month', () => {
  const bill = allocateOfficeBill({ month: 'জানুয়ারি ২০২৭', rent: 1500, electricity: 500, memberIds: [1,2,3,4,5] });
  assert.equal(bill.total, 2000);
  assert.equal(bill.memberCount, 5);
  assert.deepEqual(Object.values(bill.memberShares), [400,400,400,400,400]);
});

test('allocates indivisible paisa without losing or creating money', () => {
  const bill = allocateOfficeBill({ month: 'test', rent: 10, memberIds: [1,2,3] });
  assert.equal(Object.values(bill.memberShares).reduce((a,b)=>a+b,0), 10);
});

test('office rent due is opening arrears plus allocated bills less actual collections', () => {
  const bills = [
    allocateOfficeBill({ month: 'মে', rent: 400, memberIds: [1,2] }),
    allocateOfficeBill({ month: 'জুন', electricity: 200, memberIds: [1,2] })
  ];
  const payments = [{ memberId: 1, amount: 150 }];
  assert.equal(calculateOfficeRentDue({ bills, payments, memberId: 1, openingDue: 50 }), 300);
  assert.equal(calculateOfficeRentDue({ bills, payments, memberId: 2, openingDue: 0 }), 300);
});

test('subscription collections are not inputs to the office expense ledger', () => {
  const bill = allocateOfficeBill({ month: 'জুলাই', rent: 700, electricity: 300, memberIds: [1,2,3,4,5] });
  assert.equal(calculateOfficeRentDue({ bills:[bill], payments:[], memberId:3 }), 200);
  assert.equal(summarizeOfficeBills([bill]).total, 1000);
});

test('rejects invalid member counts and negative amounts', () => {
  assert.throws(() => allocateOfficeBill({ month:'test', rent:-1, memberIds:[1] }), TypeError);
  assert.throws(() => allocateOfficeBill({ month:'test', memberIds:[] }), TypeError);
});
