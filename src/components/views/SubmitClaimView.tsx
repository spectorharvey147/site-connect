import { useState, useEffect, useRef } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { useSearchParams, useNavigate } from 'react-router-dom';
import { submitClaim, resubmitRejectedClaim, getDropdownOptions, getCurrentBalance, getClaimById, getUsersDirectory, ProjectCodeOption, validateClaimSubmissionRules } from '@/lib/claims-api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ChevronDown, ChevronRight, PlusCircle, Trash2, Send, Loader2, ClipboardCheck, CircleCheck, CircleAlert, Save } from 'lucide-react';
import { toast } from 'sonner';
import FileUpload, { FileUploadHandle } from '@/components/views/FileUpload';
import RupeeIcon from '@/components/icons/RupeeIcon';
import AttachmentPreview from '@/components/views/AttachmentPreview';
import { localIsoDate } from '@/lib/claim-validation';
import { getProjectWorks, resolveClaimWork, type ProjectWork } from '@/lib/accounting-api';
import { supabase } from '@/integrations/supabase/client';
import { sha256ContentFingerprint } from '@/lib/claim-attachments';
import { deleteClaimDraft, readClaimDraft, saveClaimDraft } from '@/lib/claim-drafts';

interface ExpenseRow {
  id: string;
  category: string;
  projectCode: string;
  claimDate: string;
  description: string;
  amountWithBill: number;
  amountWithoutBill: number;
  attachmentIds: string[];
}

interface ClaimDraft {
  site: string;
  workId: string;
  customerName: string;
  tempClaimId: string;
  expenses: ExpenseRow[];
  rowFiles: Record<string, File[]>;
  generalFiles: File[];
  existingFileIds: string[];
  activeExpenseId: string;
}

function emptyExpenseRow(): ExpenseRow {
  return {
    id: crypto.randomUUID(),
    category: '',
    projectCode: '',
    claimDate: '',
    description: '',
    amountWithBill: 0,
    amountWithoutBill: 0,
    attachmentIds: [],
  };
}

