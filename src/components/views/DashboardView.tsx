import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ComponentType, SVGProps } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { getClaimsHistory, getDashboardChartData, getDashboardSummary, getManagerAssignedUsersWithBalances } from '@/lib/claims-api';
import { CheckCircle2, CreditCard, FileBarChart, FileText, Users, Clock, UserCheck, ShieldCheck, RefreshCw, CalendarDays, ArrowRight, Plus, History, WalletCards } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, PieChart, Pie, Cell, Legend, LineChart, Line } from 'recharts';
import RupeeIcon from '@/components/icons/RupeeIcon';
import { useNavigate } from 'react-router-dom';

type IconComponent = LucideIcon | ComponentType<SVGProps<SVGSVGElement>>;

interface DashboardSummary {
  role: string;
  totalClaims?: number;
  totalUsers?: number;
  totalAmount?: number;
  pendingClaims?: number;
  pendingManagerClaims?: number;
  pendingAdminClaims?: number;
  pendingFinalClaims?: number;
  pendingAccountsClaims?: number;
  accountsProcessingClaims?: number;
  paidClaims?: number;
  myClaims?: number;
  myAmount?: number;
  myBalance?: number;
}

interface MonthlyChartItem {
  month: string;
  withBill: number;
  withoutBill: number;
  total: number;
  count: number;
}

interface PieChartItem {
  name: string;
  value: number;
}

interface DashboardChartData {
  monthly: MonthlyChartItem[];
  byCategory: PieChartItem[];
  byStatus: PieChartItem[];
}

interface DashboardClaim {
  claimId: string;
  claimIdInternal: string;
  date: string;
  submittedBy: string;
  site: string;
  amount: number;
  submittedAmount?: number;
  status: string;
}

interface ManagerAssignedUser {
  name: string;
  email: string;
  balance: number;
  lastTransactionDate: string | null;
  employeeId?: string;
  mobileNumber?: string;
  dateOfJoining?: string;
  claimCount?: number;
  pendingClaimCount?: number;
}

interface StatCardProps {
  icon: IconComponent;
  label: string;
  value: string | number;
  subtitle: string;
  color?: string;
  onClick?: () => void;
}

function formatCurrency(num: number) {
  return `Rs. ${num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function StatCard({ icon: Icon, label, value, subtitle, color = 'text-primary', onClick }: StatCardProps) {
  const content = (
    <div className="flex min-w-0 items-center gap-2">
      <div className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-primary/10 bg-primary/[0.07]"><Icon className={`h-4 w-4 ${color}`} /></div>
      <div className="min-w-0 flex-1 text-left">
        <div className="truncate text-xs font-medium text-muted-foreground">{label}</div>
        <div className={`mt-1 truncate text-[clamp(1rem,1.15vw,1.25rem)] font-bold leading-tight tracking-tight ${color}`} title={String(value)}>{value}</div>
        <div className="mt-0.5 truncate text-[11px] text-muted-foreground">{subtitle}</div>
      </div>
      {onClick ? <ArrowRight className="h-4 w-4 shrink-0 text-muted-foreground/70" /> : null}
    </div>
  );

  if (onClick) {
    return <button type="button" onClick={onClick} className="stat-card min-h-[74px] w-full rounded-xl border border-primary/10 bg-card p-2.5 text-left shadow-sm transition hover:-translate-y-0.5 hover:border-primary/30 hover:shadow-md">{content}</button>;
  }
  return <div className="stat-card min-h-[74px] rounded-xl border border-primary/10 bg-card p-2.5 shadow-sm">{content}</div>;
}

function DashboardHeader({ name, role, loading, onRefresh }: { name: string; role: string; loading: boolean; onRefresh: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-primary/10 pb-2">
      <div className="min-w-0">
        <div className="mb-1 flex items-center gap-2">
          <Badge variant="secondary" className="rounded-full px-2 py-0 text-[10px]">{role}</Badge>
          <span className="text-xs text-muted-foreground">Claims workspace</span>
        </div>
        <h2 className="truncate text-xl font-semibold tracking-tight text-foreground sm:text-2xl">Welcome back, {name}</h2>
      </div>
      <Button variant="outline" size="sm" onClick={onRefresh} disabled={loading} className="h-9 shrink-0">
        <RefreshCw className={`mr-2 h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Refresh
      </Button>
    </div>
  );
}

