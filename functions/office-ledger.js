'use strict';

// Office rent/electricity is allocated from the ACTUAL monthly bill.
// The subscription ledger is intentionally independent from this ledger.
function moneyToPaisa(value, label = 'amount') {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new TypeError(`${label} must be a finite non-negative amount`);
  return Math.round(n * 100);
}

function allocateOfficeBill({ month, rent = 0, electricity = 0, other = 0, memberIds }) {
  if (typeof month !== 'string' || !month.trim()) throw new TypeError('month is required');
  if (!Array.isArray(memberIds) || memberIds.length === 0) throw new TypeError('at least one member is required');
  const ids = memberIds.map(Number);
  if (ids.some(id => !Number.isInteger(id) || id < 1) || new Set(ids).size !== ids.length) {
    throw new TypeError('memberIds must contain unique positive integer IDs');
  }
  const totalPaisa = moneyToPaisa(rent, 'rent') + moneyToPaisa(electricity, 'electricity') + moneyToPaisa(other, 'other');
  const base = Math.floor(totalPaisa / ids.length);
  let remainder = totalPaisa % ids.length;
  const memberShares = {};
  ids.forEach(id => {
    const share = base + (remainder > 0 ? 1 : 0);
    if (remainder > 0) remainder -= 1;
    memberShares[String(id)] = share / 100;
  });
  return {
    month: month.trim(),
    rent: moneyToPaisa(rent) / 100,
    electricity: moneyToPaisa(electricity) / 100,
    other: moneyToPaisa(other) / 100,
    total: totalPaisa / 100,
    memberCount: ids.length,
    memberShares
  };
}

function calculateOfficeRentDue({ bills = [], payments = [], memberId, openingDue = 0 }) {
  const id = Number(memberId);
  if (!Number.isInteger(id) || id < 1) throw new TypeError('memberId must be a positive integer');
  let allocated = moneyToPaisa(openingDue, 'openingDue');
  let collected = 0;
  for (const bill of bills) {
    const share = bill && bill.memberShares ? bill.memberShares[String(id)] : undefined;
    if (share !== undefined) allocated += moneyToPaisa(share, 'member share');
  }
  for (const payment of payments) {
    if (Number(payment && payment.memberId) === id) collected += moneyToPaisa(payment.amount, 'payment');
  }
  return Math.max(0, allocated - collected) / 100;
}

function summarizeOfficeBills(bills = []) {
  return bills.reduce((sum, bill) => {
    sum.rent += moneyToPaisa(bill.rent || 0) / 100;
    sum.electricity += moneyToPaisa(bill.electricity || 0) / 100;
    sum.other += moneyToPaisa(bill.other || 0) / 100;
    sum.total += moneyToPaisa(bill.total || 0) / 100;
    return sum;
  }, { rent: 0, electricity: 0, other: 0, total: 0 });
}

module.exports = { allocateOfficeBill, calculateOfficeRentDue, summarizeOfficeBills };
