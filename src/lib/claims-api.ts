import { attachmentLink } from './private-files';
import { supabase } from '@/integrations/supabase/client';
import { hashPassword, isDemoEmail } from '@/lib/auth';
import { validatePassword } from '@/lib/password-validation';
import { assignStoredFilesToExpenseRows, getAttachmentStorageRoots, isStorageFolderEntry, resolveClaimAttachments } from '@/lib/claim-attachments';
import { resolveClaimWork } from '@/lib/accounting-api';
import { isActiveAssignedManagerSubmitter } from '@/lib/claim-approval-routing';
import { proxySupabaseStorageUrl } from '@/lib/supabase-storage-url';
import { buildSapNarration } from '@/lib/sap-journal';
import {
  expenseFingerprint,
  findDuplicateExpensePair,
  findFutureExpenseIndex,
  normalizeExpenseDate,
  type ClaimExpenseRuleInput,
} from '@/lib/claim-validation';

export interface ProjectCodeOption {
  code: string;
  label: string;
  project: string;
  customerNames: string[];
  allowsAllCategories: boolean;
  expenseCategories: string[];
}

function normalizeCategoryList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];

  return [...new Set(
    value
      .map((entry) => String(entry || '').trim())
      .filter(Boolean)
  )].sort((a, b) => a.localeCompare(b));
}

function isDemoMode() {
  return localStorage.getItem('claimsToken')?.startsWith('demo:') ?? false;
}

const STATUS_PENDING_ADMIN_VERIFICATION = 'Pending Admin Verification';
const STATUS_PENDING_MANAGER_APPROVAL = 'Pending Manager Approval';
const STATUS_PENDING_SUPER_ADMIN_APPROVAL = 'Pending Super Admin Approval';
const STATUS_SUBMITTED = 'Submitted';
const STATUS_ADMIN_VERIFIED = 'Admin Verified';
const STATUS_MANAGER_APPROVED = 'Manager Approved';
const STATUS_ACCOUNTS_VERIFICATION = 'Accounts Verification';
const STATUS_ACCOUNTS_VERIFIED = 'Accounts Verified';
const LEGACY_STATUS_SENT_TO_ACCOUNTS = 'Sent to Accounts';
const STATUS_ACCOUNTS_PROCESSING = 'Accounts Processing';
const STATUS_PAYMENT_PROCESSING = 'Payment Processing';
const STATUS_PAID = 'Paid';
const STATUS_CLOSED = 'Closed';
const STATUS_REJECTED = 'Rejected';
const DEFAULT_APP_URL = 'https://site-connect-three.vercel.app';

function normalizeStatus(status?: string | null) {
  return String(status || '').trim().toLowerCase();
}

function isSettledStatus(status?: string | null) {
  const normalized = normalizeStatus(status);
  return normalized === normalizeStatus(STATUS_PAID)
    || normalized === 'closed'
    || normalized === 'approved'
    || normalized === 'settled';
}

function normalizeCustomerList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];

  return [...new Set(
    value
      .map((entry) => String(entry || '').trim())
      .filter(Boolean)
  )].sort((a, b) => a.localeCompare(b));
}

function isPendingAdminVerificationStatus(status?: string | null) {
  const normalized = normalizeStatus(status);
  return normalized === normalizeStatus(STATUS_SUBMITTED)
    || normalized === normalizeStatus(STATUS_PENDING_ADMIN_VERIFICATION);
}

function isPendingManagerStatus(status?: string | null) {
  const normalized = normalizeStatus(status);
  return normalized === normalizeStatus(STATUS_ADMIN_VERIFIED)
    || normalized === normalizeStatus(STATUS_PENDING_MANAGER_APPROVAL);
}

function isPendingSuperAdminStatus(status?: string | null) {
  const normalized = normalizeStatus(status);
  return normalized === normalizeStatus(STATUS_MANAGER_APPROVED)
    || normalized === normalizeStatus(STATUS_PENDING_SUPER_ADMIN_APPROVAL)
    || normalized === 'pending admin approval';
}

function isPendingAccountsStatus(status?: string | null) {
  const normalized = normalizeStatus(status);
  return normalized === normalizeStatus(STATUS_ACCOUNTS_VERIFICATION)
    || normalized === normalizeStatus(LEGACY_STATUS_SENT_TO_ACCOUNTS);
}

function isAccountsProcessingStatus(status?: string | null) {
  const normalized = normalizeStatus(status);
  return normalized === normalizeStatus(STATUS_ACCOUNTS_PROCESSING)
    || normalized === normalizeStatus(STATUS_PAYMENT_PROCESSING);
}

function isAccountsVerifiedStatus(status?: string | null) {
  return normalizeStatus(status) === normalizeStatus(STATUS_ACCOUNTS_VERIFIED);
}

function isPaidStatus(status?: string | null) {
  return normalizeStatus(status) === normalizeStatus(STATUS_PAID);
}

function canViewAllFinanceData(role: string) {
  return ['admin', 'super admin', 'master admin', 'accounts'].includes(role.toLowerCase());
}

function getClaimAmount(claim: any) {
  return parseFloat(claim?.verified_amount ?? claim?.grand_total ?? ((Number(claim?.total_with_bill) || 0) + (Number(claim?.total_without_bill) || 0)));
}

async function fetchClaimRowByAnyId(id: string) {
  // Try internal claim_id first, then claim_number
  const { data: rowById } = await supabase.from('claims').select('*').eq('claim_id', id).maybeSingle();
  if (rowById) return rowById;
  const { data: rowByNumber } = await supabase.from('claims').select('*').eq('claim_number', id).maybeSingle();
  if (rowByNumber) return rowByNumber;
  return null;
}

function getSubmittedAmount(claim: any) {
  return parseFloat(claim?.grand_total ?? ((Number(claim?.total_with_bill) || 0) + (Number(claim?.total_without_bill) || 0)));
}

function normalizeVerifiedAmount(value: number | undefined, fallback: number, submitted?: number) {
  const amount = value ?? fallback;
  if (!Number.isFinite(amount) || amount < 0 || Math.abs(amount * 100 - Math.round(amount * 100)) > 0.000001) throw new Error('Enter a valid approved amount with at most two decimal places.');
  if (submitted != null && Math.round(amount * 100) > Math.round(submitted * 100)) throw new Error('Approved amount cannot exceed submitted amount.');
  return amount;
}

function isMissingVerifiedAmountColumnError(error: any) {
  const message = String(error?.message || error?.details || '');
  return message.includes("verified_amount") && message.includes("schema cache");
}

function isMissingSignatureUrlColumnError(error: any) {
  const message = String(error?.message || error?.details || '');
  return message.includes('signature_url') || (message.includes('schema cache') && message.includes('signature'));
}

const demoUsersDirectory = [
  { name: 'Site User', email: 'user@siteconnect.demo', role: 'User', manager_email: 'manager@siteconnect.demo', advance_amount: 50000, active: true },
  { name: 'Team Manager', email: 'manager@siteconnect.demo', role: 'Manager', manager_email: '', advance_amount: 0, active: true, signature_url: '' },
  { name: 'Office Admin', email: 'admin@siteconnect.demo', role: 'Admin', manager_email: '', advance_amount: 0, active: true, signature_url: '' },
  { name: 'Accounts Team', email: 'accounts@siteconnect.demo', role: 'Accounts', manager_email: '', advance_amount: 0, active: true },
  { name: 'Super Admin', email: 'superadmin@siteconnect.demo', role: 'Super Admin', manager_email: '', advance_amount: 0, active: true, signature_url: '' },
];

const demoClaims = [
  {
    claimId: 'CLM-0001',
    claimIdInternal: 'C-DEMO-0001',
    date: new Date(Date.now() - 86400000).toISOString(),
    submittedBy: 'Site User',
    userEmail: 'user@siteconnect.demo',
    site: 'Metro Station Foundation',
    amount: 4200,
    totalWithBill: 4200,
    totalWithoutBill: 0,
    status: STATUS_PENDING_ADMIN_VERIFICATION,
    managerEmail: 'manager@siteconnect.demo',
    managerApprovalStatus: 'Not Started',
    fileIds: [],
    expenses: [
      { id: 'demo-1-exp-1', category: 'Travel', projectCode: 'PROJ-METRO-CC-TRAVEL', claimDate: new Date().toISOString().slice(0, 10), description: 'Cab and local travel for site inspection', amountWithBill: 4200, amountWithoutBill: 0, amount: 4200 },
    ],
  },
  {
    claimId: 'CLM-0002',
    claimIdInternal: 'C-DEMO-0002',
    date: new Date(Date.now() - 2 * 86400000).toISOString(),
    submittedBy: 'Site User',
    userEmail: 'user@siteconnect.demo',
    site: 'Metro Station Foundation',
    amount: 12600,
    totalWithBill: 10000,
    totalWithoutBill: 2600,
    status: STATUS_PENDING_MANAGER_APPROVAL,
    managerEmail: 'manager@siteconnect.demo',
    managerApprovalStatus: 'Pending',
    fileIds: [],
    expenses: [
      { id: 'demo-2-exp-1', category: 'Food & Beverage', projectCode: 'PROJ-METRO-CC-FOOD', claimDate: new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10), description: 'Night shift refreshments', amountWithBill: 10000, amountWithoutBill: 2600, amount: 12600 },
    ],
  },
  {
    claimId: 'CLM-0003',
    claimIdInternal: 'C-DEMO-0003',
    date: new Date(Date.now() - 5 * 86400000).toISOString(),
    submittedBy: 'Site User',
    userEmail: 'user@siteconnect.demo',
    site: 'Warehouse Retrofit',
    amount: 65000,
    totalWithBill: 65000,
    totalWithoutBill: 0,
    status: STATUS_CLOSED,
    managerEmail: 'manager@siteconnect.demo',
    managerApprovalStatus: 'Approved',
    fileIds: [],
    expenses: [
      { id: 'demo-3-exp-1', category: 'Material', projectCode: 'PROJ-WARE-CC-MATERIAL', claimDate: new Date(Date.now() - 5 * 86400000).toISOString().slice(0, 10), description: 'Structural materials', amountWithBill: 65000, amountWithoutBill: 0, amount: 65000 },
    ],
  },
  {
    claimId: 'CLM-0004',
    claimIdInternal: 'C-DEMO-0004',
    date: new Date(Date.now() - 8 * 86400000).toISOString(),
    submittedBy: 'Site User',
    userEmail: 'user@siteconnect.demo',
    site: 'Metro Station Foundation',
    amount: 3200,
    totalWithBill: 0,
    totalWithoutBill: 3200,
    status: STATUS_REJECTED,
    rejectionReason: 'Duplicate expense',
    managerEmail: 'manager@siteconnect.demo',
    managerApprovalStatus: 'Rejected',
    fileIds: [],
    expenses: [
      { id: 'demo-4-exp-1', category: 'Fuel', projectCode: 'PROJ-METRO-CC-FUEL', claimDate: new Date(Date.now() - 8 * 86400000).toISOString().slice(0, 10), description: 'Duplicate fuel claim', amountWithBill: 0, amountWithoutBill: 3200, amount: 3200 },
    ],
  },
];

const demoProjectCodes: ProjectCodeOption[] = [
  { code: 'PROJ-METRO-CC-TRAVEL', label: 'Travel and conveyance', project: 'Metro Station Foundation', customerNames: ['Metro Rail Corp'], allowsAllCategories: false, expenseCategories: ['Travel'] },
  { code: 'PROJ-METRO-CC-FOOD', label: 'Food and beverage', project: 'Metro Station Foundation', customerNames: ['Metro Rail Corp'], allowsAllCategories: false, expenseCategories: ['Food & Beverage'] },
  { code: 'PROJ-METRO-CC-FUEL', label: 'Fuel and vehicle running', project: 'Metro Station Foundation', customerNames: ['Metro Rail Corp'], allowsAllCategories: false, expenseCategories: ['Fuel'] },
  { code: 'PROJ-WARE-CC-MATERIAL', label: 'Materials and consumables', project: 'Warehouse Retrofit', customerNames: ['North Warehouse'], allowsAllCategories: false, expenseCategories: ['Material'] },
];

const demoCompanySettings = {
  company_name: 'Irrigation Products International Pvt Ltd',
  company_subtitle: 'Claims Management System',
  logo_url: '/ipi-logo.jpg',
  support_email: 'support@siteconnect.demo',
  website: window.location.origin,
  currency_symbol: 'Rs.',
  email_notifications_enabled: false,
  require_manager_approval: true,
  auto_approve_below: 0,
};

function demoDropdownOptions() {
  const byProject: Record<string, ProjectCodeOption[]> = {};
  demoProjectCodes.forEach((code) => {
    if (!byProject[code.project]) byProject[code.project] = [];
    byProject[code.project].push(code);
  });
  return {
    projects: [
      { name: 'Metro Station Foundation', code: 'PROJ-METRO', customerNames: ['Metro Rail Corp', 'Metro Maintenance'] },
      { name: 'Warehouse Retrofit', code: 'PROJ-WARE', customerNames: ['North Warehouse'] },
    ],
    categories: ['Travel', 'Food & Beverage', 'Fuel', 'Material'],
    projectCodes: demoProjectCodes,
    byProject,
  };
}

function visibleDemoClaims(userEmail: string, userRole: string) {
  const role = userRole.toLowerCase();
  if (canViewAllFinanceData(role)) return demoClaims;
  if (role === 'manager') return demoClaims.filter((claim) => claim.managerEmail === userEmail || claim.userEmail === userEmail);
  return demoClaims.filter((claim) => claim.userEmail === userEmail);
}

// ============= ADMIN CHECK =============
export async function checkAdminExists(): Promise<boolean> {
  const { count, error } = await supabase
    .from('users')
    .select('id,email,name,role,manager_email,advance_amount,active,created_at,profile_picture_url,signature_url,employee_id,mobile_number,date_of_joining,sap_gl_code,sap_location_code', { count: 'exact', head: true })
    .or('role.eq.Admin,role.eq.Super Admin');
  
  if (error) return true; // Assume admin exists on error for security
  return (count || 0) > 0;
}

export async function createFirstAdmin(data: { name: string; email: string; password: string }): Promise<{ ok: boolean; message?: string }> {
  const passwordError = validatePassword(data.password);
  if (passwordError) return { ok: false, message: passwordError };
  // First verify no admin exists
  const adminExists = await checkAdminExists();
  if (adminExists) {
    return { ok: false, message: 'An admin account already exists. Please contact your administrator.' };
  }

  const email = data.email.trim().toLowerCase();
  
  // Check if email already exists
  const { data: existing } = await supabase.from('users').select('email').eq('email', email).single();
  if (existing) {
    return { ok: false, message: 'This email is already registered.' };
  }

  // Create the admin user
  const { error } = await supabase.from('users').insert({
    email,
    password_hash: hashPassword(data.password),
    name: data.name.trim(),
    role: 'Admin',
    advance_amount: 0,
    active: true,
  });

  if (error) {
    return { ok: false, message: 'Failed to create admin account. Please try again.' };
  }

  await logAudit('first_admin_created', email, 'user', email, 'First admin account created');
  return { ok: true, message: 'Admin account created successfully.' };
}

// ============= EMAIL NOTIFICATIONS =============
async function sendEmailNotification(type: string, recipientEmail: string, data?: any) {
  try {
    const normalizedRecipientEmail = String(recipientEmail || '').trim().toLowerCase();
    if (!normalizedRecipientEmail) return;
    const settings = await getCompanySettings();
    if (settings?.email_notifications_enabled === false) return;
    const notificationData = {
      ...data,
      companyName: settings?.company_name || 'Irrigation Products International Pvt Ltd',
      companySubtitle: settings?.company_subtitle || 'Claims Management System',
      supportEmail: settings?.support_email || 'projects@ipi-india.com',
      logoUrl: settings?.logo_url || '/ipi-logo.jpg',
      appUrl: getAppUrl(settings),
      loginUrl: getAppUrl(settings),
      currency: settings?.currency_symbol || data?.currency || '₹',
    };
    const { error } = await supabase.functions.invoke('send-notification', {
      body: {
        type,
        recipientEmail: normalizedRecipientEmail,
        data: notificationData,
      },
    });
    if (error && type === 'claim_ready_accounts') {
      const { error: fallbackError } = await supabase.functions.invoke('send-notification', {
        body: {
          type: 'claim_approved',
          recipientEmail: normalizedRecipientEmail,
          data: {
            ...notificationData,
            employee_name: 'Accounts Team',
            total: data?.verified_amount ?? data?.submitted_amount ?? 0,
            status: STATUS_ACCOUNTS_VERIFICATION,
          },
        },
      });
      if (fallbackError) console.warn('Accounts email notification failed:', fallbackError);
      return;
    }
    if (error) console.warn('Email notification failed:', error);
  } catch (e) {
    console.warn('Email notification error:', e);
  }
}

function queueEmailNotifications(tasks: Array<Promise<void>>) {
  if (tasks.length === 0) return;
  void Promise.allSettled(tasks);
}

function normalizeAppUrl(url?: string | null) {
  return (url || '').trim().replace(/\/+$/, '');
}

function isLocalAppUrl(url: string) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1';
  } catch {
    return true;
  }
}

function getAppUrl(settings?: { website?: string | null } | null) {
  const configuredUrl = normalizeAppUrl(import.meta.env.VITE_PUBLIC_APP_URL);
  const settingsUrl = normalizeAppUrl(settings?.website);
  const browserUrl = typeof window !== 'undefined' ? normalizeAppUrl(window.location.origin) : '';
  return [configuredUrl, settingsUrl, browserUrl]
    .find((url) => url && !isLocalAppUrl(url))
    || DEFAULT_APP_URL;
}

function buildClaimActionLink(appUrl: string, claimId: string, action: 'approve' | 'reject', role: 'manager' | 'admin' | 'super-admin', approverEmail: string) {
  const baseUrl = normalizeAppUrl(appUrl);
  if (!baseUrl) return '';
  const params = new URLSearchParams({
    claimId,
    action,
    role,
    approverEmail,
  });
  return `${baseUrl}/claim-action?${params.toString()}`;
}

function mapAttachmentEmailData(fileIds: string[] | undefined, appUrl: string) {
  return (fileIds || []).map((fileId) => {
    const parts = fileId.split('/');
    const name = parts[parts.length - 1] || fileId;

    return {
      name,
      url: attachmentLink(fileId, 'claim-attachments', appUrl),
    };
  });
}

function uniqueFileIds(fileIds?: string[]) {
  return [...new Set((fileIds || []).map((fileId) => String(fileId || '').trim()).filter(Boolean))];
}

