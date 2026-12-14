import { useEffect, useMemo, useState } from 'react';
import { Download, ReceiptText } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ResponsiveOverlay } from '@/components/ui/responsive-overlay';
import ClaimDetailsOverview from '@/components/views/ClaimDetailsOverview';
import ClaimAttachmentsSection from '@/components/views/ClaimAttachmentsSection';
import { getClaimById } from '@/lib/claims-api';
import { getTaxInvoiceRegister, type TaxInvoiceRow } from '@/lib/tax-invoice-register';

const columns = [
  ['claimNumber', 'Claim'], ['employee', 'Employee'], ['employeeEmail', 'Employee email'],
  ['project', 'Project'], ['category', 'Expense category'], ['vendor', 'Vendor'],
  ['vendorCode', 'SAP vendor code'], ['invoiceNumber', 'Invoice number'], ['invoiceDate', 'Invoice date'],
  ['verifiedDate', 'Accounts verification date'], ['amount', 'Invoice amount (INR)'],
  ['taxable', 'Taxable value'], ['cgst', 'CGST'], ['sgst', 'SGST'], ['igst', 'IGST'],
] as const;
const fields = [
  ['employee', 'Employee', 'Name or email', 'text'],
  ['vendor', 'Vendor', 'Name or SAP code', 'text'],
  ['reference', 'Invoice or claim', 'Invoice no. or CLM-…', 'text'],
  ['from', 'Invoice from', '', 'date'],
  ['to', 'Invoice to', '', 'date'],
] as const;
const emptyFilters = { employee: '', vendor: '', reference: '', from: '', to: '' };
const currency = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
const money = (value: number | null) => value == null ? '—' : currency.format(value);
const matches = (value: string, search: string) => value.toLowerCase().includes(search.trim().toLowerCase());
const pageSize = 20;

