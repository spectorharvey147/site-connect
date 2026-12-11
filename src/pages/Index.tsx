import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { normalizeRole } from '@/lib/auth';
import LoginPage from '@/components/LoginPage';
import AppSidebar from '@/components/AppSidebar';
import AppHeader from '@/components/AppHeader';
import MobileBottomNav from '@/components/MobileBottomNav';
import { Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';

const viewRoles: Record<string, string[]> = {
  dashboard: ['all'],
  submit: ['User', 'Manager', 'Admin', 'Super Admin', 'Master Admin'],
  history: ['all'],
  ledger: ['all'],
  transactions: ['all'],
  balances: ['all'],
  'manager-approval': ['Manager', 'Super Admin'],
  'admin-approval': ['Admin', 'Super Admin'],
  'final-approval': ['Super Admin'],
  'accounts-processing': ['Accounts', 'Super Admin'],
  'accounts-sap-entry': ['Accounts', 'Super Admin'],
  'accounting-setup': ['Accounts', 'Admin', 'Super Admin'],
  'work-allocation': ['Admin', 'Super Admin', 'Master Admin'],
  'user-allocation': ['Admin', 'Super Admin', 'Master Admin'],
  'department-allocation': ['Master Admin'],
  reports: ['Admin', 'Super Admin', 'Master Admin'],
  voucher: ['Accounts', 'Admin', 'Super Admin'],
  users: ['Admin', 'Super Admin', 'Master Admin'],
  settings: ['Admin', 'Super Admin'],
  audit: ['Admin', 'Super Admin', 'Master Admin'],
  profile: ['all'],
};

function canAccessView(view: string, role?: string) {
  const roles = viewRoles[view] || ['all'];
  const normalizedRole = normalizeRole(role) || '';
  if (view === 'department-allocation') return normalizedRole === 'Master Admin';
  return roles.includes('all') || roles.includes(normalizedRole);
}

export default function Index() {
  const { user, loading } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  const activeView = location.pathname.split('/')[1] || 'dashboard';

  const handleNavigate = (view: string) => {
    navigate(view === 'dashboard' ? '/' : `/${view}`);
  };

  useEffect(() => {
    if (user && !canAccessView(activeView, user.role)) {
      navigate('/', { replace: true });
    }
  }, [activeView, navigate, user]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  if (!user) return <LoginPage />;
  if (!canAccessView(activeView, user.role)) return null;

  return (
    <div className="min-h-screen bg-background">
      <div className="hidden lg:block">
        <AppSidebar activeView={activeView} onNavigate={handleNavigate} collapsed={sidebarCollapsed} onToggle={() => setSidebarCollapsed((value) => !value)} />
      </div>

      <div className={`transition-[margin] duration-200 ease-out ${sidebarCollapsed ? 'lg:ml-[76px]' : 'lg:ml-[248px]'}`}>
        <AppHeader />
        <main className="main-content mx-auto min-h-[calc(100vh-5rem)] max-w-[1600px] bg-background px-3 sm:px-5 lg:px-6 lg:pb-8">
          <div key={location.pathname} className="route-transition">
            <Outlet />
          </div>
        </main>
      </div>

      <MobileBottomNav activeView={activeView} onNavigate={handleNavigate} />
    </div>
  );
}