async function getAvailableClaimAttachmentFileIds(fileIds: string[]) {
  const paths = uniqueFileIds(fileIds);
  if (paths.length === 0) return [];
  let available = new Set<string>();
  try {
    const { data, error } = await supabase.storage.from('claim-attachments').createSignedUrls(paths, 3600);
    if (!error && data) {
      available = new Set(data
        .filter((entry) => entry.path && entry.signedUrl && !entry.error)
        .map((entry) => entry.path!));
    }
  } catch (error) {
    console.warn('Batch attachment availability check failed; checking files individually:', error);
  }

  const missing = paths.filter((path) => !available.has(path));
  const checked = await Promise.allSettled(missing.map(async (path) => {
    const result = await supabase.storage.from('claim-attachments').createSignedUrl(path, 3600);
    return !result.error && result.data?.signedUrl ? path : null;
  }));
  checked.forEach((result) => {
    if (result.status === 'fulfilled' && result.value) available.add(result.value);
  });
  return paths.filter((path) => available.has(path));
}

function collectClaimFileIds(claim: { fileIds?: string[]; expenses?: Array<{ attachmentIds?: string[] }> }) {
  return uniqueFileIds([
    ...(claim.fileIds || []),
    ...((claim.expenses || []).flatMap((expense) => expense.attachmentIds || [])),
  ]);
}

type ClaimEmailItem = {
  category: string;
  projectCode: string;
  claimDate: string;
  description: string;
  amountWithBill: number;
  amountWithoutBill: number;
  amount: number;
  totalAmount: number;
  attachmentCount?: number;
};

function toNumber(value: unknown) {
  const amount = parseFloat(String(value ?? 0));
  return Number.isFinite(amount) ? amount : 0;
}

function mapExpenseRowForEmail(row: any): ClaimEmailItem {
  const amountWithBill = toNumber(row.amount_with_bill);
  const amountWithoutBill = toNumber(row.amount_without_bill);
  const totalAmount = amountWithBill + amountWithoutBill;
  return {
    category: String(row.category || ''),
    projectCode: String(row.project_code || ''),
    claimDate: String(row.expense_date || ''),
    description: String(row.description || ''),
    amountWithBill,
    amountWithoutBill,
    amount: totalAmount,
    totalAmount,
    attachmentCount: uniqueFileIds(row.attachment_ids).length,
  };
}

function mapSubmittedExpenseForEmail(expense: { category: string; projectCode: string; claimDate: string; description: string; amountWithBill: number; amountWithoutBill: number; attachmentIds?: string[] }): ClaimEmailItem {
  const amountWithBill = toNumber(expense.amountWithBill);
  const amountWithoutBill = toNumber(expense.amountWithoutBill);
  const totalAmount = amountWithBill + amountWithoutBill;
  return {
    category: expense.category,
    projectCode: expense.projectCode,
    claimDate: expense.claimDate,
    description: expense.description,
    amountWithBill,
    amountWithoutBill,
    amount: totalAmount,
    totalAmount,
    attachmentCount: uniqueFileIds(expense.attachmentIds).length,
  };
}

function summarizeClaimEmailItems(items: ClaimEmailItem[], claim?: any) {
  const itemTotalWithBill = items.reduce((sum, item) => sum + item.amountWithBill, 0);
  const itemTotalWithoutBill = items.reduce((sum, item) => sum + item.amountWithoutBill, 0);
  const totalWithBill = toNumber(claim?.total_with_bill ?? itemTotalWithBill);
  const totalWithoutBill = toNumber(claim?.total_without_bill ?? itemTotalWithoutBill);
  const totalAmount = toNumber(claim?.grand_total ?? (totalWithBill + totalWithoutBill));
  return {
    items,
    primaryProjectCode: items.find((item) => item.projectCode)?.projectCode || '',
    totalWithBill,
    totalWithoutBill,
    totalAmount,
  };
}

async function getClaimEmailSummary(claimId: string, claim?: any) {
  const { data, error } = await supabase
    .from('expense_items')
    .select('category,project_code,expense_date,description,amount_with_bill,amount_without_bill,attachment_ids')
    .eq('claim_id', claimId);

  if (error) {
    console.warn('Failed to load claim expense details for email:', error);
  }

  return summarizeClaimEmailItems((data || []).map(mapExpenseRowForEmail), claim);
}

async function getAdminApproverEmails() {
  const { data } = await supabase
    .from('users')
    .select('email')
    .eq('role', 'Admin')
    .eq('active', true);

  const adminEmails = [...new Set<string>((data || []).map((user: { email: string }) => user.email).filter(Boolean))];
  if (adminEmails.length > 0) return adminEmails;
  return getSuperAdminApproverEmails();
}

async function getAdminVerifierEmails() {
  const { data } = await supabase
    .from('users')
    .select('email')
    .eq('role', 'Admin')
    .eq('active', true);

  const adminEmails = [...new Set<string>((data || []).map((user: { email: string }) => user.email).filter(Boolean))];
  if (adminEmails.length > 0) return adminEmails;
  return getSuperAdminApproverEmails();
}

async function getSuperAdminApproverEmails(departmentId?: string | null) {
  let query = supabase.from('users').select('email').eq('role', 'Super Admin').eq('active', true);
  query = departmentId ? query.eq('department_id', departmentId) : query.is('department_id', null);
  const { data } = await query;

  return [...new Set<string>((data || []).map((user: { email: string }) => user.email).filter(Boolean))];
}

async function getAccountsUserEmails() {
  const { data } = await supabase
    .from('users')
    .select('email')
    .eq('role', 'Accounts')
    .eq('active', true);

  return [...new Set<string>((data || []).map((user: { email: string }) => user.email).filter(Boolean))];
}

async function isManagerAlsoSuperAdmin(managerEmail?: string | null) {
  const normalizedManagerEmail = String(managerEmail || '').trim().toLowerCase();
  if (!normalizedManagerEmail) return false;

  // In this schema a Super Admin assigned as manager is the same-user skip case.
  const { data } = await supabase
    .from('users')
    .select('role')
    .eq('email', normalizedManagerEmail)
    .maybeSingle();

  return String((data as any)?.role || '').toLowerCase() === 'super admin';
}


// ============= DROPDOWN DATA =============
export async function getDropdownOptions() {
  if (isDemoMode()) return demoDropdownOptions();

  const { data, error } = await supabase.from('app_lists').select('*').eq('active', true);
  if (error || !data) {
    return { projects: [], categories: [], projectCodes: [] as ProjectCodeOption[], byProject: {} as Record<string, ProjectCodeOption[]> };
  }

  const categories = [...new Set(
    (data as any[]).filter(r => String(r.type || '').toLowerCase() === 'category')
      .map(r => String(r.value || '').trim()).filter(Boolean)
  )].sort();

  const projects = (data as any[])
    .filter(r => String(r.type || '').toLowerCase() === 'project')
    .map(r => ({
      id: r.id,
      name: String(r.value || '').trim(),
      code: String(r.project_code || '').trim(),
      defaultManagerEmail: r.default_manager_email || '',
      customerNames: normalizeCustomerList(r.customer_names),
    }))
    .filter(p => p.name);

  const projectCodes = (data as any[])
    .filter(r => String(r.type || '').toLowerCase() === 'projectcode')
    .map((r) => ({
      code: String(r.project_code || '').trim(),
      label: String(r.value || '').trim(),
      project: String(r.project || '').trim(),
      customerNames: normalizeCustomerList(r.customer_names),
      allowsAllCategories: Boolean(r.allows_all_categories ?? true),
      expenseCategories: normalizeCategoryList(r.expense_categories),
    }))
    .filter((c) => c.code);

  const byProject: Record<string, ProjectCodeOption[]> = {};
  projectCodes.forEach(pc => {
    const key = pc.project || '';
    if (!byProject[key]) byProject[key] = [];
    byProject[key].push(pc);
  });

  Object.values(byProject).forEach((items) => {
    items.sort((a, b) => a.code.localeCompare(b.code) || a.label.localeCompare(b.label));
  });

  return { projects, categories, projectCodes, byProject };
}

// ============= COMPANY SETTINGS =============
export async function getCompanySettings() {
  if (isDemoMode()) return demoCompanySettings;

  const { data } = await supabase.from('company_settings').select('*').limit(1).single();
  return data as any;
}

export async function updateCompanySettings(settings: any) {
  if (isDemoMode()) return;

  const { data: existing } = await supabase.from('company_settings').select('id').limit(1).single();
  if (existing) {
    const { error } = await supabase.from('company_settings').update({ ...settings, updated_at: new Date().toISOString() } as any).eq('id', (existing as any).id);
    if (error) throw error;
  } else {
    const { error } = await supabase.from('company_settings').insert({ ...settings } as any);
    if (error) throw error;
  }
}

// ============= DASHBOARD =============
async function getScopedDashboardClaims(userEmail: string, role: string, columns: string) {
  let query = supabase.from('claims').select(columns);

  if (role === 'admin' || role === 'super admin') {
    const { data: account, error: accountError } = await supabase
      .from('users')
      .select('department_id')
      .eq('email', userEmail)
      .maybeSingle();
    if (accountError) throw accountError;
    if (!account?.department_id) throw new Error('This admin account is not assigned to a department. Ask a Master Admin to assign one.');
    query = query.eq('department_id', account.department_id);
  } else if (role === 'manager') {
    query = query.or(`user_email.eq.${userEmail},manager_email.eq.${userEmail}`);
  } else if (!canViewAllFinanceData(role)) {
    query = query.eq('user_email', userEmail);
  }

  const { data, error } = await query;
  if (error) throw error;
  return data || [];
}

export async function getDashboardSummary(userEmail: string, userRole: string) {
  if (isDemoEmail(userEmail)) {
    const claims = visibleDemoClaims(userEmail, userRole);
    const totalAmount = claims
      .filter((claim) => isSettledStatus(claim.status))
      .reduce((sum, claim) => sum + claim.amount, 0);
    if (userRole === 'User') {
      return {
        role: 'User',
        myClaims: claims.length,
        myAmount: totalAmount,
        myBalance: 50000 - demoClaims.reduce((sum, claim) => sum + claim.amount, 0) + totalAmount,
      };
    }
    return {
      role: userRole,
      totalClaims: claims.length,
      totalUsers: demoUsersDirectory.length,
      totalAmount,
      pendingClaims: claims.filter((claim) => claim.status.includes('Pending')).length,
      pendingManagerClaims: claims.filter((claim) => isPendingManagerStatus(claim.status)).length,
      pendingAdminClaims: claims.filter((claim) => isPendingAdminVerificationStatus(claim.status)).length,
      pendingFinalClaims: claims.filter((claim) => isPendingSuperAdminStatus(claim.status)).length,
      pendingAccountsClaims: claims.filter((claim) => isPendingAccountsStatus(claim.status)).length,
      accountsProcessingClaims: claims.filter((claim) => isAccountsProcessingStatus(claim.status)).length,
      paidClaims: claims.filter((claim) => isPaidStatus(claim.status)).length,
    };
  }

  const role = userRole.toLowerCase();

  const claims = await getScopedDashboardClaims(
    userEmail,
    role,
    'claim_id,user_email,manager_email,status,manager_approval_status,verified_amount,grand_total,total_with_bill,total_without_bill'
  );

  const processedClaims = (claims || []).map((c: any) => ({
    id: c.claim_id,
    amount: getClaimAmount(c),
    status: String(c.status || '').toLowerCase(),
    managerStatus: String(c.manager_approval_status || '').toLowerCase(),
    managerEmail: String(c.manager_email || '').toLowerCase(),
    userEmail: c.user_email?.toLowerCase() || '',
  }));

  if (canViewAllFinanceData(role) || role === 'manager') {
    let total = 0, totalAmount = 0, pending = 0, pendingManager = 0, pendingAdmin = 0, pendingFinal = 0, pendingAccounts = 0, accountsProcessing = 0, paid = 0;
    const myEmail = userEmail.toLowerCase();

    for (const c of processedClaims) {
      let include = canViewAllFinanceData(role);
      if (role === 'manager') {
        include = c.managerEmail === myEmail || c.userEmail === myEmail;
      }
      if (!include) continue;

      total++;
      if (isSettledStatus(c.status)) {
        totalAmount += c.amount;
      }
      if (!isSettledStatus(c.status) && !normalizeStatus(c.status).includes('reject')) pending++;
      if (isPendingManagerStatus(c.status)) {
        if (role === 'manager') { if (c.managerEmail === myEmail) pendingManager++; }
        else pendingManager++;
      }
      if (isPendingAdminVerificationStatus(c.status)) pendingAdmin++;
      if (isPendingSuperAdminStatus(c.status)) pendingFinal++;
      if (isPendingAccountsStatus(c.status)) pendingAccounts++;
      if (isAccountsProcessingStatus(c.status)) accountsProcessing++;
      if (isPaidStatus(c.status)) paid++;
    }

    const { count: userCount, error: userCountError } = await supabase.from('users').select('email', { count: 'exact', head: true });
    if (userCountError) throw userCountError;

    return { role: userRole, totalClaims: total, totalUsers: userCount || 0, totalAmount, pendingClaims: pending, pendingManagerClaims: pendingManager, pendingAdminClaims: pendingAdmin, pendingFinalClaims: pendingFinal, pendingAccountsClaims: pendingAccounts, accountsProcessingClaims: accountsProcessing, paidClaims: paid };
  } else {
    let myClaims = 0, myAmount = 0;
    const myEmail = userEmail.toLowerCase();
    for (const c of processedClaims) {
      if (c.userEmail === myEmail) {
        myClaims++;
        if (isSettledStatus(c.status)) {
          myAmount += c.amount;
        }
      }
    }
    const myBalance = await getCurrentBalance(myEmail);
    return { role: 'User', myClaims, myAmount, myBalance };
  }
}

// ============= BALANCE =============
export async function getCurrentBalance(email: string): Promise<number> {
  if (isDemoEmail(email)) return 50000 - demoClaims.reduce((sum, claim) => sum + claim.amount, 0) + 65000;

  const { data: lastTx } = await supabase
    .from('transactions').select('balance_after').eq('user_email', email)
    .order('created_at', { ascending: false }).limit(1).maybeSingle();

  if (lastTx && (lastTx as any).balance_after != null) return parseFloat((lastTx as any).balance_after);

  const { data: user } = await supabase.from('users').select('advance_amount').eq('email', email).maybeSingle();
  if (user) return parseFloat((user as any).advance_amount) || 0;
  return 0;
}

async function getUserBalanceSnapshots(emails: string[]) {
  const normalizedEmails = [...new Set(emails.map((email) => email.trim().toLowerCase()).filter(Boolean))];
  if (!normalizedEmails.length) return new Map<string, { balance: number; lastTransactionAt: string | null }>();

  const { data, error } = await supabase.rpc('get_user_balance_snapshots', { p_user_emails: normalizedEmails });
  if (error) throw error;
  const snapshotRows = (data || []) as Array<{
    user_email: string;
    current_balance: number | string | null;
    last_transaction_at: string | null;
  }>;
  return new Map<string, { balance: number; lastTransactionAt: string | null }>(
    snapshotRows.map((row) => [
      String(row.user_email || '').toLowerCase(),
      { balance: Number(row.current_balance) || 0, lastTransactionAt: row.last_transaction_at || null },
    ])
  );
}

// ============= CLAIMS =============
export async function validateClaimSubmissionRules(userEmail: string, expenses: ClaimExpenseRuleInput[]) {
  const missingDateIndex = expenses.findIndex((expense) => !normalizeExpenseDate(expense.claimDate));
  if (missingDateIndex >= 0) throw new Error(`Expense #${missingDateIndex + 1} needs a claim date.`);

  const futureDateIndex = findFutureExpenseIndex(expenses);
  if (futureDateIndex >= 0) throw new Error(`Expense #${futureDateIndex + 1} cannot use a future date.`);

  const duplicatePair = findDuplicateExpensePair(expenses);
  if (duplicatePair) {
    throw new Error(`Expenses #${duplicatePair.firstIndex + 1} and #${duplicatePair.duplicateIndex + 1} have the same date, category, project code, and amount.`);
  }

  if (isDemoEmail(userEmail)) return;

  const { data, error } = await supabase
    .from('claims')
    .select('claim_id, claim_number, status, expense_items(expense_date, category, project_code, amount_with_bill, amount_without_bill)')
    .eq('user_email', userEmail);
  if (error) throw new Error(`Could not verify duplicate expenses: ${error.message}`);

  const submittedFingerprints = new Map(expenses.map((expense, index) => [expenseFingerprint(expense), index]));
  for (const storedClaim of (data || []) as any[]) {
    if (normalizeStatus(storedClaim.status).includes('reject')) continue;
    for (const storedExpense of storedClaim.expense_items || []) {
      const storedDate = normalizeExpenseDate(storedExpense.expense_date || '');
      if (!storedDate) continue;
      const fingerprint = expenseFingerprint({
        claimDate: storedDate,
        category: storedExpense.category || '',
        projectCode: storedExpense.project_code || '',
        amountWithBill: parseFloat(storedExpense.amount_with_bill || 0),
        amountWithoutBill: parseFloat(storedExpense.amount_without_bill || 0),
      });
      const submittedIndex = submittedFingerprints.get(fingerprint);
      if (submittedIndex != null) {
        const claimNumber = storedClaim.claim_number || storedClaim.claim_id;
        throw new Error(`Possible duplicate: expense #${submittedIndex + 1} matches the date, category, project code, and amount in ${claimNumber}.`);
      }
    }
  }
}

