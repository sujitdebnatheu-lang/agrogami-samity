const { FIRST_MONTH_INDEX, buildCompletedMonths, dhakaYearMonth, monthIndexFromKey } = require('./accounting');

function validateLegacyMembers(members) {
  if (!Array.isArray(members) || members.length !== 27) {
    throw new Error('legacy member list must contain exactly 27 entries');
  }
  const ids = members.map(member => Number(member && member.id));
  if (ids.some(id => !Number.isInteger(id) || id < 1 || id > 27) || new Set(ids).size !== 27) {
    throw new Error('legacy member IDs must be unique integers from 1 through 27');
  }
  return ids;
}

function validateAndSelectCompletedMonths(sourceMonths, loginId, date = new Date()) {
  if (sourceMonths != null && (typeof sourceMonths !== 'object' || Array.isArray(sourceMonths))) {
    throw new Error(loginId + ': months must be an object');
  }
  const completed = buildCompletedMonths(date);
  const completedKeys = new Set(completed.map(item => item.key));
  const { year, month } = dhakaYearMonth(date);
  const currentIndex = year * 12 + month - 1;
  const selected = {};
  for (const [key, value] of Object.entries(sourceMonths || {})) {
    const index = monthIndexFromKey(key);
    if (index === null || index < FIRST_MONTH_INDEX) throw new Error(loginId + ': invalid month key ' + key);
    if (index >= currentIndex) continue;
    if (!completedKeys.has(key)) throw new Error(loginId + ': month is outside completed schedule ' + key);
    const amount = Number(value);
    if (!Number.isFinite(amount) || amount < 0) throw new Error(loginId + ': invalid amount for ' + key);
    selected[key] = amount;
  }
  return selected;
}

module.exports = { validateLegacyMembers, validateAndSelectCompletedMonths };
