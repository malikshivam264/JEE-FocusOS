import React, { useState, useRef } from 'react';
import {
  Lock,
  UserPlus,
  LogIn,
  Upload,
  AlertCircle,
  ArrowRight,
  ShieldCheck,
  Target,
  Clock,
  Mail,
  Phone,
  Eye,
  EyeOff,
  KeyRound,
  CheckCircle2,
  ArrowLeft,
  ClipboardPaste,
} from 'lucide-react';
import type { AuthMethod, FocusOSData, StudentProfile } from '../types';
import {
  buildAccountId,
  buildCanonicalIdentifier,
  createEmptyFocusOSData,
  findProfileByCredential,
  formatProfileIdentifier,
  getInitials,
  hashSecret,
  isValidEmail,
  isValidIndianPhone,
  normalizeEmail,
  normalizeIndianPhone,
  parseBackupOrTransferInput,
} from '../utils/storage';

interface AuthScreenProps {
  profiles: StudentProfile[];
  onCreateProfile: (profile: StudentProfile, initialData?: FocusOSData) => void;
  onLoginSuccess: (profile: StudentProfile) => void;
  onResetProfilePin: (profileId: string, newPinHash: string) => void;
}

const TARGET_EXAM_OPTIONS = [
  'JEE 2027 (Main & Adv)',
  'JEE 2028 (Main & Adv)',
  'JEE 2026 (Main & Adv)',
  'JEE Main Only',
  'JEE Advanced Dropper',
];

type AuthViewMode = 'login' | 'signup' | 'forgot';