export async function submitClaim(claim: {
  claimId?: string;
  site: string;
  workId?: string;
  customerName?: string;
  expenses: Array<{ category: string; projectCode: string; customerName?: string; claimDate: string; description: string; amountWithBill: number; amountWithoutBill: number; attachmentIds?: string[] }>;
  fileIds?: string[];
}, userEmail: string, userName: string) {
  await validateClaimSubmissionRules(userEmail, claim.expenses);

  if (isDemoEmail(userEmail)) {
    return { ok: true, message: `Demo claim submitted for ${userName}. Supabase was not changed.` };
  }

  const claimID = claim.claimId && /^C-\d+$/.test(claim.claimId)
    ? claim.claimId
    : 'C-' + Date.now();
  
  let totalWithBill = 0, totalWithoutBill = 0;
  const allFileIds = collectClaimFileIds(claim);

  const expenseItems = claim.expenses.map(e => {
    totalWithBill += (e.amountWithBill || 0);
    totalWithoutBill += (e.amountWithoutBill || 0);
    return {
      claim_id: claimID,
      category: e.category,
      project_code: e.projectCode || '',
      customer_name: e.customerName || claim.customerName || null,
      expense_date: e.claimDate || null,
      description: e.description,
      amount_with_bill: e.amountWithBill || 0,
      amount_without_bill: e.amountWithoutBill || 0,
      attachment_ids: uniqueFileIds(e.attachmentIds),
    };
  });

  const assignedWork = await resolveClaimWork(claim.site, claim.workId);
  const managerEmail = assignedWork.managerEmail;

  const grandTotal = totalWithBill + totalWithoutBill;

  // Get company workflow settings
  const companySettings = await getCompanySettings();
  // Work-based claims always require admin verification and their assigned manager.
  const status = STATUS_SUBMITTED;
  const managerApprovalStatus = 'Not Started';

  const { data: claimNumber, error: submissionError } = await supabase.rpc('submit_claim_secure', {
    p_claim: {
      claim_id: claimID, site_name: claim.site, work_id: assignedWork.workId,
      customer_name: claim.customerName || null, drive_file_ids: allFileIds,
    },
    p_expenses: expenseItems,
  });
  if (submissionError) throw new Error('Claim submission failed: ' + submissionError.message);
  const { data: submittedClaim } = await supabase
    .from('claims')
    .select('created_at')
    .eq('claim_id', claimID)
    .maybeSingle();
  const submittedAt = (submittedClaim as any)?.created_at || new Date().toISOString();

  const primaryProjectCode = claim.expenses.find((expense) => expense.projectCode)?.projectCode || '';
  const expenseItemsForEmail = claim.expenses.map(mapSubmittedExpenseForEmail);
  const appUrl = getAppUrl(companySettings);
  const attachmentsForEmail = mapAttachmentEmailData(allFileIds, appUrl);

  // Notifications & audit
  await logAudit('claim_submitted', userEmail, 'claim', claimID, `Amount: ₹${grandTotal}`);
  const adminVerifiers = await getAdminVerifierEmails();
  await Promise.all(adminVerifiers.map((email) =>
    createNotification(email, 'Claim Awaiting Admin Verification', `${userName} submitted claim ${claimID} for ${assignedWork.workName} (Rs. ${grandTotal.toLocaleString('en-IN')})`, 'info', claimID)
  ));
  await createNotification(userEmail, 'Claim Submitted', `Your claim ${claimID} has been submitted successfully.`, 'success', claimID);
  await sendEmailNotification('claim_submitted_user', userEmail, { 
    claim_id: claimID,
    claim_number: claimNumber, 
    generated_on: submittedAt,
    submitted_by: userName,
    submission_date: submittedAt,
    project_site: claim.site,
    work_name: assignedWork.workName,
    customer_name: claim.customerName || '',
    primary_project_code: primaryProjectCode,
    status,
    total_amount: grandTotal, 
    total_with_bill: totalWithBill,
    total_without_bill: totalWithoutBill,
    employee_name: userName,
    currency: '₹',
    items: expenseItemsForEmail,
    attachments: attachmentsForEmail,
  });
  if (isPendingAdminVerificationStatus(status)) {
    const adminVerifiers = await getAdminVerifierEmails();
    await Promise.all(adminVerifiers.map((email) =>
      sendEmailNotification('claim_submitted_manager', email, {
        claim_id: claimID,
        claim_number: claimNumber,
        generated_on: submittedAt,
        employee_name: userName,
        employee_email: userEmail,
        project_site: claim.site,
    work_name: assignedWork.workName,
        customer_name: claim.customerName || '',
        primary_project_code: primaryProjectCode,
        submission_date: submittedAt,
        manager_status: managerEmail ? 'Not Started' : 'Not Required',
        admin_status: 'Pending Verification',
        total_amount: grandTotal,
        total_with_bill: totalWithBill,
        total_without_bill: totalWithoutBill,
        currency: 'Rs.',
        items: expenseItemsForEmail,
        attachments: attachmentsForEmail,
        approve_link: buildClaimActionLink(appUrl, claimID, 'approve', 'admin', email),
        reject_link: buildClaimActionLink(appUrl, claimID, 'reject', 'admin', email),
      })
    ));
  }
  return { ok: true, id: claimNumber, message: `Claim ${claimNumber} submitted. Status: ${status}` };
}

// ============= APPROVALS =============
export async function getPendingManagerClaims(userEmail: string, userRole: string) {
  if (isDemoEmail(userEmail)) {
    return visibleDemoClaims(userEmail, userRole)
      .filter((claim) => isPendingManagerStatus(claim.status))
      .map((claim) => ({ ...claim, claimId: claim.claimIdInternal }));
  }

  const { data: claims } = await supabase.from('claims').select('*')
    .in('status', [STATUS_ADMIN_VERIFIED, STATUS_PENDING_MANAGER_APPROVAL])
    .order('created_at', { ascending: false });

  if (!claims) return [];
  const myEmail = userEmail.toLowerCase();
  const role = userRole.toLowerCase();

  return (claims as any[]).filter(c => {
    if (role === 'admin' || role === 'super admin') return true;
    if (role === 'manager') return String(c.manager_email || '').toLowerCase() === myEmail;
    return false;
  }).map(c => ({
    claimId: c.claim_number || c.claim_id,
    claimIdInternal: c.claim_id,
    date: c.created_at,
    submittedBy: c.submitted_by,
    userEmail: c.user_email,
    site: c.site_name,
    workId: c.work_id,
    workName: c.work_name,
    totalWithBill: parseFloat(c.total_with_bill || 0),
    totalWithoutBill: parseFloat(c.total_without_bill || 0),
    submittedAmount: getSubmittedAmount(c),
    verifiedAmount: c.verified_amount == null ? null : parseFloat(c.verified_amount),
    amount: getClaimAmount(c),
    managerEmail: c.manager_email,
    status: c.status,
  }));
}

export async function getPendingAdminClaims() {
  if (isDemoMode()) {
    return demoClaims
      .filter((claim) => isPendingAdminVerificationStatus(claim.status))
      .map((claim) => ({ ...claim, claimId: claim.claimIdInternal }));
  }

  const { data: claims } = await supabase.from('claims').select('*').order('created_at', { ascending: false });
  if (!claims) return [];

  return (claims as any[]).filter(c => {
    return isPendingAdminVerificationStatus(c.status);
  }).map(c => ({
    claimId: c.claim_number || c.claim_id,
    claimIdInternal: c.claim_id,
    date: c.created_at,
    submittedBy: c.submitted_by,
    userEmail: c.user_email,
    site: c.site_name,
    workId: c.work_id,
    workName: c.work_name,
    totalWithBill: parseFloat(c.total_with_bill || 0),
    totalWithoutBill: parseFloat(c.total_without_bill || 0),
    submittedAmount: getSubmittedAmount(c),
    verifiedAmount: c.verified_amount == null ? null : parseFloat(c.verified_amount),
    amount: getClaimAmount(c),
    managerEmail: c.manager_email,
    status: c.status,
  }));
}

export async function getPendingSuperAdminClaims(userEmail = '', userRole = 'Super Admin') {
  if (isDemoMode()) {
    return demoClaims
      .filter((claim) => isPendingSuperAdminStatus(claim.status))
      .map((claim) => ({ ...claim, claimId: claim.claimIdInternal }));
  }

  const { data: claims } = await supabase.from('claims').select('*').order('created_at', { ascending: false });
  if (!claims) return [];
  const { data: currentUser } = await supabase.from('users').select('department_id').eq('email', userEmail).maybeSingle();
  const currentUserDepartmentId = currentUser?.department_id ?? null;

  return (claims as any[]).filter(c => {
    if (!isPendingSuperAdminStatus(c.status)) return false;
    if (userRole.toLowerCase() !== 'super admin') return true;
    return c.department_id === (currentUserDepartmentId || null);
  }).map(c => ({
    claimId: c.claim_number || c.claim_id,
    claimIdInternal: c.claim_id,
    date: c.created_at,
    submittedBy: c.submitted_by,
    userEmail: c.user_email,
    site: c.site_name,
    workId: c.work_id,
    workName: c.work_name,
    totalWithBill: parseFloat(c.total_with_bill || 0),
    totalWithoutBill: parseFloat(c.total_without_bill || 0),
    submittedAmount: getSubmittedAmount(c),
    verifiedAmount: c.verified_amount == null ? null : parseFloat(c.verified_amount),
    amount: getClaimAmount(c),
    managerEmail: c.manager_email,
    status: c.status,
  }));
}

async function callClaimApproval(stage: string, action: string, claimId: string, payload: Record<string, unknown>) {
  const token = localStorage.getItem('claimsToken') || '';
  const eventId = crypto.randomUUID();
  const { data: identityCaptured, error: identityError } = await supabase.rpc('capture_claim_approval_ip', {
    p_token: token,
    p_event_id: eventId,
  });
  if (identityError || identityCaptured !== true) {
    throw new Error('We could not capture this approval’s IP address, so the claim was not changed. Refresh and retry.');
  }
  const { data, error } = await supabase.functions.invoke('claim-approval', {
    body: { token, claimId, stage, action, payload, eventId },
  });
  if (error) {
    const response = error.context as Response | undefined;
    const detail = response && typeof response.json === 'function'
      ? await response.clone().json().catch(() => null)
      : null;
    throw new Error(detail?.message || error.message || 'Approval could not be completed');
  }
  if (!data?.ok) throw new Error(data?.message || 'Approval could not be completed');
  return { error: null };
}

async function commitRowApproval(claim: any, stage: string, rows: Record<string, number>, updates: any, note?: string, accountingRows?: unknown[]) {
  return callClaimApproval(stage, 'approve', claim.claim_id, {
    expectedStatus: claim.status,
    amounts: rows,
    expectedTotal: updates.verified_amount,
    skipManager: updates.manager_approval_status === 'Skipped',
    note: note || null,
    accountingRows: accountingRows || null,
  });
}

export async function approveClaimAsManager(claimId: string, approverEmail: string, description?: string, verifiedAmountInput?: number, rowAmounts?: Record<string, number>) {
  if (isDemoEmail(approverEmail)) return;

  const { data: claim } = await supabase.from('claims').select('*').eq('claim_id', claimId).single();
  if (!claim) throw new Error('Claim not found');
  const claimData = claim as any;
  if (!isPendingManagerStatus(claimData.status)) {
    throw new Error(`This manager approval link is no longer valid. The claim is currently "${claimData.status || 'Unknown'}".`);
  }
  if (claimData.work_id && String(claimData.manager_email || '').toLowerCase() !== approverEmail.toLowerCase()) {
    throw new Error('Only the manager assigned to this work can approve this claim.');
  }
  
  const updates: any = {
    status: STATUS_MANAGER_APPROVED,
    manager_approval_status: 'Approved',
    manager_approval_date: new Date().toISOString(),
  };
  if (verifiedAmountInput != null) {
    updates.verified_amount = normalizeVerifiedAmount(verifiedAmountInput, getClaimAmount(claimData) || getSubmittedAmount(claimData), getSubmittedAmount(claimData));
  }
  if (rowAmounts) await commitRowApproval(claimData, 'manager', rowAmounts, updates, description);
  else await callClaimApproval('manager', 'approve', claimId, { expectedStatus: claimData.status, verifiedAmount: updates.verified_amount ?? getClaimAmount(claimData), note: description || null });

  await logAudit('claim_manager_approved', approverEmail, 'claim', claimId, description || undefined);
  if (claim) {
    const superAdminApprovers = await getSuperAdminApproverEmails(claimData.department_id);
    const appUrl = getAppUrl(await getCompanySettings());
    await createNotification(claimData.user_email, 'Claim Approved by Manager', `Your claim ${claimId} has been approved by the manager and sent for final approval.`, 'success', claimId);
    await Promise.all(superAdminApprovers.map((email) =>
      createNotification(email, 'Claim Awaiting Final Approval', `${claimData.submitted_by} claim ${claimId} is pending final approval.`, 'info', claimId)
    ));
    const submittedAmt = getSubmittedAmount(claimData);
    const verifiedAmt = verifiedAmountInput == null ? (claimData.verified_amount == null ? getClaimAmount(claimData) : parseFloat(claimData.verified_amount)) : verifiedAmountInput;
    const emailSummary = await getClaimEmailSummary(claimId, claimData);
    await sendEmailNotification('claim_approved', claimData.user_email, {
      claim_no: claimData.claim_number || claimId,
      total: getClaimAmount(claimData),
      total_with_bill: emailSummary.totalWithBill,
      total_without_bill: emailSummary.totalWithoutBill,
      submitted_amount: submittedAmt,
      verified_amount: verifiedAmt,
      approved_by: approverEmail,
      employee_name: claimData.user_name || claimData.submitted_by || 'there',
      currency: '₹',
      status: STATUS_MANAGER_APPROVED,
      items: emailSummary.items,
    });
    queueEmailNotifications(superAdminApprovers.map((email) =>
      sendEmailNotification('claim_submitted_manager', email, {
        claim_id: claimId,
        claim_number: claimData.claim_number || claimId,
        employee_name: claimData.submitted_by,
        employee_email: claimData.user_email,
        project_site: claimData.site_name,
        work_name: claimData.work_name || '',
        primary_project_code: emailSummary.primaryProjectCode,
        submission_date: claimData.created_at,
        manager_status: 'Approved',
        admin_status: 'Pending Final Approval',
        total_amount: emailSummary.totalAmount,
        total_with_bill: emailSummary.totalWithBill,
        total_without_bill: emailSummary.totalWithoutBill,
        submitted_amount: getSubmittedAmount(claimData),
        verified_amount: verifiedAmt,
        currency: '₹',
        items: emailSummary.items,
        attachments: mapAttachmentEmailData(claimData.drive_file_ids || [], appUrl),
        approve_link: buildClaimActionLink(appUrl, claimId, 'approve', 'super-admin', email),
        reject_link: buildClaimActionLink(appUrl, claimId, 'reject', 'super-admin', email),
      })
    ));
  }
}

export async function approveClaimAsAdmin(claimId: string, approverEmail: string, description?: string, verifiedAmountInput?: number, rowAmounts?: Record<string, number>) {
  if (isDemoEmail(approverEmail)) return;

  const { data: claim } = await supabase.from('claims').select('*').eq('claim_id', claimId).single();
  if (!claim) throw new Error('Claim not found');

  const c = claim as any;
  if (!isPendingAdminVerificationStatus(c.status)) {
    throw new Error(`This admin approval link is no longer valid. The claim is currently "${c.status || 'Unknown'}".`);
  }
  const submittedAmount = getSubmittedAmount(c);
  const verifiedAmount = normalizeVerifiedAmount(verifiedAmountInput, getClaimAmount(c) || submittedAmount, submittedAmount);
  const settings = await getCompanySettings();
  const requireManager = settings?.require_manager_approval ?? true;
  const managerEmail = String(c.manager_email || '').trim().toLowerCase();
  const submitterEmail = String(c.user_email || '').trim().toLowerCase();
  let isAssignedManagerSubmitter = false;
  if (requireManager && managerEmail && managerEmail === submitterEmail) {
    const { data: submitter } = await supabase.from('users').select('active,role').eq('email', submitterEmail).maybeSingle();
    isAssignedManagerSubmitter = isActiveAssignedManagerSubmitter({
      submitterEmail,
      managerEmail,
      managerRole: submitter?.role,
      managerActive: submitter?.active,
    });
  }
  const skipManagerStage = !requireManager || !managerEmail || (await isManagerAlsoSuperAdmin(managerEmail)) || isAssignedManagerSubmitter;
  if (!skipManagerStage) {
    const { data: assignedManager } = await supabase.from('users').select('active,role').eq('email', managerEmail).single();
    if (!assignedManager?.active || !['Manager', 'Super Admin'].includes(assignedManager.role)) {
      throw new Error('The assigned work manager is inactive. Restore the manager before forwarding this claim.');
    }
  }
  const nextStatus = skipManagerStage ? STATUS_MANAGER_APPROVED : STATUS_ADMIN_VERIFIED;
  const managerApprovalStatus = skipManagerStage ? 'Skipped' : 'Pending';

  const claimUpdates = {
    status: nextStatus,
    manager_approval_status: managerApprovalStatus,
    admin_email: approverEmail,
    admin_approval_date: new Date().toISOString(),
    verified_amount: verifiedAmount,
  };
  if (rowAmounts) await commitRowApproval(c, 'admin', rowAmounts, claimUpdates, description);
  else await callClaimApproval('admin', 'approve', claimId, { expectedStatus: c.status, verifiedAmount, skipManager: skipManagerStage, note: description || null });

  const amountNote = `Submitted: Rs. ${submittedAmount.toLocaleString('en-IN')} | Verified: Rs. ${verifiedAmount.toLocaleString('en-IN')}`;
  const selfManagerSkipReason = 'Manager approval automatically skipped because the claim was submitted by the assigned project manager.';
  await logAudit('claim_admin_verified', approverEmail, 'claim', claimId, `${amountNote}${description ? ` | ${description}` : ''}${isAssignedManagerSubmitter ? ` | ${selfManagerSkipReason}` : skipManagerStage ? ' | Manager stage skipped' : ' | Forwarded to manager'}`);
  await createNotification(c.user_email, 'Claim Verified by Admin', `Your claim ${claimId} has been verified by admin for Rs. ${verifiedAmount.toLocaleString('en-IN')}.`, 'success', claimId);

  const appUrl = getAppUrl(settings);
  const amount = verifiedAmount;
  const emailSummary = await getClaimEmailSummary(claimId, c);

  if (skipManagerStage) {
    const superAdminApprovers = await getSuperAdminApproverEmails(c.department_id);
    await Promise.all(superAdminApprovers.map((email) =>
      createNotification(email, 'Claim Awaiting Final Approval', `${c.submitted_by} claim ${claimId} is pending final approval.`, 'info', claimId)
    ));
    queueEmailNotifications(superAdminApprovers.map((email) =>
      sendEmailNotification('claim_submitted_manager', email, {
        claim_id: claimId,
        claim_number: c.claim_number || claimId,
        employee_name: c.submitted_by,
        employee_email: c.user_email,
        project_site: c.site_name,
        work_name: c.work_name || '',
        primary_project_code: emailSummary.primaryProjectCode,
        submission_date: c.created_at,
        manager_status: 'Skipped',
        admin_status: 'Pending Final Approval',
        total_amount: amount,
        total_with_bill: emailSummary.totalWithBill,
        total_without_bill: emailSummary.totalWithoutBill,
        submitted_amount: submittedAmount,
        verified_amount: verifiedAmount,
        currency: 'Rs.',
        items: emailSummary.items,
        attachments: mapAttachmentEmailData(c.drive_file_ids || [], appUrl),
        approve_link: buildClaimActionLink(appUrl, claimId, 'approve', 'super-admin', email),
        reject_link: buildClaimActionLink(appUrl, claimId, 'reject', 'super-admin', email),
      })
    ));
  } else {
    await createNotification(managerEmail, 'Claim Awaiting Manager Approval', `${c.submitted_by} claim ${claimId} has been verified by admin and is pending your approval.`, 'info', claimId);
    await sendEmailNotification('claim_submitted_manager', managerEmail, {
      claim_id: claimId,
      claim_number: c.claim_number || claimId,
      employee_name: c.submitted_by,
      employee_email: c.user_email,
      project_site: c.site_name,
        work_name: c.work_name || '',
      primary_project_code: emailSummary.primaryProjectCode,
      submission_date: c.created_at,
      manager_status: 'Pending',
      admin_status: 'Verified',
      total_amount: amount,
      total_with_bill: emailSummary.totalWithBill,
      total_without_bill: emailSummary.totalWithoutBill,
      submitted_amount: submittedAmount,
      verified_amount: verifiedAmount,
      currency: 'Rs.',
      items: emailSummary.items,
      attachments: mapAttachmentEmailData(c.drive_file_ids || [], appUrl),
      approve_link: buildClaimActionLink(appUrl, claimId, 'approve', 'manager', managerEmail),
      reject_link: buildClaimActionLink(appUrl, claimId, 'reject', 'manager', managerEmail),
    });
  }
}

