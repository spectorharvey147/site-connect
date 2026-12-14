import { supabase } from '@/integrations/supabase/client';

export interface TaxInvoiceRow {
  id: string;
  claimId: string;
  claimNumber: string;
  employee: string;
  employeeEmail: string;
  project: string;
  category: string;
  vendor: string;
  vendorCode: string;
  invoiceNumber: string;
  invoiceDate: string;
  verifiedDate: string;
  amount: number | null;
  taxable: number | null;
  cgst: number | null;
  sgst: number | null;
  igst: number | null;
}

type InvoiceAllocation = {
  vendor_id?: string;
  vendor_account_code_snapshot?: string;
  vendor_short_form_snapshot?: string;
  tax_invoice_number?: string;
  tax_invoice_date?: string;
  amount?: number;
};
type InvoiceExpense = InvoiceAllocation & {
  id: string;
  category: string;
  vendor_available: boolean | null;
  vendor_allocations?: InvoiceAllocation[];
  approved_amount?: number;
  taxable_amount?: number;
  cgst_amount?: number;
  sgst_amount?: number;
  igst_amount?: number;
  claims: {
    claim_id: string; claim_number: string; submitted_by: string; user_email: string;
    site_name: string; accounts_verified_date?: string;
  };
};
type Vendor = { id: string; vendor_name: string; vendor_account_code: string };

function amount(value: unknown) {
  return value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
}

export function buildTaxInvoiceRegister(expenses: InvoiceExpense[], vendors: Vendor[]): TaxInvoiceRow[] {
  const vendorById = new Map(vendors.map((vendor) => [vendor.id, vendor]));
  return expenses.flatMap((expense) => {
    const claim = expense.claims;
    const allocations = Array.isArray(expense.vendor_allocations) ? expense.vendor_allocations : [];
    return (allocations.length ? allocations : [expense]).map((invoice, index) => {
      const vendor = vendorById.get(invoice.vendor_id || '');
      const vendorCode = invoice.vendor_account_code_snapshot || vendor?.vendor_account_code || '';
      const hasGstBreakdown = !allocations.length && expense.vendor_available === false;
      const taxable = hasGstBreakdown ? amount(expense.taxable_amount) : null;
      const cgst = hasGstBreakdown ? amount(expense.cgst_amount) : null;
      const sgst = hasGstBreakdown ? amount(expense.sgst_amount) : null;
      const igst = hasGstBreakdown ? amount(expense.igst_amount) : null;
      const invoiceAmount = allocations.length ? amount(invoice.amount)
        : taxable !== null ? Math.round((taxable + (cgst ?? 0) + (sgst ?? 0) + (igst ?? 0)) * 100) / 100
          : invoice.vendor_id ? amount(expense.approved_amount) : null;
      return {
        id: `${expense.id}-${index}`, claimId: claim.claim_id,
        claimNumber: claim.claim_number || claim.claim_id, employee: claim.submitted_by || claim.user_email,
        employeeEmail: claim.user_email, project: claim.site_name, category: expense.category,
        vendor: vendor?.vendor_name || invoice.vendor_short_form_snapshot
          || (expense.vendor_available === false ? 'Vendor not in SAP' : 'Vendor unavailable'),
        vendorCode, invoiceNumber: invoice.tax_invoice_number || '',
        invoiceDate: invoice.tax_invoice_date || '', verifiedDate: claim.accounts_verified_date || '',
        amount: invoiceAmount, taxable, cgst, sgst, igst,
      };
    });
  }).sort((left, right) => right.invoiceDate.localeCompare(left.invoiceDate) || left.claimNumber.localeCompare(right.claimNumber));
}

export async function getTaxInvoiceRegister() {
  const [vendorResponse, firstPage] = await Promise.all([
    supabase.from('sap_vendors').select('id,vendor_name,vendor_account_code').order('id').range(0, 499),
    fetchExpensePage(0),
  ]);
  if (vendorResponse.error) throw new Error(vendorResponse.error.message);
  const vendors: Vendor[] = [...(vendorResponse.data || [])];
  let vendorPage = vendors;
  while (vendorPage.length === 500) {
    const next = await supabase.from('sap_vendors').select('id,vendor_name,vendor_account_code').order('id').range(vendors.length, vendors.length + 499);
    if (next.error) throw new Error(next.error.message);
    vendorPage = next.data || [];
    vendors.push(...vendorPage);
  }
  const expenses = [...firstPage];
  let expensePage = firstPage;
  while (expensePage.length === 500) {
    expensePage = await fetchExpensePage(expenses.length);
    expenses.push(...expensePage);
  }
  return buildTaxInvoiceRegister(expenses, vendors);
}

async function fetchExpensePage(offset: number): Promise<InvoiceExpense[]> {
  const { data, error } = await supabase.from('expense_items')
    .select('id,category,vendor_id,vendor_available,vendor_account_code_snapshot,vendor_short_form_snapshot,vendor_allocations,tax_invoice_number,tax_invoice_date,approved_amount,taxable_amount,cgst_amount,sgst_amount,igst_amount,claims!inner(claim_id,claim_number,submitted_by,user_email,site_name,accounts_verified_date,status)')
    .eq('has_tax_invoice', true)
    .in('claims.status', ['Accounts Verified', 'Accounts Processing', 'Payment Processing', 'Paid'])
    .order('id').range(offset, offset + 499);
  if (error) throw new Error(error.message);
  return data || [];
}
