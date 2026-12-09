export function calculateFundPosition({
  subscriptionCollected = 0,
  openingOfficeAdvance = 0,
  officeBillsPaid = 0,
  officeCollected = 0,
  vehicleCost = 0,
  vehicleIncome = 0,
  vehicleExpense = 0,
  bankBalance = 0
} = {}) {
  const values = {
    subscriptionCollected, openingOfficeAdvance, officeBillsPaid,
    officeCollected, vehicleCost, vehicleIncome, vehicleExpense, bankBalance
  };
  for (const [key, value] of Object.entries(values)) {
    if (!Number.isFinite(Number(value)) || Number(value) < 0) {
      throw new TypeError(key + " must be a finite non-negative amount");
    }
  }
  const vehicleNet = Number(vehicleIncome) - Number(vehicleExpense);
  const temporaryOfficeAdvance = Math.max(
    0,
    Number(openingOfficeAdvance) + Number(officeBillsPaid) - Number(officeCollected)
  );
  const currentFund = Number(subscriptionCollected) + Number(officeCollected)
    - Number(vehicleCost) - Number(openingOfficeAdvance)
    - Number(officeBillsPaid) + vehicleNet;
  return {
    temporaryOfficeAdvance,
    vehicleNet,
    currentFund,
    expectedCash: currentFund - Number(bankBalance)
  };
}
