import { attachmentLink } from '@/lib/private-files';
import { useState, useEffect, useMemo } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { useNavigate } from 'react-router-dom';
import { getClaimsHistory, getClaimById, getUsersDirectory, getCompanySettings } from '@/lib/claims-api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ResponsiveOverlay } from '@/components/ui/responsive-overlay';
import { History, RefreshCw, Eye, Filter, Download, FileText, Paperclip, Search, ChevronLeft, ChevronRight, ArrowUpDown, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import ClaimApprovalTimeline from '@/components/views/ClaimApprovalTimeline';
import ClaimDetailsOverview from '@/components/views/ClaimDetailsOverview';
import ClaimAttachmentsSection from '@/components/views/ClaimAttachmentsSection';
import { supabase } from '@/integrations/supabase/client';
import { exportClaimsCSV } from '@/lib/export-utils';
import { amountToWords } from '@/lib/amount-to-words';

function escapeHtml(value: unknown) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function statusBadge(status: string) {
  const normalized = status.toLowerCase();
  let className = 'border-orange-200 bg-orange-100 text-orange-800 hover:bg-orange-100 dark:border-orange-900 dark:bg-orange-950/50 dark:text-orange-300';
  let dotClassName = 'bg-orange-500';
  let label = status || 'Pending';

  if (normalized.includes('reject')) {
    className = 'border-red-200 bg-red-100 text-red-800 hover:bg-red-100 dark:border-red-900 dark:bg-red-950/50 dark:text-red-300';
    dotClassName = 'bg-red-500';
    label = 'Rejected';
  } else if (normalized === 'paid' || normalized === 'closed') {
    className = 'border-green-300 bg-green-100 text-green-900 hover:bg-green-100 dark:border-green-900 dark:bg-green-950/50 dark:text-green-300';
    dotClassName = 'bg-green-700';
    label = normalized === 'closed' ? 'Closed' : 'Paid';
  } else if (normalized.includes('accounts')) {
    className = 'border-emerald-200 bg-emerald-100 text-emerald-800 hover:bg-emerald-100 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-300';
    dotClassName = 'bg-emerald-500';
  } else if (normalized.includes('super admin') || normalized.includes('final')) {
    className = 'border-violet-200 bg-violet-100 text-violet-800 hover:bg-violet-100 dark:border-violet-900 dark:bg-violet-950/50 dark:text-violet-300';
    dotClassName = 'bg-violet-500';
  } else if (normalized.includes('manager')) {
    className = 'border-indigo-200 bg-indigo-100 text-indigo-800 hover:bg-indigo-100 dark:border-indigo-900 dark:bg-indigo-950/50 dark:text-indigo-300';
    dotClassName = 'bg-indigo-500';
  } else if (normalized.includes('admin verified') || normalized.includes('verified')) {
    className = 'border-sky-200 bg-sky-100 text-sky-800 hover:bg-sky-100 dark:border-sky-900 dark:bg-sky-950/50 dark:text-sky-300';
    dotClassName = 'bg-sky-500';
  } else if (normalized === 'draft') {
    className = 'border-slate-200 bg-slate-100 text-slate-700 hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300';
    dotClassName = 'bg-slate-400';
  }

  return (
    <Badge variant="outline" className={`gap-1.5 whitespace-nowrap px-2.5 py-1 text-xs font-semibold ${className}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${dotClassName}`} />
      {label}
    </Badge>
  );
}

function formatDate(date: string) {
  if (!date) return '';
  return new Date(date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

function resolveReportAssetUrl(url?: string | null) {
  const value = String(url || '').trim() || '/ipi-logo.jpg';
  if (/^(https?:|data:|blob:)/i.test(value)) return value;
  return new URL(value.startsWith('/') ? value : `/${value}`, window.location.origin).href;
}

function renderAttachmentLinks(fileIds?: string[]) {
  const ids = fileIds || [];
  if (ids.length === 0) return '<span class="muted">No bill</span>';
  return ids.map((fileId, index) => {
    const fileUrl = attachmentLink(fileId);
    const label = `Bill ${index + 1}`;
    return `<a href="${escapeHtml(fileUrl)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  }).join('<br>');
}

function generateClaimPDFHtml(claims: any[], companySettings: any, users: any[] = []) {
  const logoUrl = resolveReportAssetUrl(companySettings?.logo_url);
  const logo = `<div class="logo-frame"><img src="${escapeHtml(logoUrl)}" class="logo" onerror="this.style.display='none';this.parentElement.classList.add('logo-placeholder');this.parentElement.textContent='Logo';" /></div>`;
  const companyName = companySettings?.company_name || 'Company';
  const userMap = Object.fromEntries(users.map((entry) => [String(entry.email || '').toLowerCase(), entry]));
  const nonRejected = claims.filter((claim) => !claim.status.toLowerCase().includes('reject'));
  const rejectedAmount = claims.filter((claim) => claim.status.toLowerCase().includes('reject')).reduce((sum, claim) => sum + (claim.amount || 0), 0);
  const totalAmount = nonRejected.reduce((sum, claim) => sum + (claim.amount || 0), 0);
  const grandTotal = claims.reduce((sum, claim) => sum + (claim.amount || 0), 0);
  const groupedByUser = claims.reduce<Record<string, any[]>>((groups, claim) => {
    const key = String(claim.userEmail || claim.submittedBy || 'unknown').toLowerCase();
    if (!groups[key]) groups[key] = [];
    groups[key].push(claim);
    return groups;
  }, {});

  const claimSections = Object.entries(groupedByUser).map(([email, userClaims]) => {
    const firstClaim = userClaims[0];
    const submitter = userMap[email] || {};
    const signatureUrl = submitter.signatureUrl || submitter.signature_url || '';
    const userTotal = userClaims.reduce((sum, claim) => sum + (claim.amount || 0), 0);

    const sections = userClaims.map((claim) => {
      const expenseRows = (claim.expenses?.length ? claim.expenses : [{
        category: '-',
        projectCode: '-',
        claimDate: claim.date,
        description: '-',
        amountWithBill: claim.totalWithBill || 0,
        amountWithoutBill: claim.totalWithoutBill || 0,
        amount: claim.amount || 0,
      }]).map((expense: any) => `
        <tr>
          <td>${escapeHtml(expense.category)}</td>
          <td>${escapeHtml(expense.projectCode || '-')}</td>
          <td>${formatDate(expense.claimDate || claim.date)}</td>
          <td>${escapeHtml(expense.description || '-')}</td>
          <td class="text-right">Rs. ${(expense.amountWithBill ?? 0).toFixed(2)}</td>
          <td class="text-right">Rs. ${(expense.amountWithoutBill ?? 0).toFixed(2)}</td>
          <td>${renderAttachmentLinks(expense.attachmentIds)}</td>
          <td class="text-right">Rs. ${(expense.amount ?? 0).toFixed(2)}</td>
        </tr>
      `).join('');

      return `
        <section class="claim-block">
          <div class="claim-heading">
            <div>
              <h2>Claim ${escapeHtml(claim.claimId)}</h2>
              <p>${escapeHtml(claim.site)} | ${formatDate(claim.date)} | ${escapeHtml(claim.status)}</p>
            </div>
            <div class="claim-total">Rs. ${(claim.amount ?? 0).toFixed(2)}</div>
          </div>
          ${claim.rejectionReason ? `<div class="rejection"><strong>Rejection Reason:</strong> ${escapeHtml(claim.rejectionReason)}</div>` : ''}
          <table>
            <thead>
              <tr>
                <th>Category</th><th>Project Code</th><th>Date</th><th>Description</th>
                <th class="text-right">With Bill</th><th class="text-right">Without Bill</th><th>Bills</th><th class="text-right">Total</th>
              </tr>
            </thead>
            <tbody>
              ${expenseRows}
              <tr class="subtotal">
                <td colspan="4" class="text-right">Claim Total</td>
                <td class="text-right">Rs. ${(claim.totalWithBill ?? 0).toFixed(2)}</td>
                <td class="text-right">Rs. ${(claim.totalWithoutBill ?? 0).toFixed(2)}</td>
                <td>${renderAttachmentLinks(claim.fileIds)}</td>
                <td class="text-right">Rs. ${(claim.amount ?? 0).toFixed(2)}</td>
              </tr>
            </tbody>
          </table>
        </section>
      `;
    }).join('');

    return `
      <section class="user-block">
        <div class="user-heading">
          <div>
            <h2>${escapeHtml(firstClaim.submittedBy || email)}</h2>
            <p>${escapeHtml(firstClaim.userEmail || '')}</p>
          </div>
          <div class="user-total">${userClaims.length} claim${userClaims.length === 1 ? '' : 's'} | Rs. ${userTotal.toFixed(2)}</div>
        </div>
        ${sections}
        <div class="signature-row">
          <div></div>
          <div class="signature-box">
            <div class="signature-image">${signatureUrl ? `<img src="${escapeHtml(signatureUrl)}" />` : ''}</div>
            <div class="signature-line">Submitted User Signature</div>
            <div class="muted">${escapeHtml(firstClaim.submittedBy || '')}</div>
          </div>
        </div>
      </section>
    `;
  }).join('');

  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Claims Report - ${companyName}</title>
<style>
  body { font-family: Arial, sans-serif; padding: 22px; font-size: 11px; color:#111827; }
  table { width: 100%; border-collapse: collapse; margin-top: 8px; page-break-inside: avoid; }
  th, td { border: 1px solid #d1d5db; padding: 6px 8px; text-align: left; vertical-align: top; }
  th { background: #f5f5f5; font-weight: bold; }
  .text-right { text-align: right; }
  h1 { color: #4169e1; font-size: 18px; line-height:1.2; margin: 0; overflow-wrap:anywhere; }
  h2 { margin:0; font-size:13px; }
  .logo-frame { width:70px; min-height:58px; display:flex; align-items:center; justify-content:center; border:1px solid #e5e7eb; background:#fff; padding:4px; }
  .logo-placeholder { color:#9ca3af; font-size:10px; text-transform:uppercase; }
  a { color:#4169e1; text-decoration:none; }
  .logo { max-height:56px; max-width:64px; width:auto; height:auto; object-fit:contain; }
  .header { display: grid; grid-template-columns:78px minmax(0, 1fr); align-items: center; gap: 14px; border-bottom: 2px solid #4169e1; padding-bottom: 10px; margin-bottom: 14px; }
  .company-meta { min-width:0; }
  .meta-grid { display:grid; grid-template-columns:repeat(4, 1fr); gap:8px; margin:12px 0; }
  .meta-grid div { border:1px solid #e5e7eb; background:#f8fafc; padding:8px; border-radius:4px; }
  .user-block { margin-top:16px; page-break-inside: avoid; }
  .user-heading, .claim-heading { display:flex; align-items:flex-start; justify-content:space-between; gap:12px; background:#f8fafc; border:1px solid #e5e7eb; padding:8px 10px; }
  .claim-heading { margin-top:10px; background:#fff; }
  .claim-heading p, .user-heading p, .muted { margin:2px 0 0; color:#4b5563; font-size:10px; }
  .claim-total, .user-total { font-weight:700; text-align:right; white-space:nowrap; }
  .subtotal { font-weight:700; background:#f9fafb; }
  .summary { margin-top: 15px; font-size: 12px; }
  .rejected, .rejection { color: #dc2626; }
  .rejection { margin:8px 0; border:1px solid #fecaca; background:#fef2f2; padding:8px; }
  .signature-row { display:grid; grid-template-columns:1fr 220px; gap:20px; margin-top:20px; }
  .signature-box { text-align:center; }
  .signature-image { height:50px; display:flex; align-items:flex-end; justify-content:center; margin-bottom:5px; }
  .signature-image img { max-width:170px; max-height:46px; width:auto; height:auto; object-fit:contain; }
  .signature-line { border-top:1px solid #111827; padding-top:6px; font-weight:700; }
  @media print { body { padding: 0; } }
</style></head><body>
  <div class="header">
    ${logo}
    <div class="company-meta">
      <h1>${escapeHtml(companyName)}</h1>
      <p style="margin:2px 0;color:#666">Claims Report | Generated: ${new Date().toLocaleDateString('en-IN')}</p>
    </div>
  </div>
  <div class="meta-grid">
    <div><strong>Total Claims</strong><br>${claims.length}</div>
    <div><strong>Submitted Total</strong><br>Rs. ${grandTotal.toFixed(2)}</div>
    <div><strong>Net Payable</strong><br>Rs. ${totalAmount.toFixed(2)}</div>
    <div><strong>Rejected</strong><br>Rs. ${rejectedAmount.toFixed(2)}</div>
  </div>
  ${claimSections}
  <div class="summary">
    <p><strong>Total Claims:</strong> ${claims.length} | <strong>Total Amount:</strong> Rs. ${grandTotal.toFixed(2)}</p>
    ${rejectedAmount > 0 ? `<p class="rejected"><strong>Rejected Amount:</strong> Rs. ${rejectedAmount.toFixed(2)} | <strong>Net Amount (excl. rejected):</strong> Rs. ${totalAmount.toFixed(2)}</p>` : ''}
    <p><strong>Amount in Words:</strong> ${amountToWords(totalAmount)}</p>
  </div>
</body></html>`;
}

export default function ClaimHistoryView() {
  const { user, isAdmin } = useAuth();
  const navigate = useNavigate();
  const [claims, setClaims] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [selectedClaim, setSelectedClaim] = useState<any>(null);
  const [filters, setFilters] = useState({ userEmail: '', startDate: '', endDate: '' });
  const [users, setUsers] = useState<any[]>([]);
  const [companySettings, setCompanySettings] = useState<any>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [reportPreview, setReportPreview] = useState<{ url: string; title: string } | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [sortBy, setSortBy] = useState('newest');
  const [page, setPage] = useState(1);
  const pageSize = 10;
  const canViewUserColumn = isAdmin || user?.role === 'Manager' || user?.role === 'Accounts';
  const visibleUsers = user?.role === 'Manager'
    ? users.filter((u) => u.email === user.email || u.manager_email === user.email)
    : users;

  const statusOptions = useMemo(() => [...new Set(claims.map((claim) => String(claim.status || '')).filter(Boolean))].sort(), [claims]);
  const categoryOptions = useMemo(() => [...new Set(claims.flatMap((claim) => (claim.expenses || []).map((expense: any) => String(expense.category || '')).filter(Boolean)))].sort(), [claims]);

  const filteredClaims = useMemo(() => {
    const query = search.trim().toLowerCase();
    const result = claims.filter((claim) => {
      if (statusFilter !== 'all' && claim.status !== statusFilter) return false;
      if (categoryFilter !== 'all' && !(claim.expenses || []).some((expense: any) => expense.category === categoryFilter)) return false;
      if (!query) return true;

      return [
        claim.claimId,
        claim.submittedBy,
        claim.userEmail,
        claim.site,
        claim.customerName,
        claim.status,
        ...(claim.expenses || []).flatMap((expense: any) => [expense.category, expense.projectCode, expense.description]),
      ].some((value) => String(value || '').toLowerCase().includes(query));
    });

    return [...result].sort((a, b) => {
      if (sortBy === 'oldest') return new Date(a.date).getTime() - new Date(b.date).getTime();
      if (sortBy === 'amount-high') return (b.amount || 0) - (a.amount || 0);
      if (sortBy === 'amount-low') return (a.amount || 0) - (b.amount || 0);
      if (sortBy === 'claim-number') return String(a.claimId || '').localeCompare(String(b.claimId || ''), undefined, { numeric: true });
      return new Date(b.date).getTime() - new Date(a.date).getTime();
    });
  }, [claims, search, statusFilter, categoryFilter, sortBy]);

  const pageCount = Math.max(1, Math.ceil(filteredClaims.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  const paginatedClaims = filteredClaims.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const pageStart = filteredClaims.length === 0 ? 0 : (currentPage - 1) * pageSize + 1;
  const pageEnd = Math.min(currentPage * pageSize, filteredClaims.length);

  const loadHistory = async (activeFilters = filters) => {
    if (!user) return;
    setLoading(true);
    setLoadError('');
    try {
      const data = await getClaimsHistory(user.email, user.role, activeFilters.userEmail || activeFilters.startDate || activeFilters.endDate ? activeFilters : undefined);
      setClaims(data);
      setSelectedIds(new Set());
      setPage(1);
    } catch (e) {
      console.error(e);
      setClaims([]);
      setLoadError(e instanceof Error ? e.message : 'Unable to load claim history. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { loadHistory(); }, [user]);
  useEffect(() => {
    getUsersDirectory().then(setUsers);
    getCompanySettings().then(setCompanySettings);
  }, []);

  const viewClaim = async (claimId: string) => {
    const data = await getClaimById(claimId);
    setSelectedClaim(data);
  };

  const toggleSelect = (claimId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(claimId)) next.delete(claimId);
      else next.add(claimId);
      return next;
    });
  };

  const toggleSelectAll = () => {
    const pageIds = paginatedClaims.map((claim) => claim.claimId);
    const allPageSelected = pageIds.length > 0 && pageIds.every((id) => selectedIds.has(id));
    setSelectedIds((prev) => {
      const next = new Set(prev);
      pageIds.forEach((id) => allPageSelected ? next.delete(id) : next.add(id));
      return next;
    });
  };

  const getSelectedClaims = () => claims.filter((claim) => selectedIds.has(claim.claimId));

  const openReportPreview = (claimsForPdf?: any[], title = 'Claims Report') => {
    const target = claimsForPdf || filteredClaims;
    if (target.length === 0) return;
    const html = generateClaimPDFHtml(target, companySettings, users);
    const blob = new Blob([html], { type: 'text/html;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    setReportPreview((prev) => {
      if (prev?.url) URL.revokeObjectURL(prev.url);
      return { url, title };
    });
  };

  const selectedTotal = getSelectedClaims().reduce((sum, claim) => sum + (claim.amount || 0), 0);
  const hasLocalFilters = Boolean(search || statusFilter !== 'all' || categoryFilter !== 'all' || sortBy !== 'newest');
  const clearLocalFilters = () => {
    setSearch('');
    setStatusFilter('all');
    setCategoryFilter('all');
    setSortBy('newest');
    setPage(1);
  };

  const claimFooter = (
    <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
      {selectedClaim?.status?.toLowerCase().includes('reject') && selectedClaim?.userEmail?.toLowerCase() === user?.email?.toLowerCase() && (
        <Button onClick={() => navigate(`/submit?editClaim=${encodeURIComponent(selectedClaim.claimIdInternal || selectedClaim.claimId)}`)}>
          Edit & Resubmit
        </Button>
      )}
      <Button variant="outline" onClick={() => setSelectedClaim(null)}>Close</Button>
    </div>
  );

  const reportFooter = reportPreview ? (
    <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
      <Button variant="outline" asChild>
        <a href={reportPreview.url} target="_blank" rel="noopener noreferrer">Open</a>
      </Button>
      <Button
        variant="outline"
        onClick={() => {
          URL.revokeObjectURL(reportPreview.url);
          setReportPreview(null);
        }}
      >
        Close
      </Button>
    </div>
  ) : undefined;

  return (
    <div className="animate-in fade-in slide-in-from-bottom-4 space-y-3 duration-500">
      <div className="glass-card p-3">
        <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold"><Filter className="h-4 w-4" /> Filters</h3>
        <div className="grid grid-cols-1 gap-2 md:grid-cols-4">
          {canViewUserColumn && (
            <div>
              <Label className="text-xs">User</Label>
              <Select value={filters.userEmail} onValueChange={(value) => setFilters({ ...filters, userEmail: value === 'all' ? '' : value })}>
                <SelectTrigger><SelectValue placeholder="All users" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Users</SelectItem>
                  {visibleUsers.map((visibleUser) => (
                    <SelectItem key={visibleUser.email} value={visibleUser.email}>
                      {visibleUser.name || visibleUser.email}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <div>
            <Label className="text-xs">From Date</Label>
            <Input type="date" value={filters.startDate} onChange={e => setFilters({ ...filters, startDate: e.target.value })} />
          </div>
          <div>
            <Label className="text-xs">To Date</Label>
            <Input type="date" value={filters.endDate} onChange={e => setFilters({ ...filters, endDate: e.target.value })} />
          </div>
          <div className="flex items-end gap-2">
            <Button size="sm" onClick={() => void loadHistory(filters)}><Filter className="mr-1 h-4 w-4" /> Apply</Button>
            <Button size="sm" variant="outline" onClick={() => {
              const cleared = { userEmail: '', startDate: '', endDate: '' };
              setFilters(cleared);
              void loadHistory(cleared);
            }}>Reset</Button>
          </div>
        </div>
      </div>

      {selectedIds.size > 0 && (
        <div className="glass-card flex items-center justify-between border-l-4 border-l-primary p-3 animate-in fade-in duration-300">
          <div className="flex items-center gap-3">
            <Badge variant="secondary" className="text-sm">{selectedIds.size} selected</Badge>
            <span className="text-sm text-muted-foreground">Total: <strong className="text-foreground">Rs. {selectedTotal.toFixed(2)}</strong></span>
          </div>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => openReportPreview(getSelectedClaims(), 'Selected Claims Report')}>
              <FileText className="mr-1 h-4 w-4" /> Download Selected PDF
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setSelectedIds(new Set())}>Clear</Button>
          </div>
        </div>
      )}

      <div className="glass-card">
        <div className="flex flex-col justify-between gap-3 border-b border-border p-3 sm:flex-row sm:items-center sm:p-4">
          <div>
            <h2 className="flex items-center gap-2 font-bold"><History className="h-5 w-5" /> Claim History</h2>
            <p className="mt-1 text-xs text-muted-foreground">{filteredClaims.length} of {claims.length} claims</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => openReportPreview()} disabled={filteredClaims.length === 0} className="flex-1 sm:flex-none">
              <FileText className="h-4 w-4 sm:mr-1" />
              <span className="hidden sm:inline">PDF Report</span>
            </Button>
            <Button variant="outline" size="sm" onClick={() => exportClaimsCSV(filteredClaims)} disabled={filteredClaims.length === 0} className="flex-1 sm:flex-none">
              <Download className="h-4 w-4 sm:mr-1" />
              <span className="hidden sm:inline">Export CSV</span>
            </Button>
            <Button variant="outline" size="sm" onClick={() => void loadHistory()}>
              <RefreshCw className="h-4 w-4 sm:mr-1" />
              <span className="hidden sm:inline">Refresh</span>
            </Button>
          </div>
        </div>

        {loadError && (
          <div role="alert" className="m-3 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive sm:m-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>Claim history could not be loaded: {loadError}</span>
              <Button variant="outline" size="sm" onClick={() => void loadHistory()}>Try again</Button>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 gap-2 border-b border-border bg-muted/20 p-3 sm:grid-cols-2 lg:grid-cols-[minmax(240px,1fr)_180px_200px_180px_auto] sm:p-4">
          <div className="relative sm:col-span-2 lg:col-span-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(event) => { setSearch(event.target.value); setPage(1); }}
              placeholder="Search claim, employee, site, code..."
              className="pl-9"
            />
          </div>
          <Select value={statusFilter} onValueChange={(value) => { setStatusFilter(value); setPage(1); }}>
            <SelectTrigger><SelectValue placeholder="All statuses" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Statuses</SelectItem>
              {statusOptions.map((status) => <SelectItem key={status} value={status}>{status}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={categoryFilter} onValueChange={(value) => { setCategoryFilter(value); setPage(1); }}>
            <SelectTrigger><SelectValue placeholder="All categories" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Categories</SelectItem>
              {categoryOptions.map((category) => <SelectItem key={category} value={category}>{category}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={sortBy} onValueChange={(value) => { setSortBy(value); setPage(1); }}>
            <SelectTrigger><ArrowUpDown className="mr-2 h-4 w-4" /><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="newest">Newest First</SelectItem>
              <SelectItem value="oldest">Oldest First</SelectItem>
              <SelectItem value="amount-high">Amount: High to Low</SelectItem>
              <SelectItem value="amount-low">Amount: Low to High</SelectItem>
              <SelectItem value="claim-number">Claim Number</SelectItem>
            </SelectContent>
          </Select>
          {hasLocalFilters && (
            <Button variant="ghost" size="sm" onClick={clearLocalFilters} className="justify-self-start lg:justify-self-end">
              <X className="mr-1 h-4 w-4" /> Clear
            </Button>
          )}
        </div>

        <div className="block space-y-3 p-3 md:hidden">
          {loading ? (
            Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className="space-y-3 rounded-lg border border-border p-4">
                <Skeleton className="h-5 w-3/4" />
                <Skeleton className="h-4 w-1/2" />
                <Skeleton className="h-8 w-full" />
              </div>
            ))
          ) : filteredClaims.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border p-8 text-center text-muted-foreground">
              <Search className="mx-auto mb-2 h-8 w-8 opacity-50" />
              <p className="font-medium text-foreground">No matching claims</p>
              <p className="mt-1 text-xs">Try changing your search or filters.</p>
            </div>
          ) : paginatedClaims.map((claim) => (
            <div key={claim.claimId} className={`space-y-3 rounded-lg border border-border bg-card p-4 ${selectedIds.has(claim.claimId) ? 'ring-2 ring-primary' : ''}`}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <Checkbox
                      checked={selectedIds.has(claim.claimId)}
                      onCheckedChange={() => toggleSelect(claim.claimId)}
                    />
                    <p className="font-mono text-xs text-muted-foreground">{claim.claimId}</p>
                  </div>
                  <p className="mt-2 text-2xl font-bold text-primary">Rs. {claim.amount.toFixed(2)}</p>
                  <p className="text-sm text-muted-foreground">{claim.site}</p>
                  <p className="text-sm text-muted-foreground">{formatDate(claim.date)}</p>
                  {canViewUserColumn && <p className="text-xs text-muted-foreground">By: {claim.submittedBy}</p>}
                </div>
                {statusBadge(claim.status)}
              </div>
              <div className="grid grid-cols-2 gap-2 border-t border-border pt-3 text-sm">
                <div>
                  <p className="text-xs text-muted-foreground">With Bill</p>
                  <p className="font-medium">Rs. {(claim.totalWithBill ?? 0).toFixed(2)}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Without Bill</p>
                  <p className="font-medium">Rs. {(claim.totalWithoutBill ?? 0).toFixed(2)}</p>
                </div>
              </div>
              <div className="flex flex-wrap gap-2 border-t border-border pt-2">
                <Button variant="outline" size="sm" className="flex-1" onClick={() => viewClaim(claim.claimIdInternal)}>
                  <Eye className="mr-1 h-4 w-4" /> Details
                </Button>
                {claim.fileIds && claim.fileIds.length > 0 && (
                  <Button variant="outline" size="sm" className="flex-1" onClick={() => viewClaim(claim.claimIdInternal)}>
                    <Paperclip className="mr-1 h-4 w-4 text-primary" /> Attachments ({claim.fileIds.length})
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>

        <div className="hidden overflow-x-auto md:block">
          <table className="w-full text-sm">
            <thead className="sticky top-0 z-10 bg-muted shadow-sm">
              <tr className="bg-muted/50">
                <th className="w-10 p-3">
                  <Checkbox
                    checked={paginatedClaims.length > 0 && paginatedClaims.every((claim) => selectedIds.has(claim.claimId))}
                    onCheckedChange={toggleSelectAll}
                  />
                </th>
                <th className="p-3 text-left font-semibold">ID</th>
                <th className="p-3 text-left font-semibold">Date</th>
                {canViewUserColumn && <th className="p-3 text-left font-semibold">User</th>}
                <th className="p-3 text-left font-semibold">Site</th>
                <th className="p-3 text-right font-semibold">With Bill</th>
                <th className="p-3 text-right font-semibold">Without Bill</th>
                <th className="p-3 text-right font-semibold">Total</th>
                <th className="p-3 text-center font-semibold">Status</th>
                <th className="p-3 text-center font-semibold">Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                Array.from({ length: 4 }).map((_, i) => (
                  <tr key={i} className="border-b border-border">
                    {Array.from({ length: canViewUserColumn ? 10 : 9 }).map((__, j) => (
                      <td key={j} className="p-3"><Skeleton className="h-4 w-full" /></td>
                    ))}
                  </tr>
                ))
              ) : filteredClaims.length === 0 ? (
                <tr><td colSpan={canViewUserColumn ? 10 : 9} className="p-8 text-center text-muted-foreground">No claims found</td></tr>
              ) : paginatedClaims.map((claim) => (
                <tr key={claim.claimId} className={`border-b border-border transition-colors hover:bg-muted/30 ${selectedIds.has(claim.claimId) ? 'bg-primary/5' : ''}`}>
                  <td className="p-3">
                    <Checkbox
                      checked={selectedIds.has(claim.claimId)}
                      onCheckedChange={() => toggleSelect(claim.claimId)}
                    />
                  </td>
                  <td className="p-3 font-mono text-xs">{claim.claimId}</td>
                  <td className="p-3">{formatDate(claim.date)}</td>
                  {canViewUserColumn && <td className="p-3">{claim.submittedBy}</td>}
                  <td className="p-3">{claim.site}</td>
                  <td className="p-3 text-right">Rs. {(claim.totalWithBill ?? 0).toFixed(2)}</td>
                  <td className="p-3 text-right">Rs. {(claim.totalWithoutBill ?? 0).toFixed(2)}</td>
                  <td className="p-3 text-right text-base font-bold">Rs. {claim.amount.toFixed(2)}</td>
                  <td className="p-3 text-center">{statusBadge(claim.status)}</td>
                  <td className="space-x-1 p-3 text-center">
                    <Button variant="ghost" size="sm" onClick={() => viewClaim(claim.claimIdInternal)} title="View Details">
                      <Eye className="h-4 w-4" />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {!loading && filteredClaims.length > 0 && (
          <div className="flex flex-col gap-3 border-t border-border bg-muted/10 px-3 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-4">
            <p className="text-xs text-muted-foreground">
              Showing <span className="font-semibold text-foreground">{pageStart}-{pageEnd}</span> of <span className="font-semibold text-foreground">{filteredClaims.length}</span>
            </p>
            <div className="flex items-center justify-between gap-2 sm:justify-end">
              <Button
                variant="outline"
                size="sm"
                disabled={currentPage <= 1}
                onClick={() => setPage((value) => Math.max(1, value - 1))}
              >
                <ChevronLeft className="mr-1 h-4 w-4" /> Previous
              </Button>
              <span className="min-w-20 text-center text-xs font-medium">Page {currentPage} of {pageCount}</span>
              <Button
                variant="outline"
                size="sm"
                disabled={currentPage >= pageCount}
                onClick={() => setPage((value) => Math.min(pageCount, value + 1))}
              >
                Next <ChevronRight className="ml-1 h-4 w-4" />
              </Button>
            </div>
          </div>
        )}
      </div>

      <ResponsiveOverlay
        open={!!selectedClaim}
        onOpenChange={(open) => {
          if (!open) setSelectedClaim(null);
        }}
        title={`Claim Details - ${selectedClaim?.claimId || ''}`}
        desktopClassName="max-w-7xl"
        mobileClassName="max-h-[94svh]"
        bodyClassName="max-h-[75vh] overflow-y-auto"
        footer={selectedClaim ? claimFooter : undefined}
      >
        {selectedClaim && (
          <div className="space-y-4">
            <ClaimDetailsOverview claim={selectedClaim} />

            <ClaimApprovalTimeline claim={selectedClaim} />

            <ClaimAttachmentsSection claim={selectedClaim} />

            <h4 className="text-sm font-semibold sm:text-base">Expenses</h4>

            <div className="block space-y-2 sm:hidden">
              {selectedClaim.expenses?.map((expense: any, i: number) => (
                <div key={i} className="space-y-1 rounded border border-border bg-card p-3 text-sm">
                  <div className="flex justify-between gap-4"><span className="shrink-0 text-muted-foreground">Category</span><span className="min-w-0 max-w-[65%] break-words text-right font-medium">{expense.category}</span></div>
                  {expense.projectCode && <div className="flex justify-between gap-4"><span className="shrink-0 text-muted-foreground">Code</span><span className="min-w-0 max-w-[65%] break-words text-right">{expense.projectCode}</span></div>}
                  {expense.claimDate && <div className="flex justify-between gap-4"><span className="shrink-0 text-muted-foreground">Date</span><span className="min-w-0 text-right">{formatDate(expense.claimDate)}</span></div>}
                  {expense.description && <div className="flex justify-between gap-4"><span className="shrink-0 text-muted-foreground">Desc</span><span className="min-w-0 max-w-[65%] break-words text-right">{expense.description}</span></div>}
                  {expense.attachmentIds?.length > 0 && (
                    <div className="mt-2 border-t border-border pt-2">
                      <span className="text-muted-foreground">Bills</span>
                      <p className="mt-1 text-xs font-medium text-primary">{expense.attachmentIds.length} file(s) shown in Attachments above</p>
                    </div>
                  )}
                  <div className="mt-1 flex justify-between border-t border-border pt-1">
                    <span className="text-muted-foreground">Total</span>
                    <span className="font-bold text-primary">Rs. {(expense.amount ?? 0).toFixed(2)}</span>
                  </div>
                </div>
              ))}
            </div>

            <div className="hidden overflow-x-auto sm:block">
              <table className="w-full min-w-[1180px] table-fixed border text-sm">
                <thead>
                  <tr className="bg-muted">
                    <th className="w-[13%] border p-2 text-left">Category</th>
                    <th className="w-[11%] border p-2 text-left">Code</th>
                    <th className="w-[11%] border p-2 text-left whitespace-nowrap">Date</th>
                    <th className="w-[20%] border p-2 text-left">Description</th>
                    <th className="w-[12%] border p-2 text-right whitespace-nowrap">With Bill (Rs.)</th>
                    <th className="w-[15%] border p-2 text-right whitespace-nowrap">Without Bill (Rs.)</th>
                    <th className="w-[7%] border p-2 text-center whitespace-nowrap">Bills</th>
                    <th className="w-[11%] border p-2 text-right whitespace-nowrap">Total (Rs.)</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedClaim.expenses?.map((expense: any, i: number) => (
                    <tr key={i} className="border-t">
                      <td className="break-words border p-2">{expense.category}</td>
                      <td className="break-words border p-2">{expense.projectCode}</td>
                      <td className="border p-2 whitespace-nowrap">{expense.claimDate ? formatDate(expense.claimDate) : ''}</td>
                      <td className="break-words border p-2">{expense.description}</td>
                      <td className="whitespace-nowrap border p-2 text-right tabular-nums">Rs. {(expense.amountWithBill ?? 0).toFixed(2)}</td>
                      <td className="whitespace-nowrap border p-2 text-right tabular-nums">Rs. {(expense.amountWithoutBill ?? 0).toFixed(2)}</td>
                      <td className="border p-2 text-center">
                        {expense.attachmentIds?.length > 0 ? (
                          <span className="text-xs font-medium text-primary">{expense.attachmentIds.length} file(s)</span>
                        ) : (
                          <span className="text-xs text-muted-foreground">No bill</span>
                        )}
                      </td>
                      <td className="whitespace-nowrap border p-2 text-right font-medium tabular-nums">Rs. {(expense.amount ?? 0).toFixed(2)}</td>
                    </tr>
                  ))}
                  <tr className="bg-muted/50 font-bold">
                    <td colSpan={4} className="border p-2 text-right">TOTAL</td>
                    <td className="whitespace-nowrap border p-2 text-right tabular-nums">Rs. {(selectedClaim.totalWithBill ?? 0).toFixed(2)}</td>
                    <td className="whitespace-nowrap border p-2 text-right tabular-nums">Rs. {(selectedClaim.totalWithoutBill ?? 0).toFixed(2)}</td>
                    <td className="border p-2"></td>
                    <td className="whitespace-nowrap border p-2 text-right tabular-nums">Rs. {(selectedClaim.amount ?? 0).toFixed(2)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        )}
      </ResponsiveOverlay>

      <ResponsiveOverlay
        open={!!reportPreview}
        onOpenChange={(open) => {
          if (!open && reportPreview?.url) URL.revokeObjectURL(reportPreview.url);
          if (!open) setReportPreview(null);
        }}
        title={reportPreview?.title || 'Claims Report'}
        desktopClassName="max-w-7xl"
        mobileClassName="max-h-[94svh]"
        bodyClassName="space-y-4"
        footer={reportFooter}
      >
        {reportPreview && (
          <iframe src={reportPreview.url} className="h-[65vh] w-full rounded border" title={reportPreview.title} />
        )}
      </ResponsiveOverlay>
    </div>
  );
}
