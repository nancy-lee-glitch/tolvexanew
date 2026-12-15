import React, { useRef, useState } from 'react';
import type { UserProfile, AuthModalMode, UserTradingProfile } from '../types.ts';
import {
  DEFAULT_USER_TRADING_PROFILE,
  fetchUserTradingProfile,
  saveUserTradingProfile,
  validateContractSizeOverrides,
  signUpWithSupabase,
  signInWithSupabase,
  signOutSupabase,
  resendConfirmationEmail,
  claimReferralBonusWithSupabase,
  redeemVipKeyWithSupabase,
  sendPasswordResetEmail,
  updateUserPassword,
} from '../utils/supabaseClient.ts';
import {
  DEFAULT_BROKERS_SETTINGS,
  fetchRemoteBrokersSettings,
  getBrokersSettings,
  getAuthHeaders,
} from '../utils/siteConfigManager.ts';
import { clearScopedSignalHistory } from '../utils/historyStore.ts';
import { getBrandSnapshot } from '../utils/brand.ts';
import { DERIV_SESSION_TOKEN_KEY } from '../services/derivFeed.ts';
import { useFocusTrap } from '../utils/useFocusTrap.ts';

interface AuthModalProps {
  mode: AuthModalMode;
  user: UserProfile | null;
  onClose: () => void;
  onUserUpdated: (user: UserProfile | null) => void;
  onNavigateToCheckout: () => void;
}

