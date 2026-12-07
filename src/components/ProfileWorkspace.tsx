import React, { useRef, useState, useMemo } from 'react';
import {
  Download,
  Upload,
  CheckCircle2,
  AlertCircle,
  LogOut,
  Trash2,
  Save,
  Lock,
  Users,
  UserPlus,
  ArrowRight,
  Mail,
  Phone,
  Copy,
  Check,
  ClipboardPaste,
  Server,
  Loader2,
  RotateCcw,
} from 'lucide-react';
import { DEFAULT_LECTURE_API_URL, type AuthMethod, type FocusOSData, type StudentProfile } from '../types';
import {
  buildAccountBackupPayload,
  buildAccountId,
  buildCanonicalIdentifier,
  encodeTransferCode,
  findProfileByCredential,
  formatProfileIdentifier,
  getDateOffsetISO,
  getInitials,
  getTodayISO,
  hashSecret,
  isValidEmail,
  isValidIndianPhone,
  normalizeEmail,
  normalizeIndianPhone,
  parseBackupOrTransferInput,
} from '../utils/storage';

interface ProfileWorkspaceProps {
  profile: StudentProfile;
  allProfiles: StudentProfile[];
  data: FocusOSData;
  onUpdateProfile: (updated: StudentProfile, previousId?: string) => void;
  onSwitchProfile: (targetProfile: StudentProfile) => void;
  onImportData: (nextData: FocusOSData, importedProfileMeta?: Partial<StudentProfile>) => void;
  onResetAllData: () => void;
  onLogout: () => void;
}

function formatTotalHours(totalMinutes: number): string {
  const h = Math.floor(totalMinutes / 60);
  const m = Math.round(totalMinutes % 60);
  return `${h}h ${m}m`;
}