export async function approveClaimAsSuperAdmin(claimId: string, approverEmail: string, description?: string, verifiedAmountInput?: number, rowAmounts?: Record<string, number>) {
  if (isDemoEmail(approverEmail)) return;

  const { data: claim } = await supabase.from('claims').select('*').eq('claim_id', claimId).single();
  if (!claim) throw new Error('Claim not found');

  const c = claim as any;
  if (!isPendingSuperAdminStatus(c.status)) {
    throw new Error(`This final approval link is no longer valid. The claim is currently "${c.status || 'Unknown'}".`);
  }
  const submittedAmount = getSubmittedAmount(c);
  const persistedVerified = c.verified_amount == null ? null : parseFloat(c.verified_amount);
  const amount = normalizeVerifiedAmount(verifiedAmountInput ?? persistedVerified ?? getClaimAmount(c), getClaimAmount(c), submittedAmount);

  const finalApprovalDate = new Date().toISOString();
  const updates: any = {
    status: STATUS_ACCOUNTS_VERIFICATION,
    final_approval_email: approverEmail,
    final_approval_date: finalApprovalDate,
    verified_amount: amount,
  };
  if (rowAmounts) await commitRowApproval(c, 'super-admin', rowAmounts, updates, description);
  else await callClaimApproval('super-admin', 'approve', claimId, { expectedStatus: c.status, verifiedAmount: amount, note: description || null });

  const approvedAmount = amount;
    const emailSummary = await getClaimEmailSummary(claimId, c);
    await logAudit('claim_final_approved', approverEmail, 'claim', claimId, description ? `Amount: Rs. ${approvedAmount} | ${description}` : `Amount: Rs. ${approvedAmount}`);
    await createNotification(c.user_email, 'Claim Sent for Accounts Verification', `Your claim ${claimId} has final approval and is now with accounts verification.`, 'success', claimId);
    const accountsUsers = await getAccountsUserEmails();
    const appUrl = getAppUrl(await getCompanySettings());
    await Promise.all(accountsUsers.map((email) => Promise.all([
      createNotification(email, 'Claim Ready for Accounts', `${c.submitted_by} claim ${c.claim_number || claimId} is ready for payment processing.`, 'info', claimId),
      sendEmailNotification('claim_ready_accounts', email, {
        claim_no: c.claim_number || claimId,
        employee_name: c.submitted_by,
        employee_email: c.user_email,
        project_site: c.site_name,
        work_name: c.work_name || '',
        approved_by: approverEmail,
        submitted_amount: submittedAmount,
        verified_amount: approvedAmount,
        total_with_bill: emailSummary.totalWithBill,
        total_without_bill: emailSummary.totalWithoutBill,
        currency: 'Rs.',
        items: emailSummary.items,
        attachments: mapAttachmentEmailData(c.drive_file_ids || [], appUrl),
        accounts_link: `${appUrl.replace(/\/+$/, '')}/accounts-processing`,
      }),
    ])));
  await sendEmailNotification('claim_approved', c.user_email, {
      claim_no: c.claim_number || claimId,
      total: approvedAmount,
      total_with_bill: emailSummary.totalWithBill,
      total_without_bill: emailSummary.totalWithoutBill,
      submitted_amount: submittedAmount,
      verified_amount: approvedAmount,
      approved_by: approverEmail,
      employee_name: c.user_name || c.submitted_by || 'there',
      currency: 'Rs.',
      status: STATUS_ACCOUNTS_VERIFICATION,
      items: emailSummary.items,
  });
  return;
  {

  // Create settlement/credit transaction for the final approval using a clear reversal+adjustment so ledger shows waived amount as a separate line.
  const approvedAmount = amount; // getClaimAmount(c)
  const currentBalance = await getCurrentBalance(c.user_email);

  // Simpler: credit the approved amount (settlement). To also show a waived line in ledger
  // we create a separate waive-off debit when approved < submitted by reversing the difference.
  // Current balance is the balance after submission (so adding amount yields final desired balance)
  const afterCredit = currentBalance + amount;
  await supabase.from('transactions').insert({
    user_email: c.user_email,
    admin_email: approverEmail,
    type: 'claim_approved',
    reference_id: claimId,
    credit: amount,
    debit: 0,
    balance_after: afterCredit,
    description: `Claim ${c.claim_number || claimId} approved - settlement for Rs. ${amount.toLocaleString('en-IN')}`,
  });

  // If approved is less than submitted, add a waived (deduction) transaction for clarity.
  if (submittedAmount > amount) {
    const diff = submittedAmount - amount;
    const afterDeduction = afterCredit - diff;
    // Record actual deduction so ledger shows claim deduction and user balance reflects it
    await supabase.from('transactions').insert({
      user_email: c.user_email,
      admin_email: approverEmail,
      type: 'claim_waived',
      reference_id: claimId,
      credit: 0,
      debit: diff,
      balance_after: afterDeduction,
        description: `Claim ${c.claim_number || claimId} deduction - waived amount of Rs. ${diff.toLocaleString('en-IN')}`,
    });
    await logAudit('claim_waived_recorded', approverEmail, 'claim', claimId, `Waived: ₹${diff.toLocaleString('en-IN')}`);
  }

  await logAudit('claim_admin_approved', approverEmail, 'claim', claimId, description ? `Amount: ₹${approvedAmount} | ${description}` : `Amount: ₹${approvedAmount}`);
  await createNotification(c.user_email, 'Claim Fully Approved', `Your claim ${claimId} has been approved by admin. ₹${approvedAmount.toLocaleString('en-IN')} settled.`, 'success', claimId);
  const emailSummary = await getClaimEmailSummary(claimId, c);
  await sendEmailNotification('claim_approved', c.user_email, { 
    claim_no: c.claim_number || claimId, 
    total: approvedAmount,
    total_with_bill: emailSummary.totalWithBill,
    total_without_bill: emailSummary.totalWithoutBill,
    submitted_amount: submittedAmount,
    verified_amount: approvedAmount,
    approved_by: approverEmail,
    employee_name: c.user_name || c.submitted_by || 'there',
    currency: '₹',
    status: STATUS_CLOSED,
    items: emailSummary.items,
  });
  }
}

function mapClaimQueueRow(c: any) {
  return {
    claimId: c.claim_number || c.claim_id,
    claimIdInternal: c.claim_id,
    date: c.created_at,
    submittedBy: c.submitted_by,
    userEmail: c.user_email,
    site: c.site_name,
    workId: c.work_id,
    workName: c.work_name,
    customerName: c.customer_name,
    totalWithBill: parseFloat(c.total_with_bill || 0),
    totalWithoutBill: parseFloat(c.total_without_bill || 0),
    submittedAmount: getSubmittedAmount(c),
    verifiedAmount: c.verified_amount == null ? null : parseFloat(c.verified_amount),
    paidAmount: c.paid_amount == null ? null : parseFloat(c.paid_amount),
    amount: getClaimAmount(c),
    status: c.status,
    accountsVerifiedBy: c.accounts_verified_email,
    accountsVerifiedDate: c.accounts_verified_date,
    paidBy: c.paid_email,
    paidDate: c.paid_date,
    paymentReference: c.payment_reference,
    sapExported: !!c.sap_exported,
    sapExportedAt: c.sap_exported_at,
    sapExportBatchId: c.sap_export_batch_id,
    paymentVoucherCode: c.payment_voucher_code,
    paymentVoucherGeneratedAt: c.payment_voucher_generated_at,
  };
}

export async function getAccountsClaims() {
  if (isDemoMode()) {
    return demoClaims
      .filter((claim) => isPendingAccountsStatus(claim.status) || isAccountsProcessingStatus(claim.status))
      .map((claim) => ({ ...claim, claimIdInternal: claim.claimIdInternal || claim.claimId }));
  }

  const { data } = await supabase
    .from('claims')
    .select('*')
    .in('status', [STATUS_ACCOUNTS_VERIFICATION, LEGACY_STATUS_SENT_TO_ACCOUNTS, STATUS_ACCOUNTS_VERIFIED, STATUS_ACCOUNTS_PROCESSING, STATUS_PAYMENT_PROCESSING])
    .order('created_at', { ascending: false });

  return (data || []).map(mapClaimQueueRow);
}

function normalizeSapCategory(category: string) {
  return String(category || '').trim().toLowerCase();
}

function sapBucketForCategory(category: string): 'boarding' | 'travel' | 'da' | 'other' {
  const normalized = normalizeSapCategory(category);
  if (normalized === 'lodging') return 'boarding';
  if (['fuel', 'toll / parking', 'travel & transport', 'travel'].includes(normalized)) return 'travel';
  if (normalized === 'da') return 'da';
  return 'other';
}

type SapReportBucket = 'boarding' | 'travel' | 'da' | 'other';
type SapExpenseReportConfig = {
  columns: { code: string; name: string; gl_code: string }[];
  resolve: (category: string) => { bucket: SapReportBucket | 'custom'; groupCode: string };
};

async function getSapExpenseReportConfig(): Promise<SapExpenseReportConfig> {
  if (isDemoMode()) return {
    columns: [
      { code: 'boarding', name: 'Boarding / room rent', gl_code: '' },
      { code: 'other', name: 'Other expenses', gl_code: '' },
      { code: 'da', name: 'Per diem (DA)', gl_code: '' },
      { code: 'travel', name: 'Travel expenses', gl_code: '' },
    ],
    resolve: category => ({ bucket: sapBucketForCategory(category), groupCode: sapBucketForCategory(category) }),
  };
  const [categoriesResult, groupsResult] = await Promise.all([
    supabase.from('app_lists').select('value,sap_expense_group').eq('type', 'category'),
    supabase.from('sap_expense_groups').select('code,name,gl_code').order('line_number').order('name'),
  ]);
  if (categoriesResult.error) throw categoriesResult.error;
  if (groupsResult.error) throw groupsResult.error;
  const categoryGroups = new Map<string, string>();
  (categoriesResult.data || []).forEach((row: any) => categoryGroups.set(normalizeSapCategory(row.value), String(row.sap_expense_group || '')));
  const columns = (groupsResult.data || []).map((group: any) => ({ code: String(group.code), name: String(group.name), gl_code: String(group.gl_code) }));
  const hasUnmappedCategories = [...categoryGroups.values()].some(groupCode => !groupCode || !columns.some(column => column.code === groupCode));
  if (hasUnmappedCategories) columns.push({ code: 'unmapped', name: 'Unmapped / Requires GL', gl_code: '' });
  const knownGroups = new Set(columns.map(group => group.code));
  return {
    columns,
    resolve: (category: string) => {
      const key = normalizeSapCategory(category);
      const mapped = categoryGroups.get(key);
      if (mapped && knownGroups.has(mapped)) return { bucket: mapped === 'boarding' || mapped === 'travel' || mapped === 'da' || mapped === 'other' ? mapped : 'custom', groupCode: mapped };
      if (categoryGroups.has(key)) return { bucket: 'custom', groupCode: 'unmapped' };
      const fallback = sapBucketForCategory(category);
      return { bucket: fallback, groupCode: knownGroups.has(fallback) ? fallback : 'other' };
    },
  };
}

function formatSapDate(value?: string | null) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

function amountFromExpense(row: any) {
  return toNumber(row.amount_with_bill) + toNumber(row.amount_without_bill);
}

type SapCustomerResolver = (projectCode?: string | null, projectSite?: string | null) => string;

function singleCustomerName(value: unknown) {
  const names = normalizeCustomerList(value);
  return names.length === 1 ? names[0] : '';
}

async function getSapCustomerResolver(): Promise<SapCustomerResolver> {
  if (isDemoMode()) {
    const options = demoDropdownOptions();
    const projectCustomer = new Map(options.projects.map((project: any) => [project.name, singleCustomerName(project.customerNames)]));
    const projectCodeCustomer = new Map(options.projectCodes.map((code: any) => [`${code.project}|${code.code}`, singleCustomerName(code.customerNames)]));

    return (projectCode?: string | null, projectSite?: string | null) =>
      projectCodeCustomer.get(`${projectSite || ''}|${projectCode || ''}`)
      || projectCodeCustomer.get(`|${projectCode || ''}`)
      || projectCustomer.get(projectSite || '')
      || '';
  }

  const { data, error } = await supabase
    .from('app_lists')
    .select('type,value,project,project_code,customer_names')
    .eq('active', true);
  if (error) {
    console.warn('Failed to load SAP customer mappings:', error);
    return () => '';
  }

  const projectCustomer = new Map<string, string>();
  const projectCodeCustomer = new Map<string, string>();

  ((data || []) as any[]).forEach((row) => {
    const type = String(row.type || '').toLowerCase();
    const customer = singleCustomerName(row.customer_names);
    if (!customer) return;

    if (type === 'project') {
      projectCustomer.set(String(row.value || '').trim(), customer);
    }
    if (type === 'projectcode') {
      const project = String(row.project || '').trim();
      const code = String(row.project_code || '').trim();
      if (code) projectCodeCustomer.set(`${project}|${code}`, customer);
      if (code && !projectCodeCustomer.has(`|${code}`)) projectCodeCustomer.set(`|${code}`, customer);
    }
  });

  return (projectCode?: string | null, projectSite?: string | null) =>
    projectCodeCustomer.get(`${String(projectSite || '').trim()}|${String(projectCode || '').trim()}`)
    || projectCodeCustomer.get(`|${String(projectCode || '').trim()}`)
    || projectCustomer.get(String(projectSite || '').trim())
    || '';
}

function parseSapDateValue(value: unknown) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date;
}

function sapDateRange(expenses: any[], fallbackDate?: string | null) {
  const dates = expenses
    .map((expense: any) => parseSapDateValue(expense.expense_date))
    .filter((date): date is Date => !!date)
    .sort((a, b) => a.getTime() - b.getTime());

  if (dates.length > 0) {
    return {
      from: dates[0].toISOString(),
      to: dates[dates.length - 1].toISOString(),
    };
  }

  return {
    from: fallbackDate || '',
    to: fallbackDate || '',
  };
}

function sapRemarks(expenses: any[], fallbackDate: string | null | undefined, projectSite: string) {
  const normalizedExpenses = expenses.map((expense: any, index: number) => ({
    id: String(expense.id || index),
    category: String(expense.category || ''),
    project_code: String(expense.project_code || ''),
    expense_date: String(expense.expense_date || fallbackDate || ''),
    amount_with_bill: Number(expense.amount_with_bill || 0),
    amount_without_bill: Number(expense.amount_without_bill || 0),
    has_tax_invoice: expense.has_tax_invoice,
    tax_invoice_number: expense.tax_invoice_number,
    tax_invoice_date: expense.tax_invoice_date,
    vendor_allocations: expense.vendor_allocations || [],
  }));
  try {
    return buildSapNarration(normalizedExpenses, projectSite);
  } catch (error) {
    return error instanceof Error ? error.message : 'SAP narration exceeds the 254 character limit. Shorten the site or invoice references.';
  }
}

function summarizeSapClaim(c: any, customerResolver?: SapCustomerResolver, reportConfig?: SapExpenseReportConfig) {
  const config = reportConfig || { columns: [], resolve: (category: string) => ({ bucket: sapBucketForCategory(category), groupCode: sapBucketForCategory(category) }) };
  const expenses = c.expense_items || [];
  const totals = expenses.reduce((acc: { boarding: number; travel: number; da: number; other: number }, expense: any) => {
    const mapping = config.resolve(expense.category);
    if (mapping.bucket !== 'custom') acc[mapping.bucket] += amountFromExpense(expense);
    return acc;
  }, { boarding: 0, travel: 0, da: 0, other: 0 });
  const expenseGlAmounts = expenses.reduce((acc: Record<string, number>, expense: any) => {
    const groupCode = config.resolve(expense.category).groupCode;
    acc[groupCode] = (acc[groupCode] || 0) + amountFromExpense(expense);
    return acc;
  }, {});
  const firstExpense = expenses.find((expense: any) => expense.project_code) || expenses[0] || {};
  const firstCustomerExpense = expenses.find((expense: any) => String(expense.customer_name || '').trim()) || {};
  const amount = c.verified_amount == null ? getClaimAmount(c) : toNumber(c.verified_amount);
  const storedCustomerName = String(firstCustomerExpense.customer_name || c.customer_name || '').trim();
  const projectSite = String(c.site_name || '').trim();
  const resolvedCustomerName = customerResolver?.(firstExpense.project_code, projectSite) || '';
  const customerName = storedCustomerName && storedCustomerName !== projectSite
    ? storedCustomerName
    : resolvedCustomerName || storedCustomerName;

  return {
    claimId: c.claim_number || c.claim_id,
    claimIdInternal: c.claim_id,
    projectCode: [...new Set(expenses.map((e: any) => e.project_code).filter(Boolean))].join(', '),
    customerName: [...new Set(expenses.map((e: any) => e.customer_name).filter(Boolean))].join(', ') || customerName,
    employeeName: c.submitted_by || '',
    submittedDate: c.created_at,
    serviceType: c.work_name || c.service_type || 'Site Execution',
    boardingAmount: totals.boarding,
    otherAmount: totals.other,
    daAmount: totals.da,
    travelAmount: totals.travel,
    expenseGlAmounts,
    expenseGlColumns: config.columns,
    grandTotal: amount,
    remarks: sapRemarks(expenses, c.created_at, projectSite || firstExpense.project_code || ''),
    status: c.status,
    sapStatus: c.sap_exported ? 'Exported' : 'Pending',
  };
}

