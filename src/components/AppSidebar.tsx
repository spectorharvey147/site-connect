import { useEffect, useState } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { cn } from '@/lib/utils';
import { getCompanySettings } from '@/lib/claims-api';
import {
  ArrowLeftRight, Banknote, BarChart3, Building2, Crown, FileSpreadsheet,
  FileUp, History, LogOut, Receipt, Scale, Settings, Shield, ShieldCheck,
  FileBarChart, UserCheck, UserCircle, UserRoundCog, Users, PanelLeftClose, PanelLeftOpen,
} from 'lucide-react';

interface SidebarProps {
  activeView: string;
  onNavigate: (view: string) => void;
  collapsed?: boolean;
  onToggle?: () => void;
}

const navGroups = [
  { label: 'Claims', items: [
    { id: 'dashboard', icon: BarChart3, label: 'Dashboard', roles: ['all'] },
    { id: 'submit', icon: FileUp, label: 'Submit Claim', roles: ['User', 'Manager', 'Admin', 'Super Admin', 'Master Admin'] },
    { id: 'history', icon: History, label: 'Claim History', roles: ['all'] },
    { id: 'ledger', icon: ArrowLeftRight, label: 'Ledger Statement', roles: ['all'] },
    { id: 'balances', icon: Scale, label: 'User Balances', roles: ['all'] },
  ] },
  { label: 'Approvals', items: [
    { id: 'manager-approval', icon: UserCheck, iconClassName: 'text-indigo-200', label: 'Manager Approval', roles: ['Manager', 'Super Admin'] },
    { id: 'admin-approval', icon: ShieldCheck, iconClassName: 'text-sky-200', label: 'Admin Verification', roles: ['Admin', 'Super Admin'] },
    { id: 'final-approval', icon: Crown, iconClassName: 'text-violet-200', label: 'Final Approval', roles: ['Super Admin'] },
  ] },
  { label: 'Accounts', items: [
    { id: 'accounts-processing', icon: Receipt, iconClassName: 'text-emerald-200', label: 'Accounts Processing', roles: ['Accounts', 'Super Admin'] },
    { id: 'accounts-sap-entry', icon: FileSpreadsheet, label: 'Accounts SAP Entry', roles: ['Accounts', 'Super Admin'] },
    { id: 'accounting-setup', icon: FileSpreadsheet, label: 'GL & Location Setup', roles: ['Accounts', 'Admin', 'Super Admin'] },
    { id: 'work-allocation', icon: Users, label: 'Work Allocation', roles: ['Admin', 'Super Admin', 'Master Admin'] },
    { id: 'voucher', icon: Banknote, label: 'Payment Voucher', roles: ['Accounts', 'Admin', 'Super Admin'] },
  ] },
  { label: 'Administration', items: [
    { id: 'user-allocation', icon: UserRoundCog, label: 'User Allocation', roles: ['Admin', 'Super Admin', 'Master Admin'] },
    { id: 'department-allocation', icon: Building2, label: 'Department Allocation', roles: ['Master Admin'] },
    { id: 'reports', icon: FileBarChart, label: 'Reports', roles: ['Admin', 'Super Admin', 'Master Admin'] },
    { id: 'users', icon: Users, label: 'User Management', roles: ['Admin', 'Super Admin', 'Master Admin'] },
    { id: 'audit', icon: Shield, label: 'Audit Trail', roles: ['Admin', 'Super Admin', 'Master Admin'] },
    { id: 'settings', icon: Settings, label: 'Settings', roles: ['Admin', 'Super Admin'] },
  ] },
  { label: 'Account', items: [
    { id: 'profile', icon: UserCircle, label: 'My Profile', roles: ['all'] },
  ] },
];

export default function AppSidebar({ activeView, onNavigate, collapsed = false, onToggle }: SidebarProps) {
  const { user, logout } = useAuth();
  const [brandLogo, setBrandLogo] = useState('/ipi-logo.jpg');

  useEffect(() => {
    getCompanySettings()
      .then((settings) => {
        if (!settings) return;
        setBrandLogo(settings.logo_url || '/ipi-logo.jpg');
      })
      .catch(() => {});
  }, []);

  const filteredGroups = navGroups.map((group) => ({
    ...group,
    items: group.items.filter((item) => item.roles.includes('all') || item.roles.includes(user?.role || '')),
  })).filter((group) => group.items.length > 0);

  return (
    <aside aria-label="Main navigation" className={cn('fixed left-0 top-0 z-40 hidden h-full flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground transition-[width] duration-200 ease-out lg:flex', collapsed ? 'w-[76px]' : 'w-[248px]')}>
      <div className={cn('relative flex h-[84px] shrink-0 items-center border-b border-sidebar-border', collapsed ? 'justify-center px-2' : 'gap-3 px-4 pr-8')}>
        <img src={brandLogo} alt="Site Connect" className="h-12 w-12 shrink-0 rounded-lg border border-border bg-white p-1 object-contain" />
        {!collapsed && <div className="min-w-0"><p className="truncate text-sm font-bold leading-5 tracking-tight text-sidebar-foreground">Site Connect</p><p className="mt-0.5 text-[11px] text-sidebar-foreground/70">Claims workspace</p></div>}
        <button type="button" onClick={onToggle} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} className="absolute -right-4 top-1/2 z-50 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-full border border-primary/15 bg-card text-muted-foreground shadow-md transition hover:bg-primary/5 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40">
          {collapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
        </button>
      </div>
      <nav className={cn('flex min-h-0 flex-1 flex-col overflow-y-auto py-4', collapsed ? 'px-2' : 'px-3')} aria-label="Application sections">
          <div className="flex-1">
            {filteredGroups.map((group, groupIndex) => (
              <div key={group.label} className={cn(groupIndex > 0 && (collapsed ? 'mt-2 border-t border-sidebar-border pt-2' : 'mt-4 border-t border-sidebar-border pt-3'))}>
                {!collapsed && <p className="px-3 pb-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-sidebar-foreground/65">{group.label}</p>}
                {group.items.map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-label={item.label}
                      title={collapsed ? item.label : undefined}
                      aria-current={activeView === item.id ? 'page' : undefined}
                      onClick={() => onNavigate(item.id)}
                      className={cn('flex min-h-10 w-full items-center rounded-lg py-2 text-left text-[13px] font-medium text-sidebar-foreground/80 transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground', collapsed ? 'justify-center px-0' : 'px-3', activeView === item.id && 'bg-sidebar-primary text-sidebar-primary-foreground hover:bg-sidebar-primary')}
                    >
                      <Icon className={cn('h-[18px] w-[18px] min-w-[18px]', !collapsed && 'mr-3', activeView === item.id ? 'text-sidebar-primary-foreground' : 'text-sidebar-foreground/75')} />
                      {!collapsed && <span className="min-w-0 flex-1 break-words leading-5">{item.label}</span>}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
          <button
            type="button"
            onClick={() => void logout()}
            aria-label="Logout"
            title={collapsed ? 'Logout' : undefined}
            className={cn('mt-3 flex min-h-10 w-full items-center border-t border-sidebar-border py-3 text-left text-sm font-medium text-sidebar-foreground/80 transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground', collapsed ? 'justify-center px-0' : 'px-3')}
          >
            <LogOut className={cn('h-[18px] w-[18px] min-w-[18px]', !collapsed && 'mr-3')} />
            {!collapsed && <span>Logout</span>}
          </button>
      </nav>
    </aside>
  );
}