function parseAmountInput(value: string) {
  const normalized = value.replace(/[^0-9.]/g, '');
  const parsed = parseFloat(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
}

export default function SubmitClaimView() {
  const { user } = useAuth();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const fileUploadRef = useRef<FileUploadHandle>(null);
  const mobileRowFileUploadRefs = useRef<Record<string, FileUploadHandle | null>>({});
  const desktopRowFileUploadRefs = useRef<Record<string, FileUploadHandle | null>>({});
  const expenseCardRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const pendingExpenseFocusRef = useRef<string | null>(null);
  const [site, setSite] = useState('');
  const [workId, setWorkId] = useState('');
  const [works, setWorks] = useState<ProjectWork[]>([]);
  const [workError, setWorkError] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [expenses, setExpenses] = useState<ExpenseRow[]>([emptyExpenseRow()]);
  const [activeExpenseId, setActiveExpenseId] = useState(() => expenses[0]?.id || '');
  const [loading, setLoading] = useState(false);
  const [dropdown, setDropdown] = useState<any>({ projects: [], categories: [], projectCodes: [], byProject: {} });
  const [users, setUsers] = useState<any[]>([]);
  const [tempClaimId, setTempClaimId] = useState(() => 'C-' + Date.now());
  const [balance, setBalance] = useState<number | null>(null);
  const [fileUploadKey, setFileUploadKey] = useState(0);
  const [editingClaim, setEditingClaim] = useState<any>(null);
  const [existingFileIds, setExistingFileIds] = useState<string[]>([]);
  const [savingDraft, setSavingDraft] = useState(false);
  const [restoredDraft, setRestoredDraft] = useState<ClaimDraft>();
  const [draftLoadedKey, setDraftLoadedKey] = useState('');
  const [restoreMobile, setRestoreMobile] = useState(false);
  const editClaimId = searchParams.get('editClaim');
  const draftKey = user ? JSON.stringify([user.email.trim().toLowerCase(), editClaimId]) : '';
  const draftLoading = Boolean(draftKey && draftLoadedKey !== draftKey);
  const today = localIsoDate();

  const uniqueFileIds = (fileIds: string[]) => [...new Set(fileIds.map((fileId) => String(fileId || '').trim()).filter(Boolean))];

  useEffect(() => {
    getDropdownOptions().then(setDropdown);
    getProjectWorks().then(setWorks).catch(error => setWorkError(error.message));
    getUsersDirectory().then(setUsers).catch(() => setUsers([]));
    if (user) getCurrentBalance(user.email).then(setBalance);
  }, [user]);

  useEffect(() => {
    if (!user || !editClaimId) return;
    let cancelled = false;
    setLoading(true);
    getClaimById(editClaimId)
      .then((claim) => {
        if (cancelled) return;
        if (!claim) {
          toast.error('Claim not found');
          navigate('/history');
          return;
        }
        if (claim.userEmail?.toLowerCase() !== user.email.toLowerCase() || !claim.status?.toLowerCase().includes('reject')) {
          toast.error('Only your rejected claims can be edited and resubmitted');
          navigate('/history');
          return;
        }

        const rows = claim.expenses?.length
          ? claim.expenses.map((expense: any) => ({
              id: crypto.randomUUID(),
              category: expense.category || '',
              projectCode: expense.projectCode || '',
              claimDate: expense.claimDate || '',
              description: expense.description || '',
              amountWithBill: expense.amountWithBill || 0,
              amountWithoutBill: expense.amountWithoutBill || 0,
              attachmentIds: expense.attachmentIds || [],
            }))
          : [emptyExpenseRow()];
        const rowAttachmentIds = new Set(rows.flatMap((row) => row.attachmentIds || []));
        setEditingClaim(claim);
        setSite(claim.site || '');
        setWorkId(claim.workId || '');
        setCustomerName(claim.customerName || '');
        setExpenses(rows);
        setActiveExpenseId(rows[0]?.id || '');
        setExistingFileIds((claim.fileIds || []).filter((fileId: string) => !rowAttachmentIds.has(fileId)));
        setTempClaimId(`C-${Date.now()}`);
      })
      .catch((error) => {
        toast.error(error.message || 'Could not load claim for editing');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [editClaimId, navigate, user]);

  useEffect(() => {
    if (!draftKey || (editClaimId && (!editingClaim || loading))) return;
    if (draftLoadedKey === draftKey) return;
    let cancelled = false;
    readClaimDraft<ClaimDraft>(draftKey).then((draft) => {
      if (cancelled || !draft) return;
      setRestoredDraft(draft);
      setRestoreMobile(window.matchMedia('(max-width: 767px)').matches);
      setSite(draft.site);
      setWorkId(draft.workId);
      setCustomerName(draft.customerName);
      setExpenses(draft.expenses);
      setActiveExpenseId(draft.activeExpenseId);
      setTempClaimId(draft.tempClaimId);
      setExistingFileIds(draft.existingFileIds);
      setFileUploadKey((previous) => previous + 1);
      toast.info('Draft restored from this device.');
    }).catch(() => {
      if (!cancelled) toast.error('Could not load the saved draft.');
    }).finally(() => {
      if (!cancelled) setDraftLoadedKey(draftKey);
    });
    return () => { cancelled = true; };
  }, [draftKey, draftLoadedKey, editClaimId, editingClaim, loading]);

  const selectedProject = dropdown.projects.find((project: any) => project.name === site);
  const projectWorks = works.filter(w => w.active && w.project_id === selectedProject?.id);
  const selectedWork = projectWorks.find(w => w.id === workId);
  const assignedManager = selectedWork?.manager_email || selectedProject?.defaultManagerEmail || '';
  const assignedManagerUser = users.find((entry) => String(entry.email || '').toLowerCase() === assignedManager.toLowerCase());
  const assignedManagerLabel = selectedWork
    ? assignedManager
      ? (assignedManagerUser?.name || assignedManager)
      : 'No manager assigned - manager stage will be skipped'
    : '';
  const projectCustomers = selectedProject?.customerNames || [];

  const getFilteredProjectCodes = (category: string) => {
    if (!site || !category) return [];

    const matchingCategory = category.trim().toLowerCase();
    const matchingCustomer = customerName.trim().toLowerCase();
    const scopedCodes = [...(dropdown.byProject?.[site] || []), ...(dropdown.byProject?.[''] || [])] as ProjectCodeOption[];
    const unique = new Map<string, ProjectCodeOption>();

    scopedCodes.forEach((code) => {
      const isAllowed = code.allowsAllCategories
        || code.expenseCategories.some((item) => item.trim().toLowerCase() === matchingCategory);
      const isCustomerAllowed = !code.customerNames?.length
        || !matchingCustomer
        || code.customerNames.some((item) => item.trim().toLowerCase() === matchingCustomer);

      if (isAllowed && isCustomerAllowed) {
        unique.set(`${code.project}|${code.code}`, code);
      }
    });

    return [...unique.values()];
  };

  const resolveExpenseCustomerName = (projectCode: string) => {
    const matchingCode = (dropdown.projectCodes || []).find((code: ProjectCodeOption) =>
      code.code === projectCode && (!code.project || code.project === site)
    );
    if (matchingCode?.customerNames?.length === 1) return matchingCode.customerNames[0];
    if (customerName.trim()) return customerName.trim();
    if (projectCustomers.length === 1) return projectCustomers[0];
    return '';
  };

  const addRow = () => {
    const nextRow = emptyExpenseRow();
    pendingExpenseFocusRef.current = nextRow.id;
    setExpenses((prev) => [...prev, nextRow]);
    setActiveExpenseId(nextRow.id);
  };

  const removeRow = (id: string) => {
    if (expenses.length <= 1) return;
    const removedIndex = expenses.findIndex((expense) => expense.id === id);
    const nextExpenses = expenses.filter((expense) => expense.id !== id);
    setExpenses(nextExpenses);
    if (activeExpenseId === id) {
      setActiveExpenseId(nextExpenses[Math.max(0, removedIndex - 1)]?.id || nextExpenses[0]?.id || '');
    }
  };

  const updateRow = (id: string, field: keyof ExpenseRow, value: string | number) => {
    setExpenses((prev) => prev.map((expense) => {
      if (expense.id !== id) return expense;

      const nextExpense = { ...expense, [field]: value };
      if (field === 'category') {
        const availableCodes = getFilteredProjectCodes(String(value));
        const isCurrentCodeValid = availableCodes.some((code) => code.code === expense.projectCode);
        if (!isCurrentCodeValid) nextExpense.projectCode = '';
      }

      return nextExpense;
    }));
  };

  const totalWithBill = expenses.reduce((sum, expense) => sum + (expense.amountWithBill || 0), 0);
  const totalWithoutBill = expenses.reduce((sum, expense) => sum + (expense.amountWithoutBill || 0), 0);
  const grandTotal = totalWithBill + totalWithoutBill;
  const completeExpenseRows = expenses.filter((expense) => (
    expense.category
    && expense.projectCode
    && ((expense.amountWithBill || 0) > 0 || (expense.amountWithoutBill || 0) > 0)
  )).length;
  const requiredBillRows = expenses.filter((expense) => (expense.amountWithBill || 0) > 0).length;
  const claimDetailsReady = Boolean(site && selectedWork) && completeExpenseRows === expenses.length && grandTotal > 0;

  const changeCustomer = (nextCustomer: string) => {
    setCustomerName(nextCustomer);
    setExpenses((prev) => prev.map((expense) => ({ ...expense, projectCode: '' })));
  };

  const changeSite = (nextSite: string) => {
    setSite(nextSite);
    setWorkId('');
    const customers = dropdown.projects.find((project: any) => project.name === nextSite)?.customerNames || [];
    changeCustomer(customers.length === 1 ? customers[0] : '');
  };

  useEffect(() => {
    const focusId = pendingExpenseFocusRef.current;
    if (!focusId) return;

    expenseCardRefs.current[focusId]?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    pendingExpenseFocusRef.current = null;
  }, [expenses, activeExpenseId]);

  const handleSaveDraft = async () => {
    if (!draftKey || draftLoading || savingDraft || loading) return;
    setSavingDraft(true);
    try {
      const rowFiles = Object.fromEntries(expenses.map(({ id }) => [id, [
        ...(mobileRowFileUploadRefs.current[id]?.getDraftFiles() || []),
        ...(desktopRowFileUploadRefs.current[id]?.getDraftFiles() || []),
      ]]));
      const generalFiles = fileUploadRef.current?.getDraftFiles() || [];
      await saveClaimDraft<ClaimDraft>(draftKey, {
        site, workId, customerName, tempClaimId, expenses, rowFiles,
        generalFiles, existingFileIds, activeExpenseId,
      });
      toast.success('Draft saved on this device.');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save the draft on this device.');
    } finally {
      setSavingDraft(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (draftLoading || savingDraft || loading) return;
    if (!site) {
      toast.error('Please select a project site');
      return;
    }
    if (!selectedWork) {
      toast.error('Select a work activity before submitting this claim.');
      return;
    }
    if (expenses.some((expense) => !expense.category || !expense.projectCode || !expense.claimDate || (expense.amountWithBill === 0 && expense.amountWithoutBill === 0))) {
      toast.error('Every row needs a category, a matching cost code, a date, and an amount');
      return;
    }
    const firstMissingBillRow = expenses.findIndex((expense) => {
      const rowCount = (expense.attachmentIds?.length || 0)
        + (mobileRowFileUploadRefs.current[expense.id]?.getFileCount() || 0)
        + (desktopRowFileUploadRefs.current[expense.id]?.getFileCount() || 0);
      return expense.amountWithBill > 0 && rowCount === 0;
    });
    if (firstMissingBillRow >= 0) {
      toast.error(`Attach a bill directly to expense #${firstMissingBillRow + 1}. Additional claim attachments do not replace row bills.`);
      return;
    }

    setLoading(true);
    try {
      await resolveClaimWork(site, workId);
      await validateClaimSubmissionRules(user!.email, expenses);

      const canonicalFiles = new Map<string, string>();
      const canonicalPathByPath = new Map<string, string>();
      const alreadyAttachedPaths = uniqueFileIds([
        ...expenses.flatMap((expense) => expense.attachmentIds || []),
        ...existingFileIds,
      ]);
      for (const path of alreadyAttachedPaths) {
        try {
          const { data, error } = await supabase.storage.from('claim-attachments').download(path);
          if (!error && data?.size) {
            const fingerprint = await sha256ContentFingerprint(data);
            const canonicalPath = canonicalFiles.get(fingerprint) || path;
            if (!canonicalFiles.has(fingerprint)) canonicalFiles.set(fingerprint, path);
            canonicalPathByPath.set(path, canonicalPath);
          }
        } catch {
          // Existing paths remain valid references even when their contents cannot be hashed.
        }
      }
      const expensesWithAttachments = [] as Array<{
        category: string; projectCode: string; customerName: string; claimDate: string; description: string;
        amountWithBill: number; amountWithoutBill: number; attachmentIds: string[];
      }>;
      for (const expense of expenses) {
        const uploadHandles = [
          mobileRowFileUploadRefs.current[expense.id],
          desktopRowFileUploadRefs.current[expense.id],
        ].filter((handle): handle is FileUploadHandle => Boolean(handle));
        const uploadedRowPaths: string[] = [];
        for (const handle of uploadHandles) uploadedRowPaths.push(...await handle.uploadAll(canonicalFiles));
        const expectedUploads = uploadHandles.reduce((count, handle) => count + handle.getFileCount(), 0);
        if (uploadedRowPaths.length < expectedUploads) throw new Error(`One or more bills for expense #${expenses.indexOf(expense) + 1} did not upload. Please retry.`);
        const rowAttachmentIds = uniqueFileIds([
          ...(expense.attachmentIds || []).map((path) => canonicalPathByPath.get(path) || path),
          ...uploadedRowPaths.map((path) => canonicalPathByPath.get(path) || path),
        ]);
        if (expense.amountWithBill > 0 && rowAttachmentIds.length === 0) {
          throw new Error(`Attach at least one bill to expense #${expenses.indexOf(expense) + 1}.`);
        }
        expensesWithAttachments.push({
          category: expense.category,
          projectCode: expense.projectCode,
          customerName: resolveExpenseCustomerName(expense.projectCode),
          claimDate: expense.claimDate,
          description: expense.description,
          amountWithBill: expense.amountWithBill || 0,
          amountWithoutBill: expense.amountWithoutBill || 0,
          attachmentIds: rowAttachmentIds,
        });
      }
      const uploadedPaths = fileUploadRef.current ? await fileUploadRef.current.uploadAll(canonicalFiles) : [];
      if (fileUploadRef.current && uploadedPaths.length < fileUploadRef.current.getFileCount()) {
        throw new Error('One or more additional claim attachments did not upload. Please retry.');
      }
      const rowAttachmentSet = new Set(expensesWithAttachments.flatMap((expense) => expense.attachmentIds));
      const uniqueGeneralPaths = uploadedPaths
        .map((path) => canonicalPathByPath.get(path) || path)
        .filter((path) => !rowAttachmentSet.has(path));
      const allFileIds = uniqueFileIds([
        ...existingFileIds.map((path) => canonicalPathByPath.get(path) || path),
        ...expensesWithAttachments.flatMap((expense) => expense.attachmentIds),
        ...uniqueGeneralPaths,
      ]);
      if (expenses.some((expense) => expense.amountWithBill > 0) && allFileIds.length === 0) {
        throw new Error('Please upload bill attachments before submitting this claim.');
      }

      const payload = {
        claimId: tempClaimId,
        site,
        workId,
        customerName: customerName || expensesWithAttachments.find((expense) => expense.customerName)?.customerName || '',
        expenses: expensesWithAttachments,
        fileIds: allFileIds,
      };
      const result = editingClaim
        ? await resubmitRejectedClaim(editingClaim.claimIdInternal || editingClaim.claimId, payload, user!.email, user!.name)
        : await submitClaim(payload, user!.email, user!.name);

      if (result.ok) {
        toast.success(result.message);
        if (draftKey) {
          await deleteClaimDraft(draftKey).catch(() => toast.error('Claim submitted, but the local draft could not be removed.'));
        }
        setRestoredDraft(undefined);
        setSite('');
        setWorkId('');
        setCustomerName('');
        const nextRow = emptyExpenseRow();
        setExpenses([nextRow]);
        setActiveExpenseId(nextRow.id);
        setTempClaimId('C-' + Date.now());
        setFileUploadKey((prev) => prev + 1);
        setEditingClaim(null);
        setExistingFileIds([]);
        if (user) getCurrentBalance(user.email).then(setBalance);
        if (editClaimId) navigate('/history');
      }
    } catch (err: any) {
      toast.error(err.message || 'Submission failed');
    }
    setLoading(false);
  };

  return (
    <div className="animate-in fade-in slide-in-from-bottom-4 duration-500 pb-20 md:pb-0">
      {balance !== null && (
        <div className="glass-card mb-3 flex flex-col justify-between gap-2 border-l-4 border-l-primary p-2.5 sm:flex-row sm:items-center sm:p-3">
          <div className="flex items-center gap-2.5">
            <RupeeIcon className="h-5 w-5 flex-shrink-0 text-primary" />
            <div>
              <p className="text-xs text-muted-foreground">Available Balance</p>
              <p className="text-lg font-bold leading-tight text-primary sm:text-xl">Rs. {balance.toFixed(2)}</p>
            </div>
          </div>
          {grandTotal > 0 && (
            <div className="border-t pt-2 text-left sm:border-t-0 sm:pt-0 sm:text-right">
              <p className="text-xs text-muted-foreground sm:text-sm">After this claim</p>
              <p className={`text-lg font-bold ${(balance - grandTotal) < 0 ? 'text-destructive' : 'text-success'}`}>
                Rs. {(balance - grandTotal).toFixed(2)}
              </p>
            </div>
          )}
        </div>
      )}

      <div className="glass-card p-3 sm:p-4">
        <h2 className="mb-1 flex flex-wrap items-center gap-2 text-lg font-bold sm:text-xl">
          <Send className="h-5 w-5 text-primary" /> {editingClaim ? 'Resubmit Rejected Claim' : 'New Claim Submission'}
          {editingClaim && <span className="text-sm font-normal text-muted-foreground">Editing rejected claim {editingClaim.claimId}</span>}
        </h2>
        <p className="mb-3 text-sm text-muted-foreground">Complete the claim information, add expense rows and attach supporting bills before submitting.</p>
        {editingClaim?.rejectionReason && (
          <div className="mb-4 rounded-lg border border-destructive/20 bg-destructive/10 p-3 text-sm text-destructive">
            <strong>Required changes:</strong> {editingClaim.rejectionReason}
          </div>
        )}
        <form onSubmit={handleSubmit}>
          <fieldset disabled={draftLoading || savingDraft || loading} className="min-w-0">
          <div className="mb-3 flex items-center gap-3">
            <span className="flex h-7 w-7 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground">1</span>
            <div><h3 className="text-sm font-semibold sm:text-base">Claim information</h3><p className="text-xs text-muted-foreground">Employee, project site and customer</p></div>
          </div>
          <div className="mb-4 grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="space-y-2">
              <Label>Name</Label>
              <Input value={user?.name || ''} readOnly className="bg-muted" />
            </div>
            <div className="space-y-2">
              <Label>Project Site</Label>
              <Select value={site} onValueChange={changeSite}>
                <SelectTrigger><SelectValue placeholder="Select project site" /></SelectTrigger>
                <SelectContent>
                  {dropdown.projects.map((project: any) => (
                    <SelectItem key={project.name} value={project.name}>{project.name} {project.code ? `(${project.code})` : ''}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Customer Name</Label>
              {projectCustomers.length > 1 ? (
                <Select value={customerName} onValueChange={changeCustomer} disabled={!site}>
                  <SelectTrigger><SelectValue placeholder="Select customer" /></SelectTrigger>
                  <SelectContent>
                    {projectCustomers.map((customer: string) => (
                      <SelectItem key={customer} value={customer}>{customer}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <Input
                  value={customerName || (site ? 'No customer mapped' : '')}
                  readOnly
                  className="bg-muted"
                  placeholder="Select project site first"
                />
              )}
            </div>
          </div>

          <div className="mb-5 grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-sm"><span>Work / activity *</span>
              <select aria-label="Work / activity" className="h-10 w-full rounded-md border border-input bg-background px-3" value={selectedWork ? workId : ''} onChange={e => setWorkId(e.target.value)} required disabled={!site}>
                <option value="">Select work</option>{projectWorks.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
              </select>
              {site && !projectWorks.length && <p className="text-xs text-destructive">No active work allocation. Contact Admin.</p>}
              {workError && <p role="alert" className="text-xs text-destructive">{workError}</p>}
            </label>
            <div className="space-y-1 text-sm"><Label>Assigned manager</Label><Input readOnly value={assignedManagerLabel} placeholder="Select work first" /><p className="text-xs text-muted-foreground">Admin verifies first. A normal work manager approves next; if no manager or a Super Admin is assigned, the manager stage is skipped.</p></div>
          </div>
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground">2</span>
              <div><h3 className="text-sm font-semibold sm:text-base">Expense details</h3><p className="text-xs text-muted-foreground">One row per expense with its matching bill</p></div>
            </div>
            <Button type="button" variant="outline" size="sm" onClick={addRow}>
              <PlusCircle className="h-4 w-4 sm:mr-1" />
              <span className="hidden sm:inline">Add Expense</span>
            </Button>
          </div>

          <div className="mb-4 block space-y-4 md:hidden">
            {expenses.map((expense, idx) => {
              const filteredCodes = getFilteredProjectCodes(expense.category);
              const isActive = expense.id === activeExpenseId;
              const subtotal = (expense.amountWithBill || 0) + (expense.amountWithoutBill || 0);
              return (
                <div
                  key={expense.id}
                  ref={(node) => { expenseCardRefs.current[expense.id] = node; }}
                  className="rounded-lg border border-border bg-card p-4 space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      onClick={() => setActiveExpenseId(expense.id)}
                    >
                      {isActive ? <ChevronDown className="h-4 w-4 flex-shrink-0 text-muted-foreground" /> : <ChevronRight className="h-4 w-4 flex-shrink-0 text-muted-foreground" />}
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-semibold">Expense #{idx + 1}</span>
                        {!isActive && (
                          <span className="mt-1 block truncate text-xs text-muted-foreground">
                            {expense.category || 'No category'}{expense.projectCode ? ` - ${expense.projectCode}` : ''} - Rs. {subtotal.toFixed(2)}
                          </span>
                        )}
                      </span>
                    </button>
                    {expenses.length > 1 && (
                      <Button type="button" variant="ghost" size="icon" className="text-destructive" onClick={() => removeRow(expense.id)}>
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    )}
                  </div>

                  <div className={isActive ? 'space-y-3' : 'hidden'}>
                      <div className="grid grid-cols-2 gap-3">
                        <div className="space-y-1">
                          <Label className="text-xs">Category</Label>
                          <Select value={expense.category} onValueChange={(value) => updateRow(expense.id, 'category', value)}>
                            <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
                            <SelectContent>
                              {dropdown.categories.map((category: string) => (
                                <SelectItem key={category} value={category}>{category}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="space-y-1">
                          <Label className="text-xs">Date</Label>
                          <Input type="date" max={today} value={expense.claimDate} onChange={e => updateRow(expense.id, 'claimDate', e.target.value)} />
                        </div>
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">Project Code</Label>
                        <Select
                          value={expense.projectCode}
                          onValueChange={(value) => updateRow(expense.id, 'projectCode', value)}
                          disabled={!site || !expense.category}
                        >
                          <SelectTrigger>
                            <SelectValue placeholder={!site ? 'Select site first' : !expense.category ? 'Select category first' : 'Select code'} />
                          </SelectTrigger>
                          <SelectContent>
                            {filteredCodes.length === 0 ? (
                              <SelectItem value="none" disabled>No matching cost codes</SelectItem>
                            ) : filteredCodes.map((code) => (
                              <SelectItem key={`${code.project}-${code.code}`} value={code.code}>{code.code} - {code.label}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <p className="text-xs text-muted-foreground">Cost codes now follow the selected expense category automatically.</p>
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">Description</Label>
                        <Input value={expense.description} onChange={e => updateRow(expense.id, 'description', e.target.value)} placeholder="Enter description" />
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div className="space-y-1">
                          <Label className="text-xs">With Bill (Rs.)</Label>
                          <Input
                            type="text"
                            inputMode="decimal"
                            pattern="[0-9]*[.]?[0-9]*"
                            value={expense.amountWithBill || ''}
                            onChange={e => updateRow(expense.id, 'amountWithBill', parseAmountInput(e.target.value))}
                            placeholder="0.00"
                          />
                        </div>
                        <div className="space-y-1">
                          <Label className="text-xs">Without Bill (Rs.)</Label>
                          <Input
                            type="text"
                            inputMode="decimal"
                            pattern="[0-9]*[.]?[0-9]*"
                            value={expense.amountWithoutBill || ''}
                            onChange={e => updateRow(expense.id, 'amountWithoutBill', parseAmountInput(e.target.value))}
                            placeholder="0.00"
                          />
                        </div>
                      </div>
                      <div className="flex items-center justify-between border-t border-border pt-2">
                        <span className="text-sm text-muted-foreground">Subtotal</span>
                        <span className="text-lg font-bold text-primary">Rs. {subtotal.toFixed(2)}</span>
                      </div>
                      <div className="rounded-md border border-border bg-muted/20 p-3">
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <Label className="text-xs">Bill Attachments</Label>
                            {expense.attachmentIds.length > 0 && <p className="text-xs text-muted-foreground">{expense.attachmentIds.length} saved</p>}
                          </div>
                          <FileUpload
                            key={fileUploadKey}
                            ref={(node) => { mobileRowFileUploadRefs.current[expense.id] = node; }}
                            initialFiles={restoreMobile ? restoredDraft?.rowFiles[expense.id] : undefined}
                            claimId={`${tempClaimId}/expense-${idx + 1}`}
                            maxFiles={5}
                            maxSizeMB={5}
                            compact
                          />
                        </div>
                        {expense.attachmentIds.length > 0 && (
                          <div className="mt-3 rounded-md border border-border bg-background p-2">
                            <AttachmentPreview fileIds={expense.attachmentIds} claimId={editingClaim?.claimId || tempClaimId} compact onRemove={(fileId) => setExpenses((prev) => prev.map((row) => row.id === expense.id ? { ...row, attachmentIds: row.attachmentIds.filter((id) => id !== fileId) } : row))} />
                          </div>
                        )}
                      </div>
                  </div>
                </div>
              );
            })}

            <div className="space-y-2 rounded-lg bg-primary/10 p-4">
              <div className="flex justify-between text-sm">
                <span>Total With Bill</span>
                <span className="font-medium">Rs. {totalWithBill.toFixed(2)}</span>
              </div>
              <div className="flex justify-between text-sm">
                <span>Total Without Bill</span>
                <span className="font-medium">Rs. {totalWithoutBill.toFixed(2)}</span>
              </div>
              <div className="flex justify-between border-t border-primary/20 pt-2 text-lg font-bold">
                <span>Grand Total</span>
                <span className="text-primary">Rs. {grandTotal.toFixed(2)}</span>
              </div>
            </div>
            <Button type="button" variant="outline" className="w-full" onClick={addRow}>
              <PlusCircle className="mr-2 h-4 w-4" />
              Add Expense
            </Button>
          </div>

          <div className="mb-4 hidden overflow-x-auto rounded-lg border border-border md:block">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-muted/50">
                  <th className="p-2 text-left text-xs font-semibold">#</th>
                  <th className="p-2 text-left text-xs font-semibold">Category</th>
                  <th className="p-2 text-left text-xs font-semibold">Project Code</th>
                  <th className="p-2 text-left text-xs font-semibold">Date</th>
                  <th className="p-2 text-left text-xs font-semibold">Description</th>
                  <th className="p-2 text-right text-xs font-semibold">With Bill (Rs.)</th>
                  <th className="p-2 text-right text-xs font-semibold">Without Bill (Rs.)</th>
                  <th className="p-2 text-center text-xs font-semibold">Bills</th>
                  <th className="p-2 text-right text-xs font-semibold">Total (Rs.)</th>
                  <th className="p-2 text-center text-xs font-semibold"></th>
                </tr>
              </thead>
              <tbody>
                {expenses.map((expense, idx) => {
                  const filteredCodes = getFilteredProjectCodes(expense.category);
                  return (
                    <tr key={expense.id} className="border-t border-border transition-colors hover:bg-muted/20">
                      <td className="p-2 text-muted-foreground">{idx + 1}</td>
                      <td className="p-2">
                        <Select value={expense.category} onValueChange={(value) => updateRow(expense.id, 'category', value)}>
                          <SelectTrigger className="h-10 text-sm"><SelectValue placeholder="Category" /></SelectTrigger>
                          <SelectContent>
                            {dropdown.categories.map((category: string) => (
                              <SelectItem key={category} value={category}>{category}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </td>
                      <td className="p-2">
                        <Select
                          value={expense.projectCode}
                          onValueChange={(value) => updateRow(expense.id, 'projectCode', value)}
                          disabled={!site || !expense.category}
                        >
                          <SelectTrigger className="h-10 text-sm">
                            <SelectValue placeholder={!site ? 'Site first' : !expense.category ? 'Category first' : 'Code'} />
                          </SelectTrigger>
                          <SelectContent>
                            {filteredCodes.length === 0 ? (
                              <SelectItem value="none" disabled>No matching cost codes</SelectItem>
                            ) : filteredCodes.map((code) => (
                              <SelectItem key={`${code.project}-${code.code}`} value={code.code}>{code.code} - {code.label}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </td>
                      <td className="p-2">
                        <Input type="date" max={today} className="h-10 text-sm" value={expense.claimDate} onChange={e => updateRow(expense.id, 'claimDate', e.target.value)} />
                      </td>
                      <td className="p-2">
                        <Input className="h-10 text-sm" value={expense.description} onChange={e => updateRow(expense.id, 'description', e.target.value)} placeholder="Description" />
                      </td>
                      <td className="p-2">
                        <Input
                          type="text"
                          inputMode="decimal"
                          pattern="[0-9]*[.]?[0-9]*"
                          className="h-10 text-right text-sm"
                          value={expense.amountWithBill || ''}
                          onChange={e => updateRow(expense.id, 'amountWithBill', parseAmountInput(e.target.value))}
                          placeholder="0.00"
                        />
                      </td>
                      <td className="p-2">
                        <Input
                          type="text"
                          inputMode="decimal"
                          pattern="[0-9]*[.]?[0-9]*"
                          className="h-10 text-right text-sm"
                          value={expense.amountWithoutBill || ''}
                          onChange={e => updateRow(expense.id, 'amountWithoutBill', parseAmountInput(e.target.value))}
                          placeholder="0.00"
                        />
                      </td>
                      <td className="w-16 p-2 text-center">
                        <div className="flex justify-center">
                          <FileUpload
                            key={fileUploadKey}
                            ref={(node) => { desktopRowFileUploadRefs.current[expense.id] = node; }}
                            initialFiles={!restoreMobile ? restoredDraft?.rowFiles[expense.id] : undefined}
                            claimId={`${tempClaimId}/expense-${idx + 1}`}
                            maxFiles={5}
                            maxSizeMB={5}
                            compact
                          />
                        </div>
                        <div className="mt-2">
                          {expense.attachmentIds.length > 0 && (
                            <div className="rounded-md border border-border bg-background p-2">
                              <p className="mb-1 text-[11px] font-medium text-muted-foreground">{expense.attachmentIds.length} saved file(s)</p>
                              <AttachmentPreview fileIds={expense.attachmentIds} claimId={editingClaim?.claimId || tempClaimId} compact onRemove={(fileId) => setExpenses((prev) => prev.map((row) => row.id === expense.id ? { ...row, attachmentIds: row.attachmentIds.filter((id) => id !== fileId) } : row))} />
                            </div>
                          )}
                        </div>
                      </td>
                      <td className="p-2 text-right text-xs font-medium">
                        Rs. {((expense.amountWithBill || 0) + (expense.amountWithoutBill || 0)).toFixed(2)}
                      </td>
                      <td className="p-2 text-center">
                        {expenses.length > 1 && (
                          <Button type="button" variant="ghost" size="icon" className="h-10 w-10 text-destructive" onClick={() => removeRow(expense.id)}>
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
                <tr className="bg-muted/50 font-semibold">
                  <td colSpan={5} className="p-2 text-right text-xs">TOTAL</td>
                  <td className="p-2 text-right text-xs">Rs. {totalWithBill.toFixed(2)}</td>
                  <td className="p-2 text-right text-xs">Rs. {totalWithoutBill.toFixed(2)}</td>
                  <td className="p-2 text-xs text-muted-foreground">Use this column for row bills</td>
                  <td className="p-2 text-right text-xs text-primary">Rs. {grandTotal.toFixed(2)}</td>
                  <td></td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className="mb-4 rounded-lg border border-border bg-muted/10 p-3 sm:p-4">
            <div className="mb-3 flex items-center gap-3">
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground">3</span>
              <div><h3 className="text-sm font-semibold">Additional claim attachments</h3><p className="text-xs text-muted-foreground">Optional general bills or receipts not already attached to an expense row</p></div>
            </div>
            {existingFileIds.length > 0 && (
              <div className="mb-3 rounded-md border border-border bg-background p-3">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <p className="text-xs font-medium text-muted-foreground">Existing attachments kept with this claim</p>
                  <Button type="button" variant="ghost" size="sm" onClick={() => setExistingFileIds([])}>
                    Clear Existing
                  </Button>
                </div>
                <AttachmentPreview fileIds={existingFileIds} claimId={editingClaim?.claimId || tempClaimId} compact onRemove={(fileId) => setExistingFileIds((prev) => prev.filter((id) => id !== fileId))} />
              </div>
            )}
            <FileUpload
              ref={fileUploadRef}
              key={fileUploadKey}
              initialFiles={restoredDraft?.generalFiles}
              claimId={tempClaimId}
              maxFiles={10}
              maxSizeMB={5}
            />
          </div>

          <div className="rounded-xl border border-primary/20 bg-primary/5 p-4 sm:p-5">
            <div className="mb-4 flex items-center gap-3">
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground">4</span>
              <div><h3 className="flex items-center gap-2 text-sm font-semibold sm:text-base"><ClipboardCheck className="h-4 w-4 text-primary" />Review and submit</h3><p className="text-xs text-muted-foreground">Check the final amount and form readiness</p></div>
            </div>

            <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
              <div className="rounded-lg border border-border/70 bg-background/80 p-3"><p className="text-xs text-muted-foreground">Expenses</p><p className="mt-1 font-bold">{expenses.length}</p></div>
              <div className="rounded-lg border border-border/70 bg-background/80 p-3"><p className="text-xs text-muted-foreground">With bill</p><p className="mt-1 font-bold">Rs. {totalWithBill.toFixed(2)}</p></div>
              <div className="rounded-lg border border-border/70 bg-background/80 p-3"><p className="text-xs text-muted-foreground">Without bill</p><p className="mt-1 font-bold">Rs. {totalWithoutBill.toFixed(2)}</p></div>
              <div className="rounded-lg border border-primary/25 bg-background/80 p-3"><p className="text-xs text-muted-foreground">Grand total</p><p className="mt-1 font-bold text-primary">Rs. {grandTotal.toFixed(2)}</p></div>
            </div>

            <div className={`mb-4 flex items-start gap-2 rounded-lg border p-3 text-sm ${claimDetailsReady ? 'border-success/25 bg-success/10 text-success' : 'border-warning/25 bg-warning/10 text-warning'}`}>
              {claimDetailsReady ? <CircleCheck className="mt-0.5 h-4 w-4 shrink-0" /> : <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" />}
              <span>{claimDetailsReady ? `Claim details are complete. Confirm bills are attached for all ${requiredBillRows} with-bill row${requiredBillRows === 1 ? '' : 's'}.` : `${completeExpenseRows} of ${expenses.length} expense rows are complete. Select a site and finish every expense row.`}</span>
            </div>

            <div className="grid gap-2 sm:grid-cols-2">
              <Button type="button" variant="outline" onClick={() => void handleSaveDraft()} disabled={!draftKey || draftLoading || savingDraft || loading}>
                {savingDraft ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
                {savingDraft ? 'Saving draft...' : 'Save Draft'}
              </Button>
              <Button type="submit" className="w-full gradient-primary text-base text-primary-foreground sm:text-sm" disabled={draftLoading || savingDraft || loading}>
                {loading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Send className="mr-2 h-4 w-4" />}
                {loading ? 'Uploading and submitting...' : editingClaim ? 'Resubmit Claim' : 'Submit Claim'}
              </Button>
            </div>
          </div>
          </fieldset>
        </form>
      </div>
    </div>
  );
}