function sapExcelRows(claims: any[], customerResolver?: SapCustomerResolver, reportConfig?: SapExpenseReportConfig) {
  const config = reportConfig || { columns: [], resolve: (category: string) => ({ bucket: sapBucketForCategory(category), groupCode: sapBucketForCategory(category) }) };
  const rows = claims.map((claim) => {
    const summary = summarizeSapClaim(claim, customerResolver, config);
    return {
      'Project code': summary.projectCode,
      'Employee Name': summary.employeeName,
      CustName: summary.customerName,
      PostingDate: formatSapDate(summary.submittedDate),
      'Visit Dt': formatSapDate(summary.submittedDate),
      ID: summary.claimId,
      'Service Type': summary.serviceType,
      ...Object.fromEntries(config.columns.map(column => [column.name, summary.expenseGlAmounts[column.code] || 0])),
      'Grand Total': summary.grandTotal,
      Remarks: summary.remarks,
    };
  });

  const totals = rows.reduce((acc: Record<string, number>, row) => {
    for (const column of config.columns) acc[column.name] = (acc[column.name] || 0) + toNumber(row[column.name]);
    acc['Grand Total'] = (acc['Grand Total'] || 0) + toNumber(row['Grand Total']);
    return acc;
  }, {});

  rows.push({
    'Project code': 'Grand Total',
    'Employee Name': '',
    CustName: '',
    PostingDate: '',
    'Visit Dt': '',
    ID: '',
    'Service Type': '',
    ...Object.fromEntries(config.columns.map(column => [column.name, totals[column.name] || 0])),
    'Grand Total': totals['Grand Total'] || 0,
    Remarks: '',
  });

  return rows;
}

export async function getSapPendingClaims() {
  if (isDemoMode()) return [];

  const customerResolver = await getSapCustomerResolver();
  const reportConfig = await getSapExpenseReportConfig();
  const { data, error } = await supabase
    .from('claims')
    .select('*, expense_items(*)')
    .eq('status', STATUS_ACCOUNTS_VERIFIED)
    .or('sap_exported.is.false,sap_exported.is.null')
    .order('created_at', { ascending: false });
  if (error) throw error;

  return ((data || []) as any[]).map((claim) => summarizeSapClaim(claim, customerResolver, reportConfig));
}

function isSapHistoricalStatus(status?: string | null) {
  const normalized = normalizeStatus(status);
  return normalized === normalizeStatus(STATUS_ACCOUNTS_VERIFIED)
    || normalized === normalizeStatus(STATUS_ACCOUNTS_PROCESSING)
    || normalized === normalizeStatus(STATUS_PAYMENT_PROCESSING)
    || normalized === normalizeStatus(STATUS_PAID);
}

export async function getSapHistoricalClaims() {
  const customerResolver = await getSapCustomerResolver();
  const reportConfig = await getSapExpenseReportConfig();
  if (isDemoMode()) return demoClaims.map((claim) => {
    const projectCode = claim.expenses?.[0]?.projectCode || '';
    return {
      claimId: claim.claimId,
      claimIdInternal: claim.claimIdInternal,
      projectCode,
      customerName: ('customerName' in claim ? String(claim.customerName || '') : '') || customerResolver(projectCode, claim.site) || '',
      employeeName: claim.submittedBy,
      submittedDate: claim.date,
      serviceType: 'Site Execution',
      boardingAmount: 0,
      otherAmount: claim.amount,
      daAmount: 0,
      travelAmount: 0,
      grandTotal: claim.amount,
      remarks: sapRemarks(
        (claim.expenses || []).map((expense: any) => ({ expense_date: expense.claimDate })),
        claim.date,
        claim.site || projectCode || ''
      ),
      status: claim.status,
      sapStatus: 'Preview',
    };
  });

  const { data, error } = await supabase
    .from('claims')
    .select('*, expense_items(*)')
    .order('created_at', { ascending: false });
  if (error) throw error;

  return ((data || []) as any[])
    .filter((claim) => isSapHistoricalStatus(claim.status) || claim.accounts_verified_email || claim.paid_date)
    .slice(0, 200)
    .map((claim) => summarizeSapClaim(claim, customerResolver, reportConfig));
}

async function fetchSapPreviewClaimsByIds(claimIds: string[]) {
  const ids = [...new Set(claimIds.map((id) => String(id || '').trim()).filter(Boolean))];
  if (ids.length === 0) throw new Error('Select at least one claim.');

  const { data, error } = await supabase
    .from('claims')
    .select('*, expense_items(*)')
    .in('claim_id', ids);
  if (error) throw error;

  const claims = (data || []) as any[];
  if (claims.length !== ids.length) throw new Error('One or more selected claims could not be found.');
  return claims;
}

export async function downloadSapPreviewExcel(claimIds: string[], generatedBy?: string) {
  const claims = isDemoMode()
    ? demoClaims.filter((claim) => claimIds.includes(claim.claimIdInternal || claim.claimId)).map((claim: any) => ({
      claim_id: claim.claimIdInternal,
      claim_number: claim.claimId,
      created_at: claim.date,
      submitted_by: claim.submittedBy,
      site_name: claim.site,
      customer_name: claim.customerName || '',
      status: claim.status,
      verified_amount: claim.verifiedAmount ?? claim.amount,
      grand_total: claim.amount,
      total_with_bill: claim.totalWithBill,
      total_without_bill: claim.totalWithoutBill,
      expense_items: (claim.expenses || []).map((expense: any) => ({
        category: expense.category,
        project_code: expense.projectCode,
        amount_with_bill: expense.amountWithBill,
        amount_without_bill: expense.amountWithoutBill,
      })),
    }))
    : await fetchSapPreviewClaimsByIds(claimIds);

  if (claims.length === 0) throw new Error('Select at least one claim.');

  const XLSX = await import('xlsx');
  const customerResolver = await getSapCustomerResolver();
  const reportConfig = await getSapExpenseReportConfig();
  const worksheet = XLSX.utils.json_to_sheet(sapExcelRows(claims, customerResolver, reportConfig));
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'SAP Preview');
  const workbookData = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });
  const blob = new Blob([workbookData], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const generatedAt = new Date();
  const fileName = `SAP_Preview_${generatedAt.toISOString().slice(0, 10).replace(/-/g, '')}_${generatedAt.toTimeString().slice(0, 5).replace(':', '')}.xlsx`;
  let fileUrl = '';

  if (!isDemoMode()) {
    const storagePath = `previews/${generatedAt.getFullYear()}/${String(generatedAt.getMonth() + 1).padStart(2, '0')}/${fileName}`;
    const { error: uploadError } = await supabase.storage
      .from('sap-exports')
      .upload(storagePath, blob, { contentType: blob.type, upsert: true });
    if (uploadError) throw uploadError;
    const { data: signed, error: signError } = await supabase.storage.from('sap-exports').createSignedUrl(storagePath,3600);
    if (signError) throw signError;
    fileUrl = signed.signedUrl;
  }

  const url = fileUrl || URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  document.body.appendChild(link);
  link.click();
  link.remove();
  if (!fileUrl) URL.revokeObjectURL(url);

  if (generatedBy) {
    await logAudit('sap_preview_report_downloaded', generatedBy, 'sap_preview', fileName, `Claims: ${claims.length}`);
  }

  return { fileName, totalClaims: claims.length, fileUrl };
}

export async function getSapExportBatches() {
  if (isDemoMode()) return [];

  const { data, error } = await supabase
    .from('sap_export_batches' as any)
    .select('*')
    .order('generated_at', { ascending: false });
  if (error) throw error;
  return (data || []) as any[];
}

export async function getSapExportBatchClaims(batchId: string) {
  if (isDemoMode()) return [];

  const { data: batch, error: batchError } = await supabase.from('sap_export_batches').select('export_payload').eq('batch_id',batchId).single();
  if (batchError) throw batchError;
  const snapshot = batch?.export_payload as import('./sap-journal').JournalPayload | undefined;
  if (snapshot) return snapshot.claims.map(claim => {
    const headers = snapshot.headers.slice(2).filter((_,i) => snapshot.journalClaims[i] === claim.claimId);
    const ids = new Set(headers.map(h=>h[0]));
    const details = snapshot.details.slice(2).filter(d=>ids.has(d[0]));
    const amount = (line: number) => details.filter(d=>d[1]===line).reduce((sum,d)=>sum+Number(d[4] || 0),0);
    const expenseGlColumns = snapshot.expenseGlGroups || [
      { code: 'boarding', name: 'Boarding / room rent', gl_code: '' },
      { code: 'other', name: 'Other expenses', gl_code: '' },
      { code: 'da', name: 'Per diem (DA)', gl_code: '' },
      { code: 'travel', name: 'Travel expenses', gl_code: '' },
    ];
    const expenseGlAmounts = Object.fromEntries(expenseGlColumns.map(group => [group.code, group.gl_code
      ? details.filter(row => String(row[3]) === group.gl_code).reduce((sum, row) => sum + Number(row[4] || 0), 0)
      : amount(({ boarding: 4, other: 3, da: 2, travel: 1 } as Record<string, number>)[group.code] || 3)]));
    return { claimId: claim.reference, claimIdInternal: claim.claimId, projectCode: [...new Set(headers.map(h=>h[7]))].join(', '), customerName: [...new Set(headers.map(h=>h[2]))].join(', '), employeeName: claim.employeeName, submittedDate: snapshot.postingDate, serviceType: headers[0]?.[5] || '', boardingAmount: amount(4), otherAmount: amount(3), daAmount: amount(2), travelAmount: amount(1), expenseGlAmounts, expenseGlColumns, grandTotal: claim.amount, remarks: headers.map(h=>h[12]).join('; '), status: 'Exported', sapStatus: 'Exported' };
  });

  const { data: items, error: itemsError } = await supabase
    .from('sap_export_batch_items' as any)
    .select('claim_id')
    .eq('batch_id', batchId);
  if (itemsError) throw itemsError;
  const claimIds = ((items || []) as any[]).map((item) => item.claim_id).filter(Boolean);
  if (claimIds.length === 0) return [];

  const { data, error } = await supabase
    .from('claims')
    .select('*, expense_items(*)')
    .in('claim_id', claimIds);
  if (error) throw error;
  const customerResolver = await getSapCustomerResolver();
  const reportConfig = await getSapExpenseReportConfig();
  return ((data || []) as any[]).map((claim) => summarizeSapClaim(claim, customerResolver, reportConfig));
}

export async function logSapReportDownloaded(batchId: string, downloadedBy: string) {
  await logAudit('sap_report_downloaded', downloadedBy, 'sap_export_batch', batchId);
}

export async function ensurePaymentVoucherCode(claimId: string) {
  const { data, error } = await (supabase as any).rpc('assign_payment_voucher_code', {
    target_claim_id: claimId,
  });
  if (error) throw error;
  return String(data || '');
}

export async function approveClaimAsAccounts(claimId: string, accountsEmail: string, note?: string, processingAmountInput?: number, rowAmounts?: Record<string, number>, accountingRows?: unknown[]) {
  if (isDemoEmail(accountsEmail)) return;

  const { data: claim } = await supabase.from('claims').select('*').eq('claim_id', claimId).single();
  if (!claim) throw new Error('Claim not found');
  const c = claim as any;
  if (!isPendingAccountsStatus(c.status)) {
    throw new Error('Only claims in accounts verification can be verified by accounts.');
  }

  const submittedAmount = getSubmittedAmount(c);
  const amount = normalizeVerifiedAmount(processingAmountInput ?? getClaimAmount(c), getClaimAmount(c) || submittedAmount, submittedAmount);
  const updates: any = {
    status: STATUS_ACCOUNTS_VERIFIED,
    accounts_verified_email: accountsEmail,
    accounts_verified_date: new Date().toISOString(),
    accounts_note: note || null,
    verified_amount: amount,
  };
  if (rowAmounts) await commitRowApproval(c, 'accounts', rowAmounts, updates, note, accountingRows);
  else await callClaimApproval('accounts', 'approve', claimId, { expectedStatus: c.status, verifiedAmount: amount, note: note || null });

  await logAudit('claim_accounts_verified', accountsEmail, 'claim', claimId, note ? `Amount: Rs. ${amount} | ${note}` : `Amount: Rs. ${amount}`);
  await createNotification(c.user_email, 'Accounts Verified', `Your claim ${c.claim_number || claimId} has been verified by accounts and is pending SAP entry.`, 'info', claimId);
  const emailSummary = await getClaimEmailSummary(claimId, c);
  await sendEmailNotification('claim_accounts_verified', c.user_email, {
    claim_no: c.claim_number || claimId,
    total: amount,
    total_with_bill: emailSummary.totalWithBill,
    total_without_bill: emailSummary.totalWithoutBill,
    submitted_amount: submittedAmount,
    verified_amount: amount,
    accounts_by: accountsEmail,
    employee_name: c.user_name || c.submitted_by || 'there',
    status: STATUS_ACCOUNTS_VERIFIED,
    note,
    currency: 'Rs.',
    items: emailSummary.items,
  });
}

export async function markClaimPaid(
  claimId: string,
  accountsEmail: string,
  paidAmountInput: number,
  paymentReference?: string,
  note?: string,
  onPaid?: () => void,
) {
  if (isDemoEmail(accountsEmail)) return;

  const { data: claim } = await supabase.from('claims').select('*').eq('claim_id', claimId).single();
  if (!claim) throw new Error('Claim not found');
  const c = claim as any;
  if (!isAccountsProcessingStatus(c.status)) {
    throw new Error('Only accounts processing claims can be marked paid.');
  }

  const paidAmount = normalizeVerifiedAmount(paidAmountInput, getClaimAmount(c));
  if (paidAmount <= 0) throw new Error('Paid amount must be greater than zero.');
  const currentBalance = await getCurrentBalance(c.user_email);
  const balanceAfter = currentBalance + paidAmount;
  const paidDate = new Date().toISOString();
  const voucherCode = await ensurePaymentVoucherCode(claimId);

  await callClaimApproval('payment', 'paid', claimId, {
    expectedStatus: c.status,
    paidAmount,
    paymentReference: paymentReference || null,
    note: note || null,
  });

  // The claim's paid status is committed by the approval action. Notify the UI
  // now so long-running ledger, audit, and email work does not look like a hang.
  onPaid?.();

  const { error: txError } = await supabase.from('transactions').insert({
    user_email: c.user_email,
    admin_email: accountsEmail,
    type: 'claim_paid',
    reference_id: claimId,
    credit: paidAmount,
    debit: 0,
    balance_after: balanceAfter,
    description: `Claim ${c.claim_number || claimId} paid${paymentReference ? ` - Ref: ${paymentReference}` : ''}`,
  });
  if (txError) throw txError;

  await logAudit('claim_paid', accountsEmail, 'claim', claimId, note ? `Paid: Rs. ${paidAmount} | Ref: ${paymentReference || '-'} | ${note}` : `Paid: Rs. ${paidAmount} | Ref: ${paymentReference || '-'}`);
  await logAudit('payment_voucher_code_assigned', accountsEmail, 'claim', claimId, `Voucher: ${voucherCode}`);
  await createNotification(c.user_email, 'Claim Paid', `Your claim ${c.claim_number || claimId} has been paid for Rs. ${paidAmount.toLocaleString('en-IN')}.`, 'success', claimId);
  const emailSummary = await getClaimEmailSummary(claimId, c);
  await sendEmailNotification('claim_paid', c.user_email, {
    claim_no: c.claim_number || claimId,
    total: paidAmount,
    total_with_bill: emailSummary.totalWithBill,
    total_without_bill: emailSummary.totalWithoutBill,
    submitted_amount: getSubmittedAmount(c),
    verified_amount: getClaimAmount(c),
    paid_amount: paidAmount,
    paid_by: accountsEmail,
    paid_date: paidDate,
    payment_reference: paymentReference,
    payment_voucher_code: voucherCode,
    employee_name: c.user_name || c.submitted_by || 'there',
    status: STATUS_PAID,
    note,
    currency: 'Rs.',
    items: emailSummary.items,
  });
}

export async function rejectClaim(claimId: string, reason: string, rejectorEmail: string, rejectorRole: string) {
  if (isDemoEmail(rejectorEmail)) return;

  const { data: currentClaim } = await supabase.from('claims').select('*').eq('claim_id', claimId).single();
  if (!currentClaim) throw new Error('Claim not found');
  const currentStatus = (currentClaim as any).status;
  const normalizedRole = rejectorRole.toLowerCase();
  if (normalizedRole === 'manager' && currentClaim.work_id && String(currentClaim.manager_email || '').toLowerCase() !== rejectorEmail.toLowerCase()) {
    throw new Error('Only the assigned work manager can reject this claim at the manager stage.');
  }
  const canReject = normalizedRole === 'manager'
    ? isPendingManagerStatus(currentStatus)
    : normalizedRole === 'super admin'
      ? isPendingSuperAdminStatus(currentStatus)
      : isPendingAdminVerificationStatus(currentStatus);
  if (!canReject) {
    throw new Error(`This rejection link is no longer valid. The claim is currently "${currentStatus || 'Unknown'}".`);
  }

  await callClaimApproval(normalizedRole === 'super admin' ? 'super-admin' : normalizedRole, 'reject', claimId, { expectedStatus: currentStatus, note: reason });

  // Refund transaction
  const claim = currentClaim;
  if (claim) {
    const displayClaimNo = (claim as any).claim_number || claimId;
    const amount = getClaimAmount(claim);
    const currentBalance = await getCurrentBalance((claim as any).user_email);
    await supabase.from('transactions').insert({
      user_email: (claim as any).user_email,
      admin_email: rejectorEmail,
      type: 'claim_rejected_refund',
      reference_id: claimId,
      credit: amount,
      debit: 0,
      balance_after: currentBalance + amount,
      description: `Claim ${displayClaimNo} rejected - refund`,
    });

    await logAudit('claim_rejected', rejectorEmail, 'claim', claimId, `Reason: ${reason}`);
    await createNotification((claim as any).user_email, 'Claim Rejected', `Your claim ${displayClaimNo} was rejected. Reason: ${reason}`, 'error', claimId);
    const emailSummary = await getClaimEmailSummary(claimId, claim);
    await sendEmailNotification('claim_rejected', (claim as any).user_email, {
      claim_no: displayClaimNo,
      total: amount,
      total_with_bill: emailSummary.totalWithBill,
      total_without_bill: emailSummary.totalWithoutBill,
      rejected_by: rejectorEmail,
      reason,
      employee_name: (claim as any).submitted_by || 'there',
      items: emailSummary.items,
      currency: '₹',
    });
  }
}