export const ProfileWorkspace: React.FC<ProfileWorkspaceProps> = ({
  profile,
  allProfiles,
  data,
  onUpdateProfile,
  onSwitchProfile,
  onImportData,
  onResetAllData,
  onLogout,
}) => {
  // Editable Profile Form State
  const [name, setName] = useState(profile.name);
  const [editAuthMethod, setEditAuthMethod] = useState<AuthMethod>(profile.authMethod || 'email');
  const [editEmail, setEditEmail] = useState(
    profile.authMethod === 'email' ? profile.email || profile.identifier : profile.email || ''
  );
  const [editPhone, setEditPhone] = useState(
    profile.authMethod === 'phone'
      ? profile.phone || normalizeIndianPhone(profile.identifier)
      : profile.phone || ''
  );
  const [targetExam, setTargetExam] = useState(profile.targetExam);
  const [targetGoal, setTargetGoal] = useState(profile.targetGoal);
  const [dailyTargetHours, setDailyTargetHours] = useState(profile.dailyTargetHours);
  const [newPin, setNewPin] = useState('');
  const [lectureApiUrl, setLectureApiUrl] = useState(
    profile.lectureApiUrl || DEFAULT_LECTURE_API_URL
  );
  const [testingApi, setTestingApi] = useState(false);
  const [apiTestResult, setApiTestResult] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    null
  );
  const [statusMsg, setStatusMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);

  // Account Switcher State
  const [switchingProfileId, setSwitchingProfileId] = useState<string | null>(null);
  const [switchPin, setSwitchPin] = useState('');
  const [switchError, setSwitchError] = useState<string | null>(null);

  // Transfer Code State
  const [copiedCode, setCopiedCode] = useState(false);
  const [showPasteCode, setShowPasteCode] = useState(false);
  const [pasteCodeValue, setPasteCodeValue] = useState('');

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Real Lifetime JEE Stats (strictly 0 on fresh account)
  const lifetimeStats = useMemo(() => {
    const totalMinutes = data.sessions.reduce((acc, s) => acc + s.durationMinutes, 0);
    const byDate = new Set(data.sessions.filter((s) => s.durationMinutes >= 15).map((s) => s.date));
    let streak = 0;
    for (let i = 0; i < 365; i++) {
      const iso = getDateOffsetISO(i);
      if (byDate.has(iso)) {
        streak++;
      } else if (i === 0) {
        continue;
      } else {
        break;
      }
    }

    const completedTasks = data.tasks.filter((t) => t.completed).length;
    const totalMocks = data.mockHistory.length;
    const totalFlashcards = data.notePacks.reduce((acc, n) => acc + n.flashcards.length, 0);

    return {
      totalMinutes,
      streak,
      totalSessions: data.sessions.length,
      completedTasks,
      totalMocks,
      totalFlashcards,
    };
  }, [data]);

  const otherProfiles = allProfiles.filter((p) => p.id !== profile.id);
  const approxKb = Math.max(1, Math.round((JSON.stringify(data).length * 2) / 1024));
  const formattedLoginId = formatProfileIdentifier(profile);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatusMsg(null);

    if (!name.trim()) {
      setStatusMsg({ type: 'err', text: 'Student name cannot be empty.' });
      return;
    }

    const rawCred = editAuthMethod === 'email' ? editEmail : editPhone;
    if (editAuthMethod === 'email') {
      if (!isValidEmail(rawCred)) {
        setStatusMsg({ type: 'err', text: 'Enter a valid email address.' });
        return;
      }
    } else {
      if (!isValidIndianPhone(rawCred)) {
        setStatusMsg({ type: 'err', text: 'Enter a valid 10-digit Indian mobile number (starting with 6–9).' });
        return;
      }
    }

    // Prevent colliding with another saved local account
    const conflict = findProfileByCredential(otherProfiles, editAuthMethod, rawCred);
    if (conflict) {
      setStatusMsg({
        type: 'err',
        text: `Another account on this browser already uses this ${editAuthMethod === 'email' ? 'email' : '+91 phone number'}.`,
      });
      return;
    }

    if (newPin.trim() && newPin.trim().length < 4) {
      setStatusMsg({ type: 'err', text: 'New PIN / password must be at least 4 characters.' });
      return;
    }

    const cleanedApiUrl = lectureApiUrl.trim().replace(/\/+$/, '') || DEFAULT_LECTURE_API_URL;
    try {
      const parsedApi = new URL(cleanedApiUrl);
      if (parsedApi.protocol !== 'https:') {
        setStatusMsg({
          type: 'err',
          text: 'YouTube Lecture API URL must start with https:// (e.g. https://jee-lecture-api.onrender.com).',
        });
        return;
      }
    } catch {
      setStatusMsg({
        type: 'err',
        text: 'Enter a valid YouTube Lecture API URL (e.g. https://jee-lecture-api.onrender.com).',
      });
      return;
    }

    const nextId = buildAccountId(editAuthMethod, rawCred);
    const nextIdentifier = buildCanonicalIdentifier(editAuthMethod, rawCred);
    const nextPinHash = newPin.trim() ? await hashSecret(newPin) : profile.pinHash;

    const updated: StudentProfile = {
      ...profile,
      id: nextId,
      authMethod: editAuthMethod,
      identifier: nextIdentifier,
      email: editAuthMethod === 'email' ? normalizeEmail(rawCred) : undefined,
      phone: editAuthMethod === 'phone' ? normalizeIndianPhone(rawCred) : undefined,
      name: name.trim(),
      targetExam: targetExam.trim() || 'JEE 2027 (Main & Adv)',
      targetGoal: targetGoal.trim() || '99+ %ile',
      dailyTargetHours: Math.min(16, Math.max(2, Number(dailyTargetHours) || 8)),
      pinHash: nextPinHash,
      lectureApiUrl: cleanedApiUrl,
    };

    setLectureApiUrl(cleanedApiUrl);
    onUpdateProfile(updated, profile.id);
    setNewPin('');
    setStatusMsg({
      type: 'ok',
      text:
        nextId !== profile.id
          ? 'Profile updated and local study vault migrated to your new login key.'
          : 'Student profile & Lecture API URL saved.',
    });
  };

  const handleTestLectureApi = async () => {
    const targetUrl = lectureApiUrl.trim().replace(/\/+$/, '') || DEFAULT_LECTURE_API_URL;
    setTestingApi(true);
    setApiTestResult(null);
    try {
      const res = await fetch('/api/ai/lecture-api-health', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lectureApiUrl: targetUrl }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        latencyMs?: number;
        message?: string;
        error?: string;
      };
      if (res.ok && json.ok) {
        const secs = json.latencyMs ? `${(json.latencyMs / 1000).toFixed(1)}s` : '';
        setApiTestResult({
          type: 'ok',
          text: `Connected (${secs}) · ${json.message || 'Server is live'}`,
        });
      } else {
        setApiTestResult({
          type: 'err',
          text: json.error || json.message || 'Lecture API did not respond.',
        });
      }
    } catch (err) {
      setApiTestResult({
        type: 'err',
        text: err instanceof Error ? err.message : 'Could not reach Lecture API.',
      });
    } finally {
      setTestingApi(false);
    }
  };

  const handleUnlockAndSwitch = async (e: React.FormEvent) => {
    e.preventDefault();
    const target = otherProfiles.find((p) => p.id === switchingProfileId);
    if (!target) return;
    const hashed = await hashSecret(switchPin);
    if (hashed !== target.pinHash) {
      setSwitchError('Incorrect password or PIN.');
      return;
    }
    setSwitchingProfileId(null);
    setSwitchPin('');
    setSwitchError(null);
    onSwitchProfile(target);
  };

  const handleExportAccountFile = () => {
    const payload = buildAccountBackupPayload(profile, data);
    const slug =
      profile.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'student';
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `jee-focusos-account-${slug}-${getTodayISO()}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setStatusMsg({ type: 'ok', text: `Downloaded Account Backup File (JSON) for ${profile.name}.` });
  };

  const handleImportAccountFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const { data: restoredData, profileMeta } = parseBackupOrTransferInput(
        text,
        profile.dailyTargetHours
      );
      onImportData(restoredData, profileMeta);
      setStatusMsg({
        type: 'ok',
        text: `Restored Account Backup (${restoredData.sessions.length} sessions, ${restoredData.tasks.length} tasks, ${restoredData.notePacks.length} note packs).`,
      });
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Could not parse Account Backup JSON file.',
      });
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleCopyTransferCode = async () => {
    try {
      const payload = buildAccountBackupPayload(profile, data);
      const code = encodeTransferCode(payload);
      await navigator.clipboard.writeText(code);
      setCopiedCode(true);
      setStatusMsg({
        type: 'ok',
        text: 'Account Transfer Code copied! Paste it on any device or browser to restore your exact account.',
      });
      setTimeout(() => setCopiedCode(false), 2500);
    } catch {
      setStatusMsg({
        type: 'err',
        text: 'Clipboard blocked — use Export Account Backup File (JSON) instead.',
      });
    }
  };

  const handleRestoreTransferCode = () => {
    if (!pasteCodeValue.trim()) {
      setStatusMsg({ type: 'err', text: 'Paste an Account Transfer Code first.' });
      return;
    }
    try {
      const { data: restoredData, profileMeta } = parseBackupOrTransferInput(
        pasteCodeValue,
        profile.dailyTargetHours
      );
      onImportData(restoredData, profileMeta);
      setPasteCodeValue('');
      setShowPasteCode(false);
      setStatusMsg({
        type: 'ok',
        text: `Restored from Account Transfer Code (${restoredData.sessions.length} sessions, ${restoredData.notePacks.length} note packs).`,
      });
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Invalid Account Transfer Code.',
      });
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Profile Identity Banner */}
      <section className="rounded-2xl bg-[#111622] border border-[#1E2638] p-5 sm:p-6 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4 min-w-0">
          <div className="w-14 h-14 rounded-2xl bg-amber-500 text-slate-950 font-display font-bold text-xl flex items-center justify-center shrink-0">
            {getInitials(profile.name)}
          </div>
          <div className="min-w-0">
            <h1 className="text-xl font-bold text-white truncate">{profile.name}</h1>
            <div className="text-xs sm:text-sm text-sky-300 font-mono flex items-center gap-1.5 mt-0.5 truncate">
              {profile.authMethod === 'phone' ? (
                <Phone className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              ) : (
                <Mail className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              )}
              <span className="truncate">{formattedLoginId}</span>
            </div>
            <div className="text-xs text-slate-400 flex flex-wrap items-center gap-x-2 mt-1">
              <span>{profile.targetExam}</span>
              <span aria-hidden="true">·</span>
              <span className="text-amber-300">{profile.targetGoal}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">{profile.dailyTargetHours}h daily target</span>
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={onLogout}
          className="min-h-[44px] px-4 rounded-xl bg-[#0B0F19] hover:bg-rose-950/40 border border-[#23304A] hover:border-rose-500/40 text-xs sm:text-sm font-medium text-slate-200 hover:text-rose-200 flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
        >
          <LogOut className="w-4 h-4" />
          Log Out / Switch
        </button>
      </section>

      {statusMsg && (
        <div
          className={`rounded-xl px-4 py-3 text-xs flex items-center gap-2 border ${
            statusMsg.type === 'ok'
              ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-200'
              : 'bg-rose-950/50 border-rose-500/40 text-rose-200'
          }`}
        >
          {statusMsg.type === 'ok' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0" />
          )}
          <span>{statusMsg.text}</span>
        </div>
      )}

      {/* Lifetime JEE Stats Row */}
      <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className="rounded-2xl bg-[#111622] border border-[#1E2638] p-4">
          <div className="text-xs text-slate-400">Lifetime Focus</div>
          <div className="text-xl font-bold font-mono tabular-nums text-white mt-1">
            {formatTotalHours(lifetimeStats.totalMinutes)}
          </div>
        </div>
        <div className="rounded-2xl bg-[#111622] border border-[#1E2638] p-4">
          <div className="text-xs text-slate-400">Current Streak</div>
          <div className="text-xl font-bold font-mono tabular-nums text-amber-300 mt-1">
            {lifetimeStats.streak}d
          </div>
        </div>
        <div className="rounded-2xl bg-[#111622] border border-[#1E2638] p-4">
          <div className="text-xs text-slate-400">Sessions</div>
          <div className="text-xl font-bold font-mono tabular-nums text-white mt-1">
            {lifetimeStats.totalSessions}
          </div>
        </div>
        <div className="rounded-2xl bg-[#111622] border border-[#1E2638] p-4">
          <div className="text-xs text-slate-400">Tasks Done</div>
          <div className="text-xl font-bold font-mono tabular-nums text-white mt-1">
            {lifetimeStats.completedTasks}
          </div>
        </div>
        <div className="rounded-2xl bg-[#111622] border border-[#1E2638] p-4">
          <div className="text-xs text-slate-400">CBT Mocks</div>
          <div className="text-xl font-bold font-mono tabular-nums text-white mt-1">
            {lifetimeStats.totalMocks}
          </div>
        </div>
        <div className="rounded-2xl bg-[#111622] border border-[#1E2638] p-4">
          <div className="text-xs text-slate-400">Flashcards</div>
          <div className="text-xl font-bold font-mono tabular-nums text-white mt-1">
            {lifetimeStats.totalFlashcards}
          </div>
        </div>
      </section>

      {/* Main 2-Column Profile Controls */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Edit Student Profile */}
        <section className="lg:col-span-7 rounded-2xl bg-[#111622] border border-[#1E2638] p-5 sm:p-6">
          <h2 className="text-base font-semibold text-white">Edit Student Profile</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Update your login Email or +91 Phone, JEE target, daily goal hours, or PIN
          </p>

          <form onSubmit={handleSaveProfile} className="mt-5 space-y-4">
            {/* Login Credential Editor (Email or +91 Phone) */}
            <div className="rounded-xl bg-[#0B0F19] border border-[#1E2638] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-300">Login Method &amp; Account Key</span>
                <div className="inline-flex items-center p-0.5 rounded-lg bg-[#111622] border border-[#23304A]">
                  <button
                    type="button"
                    onClick={() => setEditAuthMethod('email')}
                    className={`px-3 py-1.5 rounded-md text-xs font-semibold flex items-center gap-1 transition-colors ${
                      editAuthMethod === 'email'
                        ? 'bg-amber-500 text-slate-950'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Mail className="w-3 h-3" />
                    Email
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditAuthMethod('phone')}
                    className={`px-3 py-1.5 rounded-md text-xs font-semibold flex items-center gap-1 transition-colors ${
                      editAuthMethod === 'phone'
                        ? 'bg-amber-500 text-slate-950'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Phone className="w-3 h-3" />
                    Phone (+91)
                  </button>
                </div>
              </div>

              {editAuthMethod === 'email' ? (
                <div className="relative">
                  <Mail className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="email"
                    value={editEmail}
                    onChange={(e) => setEditEmail(e.target.value)}
                    placeholder="e.g. aarav@gmail.com"
                    className="w-full h-11 pl-10 pr-3.5 rounded-xl bg-[#111622] border border-[#23304A] text-sm text-white placeholder:text-slate-500"
                  />
                </div>
              ) : (
                <div className="flex items-stretch">
                  <span className="h-11 px-3.5 rounded-l-xl bg-[#161E2E] border border-r-0 border-[#23304A] text-sm font-mono font-semibold text-amber-300 flex items-center select-none">
                    +91
                  </span>
                  <input
                    type="tel"
                    inputMode="numeric"
                    maxLength={10}
                    value={editPhone}
                    onChange={(e) => setEditPhone(e.target.value.replace(/\D/g, '').slice(0, 10))}
                    placeholder="9876543210"
                    className="flex-1 h-11 px-3.5 rounded-r-xl bg-[#111622] border border-[#23304A] text-sm font-mono tracking-wider text-white placeholder:text-slate-500"
                  />
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs text-slate-400 mb-1.5">Student Name</label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full h-11 px-3.5 rounded-xl bg-[#0B0F19] border border-[#23304A] text-sm text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1.5">Target Exam</label>
                <input
                  type="text"
                  value={targetExam}
                  onChange={(e) => setTargetExam(e.target.value)}
                  placeholder="e.g. JEE 2027 (Main & Adv)"
                  className="w-full h-11 px-3.5 rounded-xl bg-[#0B0F19] border border-[#23304A] text-sm text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1.5">Target Percentile / AIR</label>
                <input
                  type="text"
                  value={targetGoal}
                  onChange={(e) => setTargetGoal(e.target.value)}
                  placeholder="e.g. 99.5+ %ile / AIR < 1500"
                  className="w-full h-11 px-3.5 rounded-xl bg-[#0B0F19] border border-[#23304A] text-sm text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1.5">Daily Study Goal (Hours)</label>
                <input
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
              <label className="block text-xs text-slate-400 mb-1.5">
                Change Password / 4-Digit PIN (leave blank to keep current)
              </label>
              <input
                type="password"
                value={newPin}
                onChange={(e) => setNewPin(e.target.value)}
                placeholder="Optional new password or 4-digit PIN"
                className="w-full h-11 px-3.5 rounded-xl bg-[#0B0F19] border border-[#23304A] text-sm text-white placeholder:text-slate-500"
              />
            </div>

            {/* Personal YouTube Lecture API URL (Render / Custom Backend) */}
            <div className="rounded-xl bg-[#0B0F19] border border-[#1E2638] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label
                  htmlFor="profile-lecture-api-url"
                  className="text-xs font-semibold text-slate-200 flex items-center gap-1.5"
                >
                  <Server className="w-3.5 h-3.5 text-amber-400" />
                  YouTube Lecture API URL (Studio)
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setLectureApiUrl(DEFAULT_LECTURE_API_URL);
                    setApiTestResult(null);
                  }}
                  className="text-[11px] text-slate-400 hover:text-amber-300 inline-flex items-center gap-1"
                >
                  <RotateCcw className="w-3 h-3" />
                  Reset Default
                </button>
              </div>

              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  id="profile-lecture-api-url"
                  type="url"
                  value={lectureApiUrl}
                  onChange={(e) => {
                    setLectureApiUrl(e.target.value);
                    setApiTestResult(null);
                  }}
                  placeholder={DEFAULT_LECTURE_API_URL}
                  className="flex-1 h-11 px-3.5 rounded-xl bg-[#111622] border border-[#23304A] text-xs sm:text-sm font-mono text-white placeholder:text-slate-500"
                />
                <button
                  type="button"
                  disabled={testingApi}
                  onClick={handleTestLectureApi}
                  className="h-11 px-3.5 rounded-xl bg-[#192234] hover:bg-[#23304A] border border-[#2D3D5C] disabled:opacity-50 text-xs font-semibold text-amber-200 inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
                >
                  {testingApi ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Waking...
                    </>
                  ) : (
                    'Wake & Test'
                  )}
                </button>
              </div>

              <p className="text-[11px] text-slate-400 leading-relaxed">
                AI Note Studio calls <span className="font-mono text-slate-300">/transcript?url=...</span> first (90s wake-up timeout) and automatically falls back to <span className="font-mono text-slate-300">/audio?url=...</span> (3-min timeout) when captions are missing.
              </p>

              {apiTestResult && (
                <div
                  className={`rounded-lg px-3 py-2 text-xs flex items-center gap-2 border ${
                    apiTestResult.type === 'ok'
                      ? 'bg-emerald-950/40 border-emerald-500/35 text-emerald-200'
                      : 'bg-rose-950/45 border-rose-500/35 text-rose-200'
                  }`}
                >
                  {apiTestResult.type === 'ok' ? (
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span className="truncate">{apiTestResult.text}</span>
                </div>
              )}
            </div>

            <button
              type="submit"
              className="min-h-[46px] px-5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-sm inline-flex items-center gap-2 transition-colors"
            >
              <Save className="w-4 h-4" />
              Save Profile Changes
            </button>
          </form>
        </section>

        {/* Right: Switch Accounts + Account Backup File (JSON) & Transfer Code + Reset */}
        <div className="lg:col-span-5 space-y-6">
          {/* Switch Local Account */}
          <section className="rounded-2xl bg-[#111622] border border-[#1E2638] p-5 sm:p-6 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-white">Local Accounts</h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Isolated storage per unique Email or +91 Phone key
                </p>
              </div>
              <Users className="w-4 h-4 text-amber-400 shrink-0" />
            </div>

            {otherProfiles.length > 0 ? (
              <div className="space-y-2">
                {otherProfiles.map((other) => {
                  const isUnlocking = switchingProfileId === other.id;
                  return (
                    <div
                      key={other.id}
                      className="rounded-xl bg-[#0B0F19] border border-[#1A2233] p-3.5 space-y-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className="w-8 h-8 rounded-lg bg-[#192234] text-slate-200 font-display font-bold text-xs flex items-center justify-center shrink-0">
                            {getInitials(other.name)}
                          </div>
                          <div className="min-w-0">
                            <div className="text-sm font-medium text-white truncate">{other.name}</div>
                            <div className="text-[11px] text-slate-400 font-mono truncate">
                              {formatProfileIdentifier(other)}
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setSwitchingProfileId(isUnlocking ? null : other.id);
                            setSwitchPin('');
                            setSwitchError(null);
                          }}
                          className="px-3 py-1.5 rounded-lg bg-[#192234] hover:bg-[#23304A] text-xs font-medium text-amber-300 whitespace-nowrap shrink-0"
                        >
                          {isUnlocking ? 'Cancel' : 'Switch'}
                        </button>
                      </div>

                      {isUnlocking && (
                        <form onSubmit={handleUnlockAndSwitch} className="space-y-2 pt-2 border-t border-[#1A2233]">
                          <div className="flex items-center gap-2">
                            <div className="relative flex-1">
                              <Lock className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                              <input
                                type="password"
                                value={switchPin}
                                onChange={(e) => setSwitchPin(e.target.value)}
                                placeholder={`Password / PIN for ${other.name}`}
                                className="w-full h-10 pl-8 pr-3 rounded-lg bg-[#111622] border border-[#23304A] text-xs text-white"
                              />
                            </div>
                            <button
                              type="submit"
                              className="h-10 px-3.5 rounded-lg bg-amber-500 text-slate-950 font-semibold text-xs flex items-center gap-1 whitespace-nowrap"
                            >
                              Unlock
                              <ArrowRight className="w-3.5 h-3.5" />
                            </button>
                          </div>
                          {switchError && <div className="text-[11px] text-rose-300">{switchError}</div>}
                        </form>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs text-slate-400">
                Only 1 account is saved on this browser. Log out to sign up with another Email or +91 Phone.
              </p>
            )}

            <button
              type="button"
              onClick={onLogout}
              className="w-full min-h-[42px] px-4 rounded-xl bg-[#0B0F19] hover:bg-[#192234] border border-[#23304A] text-xs font-medium text-slate-200 flex items-center justify-center gap-2 transition-colors"
            >
              <UserPlus className="w-3.5 h-3.5 text-amber-400" />
              Add New Student Account
            </button>
          </section>

          {/* Account Backup File (JSON), Transfer Code & Reset All Data */}
          <section className="rounded-2xl bg-[#111622] border border-[#1E2638] p-5 sm:p-6 space-y-4">
            <div>
              <h2 className="text-base font-semibold text-white">Account Backup File (JSON)</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Stored locally under your account key (~{approxKb} KB used · ₹0 cost)
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={handleExportAccountFile}
                className="min-h-[44px] px-4 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
              >
                <Download className="w-4 h-4" />
                Export Backup JSON
              </button>

              <input
                ref={fileInputRef}
                type="file"
                accept="application/json,.json"
                onChange={handleImportAccountFile}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="min-h-[44px] px-4 rounded-xl bg-[#192234] hover:bg-[#23304A] border border-[#2B3750] text-slate-100 font-semibold text-xs flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
              >
                <Upload className="w-4 h-4" />
                Import Backup JSON
              </button>
            </div>

            {/* Account Transfer Code (Copy / Paste between browsers/devices) */}
            <div className="rounded-xl bg-[#0B0F19] border border-[#1E2638] p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-semibold text-slate-200">Account Transfer Code</div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleCopyTransferCode}
                    className="px-2.5 py-1.5 rounded-lg bg-[#192234] hover:bg-[#23304A] text-[11px] font-medium text-amber-300 flex items-center gap-1 transition-colors whitespace-nowrap"
                  >
                    {copiedCode ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedCode ? 'Copied' : 'Copy Code'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowPasteCode((v) => !v)}
                    className="px-2.5 py-1.5 rounded-lg bg-[#192234] hover:bg-[#23304A] text-[11px] font-medium text-slate-200 flex items-center gap-1 transition-colors whitespace-nowrap"
                  >
                    <ClipboardPaste className="w-3.5 h-3.5" />
                    Paste Code
                  </button>
                </div>
              </div>
              <p className="text-[11px] text-slate-400">
                Copy a single text code to move your sessions, 3-mode notes, flashcards &amp; mistakes to another device without a server.
              </p>

              {showPasteCode && (
                <div className="space-y-2 pt-1">
                  <textarea
                    rows={2}
                    value={pasteCodeValue}
                    onChange={(e) => setPasteCodeValue(e.target.value)}
                    placeholder="Paste FOCUSOS1.... transfer code here"
                    className="w-full p-2.5 rounded-lg bg-[#111622] border border-[#23304A] text-xs font-mono text-white placeholder:text-slate-500"
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setShowPasteCode(false);
                        setPasteCodeValue('');
                      }}
                      className="px-3 py-1 text-xs text-slate-400 hover:text-white"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={handleRestoreTransferCode}
                      className="px-3.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs"
                    >
                      Restore Code
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Reset All Data */}
            <div className="rounded-xl bg-rose-950/20 border border-rose-500/30 p-4 space-y-3">
              <div>
                <div className="text-xs font-semibold text-rose-300">Reset All Data</div>
                <p className="text-xs text-slate-400 mt-0.5">
                  Wipes all sessions, tasks, roadmap, notes, flashcards, and mistakes for {profile.name} back to 0.
                </p>
              </div>
              {!confirmReset ? (
                <button
                  type="button"
                  onClick={() => setConfirmReset(true)}
                  className="min-h-[40px] px-4 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-xs font-semibold text-rose-200 inline-flex items-center gap-1.5"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Reset All Data
                </button>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-rose-200">Wipe everything to 0?</span>
                  <button
                    type="button"
                    onClick={() => {
                      onResetAllData();
                      setConfirmReset(false);
                      setStatusMsg({ type: 'ok', text: 'All stats and records wiped back to 0.' });
                    }}
                    className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold"
                  >
                    Yes, Wipe Everything
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmReset(false)}
                    className="px-3 py-1.5 rounded-lg text-xs text-slate-300 hover:text-white"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
