import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import TaxInvoiceRegister from '@/components/views/TaxInvoiceRegister';
import { buildTaxInvoiceRegister } from '@/lib/tax-invoice-register';

const claim = { claim_id: 'demo', claim_number: 'DEMO-001', submitted_by: 'Sample Employee',
  user_email: 'employee@example.test', site_name: 'Demo Site' };

it('keeps allocations separate and filters by employee and vendor code', () => {
  const rows = buildTaxInvoiceRegister([
    { id: 'e1', claims: claim, category: 'Materials', vendor_available: true, approved_amount: 1000,
      vendor_allocations: [
        { vendor_id: 'v1', vendor_account_code_snapshot: 'SAP-01', amount: 450, tax_invoice_number: 'A-001', tax_invoice_date: '2026-12-10' },
        { vendor_id: 'v2', vendor_account_code_snapshot: 'SAP-02', amount: 250, tax_invoice_number: 'B-001', tax_invoice_date: '2026-12-11' },
      ] },
    { id: 'e2', claims: claim, category: 'Hire', vendor_available: false, taxable_amount: 100,
      cgst_amount: 9, sgst_amount: 9, tax_invoice_number: 'G-001', tax_invoice_date: '2026-12-09' },
  ], [
    { id: 'v1', vendor_name: 'Vendor A', vendor_account_code: 'SAP-01' },
    { id: 'v2', vendor_name: 'Vendor B', vendor_account_code: 'SAP-02' },
  ]);

  expect(rows.map(row => row.amount)).toEqual([250, 450, 118]);
  render(<TaxInvoiceRegister previewRows={rows} />);
  expect(screen.getByText('3 invoice records')).toBeVisible();
  fireEvent.change(screen.getByRole('textbox', { name: 'Employee' }), { target: { value: 'Someone else' } });
  expect(screen.getByText('0 invoice records')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Vendor' }), { target: { value: 'SAP-01' } });
  expect(screen.getByText('1 invoice record')).toBeVisible();
  expect(screen.getByRole('button', { name: 'A-001' })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'B-001' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'A-001' }));
  expect(screen.getByRole('dialog', { name: 'DEMO-001 · A-001' })).toHaveClass('max-w-7xl', 'max-h-[94svh]');
});