export async function resubmitRejectedClaim(claimId: string, claim: {
  claimId?: string;
  site: string;
  workId?: string;
  customerName?: string;
  expenses: Array<{ category: string; projectCode: string; customerName?: string; claimDate: string; description: string; amountWithBill: number; amountWithoutBill: number; attachmentIds?: string[] }>;
  fileIds?: string[];
}, userEmail: string, userName: string) {
  if (isDemoEmail(userEmail)) {
    return { ok: true, message: `Demo claim ${claimId} resubmitted for ${userName}. Supabase was not changed.` };
  }

  const currentClaim = await fetchClaimRowByAnyId(claimId) as any;
  if (!currentClaim) throw new Error('Claim not found.');
  if (String(currentClaim.user_email || '').toLowerCase() !== userEmail.toLowerCase()) {
    throw new Error('You can only resubmit your own rejected claims.');
  }
  if (!normalizeStatus(currentClaim.status).includes('reject')) {
    throw new Error('Only rejected claims can be edited and resubmitted.');
  }

  const result = await submitClaim(claim, userEmail, userName);
  const displayClaimNo = currentClaim.claim_number || currentClaim.claim_id;
  await logAudit('claim_resubmitted_as_new', userEmail, 'claim', currentClaim.claim_id, `Original rejected claim: ${displayClaimNo}; new claim: ${result.id || ''}`);
  return { ok: true, message: `Rejected claim ${displayClaimNo} was copied and submitted as new claim ${result.id || ''}.` };
}

// ============= CLAIM HISTORY =============
export async function getClaimsHistory(userEmail: string, userRole: string, filters?: { userEmail?: string; startDate?: string; endDate?: string }) {
  if (isDemoEmail(userEmail)) {
    let claims = visibleDemoClaims(userEmail, userRole);
    if (filters?.userEmail) claims = claims.filter((claim) => claim.userEmail === filters.userEmail);
    if (filters?.startDate) claims = claims.filter((claim) => claim.date >= new Date(filters.startDate!).toISOString());
    if (filters?.endDate) claims = claims.filter((claim) => claim.date < new Date(new Date(filters.endDate!).getTime() + 86400000).toISOString());
    return claims;
  }

  const role = userRole.toLowerCase();
  const isDepartmentScopedAdmin = role === 'admin' || role === 'super admin';
  let departmentId: string | null = null;

  if (isDepartmentScopedAdmin) {
    const { data: account, error: accountError } = await supabase
      .from('users')
      .select('department_id')
      .eq('email', userEmail)
      .maybeSingle();
    if (accountError) throw accountError;
    departmentId = account?.department_id || null;
    if (!departmentId) throw new Error('This admin account is not assigned to a department. Ask a Master Admin to assign one.');
  }

  // History needs a small display projection; fetching every claim and expense
  // column makes department history requests time out on the live dataset.
  let query = supabase.from('claims').select(
    'claim_id,claim_number,created_at,submitted_by,user_email,site_name,work_id,work_name,customer_name,grand_total,verified_amount,total_with_bill,total_without_bill,status,manager_email,rejection_reason,payment_voucher_code,payment_voucher_generated_at,drive_file_ids,expense_items(category,project_code,customer_name,expense_date,description,amount_with_bill,amount_without_bill,attachment_ids)'
  );

  if (departmentId) query = query.eq('department_id', departmentId);

  if (canViewAllFinanceData(role)) {
    if (filters?.userEmail) query = query.eq('user_email', filters.userEmail);
  } else if (role === 'manager') {
    query = query.or(`user_email.eq.${userEmail},manager_email.eq.${userEmail}`);
  } else {
    query = query.eq('user_email', userEmail);
  }

  if (filters?.startDate) query = query.gte('created_at', new Date(filters.startDate).toISOString());
  if (filters?.endDate) {
    const end = new Date(filters.endDate);
    end.setDate(end.getDate() + 1);
    query = query.lt('created_at', end.toISOString());
  }

  query = query.order('created_at', { ascending: false });
  const result = await query;
  if (result.error) throw result.error;
  return (result.data || []).map((c: any) => {
    const rawExpenses = (c.expense_items || []).map((e: any) => ({
      category: e.category,
      projectCode: e.project_code,
      customerName: e.customer_name || c.customer_name || '',
      claimDate: e.expense_date,
      description: e.description,
      amountWithBill: parseFloat(e.amount_with_bill || 0),
      amountWithoutBill: parseFloat(e.amount_without_bill || 0),
      amount: parseFloat(e.amount_with_bill || 0) + parseFloat(e.amount_without_bill || 0),
      attachmentIds: e.attachment_ids || [],
    }));

    const expenses = assignStoredFilesToExpenseRows(rawExpenses, c.drive_file_ids || []);

    return {
      claimId: c.claim_number || c.claim_id,
      claimIdInternal: c.claim_id,
      date: c.created_at,
      submittedBy: c.submitted_by,
      userEmail: c.user_email,
      site: c.site_name,
    workId: c.work_id,
    workName: c.work_name,
      customerName: c.customer_name,
      amount: getClaimAmount(c),
      submittedAmount: getSubmittedAmount(c),
      verifiedAmount: c.verified_amount == null ? null : parseFloat(c.verified_amount),
      totalWithBill: parseFloat(c.total_with_bill || 0),
      totalWithoutBill: parseFloat(c.total_without_bill || 0),
      status: c.status,
      managerEmail: c.manager_email || '',
      rejectionReason: c.rejection_reason,
      paymentVoucherCode: c.payment_voucher_code,
      paymentVoucherGeneratedAt: c.payment_voucher_generated_at,
      ...resolveClaimAttachments(c.drive_file_ids, expenses),
      expenses,
    };
  });
}

async function listClaimStorageFileIds(claimId: string) {
  const results: string[] = [];
  const queue = [String(claimId || '').replace(/\/$/, '')];

  while (queue.length > 0) {
    const currentPath = queue.shift();
    if (!currentPath) continue;
    const { data, error } = await supabase.storage
      .from('claim-attachments')
      .list(currentPath, { limit: 1000 });
    if (error || !Array.isArray(data)) continue;

    data.forEach((entry) => {
      if (!entry?.name) return;
      const entryPath = `${currentPath}/${entry.name}`;
      const isFolder = isStorageFolderEntry(entry);
      if (isFolder) queue.push(entryPath);
      else results.push(entryPath);
    });
  }

  return results;
}

async function listClaimStorageFileIdsForRoots(roots: Array<string | null | undefined>) {
  const uniqueRoots = [...new Set(roots.map((root) => String(root || '').trim()).filter(Boolean))];
  const fileLists = await Promise.all(uniqueRoots.map((root) => listClaimStorageFileIds(root)));
  return [...new Set(fileLists.flat())];
}

export async function getClaimById(claimId: string) {
  if (isDemoMode()) {
    const demo = demoClaims.find((claim) => claim.claimId === claimId || claim.claimIdInternal === claimId);
    return demo ? { ...demo, workId: undefined, workName: undefined, customerName: '', verifiedAmount: null } : null;
  }

  const c = await fetchClaimRowByAnyId(claimId) as any;
  if (!c) return null;
  // load expense items
  const { data: items } = await supabase.from('expense_items').select('*').eq('claim_id', c.claim_id);
  const rawExpenses = (items || []).map((e: any) => ({
    id: e.id,
    approvedAmount: e.approved_amount == null ? null : Number(e.approved_amount),
    hasTaxInvoice: e.has_tax_invoice,
    vendorAvailable: e.vendor_available,
    vendorId: e.vendor_id,
    vendorAllocations: e.vendor_allocations || [],
    taxInvoiceNumber: e.tax_invoice_number,
    taxInvoiceDate: e.tax_invoice_date,
    vendorAccountCodeSnapshot: e.vendor_account_code_snapshot,
    vendorShortFormSnapshot: e.vendor_short_form_snapshot,
    taxableAmount: e.taxable_amount == null ? null : Number(e.taxable_amount),
    cgstAmount: e.cgst_amount == null ? null : Number(e.cgst_amount),
    sgstAmount: e.sgst_amount == null ? null : Number(e.sgst_amount),
    igstAmount: e.igst_amount == null ? null : Number(e.igst_amount),
    category: e.category,
    projectCode: e.project_code,
    customerName: e.customer_name || c.customer_name || '',
    claimDate: e.expense_date,
    description: e.description,
    amountWithBill: parseFloat(e.amount_with_bill || 0),
    amountWithoutBill: parseFloat(e.amount_without_bill || 0),
    amount: parseFloat(e.amount_with_bill || 0) + parseFloat(e.amount_without_bill || 0),
    attachmentIds: e.attachment_ids || [],
  }));
  const approvalTrail = (await getClaimApprovalTrail([c.claim_id]))[c.claim_id] || {};
  let storageFileIds: string[] = [];
  try {
    storageFileIds = await listClaimStorageFileIdsForRoots([
      c.claim_id,
      c.claim_number,
      claimId,
      ...getAttachmentStorageRoots(c.drive_file_ids || []),
      ...getAttachmentStorageRoots(rawExpenses.flatMap((expense) => expense.attachmentIds || [])),
    ]);
  } catch (error) {
    console.warn('Unable to list claim storage attachments:', error);
  }
  // Reviewers can access attached files from upload folders they cannot list.
  const storedFileIds = await getAvailableClaimAttachmentFileIds([
    ...(c.drive_file_ids || []),
    ...rawExpenses.flatMap((expense) => expense.attachmentIds),
    ...storageFileIds.filter((path) => path.split('/')[1] !== 'admin-verification'),
  ]);
  const availableFileIds = new Set(storedFileIds);
  const availableExpenses = rawExpenses.map((expense) => ({
    ...expense,
    attachmentIds: (expense.attachmentIds || []).filter((fileId) => availableFileIds.has(fileId)),
  }));
  const expenses = assignStoredFilesToExpenseRows(availableExpenses, storedFileIds);
  const attachments = resolveClaimAttachments(
    storedFileIds,
    expenses,
  );

  return {
    claimId: c.claim_number || c.claim_id,
    claimIdInternal: c.claim_id,
    date: c.created_at,
    submittedBy: c.submitted_by,
    userEmail: c.user_email,
    site: c.site_name,
    workId: c.work_id,
    workName: c.work_name,
    customerName: c.customer_name,
    amount: getClaimAmount(c),
    submittedAmount: getSubmittedAmount(c),
    verifiedAmount: c.verified_amount == null ? null : parseFloat(c.verified_amount),
    totalWithBill: parseFloat(c.total_with_bill || 0),
    totalWithoutBill: parseFloat(c.total_without_bill || 0),
    status: c.status,
    managerEmail: c.manager_email,
    managerApprovalStatus: c.manager_approval_status,
    managerApprovalDate: c.manager_approval_date,
    adminEmail: c.admin_email,
    adminApprovalDate: c.admin_approval_date,
    rejectionReason: c.rejection_reason,
    paymentVoucherCode: c.payment_voucher_code,
    paymentVoucherGeneratedAt: c.payment_voucher_generated_at,
    expenses,
    approvalTrail,
    storageFileIds,
    ...attachments,
  };
}

export type ApprovalStamp = {
  name: string;
  email: string;
  date: string;
  signatureUrl?: string;
  remarks?: string;
  ipAddress?: string | null;
  userAgent?: string;
  browserName?: string;
  operatingSystem?: string;
  deviceType?: string;
};

export type ClaimApprovalTrail = {
  submitted?: ApprovalStamp;
  admin?: ApprovalStamp;
  manager?: ApprovalStamp;
  final?: ApprovalStamp;
  accounts?: ApprovalStamp;
  paid?: ApprovalStamp;
  rejected?: ApprovalStamp;
};

type ApprovalIdentityEvent = {
  id: string;
  claim_id: string;
  approval_stage: string;
  action: string;
  actor_email: string | null;
  actor_name: string | null;
  approved_at: string;
  ip_address: string | null;
  user_agent: string | null;
  browser_name: string | null;
  operating_system: string | null;
  device_type: string | null;
  signature_snapshot_url: string | null;
  remarks: string | null;
};

function normalizeApprovalIpAddress(value: string | null | undefined) {
  const ipAddress = String(value || '').trim();
  return ipAddress ? ipAddress.replace(/\/(?:32|128)$/, '') : null;
}

function approvalStamp(
  email: string | null | undefined,
  date: string | null | undefined,
  usersMap: Record<string, { name: string; signatureUrl?: string }>,
  remarks?: string | null,
): ApprovalStamp | undefined {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  if (!normalizedEmail || !date) return undefined;
  const user = usersMap[normalizedEmail];
  return {
    email: normalizedEmail,
    name: user?.name || normalizedEmail,
    date,
    signatureUrl: proxySupabaseStorageUrl(user?.signatureUrl),
    remarks: String(remarks || '').trim() || undefined,
  };
}

function isMissingFinalApprovalColumnError(error: any) {
  const message = String(error?.message || error?.details || '');
  return message.includes('final_approval_') || (message.includes('schema cache') && message.includes('final'));
}

export async function getClaimApprovalTrail(claimIds: string[]): Promise<Record<string, ClaimApprovalTrail>> {
  const uniqueIds = [...new Set(claimIds.map((id) => String(id || '').trim()).filter(Boolean))];
  if (uniqueIds.length === 0) return {};

  if (isDemoMode()) {
    return Object.fromEntries(uniqueIds.map((id) => [id, {
      admin: { name: 'Office Admin', email: 'admin@siteconnect.demo', date: demoClaims[2]?.date || new Date().toISOString() },
      manager: { name: 'Team Manager', email: 'manager@siteconnect.demo', date: demoClaims[2]?.date || new Date().toISOString() },
      final: { name: 'Super Admin', email: 'superadmin@siteconnect.demo', date: demoClaims[2]?.date || new Date().toISOString() },
    }]));
  }

  let claimRows: any[] = [];
  const claimSelect = 'claim_id,status,user_email,submitted_by,created_at,manager_email,manager_approval_status,manager_approval_date,admin_email,admin_approval_date,final_approval_email,final_approval_date,accounts_verified_email,accounts_verified_date,paid_email,paid_date';
  const { data: rowsWithFinal, error: rowsWithFinalError } = await supabase
    .from('claims')
    .select(claimSelect)
    .in('claim_id', uniqueIds);

  if (rowsWithFinalError && isMissingFinalApprovalColumnError(rowsWithFinalError)) {
    const { data: rowsWithoutFinal } = await supabase
      .from('claims')
      .select('claim_id,status,user_email,submitted_by,created_at,manager_email,manager_approval_status,manager_approval_date,admin_email,admin_approval_date')
      .in('claim_id', uniqueIds);
    claimRows = (rowsWithoutFinal || []) as any[];
  } else {
    claimRows = (rowsWithFinal || []) as any[];
  }

  const { data: auditRows } = await supabase
    .from('audit_logs' as any)
    .select('target_id,action,performed_by,created_at,details')
    .eq('target_type', 'claim')
    .in('target_id', uniqueIds)
    .in('action', ['claim_submitted', 'claim_admin_verified', 'claim_manager_approved', 'claim_admin_approved', 'claim_final_approved', 'claim_accounts_verified', 'claim_paid', 'claim_rejected', 'claim_expense_amounts_approved'])
    .order('created_at', { ascending: true });
  const { data: identityEvents } = await supabase.from('claim_approval_events' as any)
    .select('id,claim_id,approval_stage,action,actor_email,actor_name,approved_at,ip_address,user_agent,browser_name,operating_system,device_type,signature_snapshot_url,remarks')
    .in('claim_id', uniqueIds).order('approved_at', { ascending: true });

  let signedSnapshots: Record<string, string> = {};
  if ((identityEvents || []).some((event) => event.signature_snapshot_url && !String(event.signature_snapshot_url).startsWith('http'))) {
    const { data, error } = await supabase.functions.invoke('claim-approval', {
      body: { action: 'signatures', token: localStorage.getItem('claimsToken') || '', claimIds: uniqueIds },
    });
    if (error) console.warn('Could not load private approval signature snapshots', error.message);
    else signedSnapshots = data?.signatures || {};
  }

  const emails = new Set<string>();
  claimRows.forEach((row) => {
    [row.user_email, row.manager_email, row.admin_email, row.final_approval_email, row.accounts_verified_email, row.paid_email].forEach((email) => {
      const normalized = String(email || '').trim().toLowerCase();
      if (normalized) emails.add(normalized);
    });
  });
  const seenAuditStages = new Set<string>();
  (auditRows || []).forEach((row: any) => {
    const normalized = String(row.performed_by || '').trim().toLowerCase();
    if (normalized) emails.add(normalized);
  });

  const usersMap: Record<string, { name: string; signatureUrl?: string }> = {};
  if (emails.size > 0) {
    const { data: usersWithSignature, error: usersWithSignatureError } = await supabase
      .from('users')
      .select('email,name,signature_url')
      .in('email', [...emails]);
    let users = usersWithSignature || [];
    if (usersWithSignatureError && isMissingSignatureUrlColumnError(usersWithSignatureError)) {
      const { data: usersWithoutSignature } = await supabase
        .from('users')
        .select('email,name')
        .in('email', [...emails]);
      users = usersWithoutSignature || [];
    } else if (usersWithSignatureError) {
      throw usersWithSignatureError;
    }
    (users || []).forEach((entry: any) => {
      const email = String(entry.email || '').trim().toLowerCase();
      usersMap[email] = {
        name: entry.name || entry.email,
        signatureUrl: entry.signature_url || '',
      };
    });
  }

  const trails: Record<string, ClaimApprovalTrail> = Object.fromEntries(uniqueIds.map((id) => [id, {}]));
  const selfManagerSkipReason = 'Manager approval automatically skipped because the claim was submitted by the assigned project manager.';
  const selfManagerSkipClaims = new Set((auditRows || [])
    .filter((row: any) => String(row.action || '') === 'claim_admin_verified' || String(row.action || '') === 'claim_expense_amounts_approved')
    .filter((row: any) => String(row.details || '').includes(selfManagerSkipReason))
    .map((row: any) => String(row.target_id || '')));

  claimRows.forEach((row) => {
    const id = String(row.claim_id || '');
    if (!id) return;
    const trail = trails[id] || {};
    trail.submitted = approvalStamp(row.user_email, row.created_at, usersMap) || trail.submitted;
    if (String(row.manager_approval_status || '').toLowerCase() === 'skipped' && selfManagerSkipClaims.has(id)) {
      trail.manager = {
        name: 'Manager approval automatically skipped',
        email: '',
        date: row.manager_approval_date || row.admin_approval_date || '',
        remarks: 'Manager approval automatically skipped because the claim was submitted by the assigned project manager.',
      };
    } else {
      trail.manager = approvalStamp(row.manager_email, row.manager_approval_date, usersMap) || trail.manager;
    }
    trail.final = approvalStamp(row.final_approval_email, row.final_approval_date, usersMap) || trail.final;
    trail.accounts = approvalStamp(row.accounts_verified_email, row.accounts_verified_date, usersMap) || trail.accounts;
    trail.paid = approvalStamp(row.paid_email, row.paid_date, usersMap) || trail.paid;

    const adminStamp = approvalStamp(row.admin_email, row.admin_approval_date, usersMap);
    if (adminStamp) {
      if (trail.final || !isSettledStatus(row.status)) trail.admin = adminStamp;
      else trail.final = adminStamp;
    }
    trails[id] = trail;
  });

  const approvalIdentityEvents = (identityEvents || []) as unknown as ApprovalIdentityEvent[];
  approvalIdentityEvents.forEach((event) => {
    const id = String(event.claim_id || '');
    const stage = String(event.approval_stage || '').toLowerCase();
    const key = stage === 'submission' || stage === 'submitted' ? 'submitted'
      : stage.includes('manager') ? 'manager' : stage.includes('admin') && stage.includes('hod') ? 'final'
      : stage === 'admin' ? 'admin' : stage === 'accounts' ? 'accounts' : stage === 'payment' ? 'paid' : stage === 'approval' ? 'rejected' : null;
    if (!id || !key) return;
    const trail = trails[id] || {};
    const managerSkippedForSubmitter = stage.includes('manager')
      && String(event.action || '').toLowerCase() === 'skipped'
      && selfManagerSkipClaims.has(id);
    trail[key] = {
      name: event.actor_name || event.actor_email || 'Not Available', email: event.actor_email || '', date: event.approved_at,
      signatureUrl: proxySupabaseStorageUrl(event.signature_snapshot_url?.startsWith('http') ? event.signature_snapshot_url : signedSnapshots[event.id] || ''),
      remarks: managerSkippedForSubmitter ? selfManagerSkipReason : event.remarks || undefined,
      ipAddress: normalizeApprovalIpAddress(event.ip_address), userAgent: event.user_agent || undefined,
      browserName: event.browser_name || undefined, operatingSystem: event.operating_system || undefined, deviceType: event.device_type || undefined,
    };
    trails[id] = trail;
  });

  (auditRows || []).forEach((row: any) => {
    const id = String(row.target_id || '');
    if (!id) return;
    const stamp = approvalStamp(row.performed_by, row.created_at, usersMap, row.details);
    if (!stamp) return;
    const trail = trails[id] || {};
    const stage = row.action === 'claim_submitted' ? 'submitted'
      : row.action === 'claim_admin_verified' ? 'admin'
      : row.action === 'claim_manager_approved' ? 'manager'
        : row.action === 'claim_admin_approved' || row.action === 'claim_final_approved' ? 'final'
          : row.action === 'claim_accounts_verified' ? 'accounts'
            : row.action === 'claim_paid' ? 'paid'
              : row.action === 'claim_rejected' ? 'rejected'
                : null;
    const auditStageKey = stage ? `${id}:${stage}` : '';
    if (stage && !seenAuditStages.has(auditStageKey)) {
      const identityStamp = trail[stage];
      trail[stage] = identityStamp ? {
        ...stamp,
        ...identityStamp,
        name: identityStamp.name && identityStamp.name !== 'Not Available' ? identityStamp.name : stamp.name,
        email: identityStamp.email || stamp.email,
        date: identityStamp.date || stamp.date,
        signatureUrl: identityStamp.signatureUrl || stamp.signatureUrl,
        remarks: identityStamp.remarks || stamp.remarks,
        ipAddress: identityStamp.ipAddress ?? stamp.ipAddress,
        userAgent: identityStamp.userAgent ?? stamp.userAgent,
        browserName: identityStamp.browserName ?? stamp.browserName,
        operatingSystem: identityStamp.operatingSystem ?? stamp.operatingSystem,
        deviceType: identityStamp.deviceType ?? stamp.deviceType,
      } : stamp;
      seenAuditStages.add(auditStageKey);
    }
    trails[id] = trail;
  });

  return trails;
}

