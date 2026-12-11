import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import type { ReactNode } from 'react';
import { approvedRows, type ApprovalExpense, type RowAmounts } from '@/lib/expense-approval';
import type { SapVendor } from '@/lib/sap-journal';

export type VendorAllocationForm = { vendor_id: string; amount: string; tax_invoice_number: string; tax_invoice_date: string };
export type AccountingRowForm = { has_tax_invoice: boolean; vendor_available: boolean | null; vendor_id: string; vendor_allocations: VendorAllocationForm[]; tax_invoice_number: string; tax_invoice_date: string; taxable_amount: string; cgst_amount: string; sgst_amount: string; igst_amount: string };
export type ExpenseDetailDraft = { category: string; claimDate: string; description: string; amountWithBill: string; amountWithoutBill: string };

export default function ExpenseApprovalEditor({ expenses, amounts, onChange, disabled = false, vendors = [], accounting, onAccountingChange, onAddVendor, detailDrafts, categoryOptions = [], onDetailChange, detailsDirty, savingDetails, onSaveDetails, renderProjectCode }: {
  expenses: ApprovalExpense[]; amounts: RowAmounts; onChange: (amounts: RowAmounts) => void; disabled?: boolean;
  vendors?: SapVendor[]; accounting?: Record<string, AccountingRowForm>; onAccountingChange?: (rows: Record<string, AccountingRowForm>) => void;
  onAddVendor?: (expenseId: string) => void;
  detailDrafts?: Record<string, ExpenseDetailDraft>; categoryOptions?: string[];
  onDetailChange?: (expenseId: string, patch: Partial<ExpenseDetailDraft>) => void;
  detailsDirty?: boolean; savingDetails?: boolean; onSaveDetails?: () => void;
  renderProjectCode?: (row: ApprovalExpense, index: number) => ReactNode;
}) {
  let total = '-', error = '';
  try { total = approvedRows(expenses, amounts).total.toFixed(2); }
  catch (e) { error = e instanceof Error ? e.message : String(e); }
  const money = (value?: number) => Number(value ?? 0).toFixed(2);
  const sum = (field: 'amount' | 'amountWithBill' | 'amountWithoutBill') => money(expenses.reduce((sum, row) => sum + Math.round(Number(row[field] ?? 0) * 100), 0) / 100);
  const input = (row: ApprovalExpense, index: number, mobile = false) => <Input
    aria-label={`Expense ${index + 1} final approved amount${mobile ? ' mobile' : ''}`}
    aria-invalid={Number(amounts[row.id]) > Number(row.amount)} className="min-w-32 text-right"
    type="number" min="0" max={row.amount} step="0.01" disabled={disabled}
    value={amounts[row.id] ?? ''} onChange={e => onChange({ ...amounts, [row.id]: e.target.value })} />;
  const bills = (row: ApprovalExpense) => row.attachmentIds?.length ? `${row.attachmentIds.length} file(s) shown in Attachments` : 'No bill';
  const details = (row: ApprovalExpense): ExpenseDetailDraft => detailDrafts?.[row.id] || {
    category: row.category,
    claimDate: row.claimDate || '',
    description: row.description || '',
    amountWithBill: money(row.amountWithBill),
    amountWithoutBill: money(row.amountWithoutBill),
  };
  const editableDetails = Boolean(detailDrafts && onDetailChange);
  const taxControls = (row: ApprovalExpense) => {
    if (!accounting || !onAccountingChange) return null;
    const value = accounting[row.id] || { has_tax_invoice: false, vendor_available: null, vendor_id: '', vendor_allocations: [], tax_invoice_number: '', tax_invoice_date: '', taxable_amount: '', cgst_amount: '', sgst_amount: '', igst_amount: '' };
    const set = (patch: Partial<AccountingRowForm>) => onAccountingChange({ ...accounting, [row.id]: { ...value, ...patch } });
    const moneyInput = (field: 'taxable_amount' | 'cgst_amount' | 'sgst_amount' | 'igst_amount', label: string) => <label className="block space-y-1 text-xs"><span>{label} (Rs.)</span><Input aria-label={`${row.category}: ${label}`} type="number" min="0" step="0.01" value={value[field]} disabled={disabled} onChange={event => set({ [field]: event.target.value })} /></label>;
    return <div className="space-y-2 rounded border border-border bg-muted/20 p-2">
      <label className="flex items-center gap-2 text-sm"><span>Tax invoice</span><select aria-label={`${row.category}: Tax invoice`} className="h-9 rounded-md border border-input bg-background px-2" disabled={disabled} value={String(value.has_tax_invoice)} onChange={event => { const hasTaxInvoice = event.target.value === 'true'; set({ has_tax_invoice: hasTaxInvoice, vendor_available: null, vendor_id: '', vendor_allocations: [], ...(!hasTaxInvoice ? { tax_invoice_number: '', tax_invoice_date: '' } : {}) }); }}><option value="false">No</option><option value="true">Yes</option></select></label>
      {value.has_tax_invoice && <>
        {!row.attachmentIds?.length && <p role="alert" className="text-xs text-destructive">Attach the tax invoice or receipt before verification.</p>}
        <label className="flex items-center gap-2 text-sm"><span>Vendor available in SAP</span><select aria-label={`${row.category}: Vendor available in SAP`} className="h-9 rounded-md border border-input bg-background px-2" disabled={disabled} value={value.vendor_available == null ? '' : String(value.vendor_available)} onChange={event => set({ vendor_available: event.target.value === '' ? null : event.target.value === 'true', vendor_id: '' })}><option value="">Select</option><option value="true">Yes</option><option value="false">No</option></select></label>
        {value.vendor_available === true && <div className="space-y-3 rounded-md border border-border bg-background p-3">
          <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-sm font-medium">Vendor invoice allocations</p><div className="flex gap-2"><Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => set({ vendor_allocations: [...(value.vendor_allocations || []), { vendor_id: '', amount: '', tax_invoice_number: '', tax_invoice_date: '' }] })}>Add vendor</Button><Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={() => onAddVendor?.(row.id)}>Add new vendor</Button></div></div>
          {(value.vendor_allocations || []).map((allocation, index) => {
            const chosen = vendors.find(vendor => vendor.id === allocation.vendor_id);
            return <div key={`${row.id}-vendor-${index}`} className="grid gap-2 rounded border p-2 sm:grid-cols-[minmax(0,1fr)_120px_minmax(120px,0.8fr)_120px_auto] sm:items-end">
              <label className="block space-y-1 text-xs"><span>Vendor {index + 1}</span><select className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm" disabled={disabled} value={allocation.vendor_id} onChange={event => { const next = [...(value.vendor_allocations || [])]; next[index] = { ...next[index], vendor_id: event.target.value }; set({ vendor_allocations: next, vendor_id: next[0]?.vendor_id || '' }); }}><option value="">Select an active vendor</option>{vendors.filter(vendor => vendor.active).map(vendor => <option key={vendor.id} value={vendor.id}>{vendor.vendor_name} � {vendor.short_form} � {vendor.vendor_account_code}</option>)}</select>{chosen && <span className="block text-muted-foreground">SAP {chosen.vendor_account_code}</span>}</label>
              <label className="block space-y-1 text-xs"><span>Invoice value (Rs.)</span><Input type="number" min="0" step="0.01" value={allocation.amount} disabled={disabled} onChange={event => { const next = [...(value.vendor_allocations || [])]; next[index] = { ...next[index], amount: event.target.value }; set({ vendor_allocations: next }); }} /></label>
              <label className="block space-y-1 text-xs"><span>Invoice number</span><Input maxLength={80} value={allocation.tax_invoice_number} disabled={disabled} onChange={event => { const next = [...(value.vendor_allocations || [])]; next[index] = { ...next[index], tax_invoice_number: event.target.value }; set({ vendor_allocations: next }); }} /></label>
              <label className="block space-y-1 text-xs"><span>Invoice date</span><Input type="date" value={allocation.tax_invoice_date} disabled={disabled} onChange={event => { const next = [...(value.vendor_allocations || [])]; next[index] = { ...next[index], tax_invoice_date: event.target.value }; set({ vendor_allocations: next }); }} /></label>
              <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={() => { const next = (value.vendor_allocations || []).filter((_, allocationIndex) => allocationIndex !== index); set({ vendor_allocations: next, vendor_id: next[0]?.vendor_id || '' }); }}>Remove</Button>
            </div>;
          })}
          {!(value.vendor_allocations || []).length && <p className="text-xs text-muted-foreground">Add each vendor shown on the attached bills and enter that vendor's invoice value. Any remaining row amount goes to the expense category GL.</p>}
          <p className="text-xs text-muted-foreground">Allocated to vendors: Rs. {(value.vendor_allocations || []).reduce((sum, allocation) => sum + Number(allocation.amount || 0), 0).toFixed(2)} � Remaining to category GL: Rs. {Math.max(0, Number(amounts[row.id] ?? row.amount) - (value.vendor_allocations || []).reduce((sum, allocation) => sum + Number(allocation.amount || 0), 0)).toFixed(2)}</p>
        </div>}
        {value.vendor_available === false && <div className="grid gap-2 sm:grid-cols-2"><label className="block space-y-1 text-xs"><span>Invoice number</span><Input maxLength={80} value={value.tax_invoice_number} disabled={disabled} onChange={event => set({ tax_invoice_number: event.target.value })} /></label><label className="block space-y-1 text-xs"><span>Invoice date</span><Input type="date" value={value.tax_invoice_date} disabled={disabled} onChange={event => set({ tax_invoice_date: event.target.value })} /></label>{moneyInput('taxable_amount','Taxable value')}{moneyInput('cgst_amount','CGST')}{moneyInput('sgst_amount','SGST')}{moneyInput('igst_amount','IGST')}<p className="col-span-full text-xs text-muted-foreground">Total GST: Rs. {(Number(value.cgst_amount || 0)+Number(value.sgst_amount || 0)+Number(value.igst_amount || 0)).toFixed(2)} � Invoice total: Rs. {(Number(value.taxable_amount || 0)+Number(value.cgst_amount || 0)+Number(value.sgst_amount || 0)+Number(value.igst_amount || 0)).toFixed(2)}</p></div>}
      </>}
    </div>;
  };
  return <div className="space-y-3">
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
      <p className="text-sm text-muted-foreground">Review and correct the expense rows below. Enter a value for each vendor shown on the bills; any remaining amount posts to the expense category GL.</p>
      {editableDetails && <Button type="button" variant="outline" onClick={onSaveDetails} disabled={disabled || savingDetails || !detailsDirty}>
        {savingDetails ? 'Updating.' : 'Update Expense Details'}
      </Button>}
    </div>
    <div className="space-y-3 sm:hidden">{expenses.map((row, index) => {
      const draft = details(row);
      return <div key={row.id} className="space-y-2 rounded border border-border bg-card p-3 text-sm">
        {editableDetails ? <label className="block space-y-1"><span>Expense category</span><select aria-label={`Expense ${index + 1} category`} className="h-10 w-full rounded-md border border-input bg-background px-3" disabled={disabled} value={draft.category} onChange={event => onDetailChange?.(row.id, { category: event.target.value })}><option value="">Select category</option>{categoryOptions.map(category => <option key={category} value={category}>{category}</option>)}</select></label> : <p className="font-semibold">{row.category}</p>}
        {renderProjectCode ? renderProjectCode(row, index) : <p><span className="text-muted-foreground">Project code: </span>{row.projectCode || '-'}</p>}
        {editableDetails ? <>
          <label className="block space-y-1"><span>Expense date</span><Input aria-label={`Expense ${index + 1} date`} type="date" disabled={disabled} value={draft.claimDate} onChange={event => onDetailChange?.(row.id, { claimDate: event.target.value })} /></label>
          <label className="block space-y-1"><span>Description / remarks</span><Textarea aria-label={`Expense ${index + 1} description`} disabled={disabled} value={draft.description} onChange={event => onDetailChange?.(row.id, { description: event.target.value })} rows={2} /></label>
          <div className="grid grid-cols-2 gap-2">
            <label className="block space-y-1"><span>With bill (Rs.)</span><Input aria-label={`Expense ${index + 1} with bill`} type="number" min="0" step="0.01" disabled={disabled} value={draft.amountWithBill} onChange={event => onDetailChange?.(row.id, { amountWithBill: event.target.value })} /></label>
            <label className="block space-y-1"><span>Without bill (Rs.)</span><Input aria-label={`Expense ${index + 1} without bill`} type="number" min="0" step="0.01" disabled={disabled} value={draft.amountWithoutBill} onChange={event => onDetailChange?.(row.id, { amountWithoutBill: event.target.value })} /></label>
          </div>
        </> : <>
          <p><span className="text-muted-foreground">Claim date: </span>{row.claimDate || '-'}</p>
          <p className="whitespace-pre-wrap break-words"><span className="text-muted-foreground">Description / remarks: </span>{[row.description, row.remarks].filter(Boolean).join('\n') || '-'}</p>
          <p>With bill: Rs. {money(row.amountWithBill)} � Without bill: Rs. {money(row.amountWithoutBill)}</p>
        </>}
        <p className="text-xs text-muted-foreground">{bills(row)}</p>
        <p className="font-semibold">Submitted: Rs. {money(row.amount)}</p>
        <label className="block space-y-1"><span>Final approved amount (Rs.)</span>{input(row, index, true)}</label>
        {taxControls(row)}
      </div>;
    })}</div>
    <div className="hidden overflow-x-auto sm:block"><table className={`w-full border text-sm ${editableDetails ? 'min-w-[1400px]' : 'min-w-[1180px]'}`}>
      <thead><tr className="bg-muted">{['Category', 'Project code', 'Claim date', 'Description / remarks', 'With bill (Rs.)', 'Without bill (Rs.)', 'Bills', 'Submitted total (Rs.)', 'Final approved amount (Rs.)'].map(label => <th key={label} className="border p-2 text-left">{label}</th>)}</tr></thead>
      <tbody>{expenses.map((row, index) => {
        const draft = details(row);
        return <tr key={row.id}>
          <td className="min-w-44 border p-2">{editableDetails ? <select aria-label={`Expense ${index + 1} category`} className="h-10 w-full rounded-md border border-input bg-background px-2" disabled={disabled} value={draft.category} onChange={event => onDetailChange?.(row.id, { category: event.target.value })}><option value="">Select category</option>{categoryOptions.map(category => <option key={category} value={category}>{category}</option>)}</select> : row.category}</td>
          <td className="min-w-44 border p-2">{renderProjectCode ? renderProjectCode(row, index) : row.projectCode || '-'}</td>
          <td className="min-w-40 border p-2">{editableDetails ? <Input aria-label={`Expense ${index + 1} date`} type="date" disabled={disabled} value={draft.claimDate} onChange={event => onDetailChange?.(row.id, { claimDate: event.target.value })} /> : row.claimDate || '-'}</td>
          <td className="min-w-56 whitespace-pre-wrap break-words border p-2">{editableDetails ? <Textarea aria-label={`Expense ${index + 1} description`} disabled={disabled} value={draft.description} onChange={event => onDetailChange?.(row.id, { description: event.target.value })} rows={2} /> : [row.description, row.remarks].filter(Boolean).join('\n') || '-'}</td>
          <td className="min-w-36 border p-2 text-right">{editableDetails ? <Input aria-label={`Expense ${index + 1} with bill`} type="number" min="0" step="0.01" disabled={disabled} value={draft.amountWithBill} onChange={event => onDetailChange?.(row.id, { amountWithBill: event.target.value })} /> : money(row.amountWithBill)}</td>
          <td className="min-w-36 border p-2 text-right">{editableDetails ? <Input aria-label={`Expense ${index + 1} without bill`} type="number" min="0" step="0.01" disabled={disabled} value={draft.amountWithoutBill} onChange={event => onDetailChange?.(row.id, { amountWithoutBill: event.target.value })} /> : money(row.amountWithoutBill)}</td>
          <td className="border p-2 text-xs">{bills(row)}</td><td className="border p-2 text-right font-medium">{money(row.amount)}</td><td className="min-w-40 border p-2">{input(row, index)}{taxControls(row)}</td>
        </tr>;
      })}</tbody>
      <tfoot><tr className="bg-muted/50 font-semibold"><td colSpan={4} className="border p-2 text-right">TOTAL</td><td className="border p-2 text-right">{sum('amountWithBill')}</td><td className="border p-2 text-right">{sum('amountWithoutBill')}</td><td className="border p-2" /><td className="border p-2 text-right">{sum('amount')}</td><td className="border p-2 text-right">{total}</td></tr></tfoot>
    </table></div>
    <p className="text-right font-semibold">Final total approved (Rs.): <span aria-label="Final total approved">{total}</span></p>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </div>;
}
