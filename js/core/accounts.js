// Account types, in report order. cls: which side of the books the type sits on.
export const TYPES = {
  bank: { label: 'Bank', cls: 'asset' },
  current_asset: { label: 'Current assets', cls: 'asset' },
  fixed_asset: { label: 'Fixed assets', cls: 'asset' },
  current_liability: { label: 'Current liabilities', cls: 'liability' },
  noncurrent_liability: { label: 'Non-current liabilities', cls: 'liability' },
  equity: { label: 'Equity', cls: 'equity' },
  revenue: { label: 'Revenue', cls: 'income' },
  direct_cost: { label: 'Cost of sales', cls: 'expense' },
  expense: { label: 'Operating expenses', cls: 'expense' },
  other_income: { label: 'Other income', cls: 'income' },
};

export const isPnl = (type) => ['income', 'expense'].includes(TYPES[type].cls);

// System accounts are found by `system` key, so the user may rename or recode them.
export const DEFAULT_CHART = [
  ['1100', 'Accounts Receivable', 'current_asset', 'ar'],
  ['1200', 'Prepayments', 'current_asset'],
  ['1500', 'Equipment', 'fixed_asset'],
  ['2100', 'Accounts Payable', 'current_liability', 'ap'],
  ['2200', 'Sales Tax', 'current_liability', 'tax'],
  ['2300', 'Accruals', 'current_liability'],
  ['2500', 'Loans', 'noncurrent_liability'],
  ['3000', 'Owner Capital', 'equity'],
  ['3100', 'Retained Earnings', 'equity', 'retained'],
  ['3200', 'Opening Balances', 'equity'],
  ['3300', 'Owner Drawings', 'equity'],
  ['4000', 'Sales', 'revenue'],
  ['4100', 'Other Revenue', 'revenue'],
  ['4900', 'Interest Income', 'other_income'],
  ['5000', 'Cost of Sales', 'direct_cost'],
  ['6000', 'Advertising', 'expense'],
  ['6050', 'Bank Fees', 'expense'],
  ['6100', 'Professional Fees', 'expense'],
  ['6150', 'Insurance', 'expense'],
  ['6200', 'Office Expenses', 'expense'],
  ['6250', 'Rent', 'expense'],
  ['6300', 'Salaries', 'expense'],
  ['6350', 'Software and Subscriptions', 'expense'],
  ['6400', 'Travel', 'expense'],
  ['6450', 'Utilities', 'expense'],
  ['6500', 'General Expenses', 'expense'],
  ['6900', 'Foreign Exchange Gain or Loss', 'expense', 'fx'],
];

export const sysAccount = (company, key) => company.accounts.find((a) => a.system === key)?.id;

export function bankCurrency(company, accountId) {
  const a = company.accounts.find((x) => x.id === accountId);
  return a?.currency || company.settings.baseCurrency;
}