export default function TaxInvoiceRegister({ previewRows }: { previewRows?: TaxInvoiceRow[] }) {
  const [rows, setRows] = useState(previewRows || []);
  const [filters, setFilters] = useState(emptyFilters);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(!previewRows);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [selected, setSelected] = useState<TaxInvoiceRow | null>(null);
  const [claim, setClaim] = useState<Awaited<ReturnType<typeof getClaimById>>>(null);
  const [claimError, setClaimError] = useState('');

  useEffect(() => {
    if (previewRows) return;
    let active = true;
    setLoading(true);
    setError('');
    getTaxInvoiceRegister().then(data => { if (active) setRows(data); })
      .catch(problem => { if (active) setError(problem instanceof Error ? problem.message : 'Could not load the register.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [previewRows, reload]);

  useEffect(() => {
    if (!selected || previewRows) return;
    let active = true;
    getClaimById(selected.claimId).then(data => {
      if (active && data) setClaim(data);
      else if (active) setClaimError('Claim details are unavailable.');
    }).catch(() => { if (active) setClaimError('Could not open the claim.'); });
    return () => { active = false; };
  }, [selected, previewRows]);

  const filtered = useMemo(() => rows.filter(row => (
    matches(`${row.employee} ${row.employeeEmail}`, filters.employee)
    && matches(`${row.vendor} ${row.vendorCode}`, filters.vendor)
    && matches(`${row.invoiceNumber} ${row.claimNumber}`, filters.reference)
    && (!filters.from || (row.invoiceDate && row.invoiceDate >= filters.from))
    && (!filters.to || (row.invoiceDate && row.invoiceDate <= filters.to))
  )), [rows, filters]);
  const total = filtered.reduce((sum, row) => sum + Math.round((row.amount ?? 0) * 100), 0) / 100;
  const pageCount = Math.ceil(filtered.length / pageSize);

  const openInvoice = (row: TaxInvoiceRow) => {
    setClaim(null);
    setClaimError('');
    setSelected(row);
  };
  const downloadExcel = async () => {
    try {
      const XLSX = await import('xlsx');
      const sheet = XLSX.utils.aoa_to_sheet([
        columns.map(([, label]) => label),
        ...filtered.map(row => columns.map(([key]) => row[key] ?? '')),
      ]);
      sheet['!cols'] = columns.map(([, label]) => ({ wch: Math.max(18, label.length + 4) }));
      const book = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(book, sheet, 'Tax invoices');
      XLSX.writeFile(book, 'Tax-Invoice-Register.xlsx');
    } catch {
      toast.error('Could not export the register.');
    }
  };

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-xl font-semibold"><ReceiptText className="h-5 w-5 text-primary" />Tax Invoice Register</h2>
          <p className="mt-1 text-sm text-muted-foreground">Invoices recorded during Accounts Verification.</p>
        </div>
        <Button variant="outline" disabled={loading || !!error || !filtered.length} onClick={() => void downloadExcel()}>
          <Download className="mr-2 h-4 w-4" />Export Excel
        </Button>
      </div>
      <div className="grid gap-3 rounded-xl border bg-card p-4 sm:grid-cols-2 lg:grid-cols-5">
        {fields.map(([key, label, placeholder, type]) => (
          <label key={key} className="space-y-1 text-sm">
            <span>{label}</span>
            <Input type={type} placeholder={placeholder} value={filters[key]} onChange={event => {
              setFilters(previous => ({ ...previous, [key]: event.target.value }));
              setPage(0);
            }} />
          </label>
        ))}
        {Object.values(filters).some(Boolean) && <Button variant="ghost" size="sm" className="justify-self-start" onClick={() => { setFilters(emptyFilters); setPage(0); }}>Clear filters</Button>}
      </div>
      {loading ? <p role="status" className="rounded-xl border p-5 text-sm text-muted-foreground">Loading verified invoices…</p>
        : error ? <div className="rounded-xl border p-4"><p role="alert" className="mb-2 text-sm text-destructive">{error}</p><Button variant="outline" onClick={() => setReload(value => value + 1)}>Retry</Button></div>
        : <div className="overflow-hidden rounded-xl border bg-card">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3 text-sm">
            <span>{filtered.length} invoice {filtered.length === 1 ? 'record' : 'records'}</span>
            <span className="font-semibold">Invoice total {money(total)}</span>
          </div>
          {filtered.length ? <div className="overflow-x-auto">
            <table className="w-full min-w-[1000px] text-left text-sm">
              <thead className="bg-muted/55 text-xs text-muted-foreground"><tr>
                {['Invoice / date', 'Employee / claim', 'Vendor / SAP code', 'Project / category', 'Invoice amount', 'GST breakdown'].map(title => <th key={title} scope="col" className="px-4 py-3 font-medium">{title}</th>)}
              </tr></thead>
              <tbody>{filtered.slice(page * pageSize, (page + 1) * pageSize).map(row => (
                <tr key={row.id} className="border-t align-top hover:bg-muted/35">
                  <td className="px-4 py-3"><button type="button" className="font-semibold text-primary underline-offset-4 hover:underline" onClick={() => openInvoice(row)}>{row.invoiceNumber || 'View invoice'}</button><p className="text-xs text-muted-foreground">{row.invoiceDate || 'Date unavailable'}</p></td>
                  <td className="px-4 py-3">{row.employee}<p className="text-xs text-muted-foreground">{row.claimNumber}</p></td>
                  <td className="px-4 py-3">{row.vendor}<p className="text-xs text-muted-foreground">{row.vendorCode || '—'}</p></td>
                  <td className="px-4 py-3">{row.project}<p className="text-xs text-muted-foreground">{row.category}</p></td>
                  <td className="whitespace-nowrap px-4 py-3 font-medium">{money(row.amount)}</td>
                  <td className="px-4 py-3 text-xs">{row.taxable != null ? <><p>Taxable {money(row.taxable)}</p><p>CGST {money(row.cgst)} · SGST {money(row.sgst)} · IGST {money(row.igst)}</p></> : '—'}</td>
                </tr>
              ))}</tbody>
            </table>
          </div> : <p className="px-4 py-8 text-sm text-muted-foreground">No invoice records match these filters.</p>}
          {pageCount > 1 && <div className="flex items-center justify-end gap-3 border-t p-3 text-sm">
            <Button size="sm" variant="outline" disabled={!page} onClick={() => setPage(page - 1)}>Previous</Button>
            <span>{page + 1} / {pageCount}</span>
            <Button size="sm" variant="outline" disabled={page + 1 >= pageCount} onClick={() => setPage(page + 1)}>Next</Button>
          </div>}
        </div>}
      <ResponsiveOverlay
        open={!!selected}
        onOpenChange={open => { if (!open) setSelected(null); }}
        title={selected ? `${selected.claimNumber} · ${selected.invoiceNumber || 'Tax invoice'}` : 'Tax invoice'}
        description="Invoice details and supporting claim documents"
        desktopClassName="flex max-h-[94svh] w-[calc(100vw-2rem)] max-w-7xl flex-col overflow-hidden"
        mobileClassName="max-h-[96svh]"
        bodyClassName="min-h-0 overflow-y-auto overscroll-contain md:pr-2"
      >
        {selected && <div className="space-y-4">
          <dl className="grid grid-cols-2 gap-3 rounded-lg border p-4 text-sm">
            <div><dt className="text-muted-foreground">Employee</dt><dd>{selected.employee}</dd></div>
            <div><dt className="text-muted-foreground">Vendor</dt><dd>{selected.vendor}</dd></div>
            <div><dt className="text-muted-foreground">Invoice date</dt><dd>{selected.invoiceDate || '—'}</dd></div>
            <div><dt className="text-muted-foreground">Invoice amount</dt><dd>{money(selected.amount)}</dd></div>
          </dl>
          {previewRows ? <p className="text-sm text-muted-foreground">Sample invoice for local preview.</p>
            : claimError ? <p role="alert" className="text-sm text-destructive">{claimError}</p>
              : claim ? <><ClaimDetailsOverview claim={claim} /><ClaimAttachmentsSection claim={claim} /></>
                : <p role="status" className="text-sm text-muted-foreground">Loading claim…</p>}
        </div>}
      </ResponsiveOverlay>
    </section>
  );
}