// Helper function - remove after debugging

// ============= TRANSACTIONS =============
export async function getTransactions(userEmail: string, userRole: string, filters?: { userEmail?: string; startDate?: string; endDate?: string; type?: string }) {
  if (isDemoEmail(userEmail)) {
    return [
      { email: 'user@siteconnect.demo', type: 'initial_advance', credit: 50000, debit: 0, description: 'Initial demo advance', claimId: '', admin: 'admin@siteconnect.demo', balanceAfter: 50000, createdAt: new Date(Date.now() - 10 * 86400000).toISOString() },
      { email: 'user@siteconnect.demo', type: 'claim_submitted', credit: 0, debit: 4200, description: 'Claim submission: CLM-0001', claimId: 'CLM-0001', admin: 'user@siteconnect.demo', balanceAfter: 45800, createdAt: demoClaims[0].date },
      { email: 'user@siteconnect.demo', type: 'claim_approved', credit: 65000, debit: 0, description: 'Claim CLM-0003 approved - settlement', claimId: 'CLM-0003', admin: 'admin@siteconnect.demo', balanceAfter: 110800, createdAt: demoClaims[2].date },
    ].filter((tx) => {
      if (userRole === 'User') return tx.email === userEmail;
      if (filters?.userEmail) return tx.email === filters.userEmail;
      return true;
    });
  }

  const role = userRole.toLowerCase();
  let query = supabase.from('transactions').select('*');

  if (canViewAllFinanceData(role)) {
    if (filters?.userEmail) query = query.eq('user_email', filters.userEmail);
  } else if (role === 'manager') {
    const { data: managed } = await supabase.from('users').select('email').eq('manager_email', userEmail);
    const emails = [userEmail, ...(managed || []).map((u: any) => u.email)];
    if (filters?.userEmail && emails.includes(filters.userEmail)) {
      query = query.eq('user_email', filters.userEmail);
    } else if (!filters?.userEmail) {
      query = query.in('user_email', emails);
    } else {
      return [];
    }
  } else {
    query = query.eq('user_email', userEmail);
  }

  if (filters?.startDate) query = query.gte('created_at', new Date(filters.startDate).toISOString());
  if (filters?.endDate) {
    const end = new Date(filters.endDate);
    end.setDate(end.getDate() + 1);
    query = query.lt('created_at', end.toISOString());
  }
  if (filters?.type) query = query.eq('type', filters.type);

  query = query.order('created_at', { ascending: false });
  const result = await query;
  const rows = result.data || [];
  // Resolve user names for display
  const emails = [...new Set((rows as any[]).map(r => String(r.user_email || '').toLowerCase()).filter(Boolean))];
  const usersMap: Record<string, string> = {};
  if (emails.length > 0) {
    const { data: users } = await supabase.from('users').select('email, name').in('email', emails);
    (users || []).forEach((u: any) => { usersMap[String(u.email || '').toLowerCase()] = u.name || u.email; });
  }

  // Resolve claim_number for reference ids so ledger shows CLM-0001 style
  const refs = [...new Set((rows as any[]).map(r => String(r.reference_id || '').trim()).filter(Boolean))];
  const claimMap: Record<string, string> = {};
  if (refs.length > 0) {
    const { data: claims } = await supabase.from('claims').select('claim_id, claim_number').in('claim_id', refs);
    (claims || []).forEach((c: any) => { claimMap[String(c.claim_id || '')] = String(c.claim_number || c.claim_id || ''); });
  }

  return (rows as any[]).map((t: any) => ({
    email: t.user_email,
    name: usersMap[String(t.user_email || '').toLowerCase()] || t.user_email,
    type: t.type,
    credit: parseFloat(t.credit || 0),
    debit: parseFloat(t.debit || 0),
    description: t.description,
    claimId: (t.reference_id && claimMap[String(t.reference_id)]) ? claimMap[String(t.reference_id)] : (t.reference_id || ''),
    admin: t.admin_email || '',
    balanceAfter: parseFloat(t.balance_after || 0),
    createdAt: t.created_at,
  }));
}

// ============= USER MANAGEMENT =============
export interface UserAllocationRecord {
  email: string;
  name: string;
  role: string;
  managerEmail: string;
  active: boolean;
}

export interface AdminReportClaim {
  claimId: string;
  date: string;
  submittedBy: string;
  userEmail: string;
  site: string;
  status: string;
  managerEmail: string;
  amount: number;
}

export interface AdminReportUser {
  email: string;
  name: string;
  role: string;
  managerEmail: string;
  active: boolean;
}

export async function getUserAllocationData(): Promise<UserAllocationRecord[]> {
  if (isDemoMode()) {
    return demoUsersDirectory.map((user) => ({
      email: user.email,
      name: user.name,
      role: user.role,
      managerEmail: user.manager_email || '',
      active: user.active,
    }));
  }

  const { data, error } = await supabase
    .from('users')
    .select('email,name,role,manager_email,active')
    .order('name');
  if (error) throw error;

  return (data || []).map((entry: any) => ({
    email: entry.email,
    name: entry.name,
    role: entry.role,
    managerEmail: entry.manager_email || '',
    active: entry.active !== false,
  }));
}

export async function assignUsersToManager(userEmails: string[], managerEmail: string | null, performedBy: string) {
  const emails = [...new Set(userEmails.map((email) => email.trim().toLowerCase()).filter(Boolean))];
  if (!emails.length) throw new Error('Select at least one user.');
  if (isDemoMode()) return emails.length;

  const normalizedManager = String(managerEmail || '').trim().toLowerCase() || null;
  const token = localStorage.getItem('claimsToken') || '';
  const { data, error } = await supabase.rpc('assign_users_to_manager', {
    p_token: token,
    p_user_emails: emails,
    p_manager_email: normalizedManager,
  });

  if (!error) return Number(data ?? emails.length);

  const errorText = String(error.message || error.details || '');
  const isMissingRpc = errorText.includes('assign_users_to_manager')
    && (errorText.includes('schema cache') || errorText.includes('Could not find the function') || error.code === 'PGRST202');
  if (!isMissingRpc) throw error;

  if (normalizedManager) {
    const { data: manager, error: managerError } = await supabase
      .from('users')
      .select('email')
      .eq('email', normalizedManager)
      .eq('active', true)
      .in('role', ['Manager', 'Super Admin'])
      .maybeSingle();
    if (managerError) throw managerError;
    if (!manager) throw new Error('Choose an active manager.');
  }

  const { error: updateError } = await supabase
    .from('users')
    .update({ manager_email: normalizedManager } as any)
    .in('email', emails)
    .eq('role', 'User')
    .eq('active', true);
  if (updateError) throw updateError;

  await logAudit(
    normalizedManager ? 'users_assigned_to_manager' : 'users_unassigned_from_manager',
    performedBy,
    'user_allocation',
    normalizedManager || 'unassigned',
    `${emails.length} user(s): ${emails.join(', ')}`,
  );
  return emails.length;
}

export async function getAdminReportData(): Promise<{ claims: AdminReportClaim[]; users: AdminReportUser[] }> {
  if (isDemoMode()) {
    return {
      claims: demoClaims.map((claim) => ({
        claimId: claim.claimId,
        date: claim.date,
        submittedBy: claim.submittedBy,
        userEmail: claim.userEmail,
        site: claim.site,
        status: claim.status,
        managerEmail: claim.managerEmail || '',
        amount: claim.amount,
      })),
      users: demoUsersDirectory.map((entry) => ({
        email: entry.email,
        name: entry.name,
        role: entry.role,
        managerEmail: entry.manager_email || '',
        active: entry.active,
      })),
    };
  }

  const [claimsResult, usersResult] = await Promise.all([
    supabase
      .from('claims')
      .select('claim_id,claim_number,user_email,submitted_by,site_name,status,manager_email,total_with_bill,total_without_bill,verified_amount,created_at')
      .order('created_at', { ascending: false }),
    supabase
      .from('users')
      .select('email,name,role,manager_email,active')
      .order('name'),
  ]);
  if (claimsResult.error) throw claimsResult.error;
  if (usersResult.error) throw usersResult.error;

  return {
    claims: (claimsResult.data || []).map((claim: any) => ({
      claimId: claim.claim_number || claim.claim_id,
      date: claim.created_at,
      submittedBy: claim.submitted_by,
      userEmail: claim.user_email,
      site: claim.site_name,
      status: claim.status || 'Unknown',
      managerEmail: claim.manager_email || '',
      amount: claim.verified_amount == null
        ? Number(claim.total_with_bill || 0) + Number(claim.total_without_bill || 0)
        : Number(claim.verified_amount || 0),
    })),
    users: (usersResult.data || []).map((entry: any) => ({
      email: entry.email,
      name: entry.name,
      role: entry.role,
      managerEmail: entry.manager_email || '',
      active: entry.active !== false,
    })),
  };
}

export async function getAllUsers() {
  if (isDemoMode()) {
    return demoUsersDirectory.map((user) => ({
      name: user.name,
      email: user.email,
      role: user.role,
      createdAt: new Date(Date.now() - 15 * 86400000).toISOString(),
      advance: user.advance_amount,
      balance: user.email === 'user@siteconnect.demo' ? 110800 : 0,
      manager: user.manager_email || '',
      active: user.active,
      signatureUrl: (user as any).signature_url || '',
    }));
  }

  const [{ data, error }, { data: departments, error: departmentsError }] = await Promise.all([
    supabase.from('users').select('email,name,role,department_id,manager_email,advance_amount,active,created_at,signature_url,employee_id,mobile_number,date_of_joining').order('name'),
    supabase.from('departments').select('id,name').order('name'),
  ]);
  if (error) throw error;
  if (departmentsError) throw departmentsError;
  const departmentRows = (departments || []) as Array<{ id: string; name: string }>;
  const departmentNames = new Map(departmentRows.map((department) => [department.id, department.name]));

  const rows = (data || []) as Array<{
    email: string;
    name: string | null;
    role: string;
    department_id: string | null;
    manager_email: string | null;
    advance_amount: number | string | null;
    active: boolean | null;
    created_at: string;
    employee_id: string | null;
    mobile_number: string | null;
    date_of_joining: string | null;
    signature_url: string | null;
  }>;
  const balances = await getUserBalanceSnapshots(rows.map((u) => u.email));
  return rows.map((u) => {
    const email = String(u.email || '').toLowerCase();
    return {
      name: u.name,
      email: u.email,
      role: u.role,
      departmentId: u.department_id || '',
      departmentName: departmentNames.get(u.department_id) || '',
      createdAt: u.created_at,
      advance: parseFloat(u.advance_amount) || 0,
      balance: balances.get(email)?.balance ?? (parseFloat(u.advance_amount) || 0),
      manager: u.manager_email || '',
      active: u.active,
      employee_id: u.employee_id || '',
      mobile_number: u.mobile_number || '',
      date_of_joining: u.date_of_joining || '',
      signatureUrl: u.signature_url || '',
    };
  });
}

export async function createUser(newUser: {
  email: string;
  password: string;
  name: string;
  role: string;
  departmentId?: string;
  advance: number;
  employee_id?: string;
  mobile_number?: string;
  date_of_joining?: string;
  signatureUrl?: string;
}) {
  const passwordError = validatePassword(newUser.password);
  if (passwordError) throw new Error(passwordError);
  if (isDemoMode()) return { ok: true, message: `Demo user ${newUser.name} previewed. Supabase was not changed.` };

  const email = newUser.email.trim().toLowerCase();

  // Check if user exists using maybeSingle to avoid 406 errors
  const { data: existing } = await supabase.from('users').select('email').eq('email', email).maybeSingle();
  if (existing) throw new Error('Email already exists.');

  const insertPayload: any = {
    email,
    password_hash: hashPassword(newUser.password),
    name: newUser.name.trim(),
    role: newUser.role || 'User',
    department_id: newUser.departmentId || null,
    advance_amount: newUser.advance || 0,
    active: true,
    employee_id: newUser.employee_id?.trim() || null,
    mobile_number: newUser.mobile_number?.trim() || null,
    date_of_joining: newUser.date_of_joining?.trim() || null,
    signature_url: newUser.signatureUrl || null,
  };
  const { error } = await supabase.from('users').insert(insertPayload);
  if (error) {
    if (!isMissingSignatureUrlColumnError(error)) throw error;
    const { signature_url, ...fallbackPayload } = insertPayload;
    const { error: fallbackError } = await supabase.from('users').insert(fallbackPayload);
    if (fallbackError) throw fallbackError;
  }

  // Create initial advance transaction if > 0
  if (newUser.advance > 0) {
    await supabase.from('transactions').insert({
      user_email: email,
      admin_email: email,
      type: 'initial_advance',
      credit: newUser.advance,
      debit: 0,
      balance_after: newUser.advance,
      description: 'Initial advance balance',
    });
  }

  const settings = await getCompanySettings();
  await logAudit('user_created', email, 'user', email, `Role: ${newUser.role}, Advance: ₹${newUser.advance}`);
  await sendEmailNotification('user_created', email, {
    employeeName: newUser.name,
    name: newUser.name,
    role: newUser.role,
    advance: newUser.advance,
    email,
    tempPassword: newUser.password,
    loginUrl: getAppUrl(settings),
    userGuideUrl: '',
  });
  return { ok: true, message: `User ${newUser.name} created successfully.` };
}

export async function updateUser(payload: { originalEmail: string; name?: string; email?: string; role?: string; departmentId?: string; password?: string; signatureUrl?: string }) {
  if (payload.password) {
    const passwordError = validatePassword(payload.password);
    if (passwordError) throw new Error(passwordError);
  }
  if (isDemoMode()) return;

  const oldEmail = payload.originalEmail.trim().toLowerCase();
  const updates: any = {};
  if (payload.name) updates.name = payload.name;
  if (payload.role) updates.role = payload.role;
  if (payload.departmentId !== undefined) updates.department_id = payload.departmentId || null;
  if (payload.password) updates.password_hash = hashPassword(payload.password);
  if (payload.signatureUrl !== undefined) updates.signature_url = payload.signatureUrl || null;
  if (payload.email && payload.email.toLowerCase() !== oldEmail) updates.email = payload.email.toLowerCase();

  const { error } = await supabase.from('users').update(updates).eq('email', oldEmail);
  if (error) {
    if (!isMissingSignatureUrlColumnError(error) || updates.signature_url === undefined) throw error;
    const { signature_url, ...fallbackUpdates } = updates;
    const { error: fallbackError } = await supabase.from('users').update(fallbackUpdates).eq('email', oldEmail);
    if (fallbackError) throw fallbackError;
    console.warn('signature_url column is not available yet; signature was not persisted.');
  }
  const { password_hash: _privatePasswordHash, ...auditUpdates } = updates;
  await logAudit('user_updated', oldEmail, 'user', oldEmail, JSON.stringify(auditUpdates));
}

