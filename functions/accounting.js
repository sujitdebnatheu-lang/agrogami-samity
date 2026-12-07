const FIRST_MONTH_INDEX = 2025 * 12 + 3; // Apr 2025
const MONTH_CODES = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
const MONTH_CODE_TO_NUMBER = Object.fromEntries(MONTH_CODES.map((code, index) => [code, index]));

function dhakaYearMonth(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Dhaka', year: 'numeric', month: 'numeric'
  }).formatToParts(date);
  return {
    year: Number(parts.find(p => p.type === 'year').value),
    month: Number(parts.find(p => p.type === 'month').value)
  };
}

function buildCompletedMonths(date = new Date()) {
  const { year, month } = dhakaYearMonth(date);
  const currentIndex = year * 12 + month - 1;
  const months = [];
  for (let index = FIRST_MONTH_INDEX; index < currentIndex; index++) {
    const y = Math.floor(index / 12);
    const m = index % 12;
    const amount = index < 2025 * 12 + 10 ? 200 : index < 2026 * 12 + 3 ? 1000 : 500;
    months.push({ key: MONTH_CODES[m] + String(y).slice(-2), amount });
  }
  return months;
}

function expectedPerMember(date = new Date()) {
  return buildCompletedMonths(date).reduce((sum, item) => sum + item.amount, 0);
}

function monthIndexFromKey(key) {
  const match = /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)(\\d{2})$/.exec(key);
  if (!match) return null;
  const year = 2000 + Number(match[2]);
  return year * 12 + MONTH_CODE_TO_NUMBER[match[1]];
}

module.exports = { FIRST_MONTH_INDEX, buildCompletedMonths, expectedPerMember, dhakaYearMonth, monthIndexFromKey };
