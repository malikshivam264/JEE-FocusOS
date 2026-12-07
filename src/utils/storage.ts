import type { AuthMethod, FocusOSData, ProfileBackupPayload, StudentProfile } from '../types';

export const PROFILES_KEY = 'jee_focusos_profiles_v2';
export const ACTIVE_PROFILE_KEY = 'jee_focusos_active_profile_v2';
const LEGACY_DEMO_KEY = 'jee_focusos_v1';

// --- Email & +91 Indian Phone Validation / Normalization ---

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isValidEmail(raw: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(normalizeEmail(raw));
}

/**
 * Extracts a clean 10-digit Indian mobile number from inputs like
 * "9876543210", "+91 98765 43210", "09876543210", or "919876543210".
 */
export function normalizeIndianPhone(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) {
    return digits.slice(2);
  }
  if (digits.length === 11 && digits.startsWith('0')) {
    return digits.slice(1);
  }
  return digits.slice(0, 10);
}

export function isValidIndianPhone(raw: string): boolean {
  const tenDigits = normalizeIndianPhone(raw);
  return /^[6-9]\d{9}$/.test(tenDigits);
}

export function formatIndianPhoneDisplay(rawOrTenDigits: string): string {
  const digits = normalizeIndianPhone(rawOrTenDigits);
  if (digits.length !== 10) return rawOrTenDigits;
  return `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`;
}

export function formatProfileIdentifier(profile: Pick<StudentProfile, 'authMethod' | 'identifier' | 'email' | 'phone'>): string {
  if (profile.authMethod === 'phone') {
    const digits = profile.phone || normalizeIndianPhone(profile.identifier);
    return digits.length === 10 ? formatIndianPhoneDisplay(digits) : profile.identifier;
  }
  return profile.email || profile.identifier;
}

/**
 * Builds a deterministic, isolated localStorage account key directly from the student's
 * unique Email Address or +91 Phone Number so multiple accounts on the same device never mix data.
 */
export function buildAccountId(authMethod: AuthMethod, rawInput: string): string {
  if (authMethod === 'phone') {
    const tenDigits = normalizeIndianPhone(rawInput);
    return `phone_+91${tenDigits}`;
  }
  const email = normalizeEmail(rawInput);
  return `email_${email}`;
}

export function buildCanonicalIdentifier(authMethod: AuthMethod, rawInput: string): string {
  if (authMethod === 'phone') {
    return `+91${normalizeIndianPhone(rawInput)}`;
  }
  return normalizeEmail(rawInput);
}

export function findProfileByCredential(
  profiles: StudentProfile[],
  authMethod: AuthMethod,
  rawInput: string
): StudentProfile | undefined {
  const targetId = buildAccountId(authMethod, rawInput);
  const targetIdentifier = buildCanonicalIdentifier(authMethod, rawInput);
  return profiles.find((p) => {
    if (p.id === targetId) return true;
    if (p.authMethod === authMethod && p.identifier.toLowerCase() === targetIdentifier.toLowerCase()) {
      return true;
    }
    if (authMethod === 'email' && p.email && normalizeEmail(p.email) === normalizeEmail(rawInput)) {
      return true;
    }
    if (authMethod === 'phone' && p.phone && normalizeIndianPhone(p.phone) === normalizeIndianPhone(rawInput)) {
      return true;
    }
    return false;
  });
}

// --- Per-Account Isolated Storage Keys ---

export function getProfileDataKey(profileId: string): string {
  return `jee_focusos_data_${profileId}`;
}

export function getProfileChatKey(profileId: string): string {
  return `jee_focusos_chat_${profileId}`;
}

