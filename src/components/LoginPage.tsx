import { useState, useEffect } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { getCompanySettings } from '@/lib/claims-api';
import { requestPasswordReset } from '@/lib/auth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { LogIn, Loader2, KeyRound, Eye, EyeOff, ArrowLeft, ShieldCheck } from 'lucide-react';

interface LoginCompanySettings {
  logo_url?: string | null;
  company_name?: string | null;
  company_subtitle?: string | null;
}

export default function LoginPage() {
  const { login } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [companySettings, setCompanySettings] = useState<LoginCompanySettings | null>(null);
  const [showForgotPassword, setShowForgotPassword] = useState(false);
  const [forgotEmail, setForgotEmail] = useState('');
  const [forgotLoading, setForgotLoading] = useState(false);
  const [forgotError, setForgotError] = useState('');
  const [forgotSuccess, setForgotSuccess] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberEmail, setRememberEmail] = useState(false);

  useEffect(() => {
    getCompanySettings().then(s => { if (s) setCompanySettings(s); }).catch(() => {});
    const savedEmail = localStorage.getItem('claimsSavedEmail');
    if (savedEmail) {
      setEmail(savedEmail);
      setRememberEmail(true);
    }
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim()) {
      setError('Please enter your email address');
      return;
    }
    if (!password) {
      setError('Please enter your password');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const result = await login(email, password);
      if (!result.ok) {
        if (result.message?.toLowerCase().includes('invalid')) {
          setError('Invalid email or password. Please try again.');
        } else if (result.message?.toLowerCase().includes('deactivated')) {
          setError('Your account has been deactivated. Please contact an administrator.');
        } else {
          setError(result.message || 'Login failed. Please try again.');
        }
      } else if (rememberEmail) {
        localStorage.setItem('claimsSavedEmail', email.trim());
      } else {
        localStorage.removeItem('claimsSavedEmail');
      }
    } catch {
      setError('Network error. Please check your connection and try again.');
    }
    setLoading(false);
  };

  const handleForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!forgotEmail.trim()) {
      setForgotError('Please enter your email address');
      return;
    }
    setForgotLoading(true);
    setForgotError('');
    setForgotSuccess('');
    try {
      const result = await requestPasswordReset(forgotEmail);
      if (result.ok) {
        setForgotSuccess('Check your email for the password reset link.');
        setForgotEmail('');
      } else {
        setForgotError(result.message || 'Failed to send reset email. Please try again.');
      }
    } catch {
      setForgotError('Network error. Please check your connection and try again.');
    }
    setForgotLoading(false);
  };

  const logoUrl = companySettings?.logo_url || '/ipi-logo.jpg';
  const companyName = companySettings?.company_name || 'Irrigation Products International Pvt Ltd';
  const subtitle = companySettings?.company_subtitle || 'Sign in to continue';


  return (
    <div
      className="relative isolate flex min-h-[100dvh] items-center justify-center overflow-hidden bg-cover bg-center bg-no-repeat p-4 sm:p-6"
      style={{
        backgroundImage: "linear-gradient(115deg, rgba(8, 36, 76, 0.72), rgba(18, 78, 132, 0.44) 40%, rgba(75, 67, 142, 0.32) 70%, rgba(7, 35, 68, 0.68)), url('https://images.unsplash.com/photo-1687657026805-2840837e3810?auto=format&fit=crop&w=3000&q=88')",
      }}
    >
      <div className="absolute inset-0 bg-gradient-to-br from-blue-950/20 via-transparent to-slate-950/25" />
      <div className="absolute -left-24 top-10 h-72 w-72 rounded-full bg-cyan-300/20 blur-3xl" />
      <div className="absolute -right-20 top-1/4 h-80 w-80 rounded-full bg-violet-400/20 blur-3xl" />
      <div className="absolute -bottom-28 right-0 h-80 w-80 rounded-full bg-blue-950/30 blur-3xl" />
      <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
        <svg className="absolute -right-[12%] top-[4%] h-[88%] w-[72%] opacity-30" viewBox="0 0 1000 900" fill="none" preserveAspectRatio="xMidYMid slice">
          <g stroke="white" strokeWidth="1.4">
            <path d="M765 465C610 330 445 260 230 250" opacity=".55"/><path d="M765 465C635 270 490 135 305 72" opacity=".35"/>
            <path d="M765 465C720 245 660 105 545 0" opacity=".4"/><path d="M765 465C825 250 910 120 1000 48" opacity=".45"/>
            <path d="M765 465C900 330 960 270 1000 250" opacity=".6"/>
            <path d="M765 465C560 295 365 205 115 195" strokeDasharray="5 13" opacity=".45"/>
            <path d="M765 465C610 220 445 70 250 0" strokeDasharray="5 13" opacity=".35"/>
            <path d="M70 610C280 535 430 570 575 695S835 865 1000 780" opacity=".2"/>
            <path d="M0 700C240 625 430 675 590 785S840 930 1000 865" opacity=".16"/>
          </g>
          <circle cx="765" cy="465" r="10" fill="white" fillOpacity=".75"/><circle cx="765" cy="465" r="34" stroke="white" strokeOpacity=".55"/>
          <circle cx="765" cy="465" r="78" stroke="white" strokeOpacity=".28"/><circle cx="765" cy="465" r="128" stroke="white" strokeOpacity=".2"/>
        </svg>
        <div className="absolute bottom-0 left-0 h-[28%] w-full bg-gradient-to-t from-blue-950/25 to-transparent" />
      </div>
      <div className="relative z-10 w-full max-w-md overflow-hidden rounded-3xl border border-white/45 border-t-4 border-t-cyan-500 bg-card/95 font-sans shadow-[0_28px_90px_-32px_rgba(14,30,46,0.55)] backdrop-blur-xl">
        <div className="flex items-center gap-4 border-b border-border/70 bg-gradient-to-r from-card via-card to-sky-50/80 px-6 py-5 sm:px-8">
          {logoUrl ? (
            <img 
              src={logoUrl} 
              alt={companyName} 
              className="h-16 w-16 shrink-0 rounded-2xl border border-sky-200 bg-white p-1.5 object-contain shadow-sm"
            />
          ) : (
            <div className="grid h-16 w-16 shrink-0 place-items-center rounded-2xl bg-gradient-to-br from-sky-100 to-violet-100 text-primary">
              <KeyRound className="h-7 w-7" />
            </div>
          )}
          <div className="min-w-0"><p className="mb-0.5 text-[10px] font-semibold uppercase tracking-[0.16em] text-primary">Claims workspace</p><h2 className="truncate text-lg font-semibold tracking-tight text-foreground sm:text-xl">{companyName}</h2><p className="mt-0.5 truncate text-sm text-muted-foreground">{subtitle}</p></div>
        </div>

        {!showForgotPassword ? (
          <div className="space-y-5 p-6 sm:p-8">
            <div>
              <h3 className="text-xl font-semibold tracking-tight text-foreground">Welcome back</h3>
              <p className="mt-1 text-sm text-muted-foreground">Use your registered work account to continue.</p>
            </div>
            {error && (
              <div role="alert" aria-live="polite" className="bg-destructive/10 text-destructive text-sm p-3 rounded-lg border border-destructive/20">
                {error}
              </div>
            )}
            <form onSubmit={handleSubmit} className="space-y-4 sm:space-y-5">
              <div className="space-y-2">
                <Label htmlFor="email" className="text-sm font-medium">Work email</Label>
                <Input 
                  id="email" 
                  type="email" 
                  value={email} 
                  onChange={e => setEmail(e.target.value)} 
                  required 
                  placeholder="Enter your email"
                  className="h-12 rounded-xl text-sm sm:h-11"
                  autoComplete="email"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="password">Password</Label>
                <div className="relative">
                  <Input 
                    id="password" 
                    type={showPassword ? "text" : "password"} 
                    value={password} 
                    onChange={e => setPassword(e.target.value)} 
                    required 
                    placeholder="Enter your password"
                    className="h-12 rounded-xl pr-10 text-sm sm:h-11"
                    autoComplete="current-password"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-3 top-1/2 transform -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
                  >
                    {showPassword ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Checkbox
                  id="remember-credentials"
                  checked={rememberEmail}
                  onCheckedChange={(checked) => setRememberEmail(Boolean(checked))}
                />
                <Label htmlFor="remember-credentials" className="text-sm font-normal">
                  Remember email address
                </Label>
              </div>

              <Button 
                type="submit" 
                className="h-12 w-full rounded-xl gradient-primary text-sm font-semibold tracking-wide text-primary-foreground sm:h-11"
                disabled={loading}
              >
                {loading ? <Loader2 className="animate-spin mr-2 h-4 w-4" /> : <LogIn className="mr-2 h-4 w-4" />}
                {loading ? 'Signing in...' : 'Sign In'}
              </Button>
            </form>

            <button
              type="button"
              onClick={() => {
                setShowForgotPassword(true);
                setError('');
                setForgotEmail('');
              }}
              className="text-sm text-primary hover:text-primary/80 font-medium w-full text-center py-2 transition-colors"
            >
              Forgot Password?
            </button>

          </div>
        ) : (
          <div className="space-y-5 p-6 sm:p-8">
            <div>
              <h3 className="text-xl font-semibold tracking-tight text-foreground">Reset your password</h3>
              <p className="mt-1 text-sm text-muted-foreground">We will send a secure, time-limited reset link.</p>
            </div>
            {forgotError && (
              <div role="alert" aria-live="polite" className="bg-destructive/10 text-destructive text-sm p-3 rounded-lg border border-destructive/20">
                {forgotError}
              </div>
            )}
            {forgotSuccess && (
              <div role="status" aria-live="polite" className="bg-success/10 text-success text-sm p-3 rounded-lg border border-success/20">
                {forgotSuccess}
              </div>
            )}
            <form onSubmit={handleForgotPassword} className="space-y-4 sm:space-y-5">
              <div className="space-y-2">
                <Label htmlFor="forgot-email">Email Address</Label>
                <Input 
                  id="forgot-email" 
                  type="email" 
                  value={forgotEmail} 
                  onChange={e => setForgotEmail(e.target.value)} 
                  required 
                  placeholder="Enter your email"
                  className="h-12 rounded-xl text-sm sm:h-11"
                  autoComplete="email"
                />
                <p className="text-xs text-muted-foreground mt-1">
                  We'll send you a link to reset your password.
                </p>
              </div>

              <Button 
                type="submit" 
                className="h-12 w-full rounded-xl gradient-primary text-sm font-semibold tracking-wide text-primary-foreground sm:h-11"
                disabled={forgotLoading}
              >
                {forgotLoading ? <Loader2 className="animate-spin mr-2 h-4 w-4" /> : <KeyRound className="mr-2 h-4 w-4" />}
                {forgotLoading ? 'Sending...' : 'Send Reset Link'}
              </Button>
            </form>

            <button
              type="button"
              onClick={() => {
                setShowForgotPassword(false);
                setForgotEmail('');
                setForgotError('');
                setForgotSuccess('');
              }}
              className="text-sm text-primary hover:text-primary/80 font-medium w-full text-center py-2 transition-colors flex items-center justify-center gap-2"
            >
              <ArrowLeft className="w-4 h-4" />
              Back to Sign In
            </button>
          </div>
        )}
        <div className="flex items-center justify-center gap-2 border-t border-border/70 bg-muted/35 px-5 py-3.5 text-xs font-medium text-muted-foreground">
          <ShieldCheck className="h-4 w-4 text-success" /> Secure role-based claims access
        </div>
      </div>
    </div>
  );
}
