// SAP import layout follows the supplied TXT files, including both header rows.
export const HEADER_COLUMNS = ['JdtNum', 'ReferenceDate', 'Memo', 'Reference', 'Reference2', 'Reference3', 'TransactionCode', 'ProjectCode', 'TaxDate', 'Indicator', 'DueDate', 'LocationCode', 'U_REMARKS', 'U_Month'];
export const HEADER_ALIASES = ['JDT_NUM', 'RefDate', 'Memo', 'Ref1', 'Ref2', 'Ref3', 'TransCode', 'Project', 'TaxDate', 'Indicator', 'DueDate', 'Location', 'CIG', 'CUP'];
export const DETAIL_COLUMNS = ['ParentKey', 'LineNum', 'Line_ID', 'AccountCode', 'ShortName', 'Debit', 'Credit', 'CostingCode'];
export const DETAIL_ALIASES = ['JDT_NUM', 'LineNum', 'Line_ID', 'Account', 'ShortName', 'Debit', 'Credit', 'ProfitCode'];
const PAYLOAD_DETAIL_COLUMNS = ['ParentKey', 'LineNum', 'Line_ID', 'AccountCode', 'Debit', 'Credit', 'CostingCode'];
const PAYLOAD_DETAIL_ALIASES = ['JDT_NUM', 'LineNum', 'Line_ID', 'Account', 'Debit', 'Credit', 'ProfitCode'];
export type SapRow = (string | number)[];
export const SAP_REMARKS_MAX_LENGTH = 254;
// Normalize saved batches as well as new exports to the confirmed CSV layout.
export function sapImportRows(payload: JournalPayload): { headers: SapRow[]; details: SapRow[] } {
  const nextLine = new Map<string, number>();
  return {
    headers: payload.headers.map((row, index) => {
      const copy = [...row];
      if (copy.length === 14) copy.push(index === 0 ? 'U_Year' : index === 1 ? 'AdjTran' : '');
      if (index > 1) copy[9] = String(copy[9]).trim();
      return copy;
    }),
    details: payload.details.map((row, index) => {
      if (index === 0) return [...DETAIL_COLUMNS];
      if (index === 1) return [...DETAIL_ALIASES];
      const copy = row.length === 7
        ? [...row.slice(0, 4), payload.detailShortNames?.[String(index)] || '', ...row.slice(4)]
        : [...row];
      const parent = String(copy[0]);
      const line = nextLine.get(parent) ?? 0;
      nextLine.set(parent, line + 1);
      copy[1] = line;
      copy[2] = '';
      copy[3] = String(copy[3]).replace(/^'+/, '');
      return copy;
    }),
  };
}

export function randomJournalIds(count: number): number[] {
  if (!Number.isInteger(count) || count < 1 || count > 900000) throw new Error('Invalid journal count.');
  const ids = new Set<number>();
  while (ids.size < count) {
    const value = crypto.getRandomValues(new Uint32Array(1))[0];
    if (value < 4294800000) ids.add(100000 + value % 900000);
  }
  return [...ids];
}

export function serializeSapCsv(rows: SapRow[]): string {
  const width = rows[0]?.length;
  if (!width || rows.some(row => row.length !== width)) throw new Error('SAP column count mismatch.');
  return '\uFEFF' + rows.map(row => row.map(value => {
    const text = String(value);
    if (text.includes('\0')) throw new Error('SAP fields cannot contain null characters.');
    return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
  }).join(',')).join('\r\n') + '\r\n';
}
export type SapGroup = string;
export interface SapLocation { code: string; name: string; costing_code: string }
export interface SapExpenseGroup { code: SapGroup; name: string; gl_code: string; line_number: number }
export interface SapMaster { id: string; type: string; value: string; project?: string; project_code?: string; sap_project_code?: string; sap_location_code?: string; sap_expense_group?: SapGroup; default_manager_email?: string; active: boolean }
export interface SapEmployee { email: string; name: string; role: string; active: boolean; sap_gl_code?: string; sap_location_code?: string }
export interface SapExpense {
  approved_amount?: number | null; id: string; category: string; project_code: string; customer_name?: string; expense_date: string; amount_with_bill: number; amount_without_bill: number;
  has_tax_invoice?: boolean | null; vendor_available?: boolean | null; vendor_id?: string | null;
  tax_invoice_number?: string | null; tax_invoice_date?: string | null;
  vendor_allocations?: { vendor_id: string; vendor_account_code_snapshot: string; vendor_short_form_snapshot: string; amount: number; tax_invoice_number?: string | null; tax_invoice_date?: string | null }[] | null;
  vendor_account_code_snapshot?: string | null; vendor_short_form_snapshot?: string | null;
  taxable_amount?: number | null; cgst_amount?: number | null; sgst_amount?: number | null; igst_amount?: number | null;
}
export interface SapClaim { claim_id: string; claim_number?: string; site_name: string; customer_name?: string; user_email: string; work_name?: string; verified_amount?: number; grand_total: number; expense_items: SapExpense[] }
export interface SapVendor { id: string; vendor_name: string; short_form: string; vendor_account_code: string; active: boolean }
export interface SapGstAccount { id: string; gst_type: 'CGST' | 'SGST' | 'IGST'; gl_code: string; active: boolean }
export interface SapMasters { locations: SapLocation[]; groups: SapExpenseGroup[]; lists: SapMaster[]; users: SapEmployee[]; vendors?: SapVendor[]; gst_accounts?: SapGstAccount[] }
export interface JournalOptions { postingDate: string; dueDate: string; transactionCode: string; allocations?: Record<string, number> }
export interface JournalPayload { version: 1; headers: SapRow[]; details: SapRow[]; detailShortNames?: Record<string, string>; expenseGlGroups?: { code: string; name: string; gl_code: string }[]; claims: { claimId: string; reference: string; employeeName: string; amount: number }[]; journalClaims: string[]; postingDate: string }

function narrationDate(value?: string | null) {
  const raw = String(value || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return '';
  const date = new Date(`${raw}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
}

function buildStandardSapNarration(expenses: SapExpense[], siteName: string, claimExpenses: SapExpense[]) {
  const categories = [...new Set(expenses.map((expense) => String(expense.category || '').trim()).filter(Boolean))];
  const periodDates = claimExpenses.map((expense) => String(expense.expense_date || '').slice(0, 10)).filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date)).sort();
  const from = narrationDate(periodDates[0]);
  const to = narrationDate(periodDates[periodDates.length - 1]);
  const period = from && to ? ` from ${from} to ${to}` : '';
  const site = String(siteName || '').trim() || 'project site';
  const categoryText = categories.join(', ') || 'claim';
  const invoiceReferences = new Map<string, { number: string; date: string }>();
  for (const expense of expenses) {
    if (expense.has_tax_invoice !== true) continue;
    const allocations = Array.isArray(expense.vendor_allocations) ? expense.vendor_allocations : [];
    const references = allocations.length
      ? allocations.map((allocation) => ({ number: allocation.tax_invoice_number, date: allocation.tax_invoice_date }))
      : [{ number: expense.tax_invoice_number, date: expense.tax_invoice_date }];
    for (const reference of references) {
      const number = String(reference.number || '').trim();
      const date = narrationDate(reference.date);
      if (!number && !date) continue;
      const key = `${number.toLowerCase()}|${date}`;
      if (!invoiceReferences.has(key)) invoiceReferences.set(key, { number, date });
    }
  }
  const invoices = [...invoiceReferences.values()];
  const fullInvoiceText = invoices.length
    ? ` against tax invoice${invoices.length === 1 ? '' : 's'} ${invoices.map(({ number, date }) => `${number || 'number unavailable'}${date ? ` dated ${date}` : ''}`).join('; ')}`
    : '';
  const full = `Being the amount paid towards ${categoryText} expenses for ${site}${period}${fullInvoiceText}`.replace(/\s*,\s*/g, ' / ');
  if (full.length <= SAP_REMARKS_MAX_LENGTH) return full;
  const compactInvoices = invoices.length ? `; Inv ${invoices.map(({ number, date }) => `${number || '?'}${date ? `/${date}` : ''}`).join(',')}` : '';
  const compact = `Being paid towards ${categories.join('/')} for ${site}${from && to ? ` ${from}-${to}` : ''}${compactInvoices}`.replace(/\s*,\s*/g, ' / ');
  if (compact.length <= SAP_REMARKS_MAX_LENGTH) return compact;
  // Keep the original wording when it fits. Shorten only the exported narration.
  const suffix = '...';
  const shortened = (value: string, limit: number) => {
    if (value.length <= limit) return value;
    if (limit <= suffix.length) return '';
    return value.slice(0, limit - suffix.length).replace(/[\uD800-\uDBFF]$/, '').trimEnd() + suffix;
  };
  const prefix = 'Being paid towards ';
  const category = categories.join('/');
  const datePart = (from && to ? ` ${from}-${to}` : '');
  const invoiceParts = invoices.map(({ number, date }) => `${number || '?'}${date ? `/${date}` : ''}`);
  const invoicePart = invoiceParts.length ? `; Inv ${invoiceParts.join(' / ')}` : '';
  const fixed = ` for `;
  const available = SAP_REMARKS_MAX_LENGTH - prefix.length - fixed.length - datePart.length - invoicePart.length;
  if (available >= 12 && category.length < available - 3) {
    return `${prefix}${category}${fixed}${shortened(site, available - category.length)}${datePart}${invoicePart}`;
  }
  // If references themselves are too long, keep complete references that fit.
  const base = `${prefix}${shortened(category, 40)}${fixed}${shortened(site, 60)}${datePart}`;
  let result = base;
  let included = 0;
  for (const reference of invoiceParts) {
    const addition = included ? ` / ${reference}` : `; Inv ${reference}`;
    if (result.length + addition.length + 4 > SAP_REMARKS_MAX_LENGTH) break;
    result += addition;
    included++;
  }
  if (included < invoiceParts.length) result += '; ...';
  return shortened(result, SAP_REMARKS_MAX_LENGTH);
}

export function buildSapNarration(expenses: SapExpense[], siteName: string, claimExpenses: SapExpense[] = expenses) {
  const isDA = (category: string) => /^(?:da(?:\s+expenses?)?|daily allowances?|dearness allowances?|per[\s-]*diem(?:\s*\(da\))?)$/i.test(category.trim());
  const da = expenses.filter(expense => isDA(expense.category || ''));
  if (!da.length) return buildStandardSapNarration(expenses, siteName, claimExpenses);
  const byCustomer = new Map<string, string[]>();
  for (const expense of da) {
    const customer = String(expense.customer_name || siteName || '').trim() || 'project site';
    const dates = byCustomer.get(customer) || [];
    const date = String(expense.expense_date || '').slice(0, 10);
    if (narrationDate(date)) dates.push(date);
    byCustomer.set(customer, dates);
  }
  const daText = [...byCustomer].map(([customer, dates]) => {
    dates.sort();
    const first = narrationDate(dates[0]), last = narrationDate(dates[dates.length - 1]);
    return `DA for ${customer}${first ? (first === last ? ` on ${first}` : ` from ${first} to ${last}`) : ''}`;
  }).join('; ');
  const other = expenses.filter(expense => !isDA(expense.category || ''));
  const otherText = other.length ? buildStandardSapNarration(other, siteName, claimExpenses) : '';
  const combined = otherText ? `${daText}; ${otherText}` : daText;
  if (combined.length <= SAP_REMARKS_MAX_LENGTH) return combined;
  return combined.slice(0, SAP_REMARKS_MAX_LENGTH - 3).replace(/[\uD800-\uDBFF]$/, '').trimEnd() + '...';
}

export function moneyCents(value: unknown): number {
  const n = Number(value);
  if (value === '' || value == null || !Number.isFinite(n) || n < 0 || !Number.isSafeInteger(Math.round(n * 100))) throw new Error('Amounts must be valid non-negative numbers.');
  if (Math.abs(n * 100 - Math.round(n * 100)) > 0.000001) throw new Error('Amounts must have at most two decimal places.');
  return Math.round(n * 100);
}
function required(value: unknown, label: string): string {
  const s = String(value ?? '').trim();
  if (!s) throw new Error(`${label} is missing.`);
  if (/[\t\r\n]/.test(s) || s.includes('\0')) throw new Error(`${label} contains a tab or line break. Please correct it before exporting.`);
  return s;
}
function sapDate(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) throw new Error(`Invalid SAP date: ${value}`);
  return value.replace(/-/g, '');
}
function sapAmount(cents: number): string {
  const whole = Math.trunc(cents / 100);
  const fraction = cents % 100;
  return fraction === 0 ? String(whole) : `${whole}.${String(fraction).padStart(2, '0')}`;
}
function only<T extends { active?: boolean }>(rows: T[], label: string): T | undefined {
  const activeRows = rows.filter(row => row.active !== false);
  if (activeRows.length) rows = activeRows;
  if (rows.length > 1) throw new Error(`Multiple mappings found for ${label}. Resolve duplicates before exporting.`);
  return rows[0];
}

export function buildSapJournal(claims: SapClaim[], masters: SapMasters, options: JournalOptions, journalIds?: number[]): JournalPayload {
  if (!claims.length) throw new Error('Select at least one claim.');
  if (new Set(claims.map(c => c.claim_id)).size !== claims.length) throw new Error('Duplicate claims in export.');
  const posting = sapDate(options.postingDate), due = sapDate(options.dueDate);
  const transaction = required(options.transactionCode, 'Transaction code');
  const payload: JournalPayload = { version: 1, headers: [HEADER_COLUMNS, HEADER_ALIASES], details: [PAYLOAD_DETAIL_COLUMNS, PAYLOAD_DETAIL_ALIASES], detailShortNames: {}, claims: [], journalClaims: [], postingDate: options.postingDate };
  payload.expenseGlGroups = masters.groups.map(group => ({ code: group.code, name: group.name, gl_code: group.gl_code }));
  // Existing claims retain access to mappings even after their project closes.
  const lists = masters.lists;
  const usedIds = new Set<number>();
  for (const claim of [...claims].sort((a, b) => a.claim_id.localeCompare(b.claim_id))) {
    const ref = required(claim.claim_number || claim.claim_id, 'Claim reference');
    const employee = only(masters.users.filter(u => u.email.toLowerCase() === claim.user_email.toLowerCase()), claim.user_email);
    const employeeGl = required(employee?.sap_gl_code, `${ref}: employee GL`);
    const project = only(lists.filter(x => x.type === 'project' && x.value === claim.site_name), claim.site_name);
    if (!project) throw new Error(`${ref}: project mapping is missing.`);
    const groups = new Map<string, { project: string; customer: string; date: string; location: SapLocation; expenses: SapExpense[]; amounts: Map<string, { code: string; shortName?: string; line: number; amount: number }> }>();
    let claimCents = 0;
    for (const item of [...claim.expense_items].sort((a, b) => a.id.localeCompare(b.id))) {
      const submittedCents = moneyCents(item.amount_with_bill) + moneyCents(item.amount_without_bill);
      if (item.approved_amount != null && options.allocations?.[item.id] != null && moneyCents(options.allocations[item.id]) !== moneyCents(item.approved_amount)) throw new Error(`${ref}: SAP allocation must match the approved expense row amount.`);
      const amount = options.allocations?.[item.id] == null ? (item.approved_amount == null ? submittedCents : moneyCents(item.approved_amount)) : moneyCents(options.allocations[item.id]);
      if (!amount) continue;
      const category = only(lists.filter(x => x.type === 'category' && x.value === item.category), item.category);
      const expenseGroup = masters.groups.find(g => g.code === category?.sap_expense_group);
      if (!expenseGroup) throw new Error(`${ref}: map expense category "${item.category}" to a SAP expense group.`);
      required(expenseGroup.gl_code, `${item.category} GL`);
      const debitLines: { code: string; shortName?: string; line: number; amount: number }[] = [];
      if (item.has_tax_invoice === true && item.vendor_available === true) {
        const allocations = Array.isArray(item.vendor_allocations) ? item.vendor_allocations : [];
        if (allocations.length) {
          let allocatedCents = 0;
          for (const allocation of allocations) {
            const allocationCents = moneyCents(allocation.amount);
            if (!allocation.vendor_id || !masters.vendors?.some(vendor => vendor.id === allocation.vendor_id && vendor.active)) throw new Error(`${ref}: selected SAP vendor is inactive or missing.`);
            const vendor = masters.vendors.find(entry => entry.id === allocation.vendor_id)!;
            const vendorCode = required(allocation.vendor_account_code_snapshot, `${ref}: selected vendor SAP account code`);
            if (vendorCode !== vendor.vendor_account_code || allocation.vendor_short_form_snapshot !== vendor.short_form) throw new Error(`${ref}: a selected vendor has changed since Accounts verification.`);
            debitLines.push({ code: vendorCode, shortName: allocation.vendor_short_form_snapshot, line: 6, amount: allocationCents });
            allocatedCents += allocationCents;
          }
          if (allocatedCents > amount) throw new Error(`${ref}: vendor allocations exceed the approved expense row amount.`);
          if (allocatedCents < amount) debitLines.push({ code: expenseGroup.gl_code, line: expenseGroup.line_number, amount: amount - allocatedCents });
        } else {
        const vendorCode = required(item.vendor_account_code_snapshot, `${ref}: selected vendor SAP account code`);
        if (!item.vendor_id) throw new Error(`${ref}: tax invoice vendor selection is missing.`);
        if (!masters.vendors?.some(vendor => vendor.id === item.vendor_id && vendor.active)) throw new Error(`${ref}: selected SAP vendor is inactive or missing.`);
        debitLines.push({ code: vendorCode, shortName: item.vendor_short_form_snapshot || '', line: 6, amount });
        }
      } else if (item.has_tax_invoice === true && item.vendor_available === false) {
        const taxable = moneyCents(item.taxable_amount);
        const cgst = moneyCents(item.cgst_amount ?? 0), sgst = moneyCents(item.sgst_amount ?? 0), igst = moneyCents(item.igst_amount ?? 0);
        if (igst > 0 && (cgst > 0 || sgst > 0)) throw new Error(`${ref}: IGST cannot be combined with CGST or SGST.`);
        if (taxable + cgst + sgst + igst !== amount) throw new Error(`${ref}: taxable value plus GST must equal the approved expense row amount.`);
        debitLines.push({ code: expenseGroup.gl_code, line: expenseGroup.line_number, amount: taxable });
        for (const [type, cents, line] of [['CGST', cgst, 7], ['SGST', sgst, 8], ['IGST', igst, 9]] as const) {
          if (!cents) continue;
          const gst = (masters.gst_accounts || []).filter(a => a.gst_type === type && a.active);
          if (gst.length !== 1) throw new Error(`${ref}: configure exactly one active Input ${type} GL account before export.`);
          debitLines.push({ code: required(gst[0].gl_code, `Input ${type} GL`), line, amount: cents });
        }
      } else if (item.has_tax_invoice === true) {
        throw new Error(`${ref}: tax invoice vendor availability has not been verified.`);
      } else {
        debitLines.push({ code: expenseGroup.gl_code, line: expenseGroup.line_number, amount });
      }
      const matchingCodes = lists.filter(x => x.type === 'projectcode' && x.project_code === item.project_code);
      const code = only(matchingCodes.filter(x => x.project === claim.site_name), item.project_code)
        || only(matchingCodes.filter(x => !x.project), item.project_code);
      if (!code) throw new Error(`${ref}: project cost code ${item.project_code} is not mapped.`);
      const sapProject = required(project.sap_project_code || code.sap_project_code || code.project_code, `${ref}: SAP project code`);
      // A project's configured location takes precedence over the employee default.
      const locationCode = project.sap_location_code || employee?.sap_location_code;
      const location = masters.locations.find(l => l.code === locationCode);
      if (!location) throw new Error(`${ref}: project or employee location is missing.`);
      required(location.costing_code, `${ref}: distribution rule`);
      const customer = required(item.customer_name || claim.customer_name, `${ref}: customer`);
      const date = sapDate(item.expense_date);
      // Keep distinct internal projects separate even when they share one SAP code.
      const key = JSON.stringify([item.project_code, sapProject, customer, date, location.code]);
      let group = groups.get(key);
      if (!group) { group = { project: sapProject, customer, date, location, expenses: [], amounts: new Map() }; groups.set(key, group); }
      group.expenses.push(item);
      for (const debit of debitLines) {
        if (!debit.amount) continue;
        const accountKey = `${debit.line}:${debit.code}:${debit.shortName || ''}`;
        const existing = group.amounts.get(accountKey);
        group.amounts.set(accountKey, { code: debit.code, shortName: debit.shortName || '', line: debit.line, amount: (existing?.amount || 0) + debit.amount });
      }
      claimCents += amount;
    }
    const approved = moneyCents(claim.verified_amount ?? claim.grand_total);
    if (!approved || claimCents !== approved) throw new Error(`${ref}: expense allocation ${(claimCents / 100).toFixed(2)} must equal approved amount ${(approved / 100).toFixed(2)}. Review the expense amounts before export.`);
    payload.claims.push({ claimId: claim.claim_id, reference: ref, employeeName: employee?.name || claim.user_email, amount: approved / 100 });
    let part = 0;
    for (const group of groups.values()) {
      const index = payload.journalClaims.length;
      const id = journalIds ? journalIds[index] : index + 1;
      if (!Number.isSafeInteger(id) || id <= 0 || usedIds.has(id)) throw new Error('Invalid or duplicate journal ID.');
      usedIds.add(id);
      const work = String(claim.work_name || 'Claim expenses');
      const subRef = `${ref}/${String(++part).padStart(3, '0')}`;
      // Each journal in the claim carries the same claim-wide narration. The
      // journal grouping still separates project/date/customer/location rows,
      // while remarks include every claim category and invoice reference.
      payload.headers.push([id, posting, group.customer, ref, subRef, work, transaction, group.project, group.date, ' ', due, group.location.code, buildSapNarration(claim.expense_items.map(expense => ({ ...expense, customer_name: expense.customer_name || claim.customer_name || claim.site_name })), claim.site_name, claim.expense_items), '']);
      let total = 0;
      let lineNumber = 0;
      for (const debit of [...group.amounts.values()].sort((a, b) => a.line - b.line || a.code.localeCompare(b.code) || String(a.shortName || '').localeCompare(String(b.shortName || '')))) {
        const detailIndex = payload.details.length;
        payload.details.push([id, lineNumber, lineNumber, debit.code, sapAmount(debit.amount), '', group.location.costing_code]);
        lineNumber++;
        if (debit.shortName) payload.detailShortNames[String(detailIndex)] = debit.shortName;
        total += debit.amount;
      }
      payload.details.push([id, lineNumber, lineNumber, employeeGl, '', sapAmount(total), group.location.costing_code]);
      payload.journalClaims.push(claim.claim_id);
    }
  }
  if (journalIds && journalIds.length !== payload.journalClaims.length) throw new Error('Journal ID count does not match export.');
  // Also validates text fields that are assembled above.
  serializeSapTxt(payload.headers); serializeSapTxt(payload.details);
  return payload;
}

export function serializeSapTxt(rows: SapRow[]): string {
  const width = rows[0]?.length;
  if (!width || rows.some(row => row.length !== width)) throw new Error('SAP column count mismatch.');
  return rows.map(row => row.map(value => {
    const text = String(value);
    if (/[\t\r\n]/.test(text) || text.includes('\0')) throw new Error('SAP fields cannot contain tabs or line breaks.');
    return text;
  }).join('\t')).join('\r\n') + '\r\n';
}