export function AuthModal({
  mode,
  user,
  onClose,
  onUserUpdated,
  onNavigateToCheckout,
}: AuthModalProps) {
  const [currentMode, setCurrentMode] = useState<
    'login' | 'register' | 'profile' | 'redeem-vip' | 'forgot-password' | 'reset-password'
  >(
    mode === 'register'
      ? 'register'
      : mode === 'login'
      ? 'login'
      : mode === 'forgot-password'
      ? 'forgot-password'
      : mode === 'reset-password'
      ? 'reset-password'
      : user
      ? 'profile'
      : 'register'
  );

  // Synchronize internal mode whenever modal is opened or mode prop changes
  React.useEffect(() => {
    if (mode === 'register') {
      setCurrentMode('register');
    } else if (mode === 'login') {
      setCurrentMode('login');
    } else if (mode === 'profile' || user) {
      setCurrentMode('profile');
    } else if (mode === 'redeem-vip') {
      setCurrentMode('redeem-vip');
    } else if (mode === 'forgot-password') {
      setCurrentMode('forgot-password');
    } else if (mode === 'reset-password') {
      setCurrentMode('reset-password');
    }
    setErrorMessage(null);
    setSuccessMessage(null);
  }, [mode, user]);

  // Form states
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [identity, setIdentity] = useState('');
  const [vipKey, setVipKey] = useState('');
  const [resetEmail, setResetEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [ageConfirmed, setAgeConfirmed] = useState(false);
  const [referralCode, setReferralCode] = useState<string>(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      return params.get('ref') || sessionStorage.getItem('pulsetrade_ref_code') || '';
    }
    return '';
  });
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Security & Bot Defense
  const [honeypot, setHoneypot] = useState('');
  const [turnstileToken, setTurnstileToken] = useState('');
  const [emailConfirmationRequired, setEmailConfirmationRequired] = useState(false);
  const [resendTargetEmail, setResendTargetEmail] = useState('');
  const [resendCooldown, setResendCooldown] = useState(0);
  const [resendingEmail, setResendingEmail] = useState(false);
  const [liveBrokersSettings, setLiveBrokersSettings] = useState(() => getBrokersSettings());
  const turnstileContainerRef = React.useRef<HTMLDivElement>(null);
  const authDialogRef = useRef<HTMLDivElement | null>(null);
  useFocusTrap(true, authDialogRef, onClose);

  // MT5 Risk & Account Profile state
  const [acctCurrency, setAcctCurrency] = useState<UserTradingProfile['accountCurrency']>(
    user?.trading_profile?.accountCurrency || DEFAULT_USER_TRADING_PROFILE.accountCurrency
  );
  const [acctBalance, setAcctBalance] = useState<string>(
    String(user?.trading_profile?.accountBalance ?? DEFAULT_USER_TRADING_PROFILE.accountBalance)
  );
  const [riskPctInput, setRiskPctInput] = useState<string>(
    String(user?.trading_profile?.riskPct ?? DEFAULT_USER_TRADING_PROFILE.riskPct)
  );
  const [leverageInput, setLeverageInput] = useState<string>(
    String(user?.trading_profile?.leverage ?? DEFAULT_USER_TRADING_PROFILE.leverage)
  );
  const [spreadInput, setSpreadInput] = useState<string>(
    String(user?.trading_profile?.brokerSpreadPips ?? DEFAULT_USER_TRADING_PROFILE.brokerSpreadPips)
  );
  const [contractOverrides, setContractOverrides] = useState<Record<string, number>>(
    user?.trading_profile?.contractSizeOverrides || {}
  );
  const [overrideSymInput, setOverrideSymInput] = useState<string>('XAU/USD');
  const [overrideSizeInput, setOverrideSizeInput] = useState<string>('');
  const [savingProfile, setSavingProfile] = useState(false);

  // Data Rights (Export / Delete Account)
  const [exportingData, setExportingData] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deletingAccount, setDeletingAccount] = useState(false);

  React.useEffect(() => {
    if (!user || currentMode !== 'profile') return;
    if (user.trading_profile) {
      setAcctCurrency(user.trading_profile.accountCurrency);
      setAcctBalance(String(user.trading_profile.accountBalance));
      setRiskPctInput(String(user.trading_profile.riskPct));
      setLeverageInput(String(user.trading_profile.leverage));
      setSpreadInput(String(user.trading_profile.brokerSpreadPips));
      setContractOverrides(user.trading_profile.contractSizeOverrides || {});
      return;
    }
    fetchUserTradingProfile()
      .then((tp) => {
        setAcctCurrency(tp.accountCurrency);
        setAcctBalance(String(tp.accountBalance));
        setRiskPctInput(String(tp.riskPct));
        setLeverageInput(String(tp.leverage));
        setSpreadInput(String(tp.brokerSpreadPips));
        setContractOverrides(tp.contractSizeOverrides || {});
      })
      .catch(() => {});
  }, [user?.id, currentMode]);

  React.useEffect(() => {
    fetchRemoteBrokersSettings()
      .then((s) => setLiveBrokersSettings(s))
      .catch(() => {});
  }, [currentMode]);

  React.useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = window.setTimeout(() => {
      setResendCooldown((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [resendCooldown]);

  const brokersSettings = liveBrokersSettings;

  // Cloudflare Turnstile initialization
  React.useEffect(() => {
    const siteKey = import.meta.env.VITE_TURNSTILE_SITE_KEY;
    if (!siteKey || currentMode !== 'register' || emailConfirmationRequired) return;

    let widgetId: string | undefined;

    const renderWidget = () => {
      if (typeof window !== 'undefined' && (window as any).turnstile && turnstileContainerRef.current) {
        try {
          // Clear container in case of re-render
          turnstileContainerRef.current.innerHTML = '';
          widgetId = (window as any).turnstile.render(turnstileContainerRef.current, {
            sitekey: siteKey,
            callback: (token: string) => setTurnstileToken(token),
            'expired-callback': () => setTurnstileToken(''),
            'error-callback': () => setTurnstileToken(''),
          });
        } catch {
          // Turnstile optional widget error ignored
        }
      }
    };

    if (typeof window !== 'undefined' && !(window as any).turnstile) {
      const existingScript = document.getElementById('cloudflare-turnstile-script');
      if (!existingScript) {
        const script = document.createElement('script');
        script.id = 'cloudflare-turnstile-script';
        script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
        script.async = true;
        script.defer = true;
        script.onload = () => renderWidget();
        document.head.appendChild(script);
      } else {
        existingScript.addEventListener('load', renderWidget);
      }
    } else {
      renderWidget();
    }

    return () => {
      if (widgetId && typeof window !== 'undefined' && (window as any).turnstile) {
        try {
          (window as any).turnstile.remove(widgetId);
        } catch {
          // Turnstile cleanup warning ignored
        }
      }
    };
  }, [currentMode, emailConfirmationRequired]);

  const getPasswordStrength = (pwd: string): { score: number; label: string; color: string } => {
    if (!pwd) return { score: 0, label: '', color: 'bg-slate-700' };
    if (pwd.length < 8) return { score: 1, label: 'Too short (min 8 characters)', color: 'bg-rose-500' };

    let score = 1;
    if (pwd.length >= 12) score += 1;
    if (/[A-Z]/.test(pwd) && /[a-z]/.test(pwd)) score += 1;
    if (/[0-9]/.test(pwd)) score += 1;
    if (/[^A-Za-z0-9]/.test(pwd)) score += 1;

    if (score <= 2) return { score: 2, label: 'Weak', color: 'bg-amber-500' };
    if (score <= 3) return { score: 3, label: 'Fair', color: 'bg-yellow-400' };
    return { score: 4, label: 'Strong', color: 'bg-emerald-400' };
  };

  if (!mode) return null;

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ageConfirmed) {
      setErrorMessage('You must confirm you are at least 18 years old and in an eligible jurisdiction to continue.');
      return;
    }
    if (password.length < 8) {
      setErrorMessage('Password must be at least 8 characters long.');
      return;
    }
    if (password.length > 128) {
      setErrorMessage('Password cannot exceed 128 characters.');
      return;
    }

    setLoading(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      const submittedRef = brokersSettings.referralBonus.enabled ? referralCode.trim() : '';

      const res = await signUpWithSupabase(
        email,
        password,
        username,
        vipKey.trim(),
        submittedRef,
        turnstileToken,
        honeypot
      );

      if (res.success) {
        if (res.requireEmailConfirmation) {
          setResendTargetEmail(email.trim().toLowerCase());
          setEmailConfirmationRequired(true);
          setErrorMessage(null);
          setSuccessMessage(null);
        } else if (res.user) {
          const claimRes = await claimReferralBonusWithSupabase();
          const finalUser =
            claimRes.granted && typeof claimRes.newCredits === 'number'
              ? { ...res.user, credits: claimRes.newCredits }
              : res.user;
          if (claimRes.granted && claimRes.creditsAdded > 0) {
            setSuccessMessage(
              `Account created! +${claimRes.creditsAdded} bonus credits added.`
            );
          } else {
            setSuccessMessage(res.message);
          }
          onUserUpdated(finalUser);
          setTimeout(() => {
            setCurrentMode('profile');
          }, 1200);
        }
      } else {
        setErrorMessage(res.message || 'Registration failed. Please check your credentials.');
      }
    } catch (err: any) {
      setErrorMessage(err?.message || 'Network error during registration. Please retry.');
    } finally {
      setLoading(false);
    }
  };

  const handleResendConfirmation = async () => {
    if (resendCooldown > 0 || resendingEmail) return;
    const target = (resendTargetEmail || email || (identity.includes('@') ? identity : '')).trim().toLowerCase();
    if (!target || !target.includes('@')) {
      setErrorMessage('Enter the email address you registered with to resend the confirmation link.');
      return;
    }

    setResendingEmail(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      const res = await resendConfirmationEmail(target);
      if (res.success) {
        setSuccessMessage(res.message);
        setResendCooldown(60);
      } else {
        setErrorMessage(res.message);
      }
    } catch (err: any) {
      setErrorMessage(err?.message || 'Unable to resend confirmation email right now.');
    } finally {
      setResendingEmail(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      const res = await signInWithSupabase(identity, password);

      if (res.success && res.user) {
        const claimRes = await claimReferralBonusWithSupabase();
        const finalUser =
          claimRes.granted && typeof claimRes.newCredits === 'number'
            ? { ...res.user, credits: claimRes.newCredits }
            : res.user;

        if (claimRes.granted && claimRes.creditsAdded > 0) {
          setSuccessMessage(
            `Authentication successful! +${claimRes.creditsAdded} bonus credits added`
          );
        } else {
          setSuccessMessage('Authentication successful!');
        }
        onUserUpdated(finalUser);
        setTimeout(() => {
          setCurrentMode('profile');
        }, 800);
      } else if (res.emailNotConfirmed) {
        const cleanId = identity.trim().toLowerCase();
        setResendTargetEmail(cleanId.includes('@') ? cleanId : '');
        setEmailConfirmationRequired(true);
        setErrorMessage(null);
        setSuccessMessage(null);
      } else {
        setErrorMessage(res.message || 'Invalid username/email or password.');
      }
    } catch (err: any) {
      setErrorMessage(err?.message || 'Connection failed. Please retry.');
    } finally {
      setLoading(false);
    }
  };

  const handleRedeemVip = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!vipKey.trim()) return;
    setLoading(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      const res = await redeemVipKeyWithSupabase(vipKey.trim(), user);

      if (res.success && res.user) {
        setSuccessMessage(res.message);
        onUserUpdated(res.user);
        setVipKey('');
      } else {
        setErrorMessage(res.message || 'Invalid VIP key. Valid keys include VIP-ALPHA-30D or PULSE-VIP-2026.');
      }
    } catch (err: any) {
      setErrorMessage(err?.message || 'Failed to validate VIP key.');
    } finally {
      setLoading(false);
    }
  };

  const handleLogout = async () => {
    const previousUserId = user?.id ?? null;
    try {
      await signOutSupabase();
    } catch (err: any) {
      setErrorMessage(err?.message || 'Warning: Failed to invalidate session on server. Local session cleared.');
    }

    try {
      sessionStorage.removeItem(DERIV_SESSION_TOKEN_KEY);
    } catch {
      // Silently handled
    }

    clearScopedSignalHistory(previousUserId);
    onUserUpdated(null);
    setCurrentMode('login');
    setSuccessMessage('Logged out safely.');
  };

  const handleSendReset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetEmail.trim()) {
      setErrorMessage('Please enter your account email address.');
      return;
    }
    setLoading(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      const res = await sendPasswordResetEmail(resetEmail.trim());
      if (res.success) {
        setSuccessMessage(res.message);
      } else {
        setErrorMessage(res.message || 'Failed to send reset link. Please verify your email.');
      }
    } catch (err: any) {
      setErrorMessage(err?.message || 'Error processing reset request.');
    } finally {
      setLoading(false);
    }
  };

  const handleUpdatePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPassword || newPassword.length < 6) {
      setErrorMessage('Password must be at least 6 characters long.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setErrorMessage('Passwords do not match. Please ensure both passwords match.');
      return;
    }

    setLoading(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      const res = await updateUserPassword(newPassword);
      if (res.success) {
        setSuccessMessage(res.message);
        setTimeout(() => {
          setCurrentMode('login');
        }, 1500);
      } else {
        setErrorMessage(res.message || 'Could not update password.');
      }
    } catch (err: any) {
      setErrorMessage(err?.message || 'Error updating password.');
    } finally {
      setLoading(false);
    }
  };

  const handleSaveTradingProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;

    const parsedBal = Number(acctBalance);
    const parsedRisk = Number(riskPctInput);
    const parsedLev = Number(leverageInput);
    const parsedSpread = Number(spreadInput);

    if (!Number.isFinite(parsedBal) || parsedBal < 0) {
      setErrorMessage('Account balance must be 0 or greater.');
      return;
    }
    if (!Number.isFinite(parsedRisk) || parsedRisk < 0.1) {
      setErrorMessage('Risk % per trade must be at least 0.1%.');
      return;
    }
    if (parsedRisk > 3.0) {
      setErrorMessage('Maximum allowed risk per trade is 3.0%. Reduce Risk % to 3.0% or lower.');
      return;
    }

    const nextOverrides = { ...contractOverrides };
    const trimmedSym = overrideSymInput.trim().toUpperCase();
    const parsedOverrideVal = Number(overrideSizeInput);
    if (trimmedSym && overrideSizeInput.trim() !== '') {
      if (!Number.isFinite(parsedOverrideVal)) {
        setErrorMessage('Each contract_size_overrides value must be a number.');
        return;
      }
      nextOverrides[trimmedSym] = parsedOverrideVal;
    }

    const overrideValidation = validateContractSizeOverrides(nextOverrides);
    if (!overrideValidation.ok || !overrideValidation.value) {
      setErrorMessage(overrideValidation.error || 'Invalid contract size override.');
      return;
    }
    if (trimmedSym && overrideSizeInput.trim() !== '' && overrideValidation.value[trimmedSym] !== undefined) {
      setContractOverrides(overrideValidation.value);
      setOverrideSizeInput('');
    }

    const validatedOverridesMap = overrideValidation.value;

    setSavingProfile(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      const payload: Partial<UserTradingProfile> = {
        accountCurrency: acctCurrency,
        accountBalance: parsedBal,
        riskPct: parseFloat(parsedRisk.toFixed(2)),
        leverage: Number.isFinite(parsedLev) && parsedLev >= 1 ? Math.round(parsedLev) : 100,
        brokerSpreadPips: Number.isFinite(parsedSpread) && parsedSpread >= 0 ? parsedSpread : 1.2,
        contractSizeOverrides: validatedOverridesMap,
      };
      const res = await saveUserTradingProfile(payload);
      if (res.success && res.profile) {
        onUserUpdated({ ...user, trading_profile: res.profile });
        setSuccessMessage(res.message);
      } else {
        // Fallback local update in case DB migration has not been applied yet
        const localProfile: UserTradingProfile = {
          accountCurrency: payload.accountCurrency!,
          accountBalance: payload.accountBalance!,
          riskPct: payload.riskPct!,
          leverage: payload.leverage!,
          brokerSpreadPips: payload.brokerSpreadPips!,
          contractSizeOverrides: validatedOverridesMap,
        };
        onUserUpdated({ ...user, trading_profile: localProfile });
        setErrorMessage(res.message || 'Could not save to database.');
      }
    } catch (err: any) {
      setErrorMessage(err?.message || 'Error saving MT5 risk settings.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleExportMyData = async () => {
    if (!user) return;
    setExportingData(true);
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      const res = await fetch('/api/account/export?download=1', {
        method: 'GET',
        headers: getAuthHeaders(),
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        setErrorMessage(errJson.error || 'Could not export account data.');
        return;
      }
      const dataText = await res.text();
      const blob = new Blob([dataText], { type: 'application/json;charset=utf-8' });
      const brandSlug =
        getBrandSnapshot()
          .siteName.toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '') || 'trader';
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${brandSlug}-account-export-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setSuccessMessage('Account export downloaded as JSON.');
    } catch {
      setErrorMessage('Network error exporting account data.');
    } finally {
      setExportingData(false);
    }
  };

  const handleDeleteMyAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || deleteConfirmText.trim() !== 'DELETE') {
      setErrorMessage('Type DELETE to permanently delete your account.');
      return;
    }
    setDeletingAccount(true);
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      const res = await fetch('/api/account/delete', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ confirmText: deleteConfirmText.trim() }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) {
        setErrorMessage(json.error || 'Could not delete account.');
        return;
      }
      await signOutSupabase().catch(() => {});
      try {
        sessionStorage.removeItem(DERIV_SESSION_TOKEN_KEY);
      } catch {
        // ignore
      }
      onUserUpdated(null);
      onClose();
    } catch {
      setErrorMessage('Network error deleting account.');
    } finally {
      setDeletingAccount(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-3 bg-slate-950/80 backdrop-blur-md overflow-y-auto"
    >
      <div
        ref={authDialogRef}
        tabIndex={-1}
        className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-3xl p-5 sm:p-6 shadow-2xl space-y-5 my-auto relative max-h-[92vh] overflow-y-auto focus:outline-none"
      >
        {/* Close Button */}
        <button
          type="button"
          aria-label="Close modal"
          onClick={onClose}
          className="absolute top-4 right-4 text-slate-400 hover:text-white p-2 rounded-xl hover:bg-slate-800 transition cursor-pointer"
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>

        {/* Modal Header */}
        <div className="flex items-center gap-3 border-b border-slate-800/80 pb-3">
          <div className="w-10 h-10 rounded-2xl bg-gradient-to-tr from-emerald-500 to-teal-400 flex items-center justify-center text-slate-950 font-black shadow-lg shadow-emerald-500/20">
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
            </svg>
          </div>
          <div>
            <h2 id="auth-modal-title" className="text-base font-bold text-white font-mono uppercase tracking-wide">
              {currentMode === 'register' && 'Create Trader Account'}
              {currentMode === 'login' && 'Sign In to Cockpit'}
              {currentMode === 'profile' && 'Trader Profile'}
              {currentMode === 'redeem-vip' && 'Redeem 30-Day VIP Pass'}
              {currentMode === 'forgot-password' && 'Reset Password'}
              {currentMode === 'reset-password' && 'Set New Password'}
            </h2>
            <div className="flex items-center gap-2 mt-0.5">
              <span className="text-[11px] font-mono text-emerald-400">
                {currentMode === 'register' && '10 Free Starter Credits on Registration'}
                {currentMode === 'login' && 'Sync Credits, Signals & VIP Status'}
                {currentMode === 'profile' && `User: ${user?.username || 'Trader'}`}
                {currentMode === 'redeem-vip' && 'Strict 30-Day Timeframe Protection'}
                {currentMode === 'forgot-password' && 'Receive secure recovery instructions via email'}
                {currentMode === 'reset-password' && 'Enter your new secure password'}
              </span>
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-950 border border-slate-800 text-slate-300 flex items-center gap-1">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                <span>SSL Encrypted</span>
              </span>
            </div>
          </div>
        </div>

        {/* Alerts */}
        {errorMessage && (
          <div className="bg-rose-950/80 border border-rose-500/50 text-rose-300 text-xs font-mono p-3 rounded-xl flex items-start gap-2.5">
            <svg className="w-4 h-4 shrink-0 text-rose-400 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
            <span className="leading-relaxed">{errorMessage}</span>
          </div>
        )}

        {successMessage && (
          <div className="bg-emerald-950/80 border border-emerald-500/50 text-emerald-300 text-xs font-mono p-3 rounded-xl flex items-center gap-2">
            <svg className="w-4 h-4 shrink-0 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M5 13l4 4L19 7" />
            </svg>
            <span>{successMessage}</span>
          </div>
        )}

        {/* EMAIL CONFIRMATION REQUIRED SCREEN (after registration or unconfirmed login) */}
        {(currentMode === 'register' || currentMode === 'login') && emailConfirmationRequired && (
          <div className="bg-emerald-950/40 border border-emerald-500/40 rounded-2xl p-5 text-center space-y-4">
            <div className="w-12 h-12 rounded-full bg-emerald-500/20 text-emerald-300 flex items-center justify-center mx-auto text-2xl font-mono">
              ✉️
            </div>
            <div className="space-y-2">
              <h3 className="font-bold text-white text-base font-mono">Confirm Your Email</h3>
              <p className="text-sm text-slate-200 font-sans leading-relaxed">
                Check your email (also Spam/Promotions). Click the link, then log in.
              </p>
              {resendTargetEmail && (
                <p className="text-xs text-emerald-300 font-mono break-all">{resendTargetEmail}</p>
              )}
            </div>

            {!resendTargetEmail && (
              <div className="text-left space-y-1">
                <label htmlFor="auth-resend-email" className="block text-xs font-mono uppercase text-slate-300">
                  Your account email
                </label>
                <input
                  id="auth-resend-email"
                  type="email"
                  value={resendTargetEmail}
                  onChange={(e) => setResendTargetEmail(e.target.value)}
                  placeholder="trader@domain.com"
                  className="w-full min-h-[44px] bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-sm text-white font-mono focus:border-emerald-500 focus:outline-none"
                />
              </div>
            )}

            <div className="space-y-2 pt-1">
              <button
                type="button"
                onClick={handleResendConfirmation}
                disabled={resendCooldown > 0 || resendingEmail}
                className="w-full min-h-[44px] py-3 px-4 bg-slate-900 hover:bg-slate-800 border border-emerald-500/40 text-emerald-300 font-bold text-xs font-mono uppercase rounded-xl transition disabled:opacity-50 cursor-pointer"
              >
                {resendingEmail
                  ? 'Sending confirmation email...'
                  : resendCooldown > 0
                  ? `Resend confirmation email (${resendCooldown}s)`
                  : 'Resend confirmation email'}
              </button>

              <button
                type="button"
                onClick={() => {
                  setEmailConfirmationRequired(false);
                  setErrorMessage(null);
                  setSuccessMessage(null);
                  setCurrentMode('login');
                  if (resendTargetEmail && !identity) {
                    setIdentity(resendTargetEmail);
                  }
                  setPassword('');
                }}
                className="w-full min-h-[44px] py-3 px-4 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs font-mono uppercase rounded-xl transition shadow-lg shadow-emerald-500/20 cursor-pointer"
              >
                Back to log in
              </button>
            </div>
          </div>
        )}

        {/* MODE: REGISTER */}
        {currentMode === 'register' && !emailConfirmationRequired && (
          <form onSubmit={handleRegister} className="space-y-3.5">
            {/* Bot defense honeypot */}
            <div style={{ display: 'none' }} aria-hidden="true">
              <input
                type="text"
                name="website"
                tabIndex={-1}
                autoComplete="off"
                value={honeypot}
                onChange={(e) => setHoneypot(e.target.value)}
              />
            </div>

            {/* Admin-Configured Referral Bonus Promo Banner */}
            {brokersSettings.referralBonus.enabled && (
              <div className="p-3 bg-gradient-to-r from-amber-500/15 via-amber-600/10 to-slate-950 border border-amber-500/30 rounded-2xl space-y-1">
                <div className="flex items-center gap-1.5 text-amber-300 font-bold text-xs font-mono">
                  <span>🎁</span>
                  <span>
                    Partner Referral Bonus: +{Math.min(20, Math.max(1, brokersSettings.referralBonus.extraCredits || 5))} Extra Credits
                  </span>
                </div>
                <p className="text-xs text-slate-300 leading-snug font-sans">
                  Have a partner code? Enter it below for +{Math.min(20, Math.max(1, brokersSettings.referralBonus.extraCredits || 5))} extra credits (added after you confirm your email).
                </p>
              </div>
            )}

              <div>
                <label htmlFor="auth-reg-username" className="block text-xs font-mono uppercase text-slate-300 tracking-wider mb-1">
                  Trader Handle / Username
                </label>
                <input
                  id="auth-reg-username"
                  type="text"
                  required
                  minLength={3}
                  maxLength={30}
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="e.g. QuantAlpha"
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-sm text-white font-mono focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="auth-reg-email" className="block text-xs font-mono uppercase text-slate-300 tracking-wider mb-1">
                  Email Address
                </label>
                <input
                  id="auth-reg-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="trader@domain.com"
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-sm text-white font-mono focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="auth-reg-password" className="block text-xs font-mono uppercase text-slate-300 tracking-wider mb-1">
                  Secure Password
                </label>
                <input
                  id="auth-reg-password"
                  type="password"
                  required
                  minLength={8}
                  maxLength={128}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Min. 8 characters"
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-sm text-white font-mono focus:border-emerald-500 focus:outline-none"
                />
                {/* Password Strength Indicator */}
                <div className="mt-1.5 space-y-1">
                  <div className="flex items-center justify-between text-[10px] font-mono">
                    <span className="text-slate-400">Password Strength:</span>
                    <span className={password ? getPasswordStrength(password).color.replace('bg-', 'text-') : 'text-slate-500'}>
                      {password ? getPasswordStrength(password).label : 'Min 8 characters'}
                    </span>
                  </div>
                  <div className="h-1.5 w-full bg-slate-800 rounded-full overflow-hidden flex gap-1">
                    {[1, 2, 3, 4].map((step) => {
                      const strength = getPasswordStrength(password);
                      const active = strength.score >= step;
                      return (
                        <div
                          key={step}
                          className={`h-full flex-1 transition-all duration-300 rounded-full ${
                            active ? strength.color : 'bg-slate-800'
                          }`}
                        />
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Referral / Partner Promo Code (hidden completely when disabled) */}
              {brokersSettings.referralBonus.enabled && (
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label htmlFor="auth-reg-referral" className="text-xs font-mono uppercase text-slate-300 tracking-wider">
                      Partner Code (Optional)
                    </label>
                    <span className="text-xs font-mono text-amber-300 font-bold">
                      +{Math.min(20, Math.max(1, brokersSettings.referralBonus.extraCredits || 5))} Extra CR
                    </span>
                  </div>
                  <input
                    id="auth-reg-referral"
                    type="text"
                    maxLength={32}
                    value={referralCode}
                    onChange={(e) => setReferralCode(e.target.value.toUpperCase())}
                    placeholder="Enter partner code (or leave blank)"
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-xs text-amber-300 font-mono focus:border-amber-500 focus:outline-none uppercase"
                  />
                  <p className="text-xs text-slate-400 font-sans mt-1 leading-snug">
                    Have a partner code? Enter it for +{Math.min(20, Math.max(1, brokersSettings.referralBonus.extraCredits || 5))} extra credits (added after you confirm your email)
                  </p>
                </div>
              )}

              {/* VIP Activation Pass */}
              <div className="bg-slate-950/70 border border-amber-500/30 rounded-xl p-3 space-y-1.5">
                <div className="flex items-center justify-between">
                  <label htmlFor="auth-reg-vip-key" className="text-xs font-mono uppercase text-amber-300 font-bold flex items-center gap-1.5">
                    <span>★ VIP Key (Optional)</span>
                  </label>
                  <span className="text-xs font-mono text-slate-400">Strict 30-Day Pass</span>
                </div>
                <input
                  id="auth-reg-vip-key"
                  type="text"
                  value={vipKey}
                  onChange={(e) => setVipKey(e.target.value)}
                  placeholder="e.g. VIP-ALPHA-30D (or leave blank)"
                  className="w-full bg-slate-900 border border-slate-700/80 rounded-lg px-3 py-1.5 text-xs text-amber-200 font-mono focus:border-amber-400 focus:outline-none uppercase"
                />
                <p className="text-[10px] text-slate-400 leading-tight">
                  Enter a 30-day VIP activation key to instantly unlock unlimited signals. If left blank, you will receive welcome starter credits.
                </p>
              </div>

              {/* Cloudflare Turnstile Verification Widget */}
              {typeof window !== 'undefined' && import.meta.env.VITE_TURNSTILE_SITE_KEY && (
                <div className="flex flex-col items-center justify-center my-2">
                  <div ref={turnstileContainerRef} />
                </div>
              )}

              {/* Age & Jurisdiction Confirmation */}
              <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-950/60 border border-slate-800 cursor-pointer select-none">
                <input
                  type="checkbox"
                  required
                  checked={ageConfirmed}
                  onChange={(e) => setAgeConfirmed(e.target.checked)}
                  className="mt-0.5 w-4 h-4 rounded border-slate-700 text-emerald-500 focus:ring-emerald-500 bg-slate-900"
                />
                <span className="text-xs text-slate-300 leading-relaxed font-sans">
                  I confirm I am at least <strong className="text-white">18 years old</strong> and reside in an eligible jurisdiction where trading digital contracts is permitted by local law.
                </span>
              </label>

              <button
                type="submit"
                disabled={loading || !ageConfirmed}
                className="w-full min-h-[44px] py-3.5 bg-gradient-to-r from-emerald-500 to-teal-400 hover:from-emerald-400 hover:to-teal-300 text-slate-950 font-black text-sm font-mono rounded-xl transition shadow-lg shadow-emerald-500/20 disabled:opacity-50 cursor-pointer"
              >
                {loading ? 'Creating Trader Account...' : 'Create Free Account →'}
              </button>

              <div className="text-center text-xs font-mono text-slate-400 pt-1">
                Already have an account?{' '}
                <button
                  type="button"
                  onClick={() => {
                    setEmailConfirmationRequired(false);
                    setCurrentMode('login');
                  }}
                  className="text-emerald-400 hover:underline font-bold"
                >
                  Sign In
                </button>
              </div>
            </form>
        )}

        {/* MODE: LOGIN */}
        {currentMode === 'login' && !emailConfirmationRequired && (
          <form onSubmit={handleLogin} className="space-y-3.5">
            <div>
              <label htmlFor="auth-login-identity" className="block text-xs font-mono uppercase text-slate-300 tracking-wider mb-1">
                Username or Email
              </label>
              <input
                id="auth-login-identity"
                type="text"
                required
                value={identity}
                onChange={(e) => setIdentity(e.target.value)}
                placeholder="Username or email"
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-sm text-white font-mono focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label htmlFor="auth-login-password" className="text-xs font-mono uppercase text-slate-300 tracking-wider">
                  Password
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setCurrentMode('forgot-password');
                    setErrorMessage(null);
                    setSuccessMessage(null);
                    if (identity && identity.includes('@')) {
                      setResetEmail(identity);
                    }
                  }}
                  className="text-xs font-mono text-emerald-400 hover:text-emerald-300 hover:underline cursor-pointer"
                >
                  Forgot password?
                </button>
              </div>
              <input
                id="auth-login-password"
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-sm text-white font-mono focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3.5 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-sm font-mono rounded-xl transition shadow-lg shadow-emerald-500/20 disabled:opacity-50 cursor-pointer"
            >
              {loading ? 'Authenticating...' : 'Sign In to Cockpit →'}
            </button>

            <div className="text-center text-xs font-mono text-slate-400 pt-1">
              Need an account?{' '}
              <button
                type="button"
                onClick={() => setCurrentMode('register')}
                className="text-emerald-400 hover:underline font-bold cursor-pointer"
              >
                Get Started (10 Free Credits)
              </button>
            </div>
          </form>
        )}

        {/* MODE: FORGOT PASSWORD */}
        {currentMode === 'forgot-password' && (
          <form onSubmit={handleSendReset} className="space-y-4 font-mono">
            <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-3.5 text-xs text-slate-300 space-y-1">
              <div className="text-emerald-400 font-bold flex items-center gap-1.5">
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
                </svg>
                <span>Password Recovery</span>
              </div>
              <p className="text-[11px] text-slate-400 leading-relaxed font-sans">
                Enter your account email. We will generate and dispatch a secure single-use recovery link directly to your inbox.
              </p>
            </div>

            <div>
              <label htmlFor="auth-reset-email" className="block text-xs font-mono uppercase text-slate-300 tracking-wider mb-1">
                Account Email Address
              </label>
              <input
                id="auth-reset-email"
                type="email"
                required
                value={resetEmail}
                onChange={(e) => setResetEmail(e.target.value)}
                placeholder="trader@domain.com"
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-sm text-white font-mono focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3.5 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-sm font-mono rounded-xl transition shadow-lg shadow-emerald-500/20 disabled:opacity-50 cursor-pointer"
            >
              {loading ? 'Sending Recovery Link...' : 'Send Reset Link →'}
            </button>

            <div className="flex justify-between items-center text-xs pt-1">
              <button
                type="button"
                onClick={() => {
                  setCurrentMode('login');
                  setErrorMessage(null);
                  setSuccessMessage(null);
                }}
                className="text-slate-300 hover:text-white cursor-pointer"
              >
                ← Back to Sign In
              </button>
              <button
                type="button"
                onClick={() => {
                  setCurrentMode('register');
                  setErrorMessage(null);
                  setSuccessMessage(null);
                }}
                className="text-emerald-400 hover:underline cursor-pointer"
              >
                Create Account
              </button>
            </div>
          </form>
        )}

        {/* MODE: RESET PASSWORD (NEW PASSWORD INPUT) */}
        {currentMode === 'reset-password' && (
          <form onSubmit={handleUpdatePassword} className="space-y-4 font-mono">
            <div className="bg-emerald-950/30 border border-emerald-500/30 rounded-xl p-3.5 text-xs text-slate-300 space-y-1">
              <div className="text-emerald-400 font-bold flex items-center gap-1.5">
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
                </svg>
                <span>Set New Password</span>
              </div>
              <p className="text-sm text-slate-300 leading-relaxed font-sans">
                Choose a strong new password with at least 6 characters. Once saved, you can log in immediately.
              </p>
            </div>

            <div>
              <label htmlFor="auth-new-password" className="block text-xs font-mono uppercase text-slate-300 tracking-wider mb-1">
                New Password
              </label>
              <input
                id="auth-new-password"
                type="password"
                required
                minLength={6}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-sm text-white font-mono focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="auth-confirm-password" className="block text-xs font-mono uppercase text-slate-300 tracking-wider mb-1">
                Confirm New Password
              </label>
              <input
                id="auth-confirm-password"
                type="password"
                required
                minLength={6}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-sm text-white font-mono focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3.5 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-sm font-mono rounded-xl transition shadow-lg shadow-emerald-500/20 disabled:opacity-50 cursor-pointer"
            >
              {loading ? 'Saving New Password...' : 'Save Password & Enter Cockpit →'}
            </button>

            <div className="text-center text-xs pt-1">
              <button
                type="button"
                onClick={() => {
                  setCurrentMode('login');
                  setErrorMessage(null);
                  setSuccessMessage(null);
                }}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                ← Back to Sign In
              </button>
            </div>
          </form>
        )}

        {/* MODE: PROFILE */}
        {currentMode === 'profile' && user && (
          <div className="space-y-4 font-mono">
            {/* User Details Card */}
            <div className="bg-slate-950 border border-slate-800 rounded-2xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <span className="text-xs text-slate-400">Authenticated Trader</span>
                  <div className="text-base font-black text-white">{user.username}</div>
                  <div className="text-[10px] text-slate-500">{user.email}</div>
                </div>
                <div className="text-right">
                  <span className="text-xs text-slate-400 block">Current Balance</span>
                  <span className="text-xl font-black text-emerald-400">
                    {user.is_vip ? 'UNLIMITED' : `${user.credits} CR`}
                  </span>
                </div>
              </div>

              {/* VIP 30-Day Status Banner */}
              {user.is_vip ? (
                <div className="bg-gradient-to-r from-amber-950/60 to-slate-900 border border-amber-500/50 rounded-xl p-3.5 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-black text-amber-300 flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" />
                      ★ VIP ACCESS (30-DAY TIMEFRAME)
                    </span>
                    <span className="text-[10px] bg-amber-500/20 text-amber-300 border border-amber-500/40 px-2 py-0.5 rounded font-bold">
                      ACTIVE
                    </span>
                  </div>

                  {/* 30-Day Countdown Breakdown */}
                  <div className="grid grid-cols-2 gap-2 text-center pt-1">
                    <div className="bg-slate-950/80 border border-amber-500/30 rounded-lg p-2">
                      <span className="text-[9px] text-slate-400 uppercase block">Time Remaining</span>
                      <span className="text-lg font-black text-amber-300 font-mono">
                        {user.vip_days_left}d {user.vip_hours_left}h
                      </span>
                    </div>
                    <div className="bg-slate-950/80 border border-amber-500/30 rounded-lg p-2">
                      <span className="text-[9px] text-slate-400 uppercase block">Expires On</span>
                      <span className="text-xs font-bold text-slate-200 block mt-1">
                        {user.vip_expires_at ? new Date(user.vip_expires_at).toLocaleDateString() : '30 Days'}
                      </span>
                    </div>
                  </div>

                  <p className="text-[10px] text-amber-200/80 leading-relaxed">
                    Strict 30-day enforcement active. When the 30-day period elapses, VIP limits revert automatically.
                  </p>
                </div>
              ) : (
                <div className="bg-slate-900 border border-slate-800 rounded-xl p-3 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-300">Standard Tier</span>
                    <span className="text-slate-400">Consumes 1 credit/signal</span>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onNavigateToCheckout();
                      }}
                      className="flex-1 py-2 bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold rounded-lg transition"
                    >
                      Top-Up Credits
                    </button>
                    <button
                      type="button"
                      onClick={() => setCurrentMode('redeem-vip')}
                      className="py-2 px-3 bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-300 text-xs font-bold rounded-lg transition"
                    >
                      Redeem VIP Key
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* MT5 Account & Risk Profile Settings */}
            <form
              onSubmit={handleSaveTradingProfile}
              className="bg-slate-950 border border-slate-800 rounded-2xl p-4 space-y-3"
            >
              <div className="flex items-center justify-between border-b border-slate-800/80 pb-2">
                <span className="text-xs font-black text-blue-300 uppercase tracking-wider">
                  MT5 Risk &amp; Lot Settings
                </span>
                <span className="text-[10px] text-slate-400">Saved to Account</span>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[10px] uppercase text-slate-400 mb-1">
                    Account Currency
                  </label>
                  <select
                    value={acctCurrency}
                    onChange={(e) => setAcctCurrency(e.target.value as UserTradingProfile['accountCurrency'])}
                    className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-2 text-xs text-white focus:border-blue-500 focus:outline-none"
                  >
                    {(['USD', 'EUR', 'GBP', 'JPY', 'AUD', 'CAD', 'CHF'] as const).map((ccy) => (
                      <option key={ccy} value={ccy}>{ccy}</option>
                    ))}
                  </select>
                  <p className="text-[10px] text-slate-400 mt-1.5 leading-snug font-sans">
                    Account in another currency (for example NGN)? Choose USD and enter your balance converted to US dollars.
                  </p>
                </div>

                <div>
                  <label className="block text-[10px] uppercase text-slate-400 mb-1">
                    Account Balance ({acctCurrency})
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={acctBalance}
                    onChange={(e) => setAcctBalance(e.target.value)}
                    className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-2 text-xs text-white focus:border-blue-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-[10px] uppercase text-slate-400 mb-1">
                    Risk % / Trade (Max 3%)
                  </label>
                  <input
                    type="number"
                    min="0.1"
                    max="3.0"
                    step="0.1"
                    value={riskPctInput}
                    onChange={(e) => setRiskPctInput(e.target.value)}
                    className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-2 text-xs text-white focus:border-blue-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-[10px] uppercase text-slate-400 mb-1">
                    Leverage (1:N)
                  </label>
                  <input
                    type="number"
                    min="1"
                    max="2000"
                    step="1"
                    value={leverageInput}
                    onChange={(e) => setLeverageInput(e.target.value)}
                    className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-2 text-xs text-white focus:border-blue-500 focus:outline-none"
                  />
                </div>

                <div className="col-span-2">
                  <label className="block text-[10px] uppercase text-slate-400 mb-1">
                    Broker Spread Assumption (pips)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.1"
                    value={spreadInput}
                    onChange={(e) => setSpreadInput(e.target.value)}
                    className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-2 text-xs text-white focus:border-blue-500 focus:outline-none"
                  />
                </div>
              </div>

              {Number(riskPctInput) > 2.0 && (
                <div className="p-2 rounded-lg bg-amber-950/50 border border-amber-500/40 text-[10px] text-amber-300 leading-snug">
                  ⚠️ High Risk Warning: Risking {Number(riskPctInput).toFixed(1)}% per trade elevates drawdown severity. Standard disciplined sizing is 0.5%–1.0% (max 3.0%).
                </div>
              )}

              {/* Optional Contract Size Override */}
              <div className="pt-1 border-t border-slate-800/70 space-y-2">
                <span className="text-[10px] text-slate-400 uppercase block">
                  Optional Contract Size Override (Broker Specific)
                </span>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={overrideSymInput}
                    onChange={(e) => setOverrideSymInput(e.target.value)}
                    placeholder="Symbol (e.g. XAU/USD)"
                    className="w-1/2 bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1.5 text-[11px] text-white focus:border-blue-500 focus:outline-none"
                  />
                  <input
                    type="number"
                    min="0.01"
                    step="any"
                    value={overrideSizeInput}
                    onChange={(e) => setOverrideSizeInput(e.target.value)}
                    placeholder="Size (e.g. 100)"
                    className="w-1/2 bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1.5 text-[11px] text-white focus:border-blue-500 focus:outline-none"
                  />
                </div>
                {Object.keys(contractOverrides).length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {Object.entries(contractOverrides).map(([sym, size]) => (
                      <span
                        key={sym}
                        className="inline-flex items-center gap-1 bg-slate-900 border border-slate-700 rounded-md px-2 py-0.5 text-[10px] text-blue-300"
                      >
                        {sym}: {size}
                        <button
                          type="button"
                          onClick={() => {
                            const updated = { ...contractOverrides };
                            delete updated[sym];
                            setContractOverrides(updated);
                          }}
                          className="text-slate-400 hover:text-rose-400 ml-0.5 cursor-pointer"
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <button
                type="submit"
                disabled={savingProfile}
                className="w-full py-2 bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold rounded-xl transition disabled:opacity-50 cursor-pointer"
              >
                {savingProfile ? 'Saving Risk Profile...' : 'Save MT5 Risk Settings'}
              </button>
            </form>

            {/* Data & Privacy Rights */}
            <div className="bg-slate-950 border border-slate-800 rounded-2xl p-4 space-y-3">
              <div className="border-b border-slate-800/80 pb-2">
                <span className="text-xs font-black text-slate-200 uppercase tracking-wider">
                  Data &amp; Privacy Rights
                </span>
                <p className="text-xs text-slate-400 font-sans mt-0.5">
                  Download a copy of your profile, journal, signals, and credit ledger, or permanently delete your account.
                </p>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  data-testid="export-my-data-btn"
                  onClick={handleExportMyData}
                  disabled={exportingData}
                  className="flex-1 min-h-[44px] py-2 px-3 bg-slate-900 hover:bg-slate-800 border border-slate-700 text-emerald-300 text-xs font-bold rounded-xl transition disabled:opacity-50 cursor-pointer"
                >
                  {exportingData ? 'Preparing JSON...' : 'Export my data (JSON)'}
                </button>

                {user.role !== 'ADMIN' && (
                  <button
                    type="button"
                    data-testid="open-delete-account-btn"
                    onClick={() => {
                      setDeleteConfirmOpen((prev) => !prev);
                      setDeleteConfirmText('');
                    }}
                    className="min-h-[44px] py-2 px-3 bg-rose-950/50 hover:bg-rose-900/50 border border-rose-500/40 text-rose-300 text-xs font-bold rounded-xl transition cursor-pointer"
                  >
                    Delete my account
                  </button>
                )}
              </div>

              {deleteConfirmOpen && user.role !== 'ADMIN' && (
                <form
                  onSubmit={handleDeleteMyAccount}
                  className="bg-rose-950/30 border border-rose-500/40 rounded-xl p-3 space-y-2.5"
                >
                  <p className="text-xs text-rose-200 font-sans leading-relaxed">
                    This permanently removes your profile, journal entries, alerts, signals, and ledger records. Type <strong className="text-white font-mono">DELETE</strong> below to confirm.
                  </p>
                  <input
                    type="text"
                    value={deleteConfirmText}
                    onChange={(e) => setDeleteConfirmText(e.target.value)}
                    placeholder="Type DELETE"
                    aria-label="Type DELETE to confirm permanent account deletion"
                    className="w-full min-h-[44px] bg-slate-950 border border-rose-500/50 rounded-xl px-3 py-2 text-xs text-white font-mono focus:outline-none"
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setDeleteConfirmOpen(false);
                        setDeleteConfirmText('');
                      }}
                      className="min-h-[44px] px-3 text-xs text-slate-300 hover:text-white cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      data-testid="confirm-delete-account-btn"
                      disabled={deletingAccount || deleteConfirmText.trim() !== 'DELETE'}
                      className="min-h-[44px] px-4 py-2 bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold rounded-xl disabled:opacity-50 transition cursor-pointer"
                    >
                      {deletingAccount ? 'Deleting...' : 'Permanently Delete'}
                    </button>
                  </div>
                </form>
              )}
            </div>

            {/* Modal Actions */}
            <div className="flex items-center justify-between pt-2 border-t border-slate-800">
              <button
                type="button"
                onClick={handleLogout}
                className="text-xs text-rose-400 hover:text-rose-300 hover:underline"
              >
                Sign Out
              </button>
              <button
                type="button"
                onClick={onClose}
                className="py-2 px-4 bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold rounded-xl transition"
              >
                Enter Cockpit →
              </button>
            </div>
          </div>
        )}

        {/* MODE: REDEEM VIP CODE */}
        {currentMode === 'redeem-vip' && (
          <form onSubmit={handleRedeemVip} className="space-y-3.5 font-mono">
            <div className="bg-amber-950/30 border border-amber-500/30 rounded-xl p-3 text-xs text-slate-300 space-y-1">
              <div className="text-amber-300 font-bold">30-Day VIP Pass Verification</div>
              <p className="text-[11px] text-slate-400">
                Enter your 30-day VIP pass activation code. Sample verified keys: <code className="text-amber-300">VIP-ALPHA-30D</code> or <code className="text-amber-300">PULSE-VIP-2026</code>.
              </p>
            </div>

            <div>
              <label htmlFor="auth-vip-redeem-code" className="block text-xs font-mono uppercase text-slate-300 tracking-wider mb-1">
                Activation Code
              </label>
              <input
                id="auth-vip-redeem-code"
                type="text"
                required
                value={vipKey}
                onChange={(e) => setVipKey(e.target.value)}
                placeholder="VIP-ALPHA-30D"
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-sm text-amber-300 font-mono uppercase focus:border-amber-500 focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={loading || !vipKey.trim()}
              className="w-full py-3.5 bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-sm font-mono rounded-xl transition shadow-lg shadow-amber-500/20 disabled:opacity-50"
            >
              {loading ? 'Validating Key...' : 'Activate 30-Day VIP Slot →'}
            </button>

            <div className="flex justify-between items-center text-xs pt-1">
              <button
                type="button"
                onClick={() => setCurrentMode('profile')}
                className="text-slate-300 hover:text-white"
              >
                ← Back to Profile
              </button>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onNavigateToCheckout();
                }}
                className="text-emerald-400 hover:underline"
              >
                Buy VIP via Crypto
              </button>
            </div>
          </form>
        )}

        {/* Disclaimer */}
        <p className="text-sm text-center text-slate-400 font-sans border-t border-slate-800/60 pt-3">
          Risk Notice: Trading digital options and Forex involves financial risk. Market information and experimental scans do not constitute financial advice.
        </p>
      </div>
    </div>
  );
}