export function getTodayISO(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getDateOffsetISO(daysAgo: number): string {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function getFutureDateISO(daysAhead: number): string {
  const d = new Date();
  d.setDate(d.getDate() + daysAhead);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Strictly empty initial state for every new student profile (0h 0m, 0 streak, empty lists).
 */
export function createEmptyFocusOSData(dailyTargetHours = 8): FocusOSData {
  return {
    version: 3,
    dailyTargetHours,
    sessions: [],
    tasks: [],
    roadmap: null,
    notePacks: [],
    mistakes: [],
    mockHistory: [],
    doubts: [],
  };
}

/**
 * Hashes a 4-digit PIN or password locally using Web Crypto SHA-256 (with safe fallback).
 */
export async function hashSecret(secret: string): Promise<string> {
  const normalized = secret.trim();
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const data = new TextEncoder().encode(`jee-focusos::${normalized}`);
      const digest = await crypto.subtle.digest('SHA-256', data);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {
    // Fallback below if crypto.subtle unavailable in non-secure context
  }
  let h = 2166136261;
  const input = `jee-focusos::${normalized}`;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `fnv-${(h >>> 0).toString(16)}`;
}

export function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'ST';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function hydrateProfile(raw: Partial<StudentProfile>): StudentProfile | null {
  if (!raw || typeof raw.id !== 'string' || typeof raw.name !== 'string') return null;
  const authMethod: AuthMethod = raw.authMethod === 'phone' ? 'phone' : 'email';
  const fallbackSlug =
    raw.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '.')
      .replace(/^\.|\.$/g, '') || 'student';
  const identifier =
    typeof raw.identifier === 'string' && raw.identifier.trim()
      ? raw.identifier.trim()
      : raw.phone
      ? `+91${normalizeIndianPhone(raw.phone)}`
      : raw.email
      ? normalizeEmail(raw.email)
      : `${fallbackSlug}@local.focusos`;

  return {
    id: raw.id,
    authMethod,
    identifier,
    email: authMethod === 'email' ? normalizeEmail(raw.email || identifier) : raw.email,
    phone: authMethod === 'phone' ? normalizeIndianPhone(raw.phone || identifier) : raw.phone,
    name: raw.name,
    targetExam: raw.targetExam || 'JEE 2027 (Main & Adv)',
    targetGoal: raw.targetGoal || '99+ %ile',
    dailyTargetHours: typeof raw.dailyTargetHours === 'number' ? raw.dailyTargetHours : 8,
    pinHash: typeof raw.pinHash === 'string' ? raw.pinHash : '',
    createdAt: raw.createdAt || new Date().toISOString(),
  };
}

export function loadProfiles(): StudentProfile[] {
  try {
    if (localStorage.getItem(LEGACY_DEMO_KEY)) {
      localStorage.removeItem(LEGACY_DEMO_KEY);
    }
    const raw = localStorage.getItem(PROFILES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) => hydrateProfile(item as Partial<StudentProfile>))
      .filter((p): p is StudentProfile => p !== null);
  } catch {
    return [];
  }
}

export function saveProfiles(profiles: StudentProfile[]): void {
  try {
    localStorage.setItem(PROFILES_KEY, JSON.stringify(profiles));
  } catch (err) {
    console.warn('Could not save profiles:', err);
  }
}

export function loadActiveProfileId(): string | null {
  try {
    return localStorage.getItem(ACTIVE_PROFILE_KEY);
  } catch {
    return null;
  }
}

export function saveActiveProfileId(profileId: string | null): void {
  try {
    if (profileId) {
      localStorage.setItem(ACTIVE_PROFILE_KEY, profileId);
    } else {
      localStorage.removeItem(ACTIVE_PROFILE_KEY);
    }
  } catch (err) {
    console.warn('Could not persist active profile id:', err);
  }
}

export function loadProfileData(profileId: string, defaultTargetHours = 8): FocusOSData {
  try {
    const raw = localStorage.getItem(getProfileDataKey(profileId));
    if (!raw) {
      const empty = createEmptyFocusOSData(defaultTargetHours);
      localStorage.setItem(getProfileDataKey(profileId), JSON.stringify(empty));
      return empty;
    }
    const parsed = JSON.parse(raw) as Partial<FocusOSData>;
    return {
      version: 3,
      dailyTargetHours:
        typeof parsed.dailyTargetHours === 'number' ? parsed.dailyTargetHours : defaultTargetHours,
      sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
      tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
      roadmap: parsed.roadmap ?? null,
      notePacks: Array.isArray(parsed.notePacks) ? parsed.notePacks : [],
      mistakes: Array.isArray(parsed.mistakes) ? parsed.mistakes : [],
      mockHistory: Array.isArray(parsed.mockHistory) ? parsed.mockHistory : [],
      doubts: Array.isArray(parsed.doubts) ? parsed.doubts : [],
    };
  } catch {
    return createEmptyFocusOSData(defaultTargetHours);
  }
}

export function saveProfileData(profileId: string, data: FocusOSData): void {
  try {
    localStorage.setItem(getProfileDataKey(profileId), JSON.stringify(data));
  } catch (err) {
    console.warn('Could not save profile data:', err);
  }
}

/**
 * Safely migrates a student's isolated study data and AI chat history when they update
 * their Email or Phone Number identifier.
 */
export function migrateProfileStorageKey(oldId: string, newId: string, data: FocusOSData): void {
  if (oldId === newId) return;
  try {
    saveProfileData(newId, data);
    const existingChat = localStorage.getItem(getProfileChatKey(oldId));
    if (existingChat) {
      localStorage.setItem(getProfileChatKey(newId), existingChat);
    }
    localStorage.removeItem(getProfileDataKey(oldId));
    localStorage.removeItem(getProfileChatKey(oldId));
  } catch (err) {
    console.warn('Could not migrate profile storage key:', err);
  }
}

export function clearProfileChat(profileId: string): void {
  try {
    localStorage.removeItem(getProfileChatKey(profileId));
  } catch {
    // ignore
  }
}

// --- Account Backup JSON & Transfer Code Helpers ---

export function buildAccountBackupPayload(
  profile: StudentProfile,
  data: FocusOSData
): ProfileBackupPayload {
  return {
    format: 'jee-focusos-account-backup',
    version: 3,
    exportedAt: new Date().toISOString(),
    profile: {
      id: profile.id,
      authMethod: profile.authMethod,
      identifier: profile.identifier,
      email: profile.email,
      phone: profile.phone,
      name: profile.name,
      targetExam: profile.targetExam,
      targetGoal: profile.targetGoal,
      dailyTargetHours: profile.dailyTargetHours,
      createdAt: profile.createdAt,
    },
    data,
  };
}

export function encodeTransferCode(payload: ProfileBackupPayload): string {
  const json = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(json);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return `FOCUSOS1.${btoa(binary)}`;
}

export function parseBackupOrTransferInput(
  rawText: string,
  fallbackTargetHours = 8
): {
  data: FocusOSData;
  profileMeta?: Partial<Omit<StudentProfile, 'pinHash'>>;
} {
  let jsonStr = rawText.trim();
  if (jsonStr.startsWith('FOCUSOS1.')) {
    const b64 = jsonStr.slice('FOCUSOS1.'.length).replace(/\s+/g, '');
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    jsonStr = new TextDecoder().decode(bytes);
  }

  const parsed = JSON.parse(jsonStr) as Partial<ProfileBackupPayload> & Partial<FocusOSData>;

  if (
    (parsed.format === 'jee-focusos-account-backup' ||
      parsed.format === 'jee-focusos-profile-backup') &&
    parsed.data
  ) {
    const data: FocusOSData = {
      version: 3,
      dailyTargetHours: parsed.data.dailyTargetHours ?? fallbackTargetHours,
      sessions: Array.isArray(parsed.data.sessions) ? parsed.data.sessions : [],
      tasks: Array.isArray(parsed.data.tasks) ? parsed.data.tasks : [],
      roadmap: parsed.data.roadmap ?? null,
      notePacks: Array.isArray(parsed.data.notePacks) ? parsed.data.notePacks : [],
      mistakes: Array.isArray(parsed.data.mistakes) ? parsed.data.mistakes : [],
      mockHistory: Array.isArray(parsed.data.mockHistory) ? parsed.data.mockHistory : [],
      doubts: Array.isArray(parsed.data.doubts) ? parsed.data.doubts : [],
    };
    return { data, profileMeta: parsed.profile };
  }

  if (Array.isArray(parsed.sessions)) {
    const data: FocusOSData = {
      version: 3,
      dailyTargetHours:
        typeof parsed.dailyTargetHours === 'number'
          ? parsed.dailyTargetHours
          : fallbackTargetHours,
      sessions: parsed.sessions,
      tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
      roadmap: parsed.roadmap ?? null,
      notePacks: Array.isArray(parsed.notePacks) ? parsed.notePacks : [],
      mistakes: Array.isArray(parsed.mistakes) ? parsed.mistakes : [],
      mockHistory: Array.isArray(parsed.mockHistory) ? parsed.mockHistory : [],
      doubts: Array.isArray(parsed.doubts) ? parsed.doubts : [],
    };
    return { data };
  }

  throw new Error('Invalid JEE FocusOS Account Backup file or Transfer Code.');
}
