import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { AuthProvider } from "@/contexts/AuthContext";
import ThemeProvider from "@/contexts/ThemeContext";
import { Component, lazy, Suspense } from "react";
import type { ErrorInfo, ReactNode } from "react";
import BrandingSync from "@/components/BrandingSync";
import Index from "./pages/Index";
import NotFound from "./pages/NotFound";
import EmailTest from "./pages/EmailTest";
import ResetPassword from "./pages/ResetPassword";
import ClaimAction from "./pages/ClaimAction";
import { Loader2 } from "lucide-react";

const queryClient = new QueryClient();

const AttachmentAccessView = lazy(() => import('@/components/views/AttachmentAccessView'));
const DashboardView = lazy(() => import("@/components/views/DashboardView"));
const SubmitClaimView = lazy(() => import("@/components/views/SubmitClaimView"));
const ClaimHistoryView = lazy(() => import("@/components/views/ClaimHistoryView"));
const TransactionsView = lazy(() => import("@/components/views/TransactionsView"));
const UserBalanceView = lazy(() => import("@/components/views/UserBalanceView"));
const ApprovalView = lazy(() => import("@/components/views/ApprovalView"));
const AccountsProcessingView = lazy(() => import("@/components/views/AccountsProcessingView"));
const AccountsSapEntryView = lazy(() => import("@/components/views/AccountsSapEntryView"));
const AccountingSetupView = lazy(() => import("@/components/views/AccountingSetupView"));
const WorkAllocationView = lazy(() => import("@/components/views/WorkAllocationView"));
const UserAllocationView = lazy(() => import("@/components/views/UserAllocationView"));
const DepartmentAllocationView = lazy(() => import("@/components/views/DepartmentAllocationView"));
const AdminReportsView = lazy(() => import("@/components/views/AdminReportsView"));
const PaymentVoucherView = lazy(() => import("@/components/views/PaymentVoucherView"));
const UserManagementView = lazy(() => import("@/components/views/UserManagementView"));
const SettingsView = lazy(() => import("@/components/views/SettingsView"));
const AuditLogView = lazy(() => import("@/components/views/AuditLogView"));
const UserProfileView = lazy(() => import("@/components/views/UserProfileView"));

function RouteLoader() {
  return (
    <div className="flex items-center justify-center min-h-[200px]">
      <Loader2 className="h-8 w-8 animate-spin text-primary" />
    </div>
  );
}

function withSuspense(element: ReactNode) {
  return <Suspense fallback={<RouteLoader />}>{element}</Suspense>;
}

class ApprovalScreenBoundary extends Component<{ children: ReactNode }, { error: boolean; retryKey: number }> {
  state = { error: false, retryKey: 0 };

  static getDerivedStateFromError() {
    return { error: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Admin approval screen failed to render:', error, info.componentStack);
  }

  retry = () => this.setState((state) => ({ error: false, retryKey: state.retryKey + 1 }));

  render() {
    if (this.state.error) {
      return (
        <div className="mx-auto mt-8 max-w-xl rounded-xl border border-border bg-card p-6 text-center shadow-sm">
          <h2 className="text-lg font-semibold">This approval screen could not be displayed</h2>
          <p className="mt-2 text-sm text-muted-foreground">Your claim data has not been changed. Try loading the screen again.</p>
          <button type="button" className="mt-4 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground" onClick={this.retry}>
            Reload approval screen
          </button>
        </div>
      );
    }
    return <div key={this.state.retryKey}>{this.props.children}</div>;
  }
}

function withApprovalBoundary(type: 'manager' | 'admin' | 'super-admin') {
  return withSuspense(
    <ApprovalScreenBoundary>
      <ApprovalView type={type} />
    </ApprovalScreenBoundary>,
  );
}

const App = () => (
  <QueryClientProvider client={queryClient}>
    <AuthProvider>
      <ThemeProvider>
      <TooltipProvider>
        <BrandingSync />
        <Toaster />
        <Sonner />
        <BrowserRouter>
          <Routes>
            <Route path="/" element={<Index />}>
              <Route index element={withSuspense(<DashboardView />)} />
              <Route path="attachment" element={withSuspense(<AttachmentAccessView />)} />
              <Route path="dashboard" element={<Navigate to="/" replace />} />
              <Route path="submit" element={withSuspense(<SubmitClaimView />)} />
              <Route path="history" element={withSuspense(<ClaimHistoryView />)} />
              <Route path="ledger" element={withSuspense(<TransactionsView />)} />
              <Route path="transactions" element={withSuspense(<TransactionsView />)} />
              <Route path="balances" element={withSuspense(<UserBalanceView />)} />
              <Route path="manager-approval" element={withApprovalBoundary('manager')} />
              <Route path="admin-approval" element={withApprovalBoundary('admin')} />
              <Route path="final-approval" element={withApprovalBoundary('super-admin')} />
              <Route path="accounts-processing" element={withSuspense(<AccountsProcessingView />)} />
              <Route path="accounts-sap-entry" element={withSuspense(<AccountsSapEntryView />)} />
              <Route path="accounting-setup" element={withSuspense(<AccountingSetupView />)} />
              <Route path="work-allocation" element={withSuspense(<WorkAllocationView />)} />
              <Route path="user-allocation" element={withSuspense(<UserAllocationView />)} />
              <Route path="department-allocation" element={withSuspense(<DepartmentAllocationView />)} />
              <Route path="reports" element={withSuspense(<AdminReportsView />)} />
              <Route path="voucher" element={withSuspense(<PaymentVoucherView />)} />
              <Route path="users" element={withSuspense(<UserManagementView />)} />
              <Route path="settings" element={withSuspense(<SettingsView />)} />
              <Route path="audit" element={withSuspense(<AuditLogView />)} />
              <Route path="profile" element={withSuspense(<UserProfileView />)} />
            </Route>
            <Route path="/reset-password" element={<ResetPassword />} />
            <Route path="/test/email" element={<EmailTest />} />
            <Route path="/claim-action" element={<ClaimAction />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </BrowserRouter>
        </TooltipProvider>
      </ThemeProvider>
    </AuthProvider>
  </QueryClientProvider>
);

export default App;