export const AuthScreen: React.FC<AuthScreenProps> = ({
  profiles,
  onCreateProfile,
  onLoginSuccess,
  onResetProfilePin,
}) => {
  const [mode, setMode] = useState<AuthViewMode>(profiles.length > 0 ? 'login' : 'signup');

  // Login State
  const [loginMethod, setLoginMethod] = useState<AuthMethod>(profiles[0]?.authMethod || 'email');
  const [loginEmail, setLoginEmail] = useState(
    profiles[0]?.authMethod === 'email' ? profiles[0].email || profiles[0].identifier : ''
  );
  const [loginPhone, setLoginPhone] = useState(
    profiles[0]?.authMethod === 'phone' ? profiles[0].phone || normalizeIndianPhone(profiles[0].identifier) : ''
  );
  const [loginPin, setLoginPin] = useState('');
  const [showLoginPin, setShowLoginPin] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loginSuccessBanner, setLoginSuccessBanner] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);

  // Sign-Up State
  const [signupMethod, setSignupMethod] = useState<AuthMethod>('email');
  const [signupEmail, setSignupEmail] = useState('');
  const [signupPhone, setSignupPhone] = useState('');
  const [name, setName] = useState('');
  const [targetExam, setTargetExam] = useState(TARGET_EXAM_OPTIONS[0]);
  const [customExam, setCustomExam] = useState('');
  const [targetGoal, setTargetGoal] = useState('99.5+ %ile / AIR < 2000');
  const [dailyTargetHours, setDailyTargetHours] = useState<number>(8);
  const [signupPin, setSignupPin] = useState('');
  const [showSignupPin, setShowSignupPin] = useState(false);
  const [signupError, setSignupError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  // Forgot Password / Reset PIN State
  const [forgotMethod, setForgotMethod] = useState<AuthMethod>('email');
  const [forgotEmail, setForgotEmail] = useState('');
  const [forgotPhone, setForgotPhone] = useState('');
  const [forgotVerifyName, setForgotVerifyName] = useState('');
  const [forgotNewPin, setForgotNewPin] = useState('');
  const [forgotConfirmPin, setForgotConfirmPin] = useState('');
  const [showForgotPin, setShowForgotPin] = useState(false);
  const [forgotError, setForgotError] = useState<string | null>(null);
  const [resettingPin, setResettingPin] = useState(false);

  // Optional Account Backup File / Transfer Code Restore
  const [importedPayload, setImportedPayload] = useState<{
    data: FocusOSData;
    sourceLabel: string;
  } | null>(null);
  const [showTransferPaste, setShowTransferPaste] = useState(false);
  const [transferCodeInput, setTransferCodeInput] = useState('');
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleQuickFillProfile = (prof: StudentProfile) => {
    setLoginMethod(prof.authMethod);
    if (prof.authMethod === 'phone') {
      setLoginPhone(prof.phone || normalizeIndianPhone(prof.identifier));
      setLoginEmail('');
    } else {
      setLoginEmail(prof.email || prof.identifier);
      setLoginPhone('');
    }
    setLoginPin('');
    setLoginError(null);
    setLoginSuccessBanner(null);
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    setLoginSuccessBanner(null);

    const rawCredential = loginMethod === 'email' ? loginEmail : loginPhone;
    if (loginMethod === 'email') {
      if (!isValidEmail(rawCredential)) {
        setLoginError('Enter a valid email address (e.g. aarav@gmail.com).');
        return;
      }
    } else {
      if (!isValidIndianPhone(rawCredential)) {
        setLoginError('Enter a valid 10-digit Indian mobile number (starting with 6–9).');
        return;
      }
    }

    if (!loginPin.trim()) {
      setLoginError('Enter your Password or 4-digit PIN.');
      return;
    }

    const matchedProfile = findProfileByCredential(profiles, loginMethod, rawCredential);
    if (!matchedProfile) {
      setLoginError(
        `No local account found for this ${loginMethod === 'email' ? 'email address' : '+91 phone number'} on this browser. Switch to Create Account or import your Account Backup JSON.`
      );
      return;
    }

    setVerifying(true);
    try {
      const hashed = await hashSecret(loginPin);
      if (hashed !== matchedProfile.pinHash) {
        setLoginError('Incorrect Password or PIN. Try again or tap Forgot Password / Reset PIN.');
        return;
      }
      onLoginSuccess(matchedProfile);
    } finally {
      setVerifying(false);
    }
  };

  const handleSignupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSignupError(null);

    const rawCredential = signupMethod === 'email' ? signupEmail : signupPhone;
    if (signupMethod === 'email') {
      if (!isValidEmail(rawCredential)) {
        setSignupError('Enter a valid email address (e.g. student@gmail.com).');
        return;
      }
    } else {
      if (!isValidIndianPhone(rawCredential)) {
        setSignupError('Enter a valid 10-digit Indian mobile number (starting with 6–9).');
        return;
      }
    }

    const cleanName = name.trim();
    if (!cleanName) {
      setSignupError('Please enter your Student Name.');
      return;
    }
    if (signupPin.trim().length < 4) {
      setSignupError('Password or PIN must be at least 4 characters or digits.');
      return;
    }

    // Prevent duplicate Email or Phone unless restoring an imported backup for the same key
    const existing = findProfileByCredential(profiles, signupMethod, rawCredential);
    if (existing && !importedPayload) {
      setSignupError(
        `An account with this ${signupMethod === 'email' ? 'email' : '+91 phone number'} already exists on this device. Switch to Log In or use Forgot Password / Reset PIN.`
      );
      return;
    }

    setCreating(true);
    try {
      const finalExam = customExam.trim() || targetExam;
      const clampedHours = Math.min(16, Math.max(2, Number(dailyTargetHours) || 8));
      const pinHash = await hashSecret(signupPin);
      const accountId = buildAccountId(signupMethod, rawCredential);
      const canonicalIdentifier = buildCanonicalIdentifier(signupMethod, rawCredential);

      const newProfile: StudentProfile = {
        id: accountId,
        authMethod: signupMethod,
        identifier: canonicalIdentifier,
        email: signupMethod === 'email' ? normalizeEmail(rawCredential) : undefined,
        phone: signupMethod === 'phone' ? normalizeIndianPhone(rawCredential) : undefined,
        name: cleanName,
        targetExam: finalExam,
        targetGoal: targetGoal.trim() || '99+ %ile',
        dailyTargetHours: clampedHours,
        pinHash,
        createdAt: existing?.createdAt || new Date().toISOString(),
      };

      const initialData = importedPayload
        ? { ...importedPayload.data, dailyTargetHours: clampedHours }
        : createEmptyFocusOSData(clampedHours);

      onCreateProfile(newProfile, initialData);
    } finally {
      setCreating(false);
    }
  };

  const handleForgotSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setForgotError(null);

    const rawCredential = forgotMethod === 'email' ? forgotEmail : forgotPhone;
    if (forgotMethod === 'email') {
      if (!isValidEmail(rawCredential)) {
        setForgotError('Enter your registered email address.');
        return;
      }
    } else {
      if (!isValidIndianPhone(rawCredential)) {
        setForgotError('Enter your registered 10-digit Indian mobile number.');
        return;
      }
    }

    const matched = findProfileByCredential(profiles, forgotMethod, rawCredential);
    if (!matched) {
      setForgotError(
        `No local account matches this ${forgotMethod === 'email' ? 'email address' : '+91 phone number'} on this browser.`
      );
      return;
    }

    if (!forgotVerifyName.trim()) {
      setForgotError('Enter your registered Student Name to confirm local reset.');
      return;
    }

    if (forgotVerifyName.trim().toLowerCase() !== matched.name.trim().toLowerCase()) {
      setForgotError('Student Name does not match the name saved on this local profile.');
      return;
    }

    if (forgotNewPin.trim().length < 4) {
      setForgotError('New Password or PIN must be at least 4 characters or digits.');
      return;
    }

    if (forgotNewPin.trim() !== forgotConfirmPin.trim()) {
      setForgotError('New Password / PIN and confirmation do not match.');
      return;
    }

    setResettingPin(true);
    try {
      const nextHash = await hashSecret(forgotNewPin);
      onResetProfilePin(matched.id, nextHash);

      // Switch back to Login pre-filled with this account
      setLoginMethod(matched.authMethod);
      if (matched.authMethod === 'phone') {
        setLoginPhone(matched.phone || normalizeIndianPhone(matched.identifier));
      } else {
        setLoginEmail(matched.email || matched.identifier);
      }
      setLoginPin('');
      setForgotVerifyName('');
      setForgotNewPin('');
      setForgotConfirmPin('');
      setLoginSuccessBanner(`Password / PIN updated for ${matched.name}. Log in with your new PIN below.`);
      setMode('login');
    } finally {
      setResettingPin(false);
    }
  };

  const applyParsedBackup = (rawText: string, sourceLabel: string) => {
    const { data, profileMeta } = parseBackupOrTransferInput(rawText, 8);
    if (profileMeta) {
      if (profileMeta.authMethod === 'phone' || profileMeta.phone) {
        setSignupMethod('phone');
        setSignupPhone(normalizeIndianPhone(profileMeta.phone || profileMeta.identifier || ''));
      } else if (profileMeta.email || (profileMeta.identifier && profileMeta.identifier.includes('@'))) {
        setSignupMethod('email');
        setSignupEmail(profileMeta.email || profileMeta.identifier || '');
      }
      if (profileMeta.name) setName(profileMeta.name);
      if (profileMeta.targetExam) {
        if (TARGET_EXAM_OPTIONS.includes(profileMeta.targetExam)) {
          setTargetExam(profileMeta.targetExam);
          setCustomExam('');
        } else {
          setCustomExam(profileMeta.targetExam);
        }
      }
      if (profileMeta.targetGoal) setTargetGoal(profileMeta.targetGoal);
      if (profileMeta.dailyTargetHours) setDailyTargetHours(profileMeta.dailyTargetHours);
    }
    setImportedPayload({ data, sourceLabel });
    setShowTransferPaste(false);
    setTransferCodeInput('');
    setRestoreError(null);
    setSignupError(null);
    setMode('signup');
  };

  const handleImportBackupFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setRestoreError(null);
    try {
      const text = await file.text();
      applyParsedBackup(text, file.name);
    } catch (err) {
      setRestoreError(err instanceof Error ? err.message : 'Could not import Account Backup file.');
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleApplyTransferCode = () => {
    setRestoreError(null);
    if (!transferCodeInput.trim()) {
      setRestoreError('Paste your Account Transfer Code first.');
      return;
    }
    try {
      applyParsedBackup(transferCodeInput, 'Account Transfer Code');
    } catch (err) {
      setRestoreError(err instanceof Error ? err.message : 'Invalid Account Transfer Code.');
    }
  };

  const renderMethodToggle = (
    activeMethod: AuthMethod,
    onSelect: (method: AuthMethod) => void
  ) => (
    <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-[#0B0F19] border border-[#1E2638]">
      <button
        type="button"
        onClick={() => onSelect('email')}
        className={`min-h-[40px] px-3 py-2 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
          activeMethod === 'email'
            ? 'bg-[#192234] text-amber-300 border border-amber-500/40'
            : 'text-slate-400 hover:text-slate-200 border border-transparent'
        }`}
      >
        <Mail className="w-3.5 h-3.5" />
        Email Address
      </button>
      <button
        type="button"
        onClick={() => onSelect('phone')}
        className={`min-h-[40px] px-3 py-2 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
          activeMethod === 'phone'
            ? 'bg-[#192234] text-amber-300 border border-amber-500/40'
            : 'text-slate-400 hover:text-slate-200 border border-transparent'
        }`}
      >
        <Phone className="w-3.5 h-3.5" />
        Phone (+91)
      </button>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#090C12] text-[#F1F5F9] flex flex-col justify-center px-4 py-10 pt-[calc(2.5rem+env(safe-area-inset-top))] sm:px-6">
      <div className="max-w-5xl w-full mx-auto grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-center">
        {/* Left Editorial Context Column */}
        <div className="lg:col-span-5 space-y-6">
          <div>
            <div className="font-display text-sm font-semibold text-amber-400 tracking-tight">
              JEE FocusOS
            </div>
            <h1 className="font-display text-3xl sm:text-4xl font-bold text-white mt-2 leading-tight">
              Your private JEE Main &amp; Advanced study cockpit.
            </h1>
            <p className="text-sm sm:text-base text-slate-400 mt-3 leading-relaxed">
              Sign in with your Email or 10-digit +91 Phone Number. Every account starts at 0h 0m and stores all study data privately in your browser at ₹0 cost.
            </p>
          </div>

          <div className="space-y-3 pt-2 border-t border-[#182032] text-sm text-slate-300">
            <div className="flex items-start gap-3">
              <ShieldCheck className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <span>Isolated localStorage vault per Email / +91 Phone with PIN lock &amp; Account Backup JSON.</span>
            </div>
            <div className="flex items-start gap-3">
              <Clock className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <span>Pomodoro 50/10, Screen Wake Lock, Web Audio soundscapes &amp; distraction guard.</span>
            </div>
            <div className="flex items-start gap-3">
              <Target className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <span>Marathon YouTube Note Studio, handwritten short notes, +4/−1 CBT mocks &amp; mistake vault.</span>
            </div>
          </div>
        </div>

        {/* Right Auth Card */}
        <section className="lg:col-span-7 rounded-2xl bg-[#111622] border border-[#1E2638] p-5 sm:p-8">
          {/* Top Mode Switcher + Backup Restore Actions */}
          <div className="flex flex-wrap items-center justify-between gap-3 pb-5 border-b border-[#1A2233]">
            <div className="inline-flex items-center p-1 rounded-xl bg-[#0B0F19] border border-[#1E2638]">
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setLoginError(null);
                  setRestoreError(null);
                }}
                className={`px-4 py-2 text-xs font-semibold rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap ${
                  mode === 'login' || mode === 'forgot'
                    ? 'bg-amber-500 text-slate-950'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <LogIn className="w-3.5 h-3.5" />
                Log In {profiles.length > 0 ? `(${profiles.length})` : ''}
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('signup');
                  setSignupError(null);
                  setRestoreError(null);
                }}
                className={`px-4 py-2 text-xs font-semibold rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap ${
                  mode === 'signup'
                    ? 'bg-amber-500 text-slate-950'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <UserPlus className="w-3.5 h-3.5" />
                Create Account
              </button>
            </div>

            <div className="flex items-center gap-3">
              <input
                ref={fileInputRef}
                type="file"
                accept="application/json,.json"
                onChange={handleImportBackupFile}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="text-xs font-medium text-slate-300 hover:text-amber-300 flex items-center gap-1.5 transition-colors whitespace-nowrap"
              >
                <Upload className="w-3.5 h-3.5" />
                Import Backup JSON
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowTransferPaste((v) => !v);
                  setRestoreError(null);
                }}
                className="text-xs font-medium text-slate-400 hover:text-amber-300 flex items-center gap-1 transition-colors whitespace-nowrap"
              >
                <ClipboardPaste className="w-3.5 h-3.5" />
                Transfer Code
              </button>
            </div>
          </div>

          {/* Optional Paste Account Transfer Code Panel */}
          {showTransferPaste && (
            <div className="mt-4 rounded-xl bg-[#0B0F19] border border-[#23304A] p-4 space-y-2.5">
              <div className="text-xs font-semibold text-slate-200">
                Restore via Account Transfer Code
              </div>
              <textarea
                rows={2}
                value={transferCodeInput}
                onChange={(e) => setTransferCodeInput(e.target.value)}
                placeholder="Paste FOCUSOS1.... transfer code here"
                className="w-full p-2.5 rounded-lg bg-[#111622] border border-[#23304A] text-xs font-mono text-white placeholder:text-slate-500"
              />
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowTransferPaste(false);
                    setTransferCodeInput('');
                  }}
                  className="px-3 py-1.5 text-xs text-slate-400 hover:text-white"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleApplyTransferCode}
                  className="px-3.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs"
                >
                  Load Transfer Code
                </button>
              </div>
            </div>
          )}

          {restoreError && (
            <div className="mt-4 rounded-xl bg-rose-950/60 border border-rose-500/40 px-4 py-3 text-xs text-rose-200 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              {restoreError}
            </div>
          )}

          {/* ============================================================== */}
          {/* VIEW 1: LOG IN WITH EMAIL OR +91 PHONE + PASSWORD/PIN          */}
          {/* ============================================================== */}
          {mode === 'login' && (
            <div className="mt-6 space-y-5">
              {loginSuccessBanner && (
                <div className="rounded-xl bg-emerald-950/50 border border-emerald-500/40 px-4 py-3 text-xs text-emerald-200 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{loginSuccessBanner}</span>
                </div>
              )}

              {/* Saved Local Accounts Quick-Fill Row */}
              {profiles.length > 0 && (
                <div>
                  <div className="text-xs text-slate-400 mb-2">
                    Saved Accounts on This Browser (tap to fill)
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-36 overflow-y-auto pr-1">
                    {profiles.map((prof) => {
                      const currentRaw = loginMethod === 'email' ? loginEmail : loginPhone;
                      const isSelected =
                        prof.authMethod === loginMethod &&
                        ((prof.authMethod === 'email' &&
                          normalizeEmail(currentRaw) === normalizeEmail(prof.email || prof.identifier)) ||
                          (prof.authMethod === 'phone' &&
                            normalizeIndianPhone(currentRaw) ===
                              normalizeIndianPhone(prof.phone || prof.identifier)));
                      return (
                        <button
                          key={prof.id}
                          type="button"
                          onClick={() => handleQuickFillProfile(prof)}
                          className={`text-left p-2.5 rounded-xl border flex items-center gap-2.5 transition-colors ${
                            isSelected
                              ? 'bg-[#192234] border-amber-500/60'
                              : 'bg-[#0B0F19] border-[#1A2233] hover:border-[#2A354C]'
                          }`}
                        >
                          <div
                            className={`w-8 h-8 rounded-lg font-display font-bold text-xs flex items-center justify-center shrink-0 ${
                              isSelected
                                ? 'bg-amber-500 text-slate-950'
                                : 'bg-[#161E2E] text-slate-300'
                            }`}
                          >
                            {getInitials(prof.name)}
                          </div>
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-white truncate">
                              {prof.name}
                            </div>
                            <div className="text-[11px] text-slate-400 font-mono truncate">
                              {formatProfileIdentifier(prof)}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <form onSubmit={handleLoginSubmit} className="space-y-4">
                {renderMethodToggle(loginMethod, (m) => {
                  setLoginMethod(m);
                  setLoginError(null);
                })}

                {loginMethod === 'email' ? (
                  <div>
                    <label htmlFor="login-email" className="block text-xs text-slate-400 mb-1.5">
                      Email Address
                    </label>
                    <div className="relative">
                      <Mail className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        id="login-email"
                        type="email"
                        autoComplete="email"
                        value={loginEmail}
                        onChange={(e) => setLoginEmail(e.target.value)}
                        placeholder="e.g. aarav.jee2027@gmail.com"
                        className="w-full h-12 pl-10 pr-4 rounded-xl bg-[#0B0F19] border border-[#23304A] text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-500/70"
                      />
                    </div>
                  </div>
                ) : (
                  <div>
                    <label htmlFor="login-phone" className="block text-xs text-slate-400 mb-1.5">
                      10-Digit Mobile Number (India)
                    </label>
                    <div className="flex items-stretch">
                      <span className="h-12 px-3.5 rounded-l-xl bg-[#161E2E] border border-r-0 border-[#23304A] text-sm font-mono font-semibold text-amber-300 flex items-center select-none">
                        +91
                      </span>
                      <input
                        id="login-phone"
                        type="tel"
                        inputMode="numeric"
                        maxLength={10}
                        autoComplete="tel-national"
                        value={loginPhone}
                        onChange={(e) => setLoginPhone(e.target.value.replace(/\D/g, '').slice(0, 10))}
                        placeholder="9876543210"
                        className="flex-1 h-12 px-3.5 rounded-r-xl bg-[#0B0F19] border border-[#23304A] text-sm font-mono tracking-wider text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-500/70"
                      />
                    </div>
                  </div>
                )}

                <div>
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <label htmlFor="login-pin" className="text-xs text-slate-400">
                      Password or 4-Digit PIN
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setForgotMethod(loginMethod);
                        setForgotEmail(loginEmail);
                        setForgotPhone(loginPhone);
                        setForgotError(null);
                        setMode('forgot');
                      }}
                      className="text-xs font-medium text-amber-400 hover:text-amber-300 transition-colors"
                    >
                      Forgot Password / Reset PIN?
                    </button>
                  </div>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      id="login-pin"
                      type={showLoginPin ? 'text' : 'password'}
                      autoComplete="current-password"
                      value={loginPin}
                      onChange={(e) => setLoginPin(e.target.value)}
                      placeholder="Enter your password or 4-digit PIN"
                      className="w-full h-12 pl-10 pr-11 rounded-xl bg-[#0B0F19] border border-[#23304A] text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-500/70"
                    />
                    <button
                      type="button"
                      onClick={() => setShowLoginPin((v) => !v)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 w-8 h-8 flex items-center justify-center rounded-lg text-slate-400 hover:text-white"
                      aria-label={showLoginPin ? 'Hide password' : 'Show password'}
                    >
                      {showLoginPin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                {loginError && (
                  <div className="rounded-xl bg-rose-950/60 border border-rose-500/40 px-4 py-3 text-xs text-rose-200 flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{loginError}</span>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={verifying}
                  className="w-full h-12 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-semibold text-sm flex items-center justify-center gap-2 transition-colors"
                >
                  <span>{verifying ? 'Signing In...' : 'Log In to FocusOS'}</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </form>
            </div>
          )}

          {/* ============================================================== */}
          {/* VIEW 2: FORGOT PASSWORD / RESET PIN (LOCAL ₹0 RECOVERY)        */}
          {/* ============================================================== */}
          {mode === 'forgot' && (
            <form onSubmit={handleForgotSubmit} className="mt-6 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold text-white flex items-center gap-2">
                    <KeyRound className="w-4 h-4 text-amber-400" />
                    Reset Password / PIN
                  </h2>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Verify your registered Email or +91 Phone and Student Name saved on this device (₹0 local reset)
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setMode('login');
                    setForgotError(null);
                  }}
                  className="text-xs font-medium text-slate-300 hover:text-white flex items-center gap-1 whitespace-nowrap shrink-0"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  Back
                </button>
              </div>

              {renderMethodToggle(forgotMethod, (m) => {
                setForgotMethod(m);
                setForgotError(null);
              })}

              {forgotMethod === 'email' ? (
                <div>
                  <label htmlFor="forgot-email" className="block text-xs text-slate-400 mb-1.5">
                    Registered Email Address
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      id="forgot-email"
                      type="email"
                      value={forgotEmail}
                      onChange={(e) => setForgotEmail(e.target.value)}
                      placeholder="e.g. aarav.jee2027@gmail.com"
                      className="w-full h-11 pl-10 pr-4 rounded-xl bg-[#0B0F19] border border-[#23304A] text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-500/70"
                    />
                  </div>
                </div>
              ) : (
                <div>
                  <label htmlFor="forgot-phone" className="block text-xs text-slate-400 mb-1.5">
                    Registered 10-Digit Mobile Number
                  </label>
                  <div className="flex items-stretch">
                    <span className="h-11 px-3.5 rounded-l-xl bg-[#161E2E] border border-r-0 border-[#23304A] text-sm font-mono font-semibold text-amber-300 flex items-center select-none">
                      +91
                    </span>
                    <input
                      id="forgot-phone"
                      type="tel"
                      inputMode="numeric"
                      maxLength={10}
                      value={forgotPhone}
                      onChange={(e) => setForgotPhone(e.target.value.replace(/\D/g, '').slice(0, 10))}
                      placeholder="9876543210"
                      className="flex-1 h-11 px-3.5 rounded-r-xl bg-[#0B0F19] border border-[#23304A] text-sm font-mono tracking-wider text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-500/70"
                    />
                  </div>
                </div>
              )}

              <div>
                <label htmlFor="forgot-name" className="block text-xs text-slate-400 mb-1.5">
                  Confirm Your Registered Student Name
                </label>
                <input
                  id="forgot-name"
                  type="text"
                  value={forgotVerifyName}
                  onChange={(e) => setForgotVerifyName(e.target.value)}
                  placeholder="Exact student name on your local profile"
                  className="w-full h-11 px-3.5 rounded-xl bg-[#0B0F19] border border-[#23304A] text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-500/70"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="forgot-new-pin" className="block text-xs text-slate-400 mb-1.5">
                    New Password / 4-Digit PIN
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      id="forgot-new-pin"
                      type={showForgotPin ? 'text' : 'password'}
                      value={forgotNewPin}
                      onChange={(e) => setForgotNewPin(e.target.value)}
                      placeholder="Min 4 chars / digits"
                      className="w-full h-11 pl-10 pr-10 rounded-xl bg-[#0B0F19] border border-[#23304A] text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-500/70"
                    />
                    <button
                      type="button"
                      onClick={() => setShowForgotPin((v) => !v)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 flex items-center justify-center rounded-lg text-slate-400 hover:text-white"
                      aria-label={showForgotPin ? 'Hide new password' : 'Show new password'}
                    >
                      {showForgotPin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
                <div>
                  <label htmlFor="forgot-confirm-pin" className="block text-xs text-slate-400 mb-1.5">
                    Confirm New Password / PIN
                  </label>
                  <input
                    id="forgot-confirm-pin"
                    type={showForgotPin ? 'text' : 'password'}
                    value={forgotConfirmPin}
                    onChange={(e) => setForgotConfirmPin(e.target.value)}
                    placeholder="Re-enter new PIN"
                    className="w-full h-11 px-3.5 rounded-xl bg-[#0B0F19] border border-[#23304A] text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-500/70"
                  />
                </div>
              </div>

              {forgotError && (
                <div className="rounded-xl bg-rose-950/60 border border-rose-500/40 px-4 py-3 text-xs text-rose-200 flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{forgotError}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={resettingPin}
                className="w-full h-12 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-semibold text-sm flex items-center justify-center gap-2 transition-colors"
              >
                <KeyRound className="w-4 h-4" />
                <span>{resettingPin ? 'Updating PIN...' : 'Save New Password / PIN'}</span>
              </button>
            </form>
          )}

          {/* ============================================================== */}
          {/* VIEW 3: CREATE ACCOUNT WITH EMAIL OR +91 PHONE                 */}
          {/* ============================================================== */}
          {mode === 'signup' && (
            <form onSubmit={handleSignupSubmit} className="mt-6 space-y-4">
              {importedPayload && (
                <div className="rounded-xl bg-emerald-950/40 border border-emerald-500/40 px-4 py-3 text-xs text-emerald-200 flex items-center justify-between gap-2">
                  <span>
                    Backup ready from <strong>{importedPayload.sourceLabel}</strong> ({importedPayload.data.sessions.length} sessions, {importedPayload.data.tasks.length} tasks, {importedPayload.data.notePacks.length} note packs). Set a Password/PIN below to restore.
                  </span>
                  <button
                    type="button"
                    onClick={() => setImportedPayload(null)}
                    className="text-emerald-300 underline shrink-0"
                  >
                    Clear
                  </button>
                </div>
              )}

              {/* Email vs +91 Phone Toggle */}
              {renderMethodToggle(signupMethod, (m) => {
                setSignupMethod(m);
                setSignupError(null);
              })}

              {signupMethod === 'email' ? (
                <div>
                  <label htmlFor="signup-email" className="block text-xs text-slate-400 mb-1.5">
                    Email Address (unique local account key)
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      id="signup-email"
                      type="email"
                      required
                      autoComplete="email"
                      value={signupEmail}
                      onChange={(e) => setSignupEmail(e.target.value)}
                      placeholder="e.g. aarav.jee2027@gmail.com"
                      className="w-full h-11 pl-10 pr-4 rounded-xl bg-[#0B0F19] border border-[#23304A] text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-500/70"
                    />
                  </div>
                </div>
              ) : (
                <div>
                  <label htmlFor="signup-phone" className="block text-xs text-slate-400 mb-1.5">
                    10-Digit Mobile Number (India · unique local account key)
                  </label>
                  <div className="flex items-stretch">
                    <span className="h-11 px-3.5 rounded-l-xl bg-[#161E2E] border border-r-0 border-[#23304A] text-sm font-mono font-semibold text-amber-300 flex items-center select-none">
                      +91
                    </span>
                    <input
                      id="signup-phone"
                      type="tel"
                      inputMode="numeric"
                      required
                      maxLength={10}
                      autoComplete="tel-national"
                      value={signupPhone}
                      onChange={(e) => setSignupPhone(e.target.value.replace(/\D/g, '').slice(0, 10))}
                      placeholder="9876543210"
                      className="flex-1 h-11 px-3.5 rounded-r-xl bg-[#0B0F19] border border-[#23304A] text-sm font-mono tracking-wider text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-500/70"
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="signup-name" className="block text-xs text-slate-400 mb-1.5">
                    Student Name
                  </label>
                  <input
                    id="signup-name"
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Aarav Verma"
                    className="w-full h-11 px-3.5 rounded-xl bg-[#0B0F19] border border-[#23304A] text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-500/70"
                  />
                </div>

                <div>
                  <label htmlFor="signup-exam" className="block text-xs text-slate-400 mb-1.5">
                    Target Exam
                  </label>
                  <select
                    id="signup-exam"
                    value={targetExam}
                    onChange={(e) => {
                      setTargetExam(e.target.value);
                      setCustomExam('');
                    }}
                    className="w-full h-11 px-3 rounded-xl bg-[#0B0F19] border border-[#23304A] text-sm text-white"
                  >
                    {TARGET_EXAM_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="signup-goal" className="block text-xs text-slate-400 mb-1.5">
                    Target Percentile / AIR
                  </label>
                  <input
                    id="signup-goal"
                    type="text"
                    value={targetGoal}
                    onChange={(e) => setTargetGoal(e.target.value)}
                    placeholder="e.g. 99.5+ %ile / AIR < 1500"
                    className="w-full h-11 px-3.5 rounded-xl bg-[#0B0F19] border border-[#23304A] text-sm text-white placeholder:text-slate-500"
                  />
                </div>

                <div>
                  <label htmlFor="signup-hours" className="block text-xs text-slate-400 mb-1.5">
                    Daily Study Goal (Hours)
                  </label>
                  <input
                    id="signup-hours"
                    type="number"
                    min={2}
                    max={16}
                    value={dailyTargetHours}
                    onChange={(e) => setDailyTargetHours(Number(e.target.value))}
                    className="w-full h-11 px-3.5 rounded-xl bg-[#0B0F19] border border-[#23304A] text-sm font-mono tabular-nums text-white"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="signup-pin" className="block text-xs text-slate-400 mb-1.5">
                  Create Password or 4-Digit PIN (hashed locally)
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    id="signup-pin"
                    type={showSignupPin ? 'text' : 'password'}
                    required
                    minLength={4}
                    autoComplete="new-password"
                    value={signupPin}
                    onChange={(e) => setSignupPin(e.target.value)}
                    placeholder="Minimum 4 digits or characters"
                    className="w-full h-11 pl-10 pr-11 rounded-xl bg-[#0B0F19] border border-[#23304A] text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-500/70"
                  />
                  <button
                    type="button"
                    onClick={() => setShowSignupPin((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 w-8 h-8 flex items-center justify-center rounded-lg text-slate-400 hover:text-white"
                    aria-label={showSignupPin ? 'Hide password' : 'Show password'}
                  >
                    {showSignupPin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {signupError && (
                <div className="rounded-xl bg-rose-950/60 border border-rose-500/40 px-4 py-3 text-xs text-rose-200 flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{signupError}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={creating}
                className="w-full h-12 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-semibold text-sm flex items-center justify-center gap-2 transition-colors"
              >
                <span>
                  {creating
                    ? 'Creating Account...'
                    : importedPayload
                    ? 'Restore Account & Enter FocusOS'
                    : 'Create Account & Start at 0h 0m'}
                </span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </form>
          )}
        </section>
      </div>
    </div>
  );
};