export async function deleteUser(email: string) {
  if (isDemoMode()) return;

  const { error } = await supabase.from('users').delete().eq('email', email.toLowerCase());
  if (error) throw error;
  await logAudit('user_deleted', email, 'user', email);
}

export async function addUserAdvance(userEmail: string, amount: number, adminEmail: string) {
  if (isDemoMode()) return;

  const currentBalance = await getCurrentBalance(userEmail);
  const { error } = await supabase.from('transactions').insert({
    user_email: userEmail,
    admin_email: adminEmail,
    type: 'manual_advance',
    credit: amount,
    debit: 0,
    balance_after: currentBalance + amount,
    description: 'Manual advance/credit added by admin',
  });
  if (error) throw error;
  await logAudit('advance_added', adminEmail, 'user', userEmail, `Amount: ₹${amount}`);
  await createNotification(userEmail, 'Advance Added', `₹${amount.toLocaleString('en-IN')} advance has been added to your balance by admin.`, 'success');
}

// ============= USER BALANCE SUMMARY =============
export async function getUserBalanceSummary(userEmail: string, userRole: string) {
  if (isDemoEmail(userEmail)) {
    return demoUsersDirectory
      .filter((user) => {
        const role = userRole.toLowerCase();
        if (canViewAllFinanceData(role)) return true;
        if (role === 'manager') return user.email === userEmail || user.manager_email === userEmail;
        return user.email === userEmail;
      })
      .map((user) => {
        const claims = demoClaims.filter((claim) => claim.userEmail === user.email);
        return {
          name: user.name,
          email: user.email,
          role: user.role,
          initialAdvance: user.advance_amount,
          totalClaimAmount: claims.reduce((sum, claim) => sum + claim.amount, 0),
          pendingClaims: claims.filter((claim) => claim.status.includes('Pending')).reduce((sum, claim) => sum + claim.amount, 0),
          approvedClaims: claims.filter((claim) => isSettledStatus(claim.status)).reduce((sum, claim) => sum + claim.amount, 0),
          rejectedClaims: claims.filter((claim) => normalizeStatus(claim.status).includes('reject')).reduce((sum, claim) => sum + claim.amount, 0),
          currentBalance: user.email === 'user@siteconnect.demo' ? 110800 : 0,
        };
      });
  }

  const role = userRole.toLowerCase();
  const { data: users, error: usersError } = await supabase.from('users').select('email,name,role,manager_email,advance_amount');
  if (usersError) throw usersError;

  if (!users) return [];

  const userRows = users as Array<{ email: string; name: string | null; role: string; manager_email: string | null; advance_amount: number | string | null }>;
  const filteredUsers = userRows.filter(u => {
    const uEmail = u.email.toLowerCase();
    if (canViewAllFinanceData(role)) return true;
    if (role === 'manager') return uEmail === userEmail.toLowerCase() || u.manager_email?.toLowerCase() === userEmail.toLowerCase();
    return uEmail === userEmail.toLowerCase();
  });

  if (!filteredUsers.length) return [];
  const userEmails = filteredUsers.map((u) => String(u.email || '').toLowerCase());
  const [claimsResult, balanceSnapshots, waivedResult] = await Promise.all([
    supabase.from('claims').select('user_email,status,total_with_bill,total_without_bill,verified_amount,grand_total').in('user_email', userEmails),
    getUserBalanceSnapshots(userEmails),
    supabase.from('transactions').select('user_email,debit').eq('type', 'claim_waived').in('user_email', userEmails),
  ]);
  if (claimsResult.error) throw claimsResult.error;
  if (waivedResult.error) throw waivedResult.error;
  const summaries = new Map<string, { total: number; pending: number; approved: number; rejected: number }>();
  for (const email of userEmails) summaries.set(email, { total: 0, pending: 0, approved: 0, rejected: 0 });
  const claimRows = (claimsResult.data || []) as Array<{
    user_email: string;
    status: string | null;
    total_with_bill: number | string | null;
    total_without_bill: number | string | null;
    verified_amount: number | string | null;
    grand_total: number | string | null;
  }>;
  for (const c of claimRows) {
    const summary = summaries.get(String(c.user_email || '').toLowerCase());
    if (!summary) continue;
    const submitted = getSubmittedAmount(c);
    const verified = c.verified_amount == null ? getClaimAmount(c) : parseFloat(c.verified_amount);
    const status = String(c.status || '').toLowerCase();
    summary.total += submitted;
    if (status.includes('pending')) summary.pending += submitted;
    else if (isSettledStatus(status)) summary.approved += verified;
    else if (status.includes('reject')) summary.rejected += submitted;
  }
  const waivedRows = (waivedResult.data || []) as Array<{ user_email: string; debit: number | string | null }>;
  for (const waived of waivedRows) {
    const summary = summaries.get(String(waived.user_email || '').toLowerCase());
    if (summary) summary.rejected += Number(waived.debit) || 0;
  }

  return filteredUsers.map((u) => {
    const summary = summaries.get(String(u.email || '').toLowerCase()) || { total: 0, pending: 0, approved: 0, rejected: 0 };
    return {
      name: u.name,
      email: u.email,
      role: u.role,
      initialAdvance: parseFloat(u.advance_amount || 0),
      totalClaimAmount: summary.total,
      pendingClaims: summary.pending,
      approvedClaims: summary.approved,
      rejectedClaims: summary.rejected,
      currentBalance: balanceSnapshots.get(String(u.email || '').toLowerCase())?.balance || 0,
    };
  });
}

// ============= APP LISTS MANAGEMENT =============
export async function getAppLists() {
  if (isDemoMode()) {
    return [
      { id: 'demo-project-1', type: 'project', value: 'Metro Station Foundation', project_code: 'PROJ-METRO', customer_names: ['Metro Rail Corp', 'Metro Maintenance'], active: true },
      { id: 'demo-project-2', type: 'project', value: 'Warehouse Retrofit', project_code: 'PROJ-WARE', customer_names: ['North Warehouse'], active: true },
      ...demoDropdownOptions().categories.map((category, index) => ({ id: `demo-category-${index}`, type: 'category', value: category, active: true })),
      ...demoProjectCodes.map((code, index) => ({ id: `demo-code-${index}`, type: 'projectcode', value: code.label, project_code: code.code, project: code.project, customer_names: code.customerNames, allows_all_categories: code.allowsAllCategories, expense_categories: code.expenseCategories, active: true })),
    ];
  }

  const { data } = await supabase.from('app_lists').select('*').order('type').order('value');
  return (data || []) as any[];
}

export async function addAppListItem(item: {
  active?: boolean;
  type: string;
  value: string;
  project_code?: string;
  project?: string;
  customer_names?: string[];
  allows_all_categories?: boolean;
  expense_categories?: string[];
}) {
  if (isDemoMode()) return;

  const { error } = await supabase.from('app_lists').insert({ ...item, active: item.active ?? true });
  if (error) throw error;
}

export async function updateAppListItem(id: string, item: {
  active?: boolean;
  value?: string;
  project_code?: string | null;
  project?: string | null;
  customer_names?: string[];
  allows_all_categories?: boolean;
  expense_categories?: string[];
}) {
  if (isDemoMode()) return;

  const { error } = await supabase.from('app_lists').update(item as any).eq('id', id);
  if (error) throw error;
}

export async function deleteAppListItem(id: string) {
  if (isDemoMode()) return;

  const { error } = await supabase.from('app_lists').delete().eq('id', id);
  if (error) throw error;
}

// ============= GET MANAGER'S ASSIGNED USERS WITH BALANCES =============
export async function getManagerAssignedUsersWithBalances(managerEmail: string) {
  if (isDemoEmail(managerEmail)) {
    return demoUsersDirectory
      .filter((user) => user.manager_email === managerEmail)
      .map((user) => ({
        name: user.name,
        email: user.email,
        balance: 110800,
        lastTransactionDate: demoClaims[0].date,
      }));
  }

  const { data: managedUsers, error: managedUsersError } = await supabase.from('users')
    .select('id,email,name,role,manager_email,advance_amount,active,created_at,profile_picture_url,signature_url,employee_id,mobile_number,date_of_joining,sap_gl_code,sap_location_code')
    .eq('manager_email', managerEmail)
    .eq('active', true)
    .order('name');
  
  if (managedUsersError) throw managedUsersError;
  if (!managedUsers?.length) return [];
  const managedUserRows = managedUsers as Array<{
    email: string;
    name: string | null;
    advance_amount: number | string | null;
    employee_id: string | null;
    mobile_number: string | null;
    date_of_joining: string | null;
  }>;
  const managedEmails = managedUserRows.map((entry) => entry.email);
  const [balanceSnapshots, claimStats] = await Promise.all([
    getUserBalanceSnapshots(managedEmails),
    supabase.from('claims').select('user_email,status').in('user_email', managedEmails),
  ]);
  if (claimStats.error) throw claimStats.error;
  const claimCounts = new Map<string, { total: number; pending: number }>();
  const claimRows = (claimStats.data || []) as Array<{ user_email: string; status: string | null }>;
  for (const claim of claimRows) {
    const email = String(claim.user_email || '').toLowerCase();
    const counts = claimCounts.get(email) || { total: 0, pending: 0 };
    counts.total++;
    if (!isSettledStatus(claim.status) && !normalizeStatus(claim.status).includes('reject')) counts.pending++;
    claimCounts.set(email, counts);
  }

  return managedUserRows.map((u) => {
    const email = String(u.email || '').toLowerCase();
    const balance = balanceSnapshots.get(email);
    const counts = claimCounts.get(email) || { total: 0, pending: 0 };
    return {
      name: u.name,
      email: u.email,
      balance: balance?.balance ?? (parseFloat(u.advance_amount) || 0),
      lastTransactionDate: balance?.lastTransactionAt || null,
      employeeId: u.employee_id || '',
      mobileNumber: u.mobile_number || '',
      dateOfJoining: u.date_of_joining || '',
      claimCount: counts.total,
      pendingClaimCount: counts.pending,
    };
  });
}

// ============= USERS DIRECTORY (for dropdowns) =============
export async function getUsersDirectory() {
  if (isDemoMode()) {
    return demoUsersDirectory.map(({ name, email, manager_email, role, signature_url }: any) => ({ name, email, manager_email, role, signature_url: signature_url || '', signatureUrl: signature_url || '' }));
  }

  const { data: usersWithSignature, error } = await supabase
    .from('users')
    .select('name, email, manager_email, role, signature_url')
    .order('name');

  let data = usersWithSignature || [];
  if (error && isMissingSignatureUrlColumnError(error)) {
    const { data: usersWithoutSignature, error: fallbackError } = await supabase
      .from('users')
      .select('name, email, manager_email, role')
      .order('name');
    if (fallbackError) throw fallbackError;
    data = usersWithoutSignature || [];
  } else if (error) {
    throw error;
  }

  return data.map((user: any) => ({
    ...user,
    signatureUrl: user.signature_url || '',
  })) as any[];
}

// ============= NOTIFICATIONS =============
export async function getNotifications(userEmail: string) {
  if (isDemoEmail(userEmail)) {
    return [
      { id: 'demo-notification-1', user_email: userEmail, title: 'Demo notification', message: 'This role is running in one-click demo mode.', type: 'info', reference_id: null, is_read: false, created_at: new Date().toISOString() },
    ];
  }

  const { data } = await supabase.from('notifications' as any).select('*')
    .eq('user_email', userEmail)
    .order('created_at', { ascending: false })
    .limit(50);
  return (data || []) as any[];
}

export async function markNotificationRead(id: string) {
  if (isDemoMode()) return;

  await supabase.from('notifications' as any).update({ is_read: true } as any).eq('id', id);
}

export async function markAllNotificationsRead(userEmail: string) {
  if (isDemoEmail(userEmail)) return;

  await supabase.from('notifications' as any).update({ is_read: true } as any).eq('user_email', userEmail).eq('is_read', false);
}

export async function createNotification(userEmail: string, title: string, message: string, type: string = 'info', referenceId?: string) {
  if (isDemoEmail(userEmail)) return;

  await supabase.from('notifications' as any).insert({
    user_email: userEmail,
    title,
    message,
    type,
    reference_id: referenceId || null,
  } as any);
}

// ============= AUDIT LOGS =============
export async function logAudit(action: string, performedBy: string, targetType: string, targetId?: string, details?: string) {
  if (isDemoEmail(performedBy)) return;

  await supabase.from('audit_logs' as any).insert({
    action,
    performed_by: performedBy,
    target_type: targetType,
    target_id: targetId || null,
    details: details || null,
  } as any);
}

export async function getAuditLogs() {
  if (isDemoMode()) {
    return [
      { id: 'demo-audit-1', action: 'claim_submitted', performed_by: 'Site User', target_type: 'claim', target_id: 'CLM-0001', details: 'Demo claim submitted', created_at: demoClaims[0].date },
      { id: 'demo-audit-2', action: 'claim_manager_approved', performed_by: 'Team Manager', target_type: 'claim', target_id: 'CLM-0002', details: 'Forwarded to admin', created_at: demoClaims[1].date },
      { id: 'demo-audit-3', action: 'claim_admin_approved', performed_by: 'Office Admin', target_type: 'claim', target_id: 'CLM-0003', details: 'Settlement approved', created_at: demoClaims[2].date },
    ];
  }

  const { data } = await supabase.from('audit_logs' as any).select('*')
    .order('created_at', { ascending: false })
    .limit(200);
  const rows = (data || []) as any[];

  // Resolve performer names (performed_by stored as email) and claim numbers for claim targets
  const performerEmails = [...new Set(rows.map(r => String(r.performed_by || '').toLowerCase()).filter(Boolean))];
  const usersMap: Record<string, string> = {};
  if (performerEmails.length > 0) {
    const { data: users } = await supabase.from('users').select('email, name').in('email', performerEmails);
    (users || []).forEach((u: any) => { usersMap[String(u.email || '').toLowerCase()] = u.name || u.email; });
  }

  const claimIds = [...new Set(rows.filter(r => String(r.target_type || '').toLowerCase() === 'claim').map(r => String(r.target_id || '').trim()).filter(Boolean))];
  const claimMap: Record<string, string> = {};
  if (claimIds.length > 0) {
    const { data: claims } = await supabase.from('claims').select('claim_id, claim_number').in('claim_id', claimIds);
    (claims || []).forEach((c: any) => { claimMap[String(c.claim_id || '')] = String(c.claim_number || c.claim_id || ''); });
  }

  return rows.map((r: any) => ({
    ...r,
    performed_by: (String(r.performed_by || '').toLowerCase() && usersMap[String(r.performed_by || '').toLowerCase()]) ? usersMap[String(r.performed_by || '').toLowerCase()] : r.performed_by,
    target_id: (String(r.target_type || '').toLowerCase() === 'claim' && r.target_id && claimMap[String(r.target_id || '')]) ? claimMap[String(r.target_id || '')] : r.target_id,
  }));
}

// ============= DASHBOARD CHART DATA =============
function rollingDashboardMonths(now = new Date()) {
  return Array.from({ length: 6 }, (_, index) => {
    const date = new Date(now.getFullYear(), now.getMonth() - 5 + index, 1);
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
    return { key, month: date.toLocaleDateString('en-IN', { month: 'short', year: '2-digit' }), withBill: 0, withoutBill: 0, total: 0, count: 0 };
  });
}

export async function getDashboardChartData(userEmail: string, userRole: string) {
  if (isDemoEmail(userEmail)) {
    const claims = visibleDemoClaims(userEmail, userRole);
    const catMap = claims.reduce<Record<string, number>>((acc, claim) => {
      claim.expenses.forEach((expense) => {
        const category = expense.category || 'Other';
        acc[category] = (acc[category] || 0) + expense.amount;
      });
      return acc;
    }, {});

    const monthly = rollingDashboardMonths();
    const sampleWithBill = [18000, 24000, 21000, 32000, 41000, 65000];
    const sampleWithoutBill = [2500, 3200, 2800, 3600, 3100, 4200];
    monthly.forEach((month, index) => {
      month.withBill = sampleWithBill[index];
      month.withoutBill = sampleWithoutBill[index];
      month.total = month.withBill + month.withoutBill;
      month.count = index === monthly.length - 1 ? claims.length : 3 + index;
    });

    return {
      monthly,
      byCategory: Object.entries(catMap).map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value),
      byStatus: Object.entries(claims.reduce<Record<string, number>>((acc, claim) => {
        acc[claim.status] = (acc[claim.status] || 0) + 1;
        return acc;
      }, {})).map(([name, value]) => ({ name, value })),
    };
  }

  const role = userRole.toLowerCase();
  const claims = await getScopedDashboardClaims(
    userEmail,
    role,
    'claim_id,created_at,total_with_bill,total_without_bill,status'
  );
  const monthly = rollingDashboardMonths();
  const monthMap = new Map(monthly.map((month) => [month.key, month]));
  if (claims.length === 0) return { monthly, byCategory: [], byStatus: [] };

  // By status
  const statusCount: Record<string, number> = {};
  
  for (const c of claims as any[]) {
    const d = new Date(c.created_at);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const wb = parseFloat(c.total_with_bill || 0);
    const wob = parseFloat(c.total_without_bill || 0);
    const month = monthMap.get(key);
    if (month) {
      month.withBill += wb;
      month.withoutBill += wob;
      month.total += wb + wob;
      month.count++;
    }
    const status = c.status || 'Unknown';
    statusCount[status] = (statusCount[status] || 0) + 1;
  }

  // By category from the same claim scope used by the dashboard.
  const claimIds = (claims as any[]).map((claim) => claim.claim_id).filter(Boolean);
  const { data: expenses, error: expensesError } = await supabase
    .from('expense_items')
    .select('category, amount_with_bill, amount_without_bill')
    .in('claim_id', claimIds);
  if (expensesError) throw expensesError;
  const catMap: Record<string, number> = {};
  for (const e of (expenses || []) as any[]) {
    const cat = e.category || 'Other';
    catMap[cat] = (catMap[cat] || 0) + parseFloat(e.amount_with_bill || 0) + parseFloat(e.amount_without_bill || 0);
  }

  return {
    monthly,
    byCategory: Object.entries(catMap).map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value).slice(0, 8),
    byStatus: Object.entries(statusCount).map(([name, value]) => ({ name, value })),
  };
}