function ManagerAssignedUsersTable({ managerUsers }: { managerUsers: ManagerAssignedUser[] }) {
  if (managerUsers.length === 0) return null;

  return (
    <div className="glass-card p-6 mt-4">
      <h3 className="text-lg font-bold mb-4 flex items-center gap-2"><Users className="h-5 w-5" /> Assigned Employees</h3>
      <div className="rounded-md border border-border bg-card overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50 border-b border-border">
            <tr>
              <th className="h-10 px-4 text-left font-medium text-muted-foreground">Employee</th>
              <th className="h-10 px-4 text-right font-medium text-muted-foreground">Claims</th>
              <th className="h-10 px-4 text-right font-medium text-muted-foreground">Pending</th>
              <th className="h-10 px-4 text-right font-medium text-muted-foreground">Current Balance</th>
              <th className="h-10 px-4 text-right font-medium text-muted-foreground">Last Transaction</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {managerUsers.map((employee) => (
              <tr key={employee.email} className="hover:bg-muted/30 transition-colors">
                <td className="p-4"><p className="font-medium text-foreground">{employee.name}</p><p className="text-xs text-muted-foreground">{employee.email}</p>{employee.employeeId ? <p className="text-xs text-muted-foreground">ID: {employee.employeeId}</p> : null}</td>
                <td className="p-4 text-right font-medium">{employee.claimCount ?? 0}</td>
                <td className="p-4 text-right font-semibold text-warning">{employee.pendingClaimCount ?? 0}</td>
                <td className="p-4 text-right font-bold text-primary">{formatCurrency(employee.balance)}</td>
                <td className="p-4 text-right text-muted-foreground">
                  {employee.lastTransactionDate ? new Date(employee.lastTransactionDate).toLocaleDateString('en-IN') : 'Never'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}


type ClaimBucket = 'pending' | 'approved' | 'rejected' | 'paid';

function getClaimBucket(status: string): ClaimBucket {
  const value = String(status || '').trim().toLowerCase();
  if (value.includes('reject')) return 'rejected';
  if (value === 'paid' || value === 'closed' || value.includes('payment completed')) return 'paid';
  if (
    value === 'approved'
    || value === 'settled'
    || value.includes('final approved')
    || value.includes('accounts verification')
    || value.includes('accounts verified')
    || value.includes('accounts processing')
    || value.includes('payment processing')
    || value.includes('sent to accounts')
  ) return 'approved';
  return 'pending';
}

function statusBadgeClass(status: string) {
  const bucket = getClaimBucket(status);
  if (bucket === 'paid') return 'border-success/25 bg-success/10 text-success';
  if (bucket === 'approved') return 'border-info/25 bg-info/10 text-info';
  if (bucket === 'rejected') return 'border-destructive/25 bg-destructive/10 text-destructive';
  return 'border-warning/25 bg-warning/10 text-warning';
}

function QuickActions({ role, onNavigate }: { role: string; onNavigate: (path: string) => void }) {
  const common = [
    { label: 'Claim History', path: '/history', icon: History },
    { label: 'Transactions', path: '/ledger', icon: WalletCards },
  ];
  const byRole: Record<string, Array<{ label: string; path: string; icon: LucideIcon }>> = {
    User: [{ label: 'New Claim', path: '/submit', icon: Plus }, ...common],
    Manager: [{ label: 'Manager Queue', path: '/manager-approval', icon: UserCheck }, ...common],
    Admin: [{ label: 'Admin Queue', path: '/admin-approval', icon: ShieldCheck }, { label: 'Payment Vouchers', path: '/voucher', icon: CreditCard }, common[0]],
    'Super Admin': [{ label: 'Final Approval', path: '/final-approval', icon: CheckCircle2 }, common[0]],
    'Master Admin': [{ label: 'User Management', path: '/users', icon: Users }, { label: 'Reports', path: '/reports', icon: FileBarChart }, common[0]],
    Accounts: [{ label: 'Accounts Queue', path: '/accounts-processing', icon: CreditCard }, { label: 'SAP Entry', path: '/accounts-sap-entry', icon: FileText }, { label: 'Payment Vouchers', path: '/voucher', icon: WalletCards }],
  };
  const actions = byRole[role] || common;

  return (
    <div className="glass-card p-4 sm:p-5">
      <div className="mb-3 flex items-center justify-between">
        <div>
          <h3 className="font-semibold">Quick actions</h3>
          <p className="text-xs text-muted-foreground">Go directly to your regular tasks</p>
        </div>
      </div>
      <div className="grid grid-cols-1 gap-2">
        {actions.map(({ label, path, icon: Icon }) => (
          <Button key={path} variant="outline" className="h-auto justify-between px-3 py-3" onClick={() => onNavigate(path)}>
            <span className="flex items-center gap-2"><Icon className="h-4 w-4 text-primary" />{label}</span>
            <ArrowRight className="h-3.5 w-3.5 text-muted-foreground" />
          </Button>
        ))}
      </div>
    </div>
  );
}

function RecentClaims({ claims, onViewAll }: { claims: DashboardClaim[]; onViewAll: () => void }) {
  return (
    <div className="glass-card flex h-full flex-col overflow-hidden">
      <div className="flex items-center justify-between gap-3 border-b border-border/70 px-4 py-3">
        <div>
          <h3 className="text-sm font-semibold">Recent claims</h3>
          <p className="text-xs text-muted-foreground">Latest activity in your scope</p>
        </div>
        <Button variant="ghost" size="sm" className="h-8 px-2 text-xs" onClick={onViewAll}>View all <ArrowRight className="ml-1 h-3.5 w-3.5" /></Button>
      </div>
      {claims.length === 0 ? (
        <div className="grid flex-1 place-items-center p-6 text-center">
          <div><FileText className="mx-auto h-7 w-7 text-muted-foreground/60" /><p className="mt-2 text-sm font-medium">No claims available</p><p className="text-xs text-muted-foreground">New submissions appear here.</p></div>
        </div>
      ) : (
        <div className="divide-y divide-border/60">
          {claims.slice(0, 5).map((claim) => (
            <div key={claim.claimIdInternal || claim.claimId} className="flex items-center gap-2.5 px-3 py-3 transition-colors hover:bg-primary/[0.025]">
              <div className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-primary/10 text-[10px] font-semibold text-primary">{(claim.submittedBy || 'U').split(/\s+/).map((part) => part[0]).slice(0, 2).join('').toUpperCase()}</div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2"><span className="truncate text-xs font-semibold text-primary">{claim.claimId}</span><Badge variant="outline" className={`max-w-[110px] truncate px-1.5 py-0 text-[10px] ${statusBadgeClass(claim.status)}`}>{claim.status || 'Unknown'}</Badge></div>
                <div className="mt-1 flex items-center justify-between gap-2"><span className="truncate text-xs font-medium">{claim.submittedBy || 'Unknown employee'}</span><span className="shrink-0 text-xs font-semibold">{formatCurrency(claim.submittedAmount ?? claim.amount ?? 0)}</span></div>
                <div className="mt-0.5 flex items-center justify-between gap-2 text-[10px] text-muted-foreground"><span className="truncate">{claim.site || 'No site'}</span><span className="shrink-0">{new Date(claim.date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })} · {new Date(claim.date).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</span></div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function PendingClaimsTable({ claims, onViewAll }: { claims: DashboardClaim[]; onViewAll: () => void }) {
  const pendingClaims = claims.filter((claim) => getClaimBucket(claim.status) === 'pending').slice(0, 5);
  return (
    <div className="glass-card overflow-hidden">
      <div className="flex items-center justify-between gap-3 border-b border-border/70 px-4 py-3 sm:px-5">
        <div><h3 className="text-sm font-semibold">Claims awaiting action</h3><p className="text-xs text-muted-foreground">Pending claims visible to your role</p></div>
        <Button variant="ghost" size="sm" className="h-8 px-2 text-xs" onClick={onViewAll}>View all <ArrowRight className="ml-1 h-3.5 w-3.5" /></Button>
      </div>
      {pendingClaims.length === 0 ? <div className="px-5 py-8 text-center text-sm text-muted-foreground">No pending claims in your current view.</div> : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[680px] text-xs">
            <thead><tr><th className="px-4 py-2.5 text-left">Claim ID</th><th className="px-4 py-2.5 text-left">Employee / Site</th><th className="px-4 py-2.5 text-left">Submitted</th><th className="px-4 py-2.5 text-right">Amount</th><th className="px-4 py-2.5 text-right">Status</th></tr></thead>
            <tbody className="divide-y divide-border/60">
              {pendingClaims.map((claim) => <tr key={claim.claimIdInternal || claim.claimId} className="hover:bg-primary/[0.025]">
                <td className="whitespace-nowrap px-4 py-3 font-semibold text-primary">{claim.claimId}</td>
                <td className="px-4 py-3"><div className="max-w-[220px] truncate font-medium">{claim.submittedBy || 'Unknown employee'}</div><div className="max-w-[220px] truncate text-[11px] text-muted-foreground">{claim.site || 'No site'}</div></td>
                <td className="whitespace-nowrap px-4 py-3 text-muted-foreground"><div>{new Date(claim.date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}</div><div className="text-[10px]">{new Date(claim.date).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</div></td>
                <td className="whitespace-nowrap px-4 py-3 text-right font-semibold">{formatCurrency(claim.submittedAmount ?? claim.amount ?? 0)}</td>
                <td className="px-4 py-3 text-right"><Badge variant="outline" className={`px-1.5 py-0 text-[10px] ${statusBadgeClass(claim.status)}`}>{claim.status || 'Pending'}</Badge></td>
              </tr>)}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function WorkflowSummary({ role, data, metrics }: { role: string; data: DashboardSummary | null; metrics: { pending: number; approved: number; paid: number } }) {
  const isAccounts = role === 'Accounts';
  const isUser = role === 'User';
  const steps = isAccounts
    ? [
        { label: 'Accounts verification', count: data?.pendingAccountsClaims ?? 0 },
        { label: 'Payment processing', count: data?.accountsProcessingClaims ?? 0 },
        { label: 'Paid claims', count: data?.paidClaims ?? metrics.paid },
      ]
    : isUser
      ? [
          { label: 'Submitted / pending', count: metrics.pending },
          { label: 'Approved', count: metrics.approved },
          { label: 'Paid', count: metrics.paid },
        ]
      : [
          { label: 'Manager review', count: data?.pendingManagerClaims ?? 0 },
          { label: 'Admin verification', count: data?.pendingAdminClaims ?? 0 },
          { label: 'Final approval', count: data?.pendingFinalClaims ?? 0 },
        ];

  return (
    <div className="glass-card p-4">
      <h3 className="text-sm font-semibold">Approval workflow</h3>
      <p className="mt-0.5 text-xs text-muted-foreground">Current queue by stage</p>
      <div className="mt-3 space-y-0.5">
        {steps.map((step, index) => (
          <div key={step.label} className="relative flex items-center gap-3 py-2">
            {index < steps.length - 1 ? <span className="absolute bottom-[-6px] left-[9px] top-7 w-px bg-border" /> : null}
            <span className={`relative z-10 grid h-5 w-5 shrink-0 place-items-center rounded-full border ${step.count > 0 ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card text-muted-foreground'}`}>
              {step.count > 0 ? <CheckCircle2 className="h-3.5 w-3.5" /> : <span className="h-1.5 w-1.5 rounded-full bg-current" />}
            </span>
            <span className="min-w-0 flex-1 text-xs font-medium">{step.label}</span>
            <span className="text-xs font-semibold tabular-nums text-muted-foreground">{step.count}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

const COLORS = ['#4169E1', '#10B981', '#1D4ED8', '#34D399', '#2563EB', '#059669', '#93C5FD', '#6EE7B7'];

const STATUS_COLORS: Record<string, string> = {
  Approved: '#059669',
  Closed: '#059669',
  Rejected: '#ef4444',
  Submitted: '#4169E1',
  'Admin Verified': '#f59e0b',
  'Manager Approved': '#8b5cf6',
  'Accounts Verification': '#10B981',
  'Sent to Accounts': '#10B981',
  'Accounts Processing': '#059669',
  Paid: '#059669',
  'Pending Admin Verification': '#4169E1',
  'Pending Manager Approval': '#f59e0b',
  'Pending Super Admin Approval': '#8b5cf6',
  'Pending Admin Approval': '#8b5cf6',
};

function ChartsSection({ chartData }: { chartData: DashboardChartData }) {
  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-8">
      {chartData.monthly.length > 0 && (
        <div className="glass-card order-1 p-4 xl:col-span-5 sm:p-5">
          <div className="mb-1"><h3 className="text-sm font-semibold tracking-tight text-foreground">Claim amounts</h3><p className="mt-0.5 text-[11px] text-muted-foreground">With bill and without bill · last six months</p></div>
          <ResponsiveContainer width="100%" height={205}>
            <LineChart data={chartData.monthly} margin={{ top: 10, right: 8, left: 0, bottom: 12 }}>
              <CartesianGrid vertical={false} strokeDasharray="3 5" stroke="hsl(var(--border))" />
              <XAxis dataKey="month" interval={0} minTickGap={0} axisLine={false} tickLine={false} tickMargin={10} tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }} />
              <YAxis axisLine={false} tickLine={false} width={58} tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }} tickFormatter={(value: number) => `₹${(value / 1000).toFixed(0)}k`} />
              <Tooltip
                contentStyle={{ background: 'hsl(var(--card))', border: '1px solid hsl(var(--border))', borderRadius: '10px', color: 'hsl(var(--foreground))' }}
                formatter={(value: number, name: string) => [formatCurrency(value), name]}
              />
              <Legend verticalAlign="top" align="right" wrapperStyle={{ fontSize: '11px', paddingBottom: '8px' }} />
              <Line type="monotone" dataKey="withBill" name="With bill" stroke="#4169E1" strokeWidth={2.5} dot={{ r: 3, fill: '#4169E1', strokeWidth: 0 }} activeDot={{ r: 5 }} />
              <Line type="monotone" dataKey="withoutBill" name="Without bill" stroke="#10B981" strokeWidth={2.5} dot={{ r: 3, fill: '#10B981', strokeWidth: 0 }} activeDot={{ r: 5 }} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}

      <div className="contents">
        {chartData.byCategory.length > 0 && (
          <div className="glass-card order-3 p-4 xl:col-span-8">
            <h3 className="mb-2 text-sm font-semibold text-foreground">Claims by category</h3>
            <ResponsiveContainer width="100%" height={175}>
              <PieChart>
                <Pie
                  data={chartData.byCategory}
                  dataKey="value"
                  nameKey="name"
                  cx="50%"
                  cy="50%"
                  innerRadius={48}
                  outerRadius={82}
                  paddingAngle={2}
                >
                  {chartData.byCategory.map((entry, index) => (
                    <Cell key={entry.name} fill={COLORS[index % COLORS.length]} />
                  ))}
                </Pie>
                <Tooltip
                  contentStyle={{ background: 'hsl(var(--card))', border: '1px solid hsl(var(--border))', borderRadius: '8px', color: 'hsl(var(--foreground))' }}
                  formatter={(value: number) => [`Rs. ${value.toLocaleString('en-IN')}`, 'Amount']}
                />
              </PieChart>
            </ResponsiveContainer>
            <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
              {chartData.byCategory.map((entry, index) => (
                <div key={entry.name} className="flex min-w-0 items-center justify-between gap-3 rounded-lg border border-border/60 bg-background/45 px-3 py-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: COLORS[index % COLORS.length] }} />
                    <span className="break-words text-xs font-medium" title={entry.name}>{entry.name}</span>
                  </div>
                  <span className="shrink-0 text-xs font-semibold text-muted-foreground">{formatCurrency(entry.value)}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {chartData.byStatus.length > 0 && (
          <div className="glass-card order-2 p-4 xl:col-span-3">
            <h3 className="mb-1 text-sm font-semibold text-foreground">By status</h3>
            <ResponsiveContainer width="100%" height={170}>
              <PieChart>
                <Pie
                  data={chartData.byStatus}
                  dataKey="value"
                  nameKey="name"
                  cx="50%"
                  cy="50%"
                  innerRadius={48}
                  outerRadius={82}
                  paddingAngle={2}
                >
                  {chartData.byStatus.map((entry, index) => (
                    <Cell key={entry.name} fill={STATUS_COLORS[entry.name] || COLORS[index % COLORS.length]} />
                  ))}
                </Pie>
                <Tooltip
                  contentStyle={{ background: 'hsl(var(--card))', border: '1px solid hsl(var(--border))', borderRadius: '8px', color: 'hsl(var(--foreground))' }}
                />
              </PieChart>
            </ResponsiveContainer>
            <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
              {chartData.byStatus.map((entry, index) => (
                <div key={entry.name} className="flex min-w-0 items-center justify-between gap-3 rounded-lg border border-border/60 bg-background/45 px-3 py-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: STATUS_COLORS[entry.name] || COLORS[index % COLORS.length] }}
                    />
                    <span className="break-words text-xs font-medium" title={entry.name}>{entry.name}</span>
                  </div>
                  <span className="shrink-0 text-xs font-semibold text-muted-foreground">{entry.value}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default function DashboardView() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [data, setData] = useState<DashboardSummary | null>(null);
  const [chartData, setChartData] = useState<DashboardChartData | null>(null);
  const [claims, setClaims] = useState<DashboardClaim[]>([]);
  const [managerUsers, setManagerUsers] = useState<ManagerAssignedUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadDashboard = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    setError('');
    try {
      const [result, charts, claimHistory] = await Promise.all([
        getDashboardSummary(user.email, user.role) as Promise<DashboardSummary>,
        getDashboardChartData(user.email, user.role) as Promise<DashboardChartData>,
        getClaimsHistory(user.email, user.role) as Promise<DashboardClaim[]>,
      ]);

      setData(result);
      setChartData(charts);
      setClaims(claimHistory);

      if (user.role === 'Manager') {
        const assignedUsers = await getManagerAssignedUsersWithBalances(user.email) as ManagerAssignedUser[];
        setManagerUsers(assignedUsers);
      } else {
        setManagerUsers([]);
      }
    } catch (error) {
      console.error(error);
      setError(error instanceof Error ? error.message : 'Dashboard data could not be loaded. Please refresh and try again.');
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  const metrics = useMemo(() => {
    const current = new Date();
    const totals = { pending: 0, approved: 0, rejected: 0, paid: 0, monthly: 0, paidAmount: 0, claimAmount: 0 };
    claims.forEach((claim) => {
      const bucket = getClaimBucket(claim.status);
      totals[bucket] += 1;
      const date = new Date(claim.date);
      if (date.getFullYear() === current.getFullYear() && date.getMonth() === current.getMonth()) totals.monthly += 1;
      totals.claimAmount += Number(claim.amount ?? claim.submittedAmount ?? 0);
      if (bucket === 'paid') totals.paidAmount += Number(claim.amount ?? claim.submittedAmount ?? 0);
    });
    return totals;
  }, [claims]);
  const recentClaims = useMemo(
    () => [...claims].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()).slice(0, 6),
    [claims],
  );

  if (loading) {
    return (
      <div className="animate-pulse space-y-4 py-2">
        <div className="h-12 rounded-xl bg-muted" />
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
          {[1, 2, 3, 4, 5].map((item) => <div key={item} className="h-[82px] rounded-xl bg-muted" />)}
        </div>
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-12"><div className="h-[280px] rounded-xl bg-muted xl:col-span-8" /><div className="h-[280px] rounded-xl bg-muted xl:col-span-4" /></div>
      </div>
    );
  }

  const role = user?.role || 'User';
  const isUserRole = role === 'User';
  const isAccountsRole = user?.role === 'Accounts';
  const kpis: StatCardProps[] = isUserRole
    ? [
        { icon: FileText, label: 'My Claims', value: data?.myClaims ?? claims.length, subtitle: 'Claims in my account', onClick: () => navigate('/history') },
        { icon: Clock, label: 'Pending Claims', value: metrics.pending, subtitle: 'Still in workflow', color: 'text-warning', onClick: () => navigate('/history') },
        { icon: CheckCircle2, label: 'Approved Claims', value: metrics.approved, subtitle: 'Approved or processing', color: 'text-info', onClick: () => navigate('/history') },
        { icon: CreditCard, label: 'Paid Claims', value: metrics.paid, subtitle: 'Payment completed', color: 'text-success', onClick: () => navigate('/history') },
        { icon: RupeeIcon, label: 'Available Balance', value: formatCurrency(data?.myBalance ?? 0), subtitle: 'Current claim balance', color: 'text-primary' },
      ]
    : isAccountsRole
      ? [
          { icon: FileText, label: 'To Verify', value: data?.pendingAccountsClaims ?? 0, subtitle: 'Awaiting accounts', color: 'text-warning' },
          { icon: Clock, label: 'Processing', value: data?.accountsProcessingClaims ?? 0, subtitle: 'Payment in progress', color: 'text-info' },
          { icon: CreditCard, label: 'Paid Claims', value: data?.paidClaims ?? metrics.paid, subtitle: 'Marked paid', color: 'text-success' },
          { icon: CalendarDays, label: 'This Month', value: metrics.monthly, subtitle: 'Claims submitted' },
          { icon: RupeeIcon, label: 'Paid Amount', value: formatCurrency(metrics.paidAmount), subtitle: 'Visible paid claims', color: 'text-primary' },
        ]
      : [
          { icon: FileText, label: 'Total Claims', value: data?.totalClaims ?? claims.length, subtitle: 'In your permitted scope', onClick: () => navigate('/history') },
          { icon: Clock, label: 'Pending Claims', value: data?.pendingClaims ?? metrics.pending, subtitle: 'Still in workflow', color: 'text-warning', onClick: () => navigate('/history') },
          { icon: CheckCircle2, label: 'Approved Claims', value: metrics.approved, subtitle: 'Approved or processing', color: 'text-info', onClick: () => navigate('/history') },
          { icon: CreditCard, label: 'Paid Claims', value: metrics.paid, subtitle: 'Payment completed', color: 'text-success', onClick: () => navigate('/history') },
          { icon: RupeeIcon, label: 'Claim Amount', value: formatCurrency(metrics.claimAmount), subtitle: 'Total in visible claims', color: 'text-primary' },
        ];

  return (
    <div className="animate-in fade-in slide-in-from-bottom-4 duration-500 space-y-3">
      <DashboardHeader name={user?.name || user?.email || 'User'} role={role} loading={loading} onRefresh={() => void loadDashboard()} />

      {error ? (
        <div className="glass-card border-destructive/30 bg-destructive/5 p-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div><p className="font-medium text-destructive">Unable to load dashboard</p><p className="text-sm text-muted-foreground">{error}</p></div>
          <Button variant="outline" size="sm" onClick={() => void loadDashboard()}><RefreshCw className="mr-2 h-4 w-4" />Try again</Button>
        </div>
      ) : null}

      <section aria-label="Claims summary">
        <div className="mb-2 flex items-baseline justify-between gap-2"><h3 className="text-sm font-semibold">At a glance</h3><span className="text-[11px] text-muted-foreground">Figures follow your role permissions</span></div>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">{kpis.map((item) => <StatCard key={item.label} {...item} />)}</div>
      </section>

      <div className="grid grid-cols-1 items-start gap-3 xl:grid-cols-12">
        <section className="min-w-0 space-y-3 xl:col-span-8" aria-label="Claims charts and pending claims">
          {chartData ? <ChartsSection chartData={chartData} /> : null}
          <PendingClaimsTable claims={claims} onViewAll={() => navigate('/history')} />
          {role === 'Manager' ? <ManagerAssignedUsersTable managerUsers={managerUsers} /> : null}
        </section>

        <aside className="min-w-0 space-y-3 xl:col-span-4">
          <RecentClaims claims={recentClaims} onViewAll={() => navigate('/history')} />
          <WorkflowSummary role={role} data={data} metrics={metrics} />
          <QuickActions role={role} onNavigate={navigate} />
        </aside>
      </div>
    </div>
  );
}
