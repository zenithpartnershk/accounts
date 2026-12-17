import { DEFAULT_CHART } from '../core/accounts.js';

export const SCHEMA_VERSION = 2;

export const uid = () => crypto.randomUUID();

export function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function newCompany({ name, baseCurrency = 'HKD', fyStartMonth = 1 }) {
  return {
    schemaVersion: SCHEMA_VERSION,
    id: uid(),
    name,
    updatedAt: new Date().toISOString(),
    settings: {
      baseCurrency,
      fyStartMonth,
      lockDate: null,
      invoicePrefix: 'INV-',
      nextInvoiceNumber: 1,
      creditPrefix: 'CN-',
      nextCreditNumber: 1,
      paymentTermsDays: 30,
      defaultTaxMode: 'exclusive',
      taxRates: [], // { id, name, rate: percent string }
      address: '',
      taxNumber: '',
      invoiceNotes: '',
      logo: null,          // data URI, shrunk on upload
      paymentProfiles: [], // { id, name, currency ('' = any), text }
    },
    accounts: DEFAULT_CHART.map(([code, accName, type, system]) => ({ id: uid(), code, name: accName, type, ...(system ? { system } : {}) })),
    contacts: [],
    invoices: [],
    payments: [],
    allocations: [],
    bankTxns: [],
    transfers: [],
    bankLines: [],
    journals: [],
    recurring: [],
    inbox: [],   // uploaded confirmations waiting for approval: { id, addedAt, fileName, attachments, reading }
  };
}

// Bring an older file up to the current shape. One step per version.
export function migrate(doc) {
  if (!doc || typeof doc !== 'object' || !doc.id || !doc.settings || !Array.isArray(doc.accounts)) {
    throw new Error('Not a company file');
  }
  if ((doc.schemaVersion || 1) > SCHEMA_VERSION) {
    throw new Error('This file was saved by a newer version of the app');
  }
  for (const k of ['contacts', 'invoices', 'payments', 'allocations', 'bankTxns', 'transfers', 'bankLines', 'journals', 'recurring', 'inbox']) {
    doc[k] ||= [];
  }
  // v2: logo and payment detail sets
  doc.settings.paymentProfiles ||= [];
  doc.settings.logo ??= null;
  // Recipient names saved as one box are split into first and last name.
  for (const c of doc.contacts) {
    if (c.recipient && c.firstName === undefined && c.lastName === undefined) {
      const [first, ...rest] = c.recipient.trim().split(/\s+/);
      c.firstName = first; c.lastName = rest.join(' ');
    }
  }
  doc.schemaVersion = SCHEMA_VERSION;
  return doc;
}
