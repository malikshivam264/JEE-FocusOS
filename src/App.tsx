/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useCallback } from 'react';
import {
  Timer,
  ListTodo,
  BookOpen,
  ClipboardCheck,
  UserCircle2,
} from 'lucide-react';
import {
  DEFAULT_LECTURE_API_URL,
  type FocusOSData,
  type StudentProfile,
  type WorkspaceId,
  type StudySession,
  type StudyTask,
  type Subject,
  type SyllabusRoadmap,
  type NotePack,
  type MistakeItem,
  type MockHistoryItem,
  type DoubtSolution,
} from './types';
import {
  loadProfiles,
  saveProfiles,
  loadActiveProfileId,
  saveActiveProfileId,
  loadProfileData,
  saveProfileData,
  migrateProfileStorageKey,
  createEmptyFocusOSData,
  clearProfileChat,
  getInitials,
  getTodayISO,
} from './utils/storage';
import { AuthScreen } from './components/AuthScreen';
import { ProfileWorkspace } from './components/ProfileWorkspace';
import { FocusWorkspace } from './components/FocusWorkspace';
import { PlannerWorkspace } from './components/PlannerWorkspace';
import { StudioWorkspace } from './components/StudioWorkspace';
import { CbtVaultWorkspace, type QuizPrefillRequest } from './components/CbtVaultWorkspace';
import { JeeChatDrawer } from './components/JeeChatDrawer';

const DESKTOP_NAV_ITEMS: Array<{
  id: WorkspaceId;
  label: string;
}> = [
  { id: 'focus', label: 'Focus Timer' },
  { id: 'planner', label: 'Planner' },
  { id: 'studio', label: 'Note Studio' },
  { id: 'cbt', label: 'CBT & Vault' },
];

const MOBILE_NAV_ITEMS: Array<{
  id: WorkspaceId;
  mobileLabel: string;
  icon: React.FC<{ className?: string }>;
}> = [
  { id: 'focus', mobileLabel: 'Focus', icon: Timer },
  { id: 'planner', mobileLabel: 'Planner', icon: ListTodo },
  { id: 'studio', mobileLabel: 'Studio', icon: BookOpen },
  { id: 'cbt', mobileLabel: 'CBT', icon: ClipboardCheck },
  { id: 'profile', mobileLabel: 'Profile', icon: UserCircle2 },
];

export default function App() {
  const [profiles, setProfiles] = useState<StudentProfile[]>(() => loadProfiles());
  const [activeProfileId, setActiveProfileId] = useState<string | null>(() => {
    const savedId = loadActiveProfileId();
    const list = loadProfiles();
    return savedId && list.some((p) => p.id === savedId) ? savedId : null;
  });

  const activeProfile = profiles.find((p) => p.id === activeProfileId) || null;

  const [data, setData] = useState<FocusOSData>(() => {
    const savedId = loadActiveProfileId();
    const list = loadProfiles();
    const matched = list.find((p) => p.id === savedId);
    if (matched) {
      return loadProfileData(matched.id, matched.dailyTargetHours);
    }
    return createEmptyFocusOSData(8);
  });

  const [activeWorkspace, setActiveWorkspace] = useState<WorkspaceId>('focus');
  const [chatResetCounter, setChatResetCounter] = useState(0);

  // Cross-workspace contextual handoffs
  const [activeTaskLabel, setActiveTaskLabel] = useState<string | null>(null);
  const [activeTaskSubject, setActiveTaskSubject] = useState<Subject | null>(null);
  const [quizPrefill, setQuizPrefill] = useState<QuizPrefillRequest | null>(null);

  // Persist profiles registry
  useEffect(() => {
    saveProfiles(profiles);
  }, [profiles]);

  // Persist active profile's study data under its dedicated profile key
  useEffect(() => {
    if (activeProfileId) {
      saveProfileData(activeProfileId, data);
    }
  }, [activeProfileId, data]);

  // --- Auth & Profile Handlers ---
  const handleCreateProfile = useCallback(
    (profile: StudentProfile, initialData?: FocusOSData) => {
      const freshData = initialData ?? createEmptyFocusOSData(profile.dailyTargetHours);
      saveProfileData(profile.id, freshData);
      setProfiles((prev) => {
        const withoutSame = prev.filter((p) => p.id !== profile.id);
        return [profile, ...withoutSame];
      });
      setActiveProfileId(profile.id);
      saveActiveProfileId(profile.id);
      setData(freshData);
      setActiveWorkspace('focus');
    },
    []
  );

  const handleLoginSuccess = useCallback((profile: StudentProfile) => {
    const loaded = loadProfileData(profile.id, profile.dailyTargetHours);
    setActiveProfileId(profile.id);
    saveActiveProfileId(profile.id);
    setData(loaded);
    setActiveWorkspace('focus');
  }, []);

  const handleResetProfilePin = useCallback((profileId: string, newPinHash: string) => {
    setProfiles((prev) =>
      prev.map((p) => (p.id === profileId ? { ...p, pinHash: newPinHash } : p))
    );
  }, []);

  const handleUpdateProfile = useCallback(
    (updated: StudentProfile, previousId?: string) => {
      const oldId = previousId || updated.id;
      if (oldId !== updated.id) {
        migrateProfileStorageKey(oldId, updated.id, {
          ...data,
          dailyTargetHours: updated.dailyTargetHours,
        });
        setActiveProfileId(updated.id);
        saveActiveProfileId(updated.id);
      }
      setProfiles((prev) => prev.map((p) => (p.id === oldId ? updated : p)));
      setData((prev) => ({ ...prev, dailyTargetHours: updated.dailyTargetHours }));
    },
    [data]
  );

  const handleImportProfileData = useCallback(
    (nextData: FocusOSData, importedMeta?: Partial<StudentProfile>) => {
      setData(nextData);
      if (activeProfileId && importedMeta) {
        setProfiles((prev) =>
          prev.map((p) =>
            p.id === activeProfileId
              ? {
                  ...p,
                  targetExam: importedMeta.targetExam || p.targetExam,
                  targetGoal: importedMeta.targetGoal || p.targetGoal,
                  dailyTargetHours: importedMeta.dailyTargetHours ?? p.dailyTargetHours,
                  lectureApiUrl: importedMeta.lectureApiUrl || p.lectureApiUrl,
                }
              : p
          )
        );
      }
    },
    [activeProfileId]
  );

  const handleResetAllData = useCallback(() => {
    if (!activeProfile) return;
    const wiped = createEmptyFocusOSData(activeProfile.dailyTargetHours);
    setData(wiped);
    saveProfileData(activeProfile.id, wiped);
    clearProfileChat(activeProfile.id);
    setChatResetCounter((c) => c + 1);
    setActiveTaskLabel(null);
    setActiveTaskSubject(null);
  }, [activeProfile]);

  const handleLogout = useCallback(() => {
    setActiveProfileId(null);
    saveActiveProfileId(null);
    setActiveTaskLabel(null);
    setActiveTaskSubject(null);
    setQuizPrefill(null);
  }, []);

  // --- Focus Session Handlers ---
  const handleUpdateTargetHours = useCallback(
    (hours: number) => {
      setData((prev) => ({ ...prev, dailyTargetHours: hours }));
      if (activeProfileId) {
        setProfiles((prev) =>
          prev.map((p) => (p.id === activeProfileId ? { ...p, dailyTargetHours: hours } : p))
        );
      }
    },
    [activeProfileId]
  );

  const handleAddSession = useCallback((session: Omit<StudySession, 'id' | 'completedAt'>) => {
    const next: StudySession = {
      ...session,
      id: `sess-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      completedAt: new Date().toISOString(),
    };
    setData((prev) => ({ ...prev, sessions: [next, ...prev.sessions] }));
  }, []);

  const handleDeleteSession = useCallback((id: string) => {
    setData((prev) => ({
      ...prev,
      sessions: prev.sessions.filter((s) => s.id !== id),
    }));
  }, []);

  // --- Planner & Roadmap Handlers ---
  const handleAddTask = useCallback((task: Omit<StudyTask, 'id' | 'createdAt'>) => {
    const next: StudyTask = {
      ...task,
      id: `task-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      createdAt: new Date().toISOString(),
    };
    setData((prev) => ({ ...prev, tasks: [next, ...prev.tasks] }));
  }, []);

  const handleAddMultipleTasks = useCallback((tasks: Array<Omit<StudyTask, 'id' | 'createdAt'>>) => {
    const now = Date.now();
    const created: StudyTask[] = tasks.map((t, i) => ({
      ...t,
      id: `task-${now}-${i}`,
      createdAt: new Date().toISOString(),
    }));
    setData((prev) => ({ ...prev, tasks: [...created, ...prev.tasks] }));
  }, []);

  const handleToggleTask = useCallback((id: string) => {
    setData((prev) => ({
      ...prev,
      tasks: prev.tasks.map((t) => (t.id === id ? { ...t, completed: !t.completed } : t)),
    }));
  }, []);

  const handleDeleteTask = useCallback((id: string) => {
    setData((prev) => ({
      ...prev,
      tasks: prev.tasks.filter((t) => t.id !== id),
    }));
  }, []);

  const handleMoveToToday = useCallback((id: string) => {
    const today = getTodayISO();
    setData((prev) => ({
      ...prev,
      tasks: prev.tasks.map((t) =>
        t.id === id ? { ...t, scheduledDate: today, isBacklogPinned: false } : t
      ),
    }));
  }, []);

  const handleMoveToBacklog = useCallback((id: string) => {
    setData((prev) => ({
      ...prev,
      tasks: prev.tasks.map((t) => (t.id === id ? { ...t, isBacklogPinned: true } : t)),
    }));
  }, []);

  const handleStartFocusForTask = useCallback((task: StudyTask) => {
    setActiveTaskLabel(task.title);
    setActiveTaskSubject(task.subject);
    setActiveWorkspace('focus');
  }, []);

  const handleUpdateRoadmap = useCallback((roadmap: SyllabusRoadmap) => {
    setData((prev) => ({ ...prev, roadmap }));
  }, []);

  // --- Studio Handlers ---
  const handleAddNotePack = useCallback((pack: NotePack) => {
    setData((prev) => ({ ...prev, notePacks: [pack, ...prev.notePacks] }));
  }, []);

  const handleUpdateNotePack = useCallback((pack: NotePack) => {
    setData((prev) => ({
      ...prev,
      notePacks: prev.notePacks.map((n) => (n.id === pack.id ? pack : n)),
    }));
  }, []);

  const handleDeleteNotePack = useCallback((id: string) => {
    setData((prev) => ({
      ...prev,
      notePacks: prev.notePacks.filter((n) => n.id !== id),
    }));
  }, []);

  // --- CBT & Mistake Vault Handlers ---
  const handleSaveMistakes = useCallback((incoming: MistakeItem[]) => {
    setData((prev) => {
      const existingByQ = new Map(prev.mistakes.map((m) => [m.question.questionText, m]));
      const merged = [...prev.mistakes];
      for (const item of incoming) {
        const existing = existingByQ.get(item.question.questionText);
        if (existing) {
          const idx = merged.findIndex((m) => m.id === existing.id);
          if (idx >= 0) {
            merged[idx] = {
              ...existing,
              userAnswer: item.userAnswer,
              reason: item.reason,
              resolved: false,
              attempts: existing.attempts + 1,
              savedAt: item.savedAt,
            };
          }
        } else {
          merged.unshift(item);
        }
      }
      return { ...prev, mistakes: merged };
    });
  }, []);

  const handleResolveMistakes = useCallback((questionIds: string[]) => {
    const idSet = new Set(questionIds);
    setData((prev) => ({
      ...prev,
      mistakes: prev.mistakes.map((m) =>
        idSet.has(m.question.id) ? { ...m, resolved: true } : m
      ),
    }));
  }, []);

  const handleToggleMistakeResolved = useCallback((id: string) => {
    setData((prev) => ({
      ...prev,
      mistakes: prev.mistakes.map((m) => (m.id === id ? { ...m, resolved: !m.resolved } : m)),
    }));
  }, []);

  const handleDeleteMistake = useCallback((id: string) => {
    setData((prev) => ({
      ...prev,
      mistakes: prev.mistakes.filter((m) => m.id !== id),
    }));
  }, []);

  const handleAddMockHistory = useCallback((item: MockHistoryItem) => {
    setData((prev) => ({ ...prev, mockHistory: [item, ...prev.mockHistory] }));
  }, []);

  const handleAddDoubt = useCallback((doubt: DoubtSolution) => {
    setData((prev) => ({ ...prev, doubts: [doubt, ...prev.doubts] }));
  }, []);

  const handleDeleteDoubt = useCallback((id: string) => {
    setData((prev) => ({ ...prev, doubts: prev.doubts.filter((d) => d.id !== id) }));
  }, []);

  const handleLaunchQuizForChapter = useCallback((chapter: string, subject: Subject) => {
    setQuizPrefill({ chapter, subject });
    setActiveWorkspace('cbt');
  }, []);

  const handleLaunchQuizFromNote = useCallback((pack: NotePack) => {
    setQuizPrefill({
      chapter: pack.title,
      subject: pack.subject,
      noteTitle: pack.title,
    });
    setActiveWorkspace('cbt');
  }, []);

  // Gate app behind Local Login / Sign-Up screen when not logged in
  if (!activeProfile) {
    return (
      <AuthScreen
        profiles={profiles}
        onCreateProfile={handleCreateProfile}
        onLoginSuccess={handleLoginSuccess}
        onResetProfilePin={handleResetProfilePin}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[#090C12] text-[#F1F5F9] flex flex-col">
      {/* Top Bar with iPhone Dynamic Island / Notch Safe-Area Top Padding */}
      <header className="sticky top-0 z-30 pt-[env(safe-area-inset-top)] bg-[#090C12]/90 backdrop-blur-md border-b border-[#182032] no-print">
        <div className="max-w-7xl mx-auto h-12 lg:h-16 px-4 sm:px-6 flex items-center justify-between gap-8">
          {/* Zone 1: Single text element wordmark */}
          <button
            onClick={() => setActiveWorkspace('focus')}
            className="font-display text-base lg:text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0"
          >
            JEE FocusOS
          </button>

          {/* Zone 2: 4 clean single-line navigation links (Desktop) */}
          <nav className="hidden lg:flex items-center gap-7 text-sm font-medium">
            {DESKTOP_NAV_ITEMS.map((item) => {
              const active = activeWorkspace === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => setActiveWorkspace(item.id)}
                  className={`py-1 transition-colors whitespace-nowrap shrink-0 border-b-2 ${
                    active
                      ? 'text-amber-400 border-amber-400'
                      : 'text-slate-400 border-transparent hover:text-slate-100'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Student Profile trigger */}
          <div className="flex items-center shrink-0">
            <button
              onClick={() => setActiveWorkspace('profile')}
              className={`h-9 lg:h-10 px-2.5 lg:px-3.5 rounded-xl border text-xs font-medium flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 ${
                activeWorkspace === 'profile'
                  ? 'bg-[#192234] border-amber-500/60 text-amber-200'
                  : 'bg-[#111622] hover:bg-[#192234] border-[#23304A] text-slate-200'
              }`}
              aria-label="Open Student Profile"
            >
              <span className="w-6 h-6 rounded-lg bg-amber-500 text-slate-950 font-display font-bold text-[11px] flex items-center justify-center shrink-0">
                {getInitials(activeProfile.name)}
              </span>
              <span className="hidden sm:inline max-w-[120px] truncate">{activeProfile.name}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content Canvas */}
      <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 py-5 lg:py-8 pb-24 lg:pb-12 print-only-container">
        {activeWorkspace === 'focus' && (
          <FocusWorkspace
            sessions={data.sessions}
            dailyTargetHours={data.dailyTargetHours}
            onUpdateTargetHours={handleUpdateTargetHours}
            onAddSession={handleAddSession}
            onDeleteSession={handleDeleteSession}
            activeTaskLabel={activeTaskLabel}
            activeTaskSubject={activeTaskSubject}
            onClearActiveTask={() => {
              setActiveTaskLabel(null);
              setActiveTaskSubject(null);
            }}
          />
        )}

        {activeWorkspace === 'planner' && (
          <PlannerWorkspace
            tasks={data.tasks}
            roadmap={data.roadmap}
            onAddTask={handleAddTask}
            onAddMultipleTasks={handleAddMultipleTasks}
            onToggleTask={handleToggleTask}
            onDeleteTask={handleDeleteTask}
            onMoveToToday={handleMoveToToday}
            onMoveToBacklog={handleMoveToBacklog}
            onStartFocusForTask={handleStartFocusForTask}
            onUpdateRoadmap={handleUpdateRoadmap}
            onLaunchQuizForChapter={handleLaunchQuizForChapter}
          />
        )}

        {activeWorkspace === 'studio' && (
          <StudioWorkspace
            notePacks={data.notePacks}
            lectureApiUrl={activeProfile.lectureApiUrl || DEFAULT_LECTURE_API_URL}
            onAddNotePack={handleAddNotePack}
            onUpdateNotePack={handleUpdateNotePack}
            onDeleteNotePack={handleDeleteNotePack}
            onLaunchQuizFromNote={handleLaunchQuizFromNote}
          />
        )}

        {activeWorkspace === 'cbt' && (
          <CbtVaultWorkspace
            notePacks={data.notePacks}
            mistakes={data.mistakes}
            mockHistory={data.mockHistory}
            doubts={data.doubts}
            prefillRequest={quizPrefill}
            onClearPrefill={() => setQuizPrefill(null)}
            onSaveMistakes={handleSaveMistakes}
            onResolveMistakes={handleResolveMistakes}
            onToggleMistakeResolved={handleToggleMistakeResolved}
            onDeleteMistake={handleDeleteMistake}
            onAddMockHistory={handleAddMockHistory}
            onAddDoubt={handleAddDoubt}
            onDeleteDoubt={handleDeleteDoubt}
          />
        )}

        {activeWorkspace === 'profile' && (
          <ProfileWorkspace
            key={activeProfile.id}
            profile={activeProfile}
            allProfiles={profiles}
            data={data}
            onUpdateProfile={handleUpdateProfile}
            onSwitchProfile={handleLoginSuccess}
            onImportData={handleImportProfileData}
            onResetAllData={handleResetAllData}
            onLogout={handleLogout}
          />
        )}
      </main>

      {/* Fixed Bottom Mobile Navigation Bar — 5 Tabs (Focus, Planner, Studio, CBT, Profile) */}
      <nav
        aria-label="Workspace navigation"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-[#0B0F19]/95 backdrop-blur-md border-t border-[#1C2538] pb-safe no-print"
      >
        <div className="grid grid-cols-5 h-16 max-w-xl mx-auto">
          {MOBILE_NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeWorkspace === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setActiveWorkspace(item.id)}
                className={`flex flex-col items-center justify-center gap-1 min-h-[48px] transition-colors ${
                  active ? 'text-amber-400' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span className="text-[10px] font-medium tracking-tight whitespace-nowrap">
                  {item.mobileLabel}
                </span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Multi-turn Gemini JEE Mentor Chatbot Drawer (hidden during print) */}
      <div className="no-print">
        <JeeChatDrawer
          key={activeProfile.id}
          profileId={activeProfile.id}
          resetCounter={chatResetCounter}
        />
      </div>
    </div>
  );
}
