import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  Play,
  Pause,
  RotateCcw,
  Maximize2,
  Minimize2,
  Volume2,
  VolumeX,
  AlertTriangle,
  CheckCircle2,
  ShieldAlert,
  Lock,
  Plus,
  X,
  Flame,
  Clock,
  Trash2,
} from 'lucide-react';
import {
  SUBJECTS,
  SUBJECT_COLORS,
  SUBJECT_SHORT,
  type Subject,
  type StudySession,
} from '../types';
import { ambientAudio, type AmbientSoundType } from '../utils/ambientAudio';
import { getTodayISO, getDateOffsetISO } from '../utils/storage';

interface FocusWorkspaceProps {
  sessions: StudySession[];
  dailyTargetHours: number;
  onUpdateTargetHours: (hours: number) => void;
  onAddSession: (session: Omit<StudySession, 'id' | 'completedAt'>) => void;
  onDeleteSession: (id: string) => void;
  activeTaskLabel?: string | null;
  activeTaskSubject?: Subject | null;
  onClearActiveTask?: () => void;
}

type TimerMode = 'pomodoro' | 'stopwatch';
type PomoPhase = 'focus' | 'break';

interface PomoPreset {
  label: string;
  focusMin: number;
  breakMin: number;
}

const POMO_PRESETS: PomoPreset[] = [
  { label: '50 / 10 JEE', focusMin: 50, breakMin: 10 },
  { label: '25 / 5 Sprint', focusMin: 25, breakMin: 5 },
  { label: '90 / 15 Deep', focusMin: 90, breakMin: 15 },
];

function formatClock(totalSeconds: number): string {
  const hrs = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatHoursMinutes(totalMinutes: number): string {
  const h = Math.floor(totalMinutes / 60);
  const m = Math.round(totalMinutes % 60);
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

export const FocusWorkspace: React.FC<FocusWorkspaceProps> = ({
  sessions,
  dailyTargetHours,
  onUpdateTargetHours,
  onAddSession,
  onDeleteSession,
  activeTaskLabel,
  activeTaskSubject,
  onClearActiveTask,
}) => {
  const [mode, setMode] = useState<TimerMode>('pomodoro');
  const [presetIdx, setPresetIdx] = useState<number>(0);
  const [pomoPhase, setPomoPhase] = useState<PomoPhase>('focus');
  const [subject, setSubject] = useState<Subject>(activeTaskSubject || 'Physics');
  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [isFullScreen, setIsFullScreen] = useState<boolean>(false);

  // Pomodoro remaining seconds & Stopwatch elapsed seconds
  const currentPreset = POMO_PRESETS[presetIdx];
  const [pomoRemaining, setPomoRemaining] = useState<number>(currentPreset.focusMin * 60);
  const [stopwatchElapsed, setStopwatchElapsed] = useState<number>(0);
  const [sessionAccumulatedSec, setSessionAccumulatedSec] = useState<number>(0);

  // Ambient Sound State
  const [soundType, setSoundType] = useState<AmbientSoundType>('off');
  const [soundVolume, setSoundVolume] = useState<number>(0.35);

  // Screen Wake Lock State
  const [wakeLockStatus, setWakeLockStatus] = useState<'active' | 'idle' | 'unsupported'>('idle');
  const wakeLockRef = useRef<WakeLockSentinel | null>(null);

  // Distraction Counter State
  const [sessionDistractions, setSessionDistractions] = useState<number>(0);
  const [showDistractionWarning, setShowDistractionWarning] = useState<boolean>(false);
  const leftTabAtRef = useRef<number | null>(null);

  // Analytics interactive states
  const [selectedHeatmapDate, setSelectedHeatmapDate] = useState<string>(getTodayISO());
  const [hoveredSubject, setHoveredSubject] = useState<Subject | null>(null);
  const [showManualModal, setShowManualModal] = useState<boolean>(false);
  const [manualSubject, setManualSubject] = useState<Subject>('Physics');
  const [manualMinutes, setManualMinutes] = useState<number>(60);
  const [manualLabel, setManualLabel] = useState<string>('');
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Sync subject if launched from a Planner task
  useEffect(() => {
    if (activeTaskSubject) {
      setSubject(activeTaskSubject);
    }
  }, [activeTaskSubject]);

  // Toast helper
  const showToast = (msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => setToastMsg(null), 3200);
  };

  // Wake Lock acquisition helper
  const requestWakeLock = async () => {
    if (!('wakeLock' in navigator)) {
      setWakeLockStatus('unsupported');
      return;
    }
    try {
      const sentinel = await navigator.wakeLock.request('screen');
      wakeLockRef.current = sentinel;
      setWakeLockStatus('active');
      sentinel.addEventListener('release', () => {
        setWakeLockStatus('idle');
      });
    } catch {
      setWakeLockStatus('idle');
    }
  };

  const releaseWakeLock = async () => {
    if (wakeLockRef.current) {
      try {
        await wakeLockRef.current.release();
      } catch {
        // Ignore release errors
      }
      wakeLockRef.current = null;
    }
    if ('wakeLock' in navigator) {
      setWakeLockStatus('idle');
    }
  };

  useEffect(() => {
    if (!('wakeLock' in navigator)) {
      setWakeLockStatus('unsupported');
    }
  }, []);

  useEffect(() => {
    if (isRunning) {
      void requestWakeLock();
    } else {
      void releaseWakeLock();
    }
    return () => {
      void releaseWakeLock();
    };
  }, [isRunning]);

  // Distraction Detector (visibilitychange + blur) & WakeLock re-acquire
  useEffect(() => {
    const handleVisibility = () => {
      if (document.hidden) {
        if (isRunning && (mode === 'stopwatch' || pomoPhase === 'focus')) {
          leftTabAtRef.current = Date.now();
          setSessionDistractions((prev) => prev + 1);
          setShowDistractionWarning(true);
        }
      } else {
        if (isRunning) {
          void requestWakeLock();
          if (leftTabAtRef.current) {
            ambientAudio.playAlertChime('distraction');
            leftTabAtRef.current = null;
          }
        }
      }
    };

    const handleWindowBlur = () => {
      // Only trigger blur if document didn't already hide within 200ms
      if (isRunning && !document.hidden && (mode === 'stopwatch' || pomoPhase === 'focus')) {
        // Soft check: avoid double counting with visibilitychange
        window.setTimeout(() => {
          if (!document.hasFocus() && !document.hidden) {
            setSessionDistractions((prev) => prev + 1);
            setShowDistractionWarning(true);
          }
        }, 350);
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('blur', handleWindowBlur);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('blur', handleWindowBlur);
    };
  }, [isRunning, mode, pomoPhase]);

  // Core Timer Interval (timestamp drift-resistant)
  useEffect(() => {
    if (!isRunning) return;
    let lastTick = Date.now();

    const timerId = window.setInterval(() => {
      const now = Date.now();
      const deltaSec = Math.max(1, Math.floor((now - lastTick) / 1000));
      lastTick = now;

      if (mode === 'stopwatch') {
        setStopwatchElapsed((prev) => prev + deltaSec);
        setSessionAccumulatedSec((prev) => prev + deltaSec);
      } else {
        if (pomoPhase === 'focus') {
          setSessionAccumulatedSec((prev) => prev + deltaSec);
        }
        setPomoRemaining((prev) => {
          if (prev <= deltaSec) {
            // Phase complete!
            ambientAudio.playAlertChime('complete');
            if (pomoPhase === 'focus') {
              // Auto-log completed Pomodoro block
              onAddSession({
                date: getTodayISO(),
                subject,
                durationMinutes: currentPreset.focusMin,
                mode: 'pomodoro',
                distractions: sessionDistractions,
                label: activeTaskLabel || `${currentPreset.focusMin}m Focus Block`,
              });
              setSessionAccumulatedSec(0);
              setSessionDistractions(0);
              setPomoPhase('break');
              showToast(`Logged ${currentPreset.focusMin}m of ${subject}. Take a ${currentPreset.breakMin}m break.`);
              return currentPreset.breakMin * 60;
            } else {
              setPomoPhase('focus');
              setIsRunning(false);
              showToast('Break finished. Ready for your next focus block.');
              return currentPreset.focusMin * 60;
            }
          }
          return prev - deltaSec;
        });
      }
    }, 1000);

    return () => window.clearInterval(timerId);
  }, [isRunning, mode, pomoPhase, currentPreset, subject, sessionDistractions, activeTaskLabel, onAddSession]);

  // Cleanup audio on unmount
  useEffect(() => {
    return () => {
      ambientAudio.stop();
    };
  }, []);

  const handleSoundSelect = (nextType: AmbientSoundType) => {
    setSoundType(nextType);
    ambientAudio.start(nextType);
  };

  const handleVolumeChange = (val: number) => {
    setSoundVolume(val);
    ambientAudio.setVolume(val);
  };

  const handlePresetChange = (idx: number) => {
    setPresetIdx(idx);
    setIsRunning(false);
    setPomoPhase('focus');
    setPomoRemaining(POMO_PRESETS[idx].focusMin * 60);
    setSessionAccumulatedSec(0);
  };

  const handleModeSwitch = (nextMode: TimerMode) => {
    setIsRunning(false);
    setMode(nextMode);
    setSessionAccumulatedSec(0);
    setSessionDistractions(0);
    if (nextMode === 'pomodoro') {
      setPomoPhase('focus');
      setPomoRemaining(currentPreset.focusMin * 60);
    }
  };

  const handleResetTimer = () => {
    setIsRunning(false);
    if (mode === 'pomodoro') {
      setPomoRemaining((pomoPhase === 'focus' ? currentPreset.focusMin : currentPreset.breakMin) * 60);
    } else {
      setStopwatchElapsed(0);
    }
    setSessionAccumulatedSec(0);
    setSessionDistractions(0);
    setShowDistractionWarning(false);
  };

  const handleFinishAndLog = () => {
    const loggedMins = Math.max(1, Math.round(sessionAccumulatedSec / 60));
    if (sessionAccumulatedSec < 30) {
      showToast('Study at least 30 seconds before logging a session.');
      return;
    }
    setIsRunning(false);
    onAddSession({
      date: getTodayISO(),
      subject,
      durationMinutes: loggedMins,
      mode,
      distractions: sessionDistractions,
      label: activeTaskLabel || `${mode === 'stopwatch' ? 'Deep Work' : 'Focus'} Session`,
    });
    setStopwatchElapsed(0);
    setPomoRemaining(currentPreset.focusMin * 60);
    setPomoPhase('focus');
    setSessionAccumulatedSec(0);
    setSessionDistractions(0);
    setShowDistractionWarning(false);
    showToast(`Saved ${loggedMins}m of ${subject} to your study log.`);
  };

  const toggleFullScreen = async () => {
    if (!isFullScreen) {
      setIsFullScreen(true);
      try {
        if (document.documentElement.requestFullscreen) {
          await document.documentElement.requestFullscreen();
        }
      } catch {
        // Fallback overlay works seamlessly on iOS Safari
      }
    } else {
      setIsFullScreen(false);
      try {
        if (document.fullscreenElement && document.exitFullscreen) {
          await document.exitFullscreen();
        }
      } catch {
        // Ignore
      }
    }
  };

  useEffect(() => {
    const onFsChange = () => {
      if (!document.fullscreenElement) {
        setIsFullScreen(false);
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // --- Analytics Calculations ---
  const todayISO = getTodayISO();

  const todaySessions = useMemo(
    () => sessions.filter((s) => s.date === todayISO),
    [sessions, todayISO]
  );

  const todayMinutes = useMemo(
    () => todaySessions.reduce((acc, s) => acc + s.durationMinutes, 0),
    [todaySessions]
  );

  const todayDistractionsTotal = useMemo(
    () => todaySessions.reduce((acc, s) => acc + (s.distractions || 0), 0) + sessionDistractions,
    [todaySessions, sessionDistractions]
  );

  const dailyTargetMinutes = dailyTargetHours * 60;
  const ringProgress = Math.min(1, todayMinutes / Math.max(1, dailyTargetMinutes));
  const ringPct = Math.round((todayMinutes / Math.max(1, dailyTargetMinutes)) * 100);

  // Calculate consecutive study streak
  const streakDays = useMemo(() => {
    const byDate = new Set(sessions.filter((s) => s.durationMinutes >= 15).map((s) => s.date));
    let count = 0;
    for (let i = 0; i < 60; i++) {
      const iso = getDateOffsetISO(i);
      if (byDate.has(iso)) {
        count++;
      } else if (i === 0) {
        continue; // Today might still be in progress
      } else {
        break;
      }
    }
    return count;
  }, [sessions]);

  // Subject pie chart data (last 30 days)
  const subjectBreakdown = useMemo(() => {
    const cutoff = getDateOffsetISO(29);
    const map: Record<Subject, number> = {
      Physics: 0,
      'Physical Chem': 0,
      'Organic Chem': 0,
      'Inorganic Chem': 0,
      Maths: 0,
    };
    for (const s of sessions) {
      if (s.date >= cutoff) {
        map[s.subject] = (map[s.subject] || 0) + s.durationMinutes;
      }
    }
    const total = Object.values(map).reduce((a, b) => a + b, 0);
    return {
      total,
      items: SUBJECTS.map((sub) => ({
        subject: sub,
        minutes: map[sub],
        pct: total > 0 ? Math.round((map[sub] / total) * 100) : 0,
        color: SUBJECT_COLORS[sub],
      })),
    };
  }, [sessions]);

  // 30-day consistency heatmap
  const heatmapDays = useMemo(() => {
    const byDate: Record<string, { minutes: number; count: number }> = {};
    for (const s of sessions) {
      if (!byDate[s.date]) byDate[s.date] = { minutes: 0, count: 0 };
      byDate[s.date].minutes += s.durationMinutes;
      byDate[s.date].count += 1;
    }

    const days: Array<{
      date: string;
      dayNum: number;
      shortLabel: string;
      minutes: number;
      count: number;
      level: 0 | 1 | 2 | 3 | 4;
    }> = [];

    for (let ago = 29; ago >= 0; ago--) {
      const iso = getDateOffsetISO(ago);
      const d = new Date(iso + 'T12:00:00');
      const mins = byDate[iso]?.minutes || 0;
      const hrs = mins / 60;
      let level: 0 | 1 | 2 | 3 | 4 = 0;
      if (hrs >= dailyTargetHours) level = 4;
      else if (hrs >= dailyTargetHours * 0.65) level = 3;
      else if (hrs >= dailyTargetHours * 0.35) level = 2;
      else if (mins > 0) level = 1;

      days.push({
        date: iso,
        dayNum: d.getDate(),
        shortLabel: d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }),
        minutes: mins,
        count: byDate[iso]?.count || 0,
        level,
      });
    }
    return days;
  }, [sessions, dailyTargetHours]);

  const selectedDayInfo = heatmapDays.find((d) => d.date === selectedHeatmapDate) || heatmapDays[heatmapDays.length - 1];

  // Timer circular progress for Pomodoro
  const pomoTotalSec = (pomoPhase === 'focus' ? currentPreset.focusMin : currentPreset.breakMin) * 60;
  const timerProgress =
    mode === 'pomodoro'
      ? Math.max(0, Math.min(1, 1 - pomoRemaining / Math.max(1, pomoTotalSec)))
      : (stopwatchElapsed % 3600) / 3600;

  const displayTime = mode === 'pomodoro' ? formatClock(pomoRemaining) : formatClock(stopwatchElapsed);

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (manualMinutes < 5) return;
    onAddSession({
      date: todayISO,
      subject: manualSubject,
      durationMinutes: manualMinutes,
      mode: 'manual',
      distractions: 0,
      label: manualLabel.trim() || 'Offline Self-Study',
    });
    setManualLabel('');
    setShowManualModal(false);
    showToast(`Logged ${manualMinutes}m of ${manualSubject}.`);
  };

  // SVG Donut Pie Segments
  const donutRadius = 62;
  const donutCircumference = 2 * Math.PI * donutRadius;
  let cumulativeFraction = 0;

  return (
    <div className="space-y-6">
      {/* Toast Notification */}
      {toastMsg && (
        <div className="fixed top-16 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-xl bg-[#161D2F] border border-amber-500/40 text-sm text-amber-100 shadow-2xl flex items-center gap-2 max-w-[92vw]">
          <CheckCircle2 className="w-4 h-4 text-amber-400 shrink-0" />
          <span className="truncate">{toastMsg}</span>
        </div>
      )}

      {/* Distraction Warning Banner */}
      {showDistractionWarning && (
        <div className="rounded-2xl bg-rose-950/60 border border-rose-500/40 px-4 py-3.5 flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-semibold text-rose-100">
                Focus broken — you left JEE FocusOS ({sessionDistractions}{' '}
                {sessionDistractions === 1 ? 'distraction' : 'distractions'} this session)
              </p>
              <p className="text-xs text-rose-200/80 mt-0.5">
                Every tab switch breaks deep problem-solving flow. Silence notifications and return to your target.
              </p>
            </div>
          </div>
          <button
            onClick={() => setShowDistractionWarning(false)}
            className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-rose-300 hover:bg-rose-900/50 transition-colors shrink-0"
            aria-label="Dismiss distraction warning"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Top Row: Main Timer Focal Stage + Daily Ring & Audio Control */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Main Regain Focus Timer Card */}
        <section
          className={
            isFullScreen
              ? 'fixed inset-0 z-50 bg-[#070A10] flex flex-col items-center justify-between p-6 pt-[calc(1.5rem+env(safe-area-inset-top))] pb-[calc(1.5rem+env(safe-area-inset-bottom))] sm:p-10 overflow-y-auto'
              : 'lg:col-span-7 rounded-2xl bg-[#111622] border border-[#1E2638] p-5 sm:p-7 flex flex-col justify-between'
          }
        >
          {/* Timer Header Row */}
          <div className={`w-full flex flex-wrap items-center justify-between gap-3 ${isFullScreen ? 'max-w-2xl' : ''}`}>
            <div className="inline-flex items-center p-1 rounded-xl bg-[#0B0F19] border border-[#1E2638]">
              <button
                onClick={() => handleModeSwitch('pomodoro')}
                className={`px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                  mode === 'pomodoro'
                    ? 'bg-amber-500 text-slate-950'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Pomodoro 50/10
              </button>
              <button
                onClick={() => handleModeSwitch('stopwatch')}
                className={`px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                  mode === 'stopwatch'
                    ? 'bg-amber-500 text-slate-950'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Deep Work Stopwatch
              </button>
            </div>

            <div className="flex items-center gap-2">
              <span className="text-xs text-slate-400 flex items-center gap-1.5 whitespace-nowrap">
                <Lock className="w-3.5 h-3.5 text-slate-400" />
                {wakeLockStatus === 'active'
                  ? 'Screen Awake'
                  : wakeLockStatus === 'unsupported'
                  ? 'Wake Lock N/A'
                  : 'Wake Lock Ready'}
              </span>
              <button
                onClick={toggleFullScreen}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl bg-[#0B0F19] border border-[#1E2638] text-slate-300 hover:text-white hover:border-slate-600 transition-colors"
                title={isFullScreen ? 'Exit Full Screen' : 'Full Screen Focus Mode'}
                aria-label={isFullScreen ? 'Exit Full Screen' : 'Enter Full Screen'}
              >
                {isFullScreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {/* Linked Task Banner (if launched from Daily Planner) */}
          {activeTaskLabel && (
            <div
              className={`mt-4 w-full flex items-center justify-between gap-2 px-3.5 py-2 rounded-xl bg-[#0B0F19] border border-[#1E2638] text-xs text-slate-300 ${
                isFullScreen ? 'max-w-xl' : ''
              }`}
            >
              <span className="truncate">
                Active Task: <strong className="text-slate-100">{activeTaskLabel}</strong>
              </span>
              {onClearActiveTask && (
                <button
                  onClick={onClearActiveTask}
                  className="text-slate-400 hover:text-slate-200 shrink-0"
                  aria-label="Clear active task"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}

          {/* Subject Selector */}
          <div className={`mt-5 w-full ${isFullScreen ? 'max-w-2xl' : ''}`}>
            <div className="grid grid-cols-3 sm:grid-cols-5 gap-1.5">
              {SUBJECTS.map((sub) => {
                const active = subject === sub;
                return (
                  <button
                    key={sub}
                    onClick={() => setSubject(sub)}
                    className={`min-h-[42px] px-2.5 py-2 rounded-xl text-xs font-medium transition-all border text-center whitespace-nowrap truncate ${
                      active
                        ? 'bg-[#192234] text-white border-slate-500'
                        : 'bg-[#0B0F19] text-slate-400 border-[#1A2233] hover:text-slate-200 hover:border-[#2A354C]'
                    }`}
                  >
                    <span
                      className="inline-block w-2 h-2 rounded-full mr-1.5 align-middle"
                      style={{ backgroundColor: SUBJECT_COLORS[sub] }}
                      aria-hidden="true"
                    />
                    {sub}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Giant Tabular Clock Dial */}
          <div className="my-7 flex flex-col items-center justify-center relative">
            <div className={`relative flex items-center justify-center ${isFullScreen ? 'w-72 h-72 sm:w-80 sm:h-80' : 'w-60 h-60 sm:w-64 sm:h-64'}`}>
              <svg className="w-full h-full -rotate-90" viewBox="0 0 220 220">
                <circle
                  cx="110"
                  cy="110"
                  r="98"
                  fill="none"
                  stroke="#1B2335"
                  strokeWidth="6"
                />
                <circle
                  cx="110"
                  cy="110"
                  r="98"
                  fill="none"
                  stroke={pomoPhase === 'break' && mode === 'pomodoro' ? '#34D399' : SUBJECT_COLORS[subject]}
                  strokeWidth="6"
                  strokeLinecap="round"
                  strokeDasharray={2 * Math.PI * 98}
                  strokeDashoffset={2 * Math.PI * 98 * (1 - timerProgress)}
                  className="transition-all duration-500"
                />
              </svg>

              <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-4">
                <span className="text-xs font-medium text-slate-400">
                  {mode === 'pomodoro'
                    ? pomoPhase === 'focus'
                      ? `${subject} · Focus Block`
                      : 'Recovery Break'
                    : `${subject} · Deep Work`}
                </span>
                <div
                  className={`font-mono font-bold tracking-tight tabular-nums text-white mt-1 ${
                    isFullScreen ? 'text-5xl sm:text-6xl' : 'text-4xl sm:text-5xl'
                  }`}
                >
                  {displayTime}
                </div>
                <div className="mt-2.5 flex items-center gap-3 text-xs text-slate-400 font-mono tabular-nums">
                  <span>Logged: {Math.floor(sessionAccumulatedSec / 60)}m</span>
                  <span aria-hidden="true">·</span>
                  <span className={sessionDistractions > 0 ? 'text-rose-400' : 'text-slate-400'}>
                    Distractions: {sessionDistractions}
                  </span>
                </div>
              </div>
            </div>

            {/* Pomodoro Presets (only in Pomodoro mode) */}
            {mode === 'pomodoro' && (
              <div className="mt-4 flex items-center gap-2">
                {POMO_PRESETS.map((p, idx) => (
                  <button
                    key={p.label}
                    onClick={() => handlePresetChange(idx)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      presetIdx === idx
                        ? 'bg-[#1D273B] text-amber-300 border border-amber-500/40'
                        : 'text-slate-400 hover:text-slate-200 border border-transparent'
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Primary Controls */}
          <div className={`w-full flex flex-wrap items-center justify-center gap-3 ${isFullScreen ? 'max-w-lg' : ''}`}>
            <button
              onClick={() => setIsRunning((r) => !r)}
              className="min-h-[48px] px-7 py-3 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-sm flex items-center gap-2 transition-colors active:scale-[0.98] whitespace-nowrap shrink-0"
            >
              {isRunning ? <Pause className="w-4 h-4 fill-current" /> : <Play className="w-4 h-4 fill-current" />}
              {isRunning ? 'Pause Focus' : sessionAccumulatedSec > 0 ? 'Resume Focus' : 'Start Focus'}
            </button>

            <button
              onClick={handleFinishAndLog}
              disabled={sessionAccumulatedSec < 30}
              className="min-h-[48px] px-5 py-3 rounded-xl bg-[#192234] hover:bg-[#222E44] disabled:opacity-40 disabled:cursor-not-allowed text-slate-100 border border-[#2B3750] font-medium text-sm flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
            >
              <CheckCircle2 className="w-4 h-4 text-emerald-400" />
              Finish & Save
            </button>

            <button
              onClick={handleResetTimer}
              className="min-h-[48px] min-w-[48px] flex items-center justify-center rounded-xl bg-[#0B0F19] hover:bg-[#161D2F] text-slate-400 hover:text-slate-100 border border-[#1E2638] transition-colors"
              title="Reset Timer"
              aria-label="Reset Timer"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
          </div>

          {/* Fullscreen Bottom Audio Strip */}
          {isFullScreen && (
            <div className="mt-8 w-full max-w-xl flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-[#1E2638]">
              <div className="flex items-center gap-1.5">
                {(['off', 'white', 'brown', 'rain'] as AmbientSoundType[]).map((t) => (
                  <button
                    key={t}
                    onClick={() => handleSoundSelect(t)}
                    className={`px-3 py-2 rounded-lg text-xs font-medium capitalize transition-colors ${
                      soundType === t
                        ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                        : 'text-slate-400 hover:text-slate-200 border border-[#1E2638]'
                    }`}
                  >
                    {t === 'off' ? 'Sound Off' : t === 'rain' ? 'Soft Rain' : `${t} Noise`}
                  </button>
                ))}
              </div>
              <button
                onClick={toggleFullScreen}
                className="px-4 py-2 rounded-lg text-xs font-medium text-slate-300 border border-[#1E2638] hover:text-white"
              >
                Exit Full Screen
              </button>
            </div>
          )}
        </section>

        {/* Right Column: Daily 8h Study Ring + Web Audio Soundscapes + Distraction Guard */}
        <div className="lg:col-span-5 flex flex-col gap-6">
          {/* Daily Study-Hours Ring */}
          <section className="rounded-2xl bg-[#111622] border border-[#1E2638] p-5 sm:p-6">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-white">Daily Study Goal</h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  {streakDays} day streak · {todaySessions.length} sessions logged today
                </p>
              </div>
              <div className="flex items-center gap-1 bg-[#0B0F19] border border-[#1E2638] rounded-lg p-1">
                <button
                  onClick={() => onUpdateTargetHours(Math.max(2, dailyTargetHours - 1))}
                  className="w-7 h-7 rounded-md text-slate-300 hover:bg-[#192234] text-sm font-mono"
                  aria-label="Decrease daily target hours"
                >
                  −
                </button>
                <span className="px-2 text-xs font-mono tabular-nums text-slate-200 whitespace-nowrap">
                  {dailyTargetHours}h target
                </span>
                <button
                  onClick={() => onUpdateTargetHours(Math.min(16, dailyTargetHours + 1))}
                  className="w-7 h-7 rounded-md text-slate-300 hover:bg-[#192234] text-sm font-mono"
                  aria-label="Increase daily target hours"
                >
                  +
                </button>
              </div>
            </div>

            <div className="mt-5 flex items-center gap-6">
              <div className="relative w-32 h-32 shrink-0">
                <svg className="w-full h-full -rotate-90" viewBox="0 0 128 128">
                  <circle cx="64" cy="64" r="54" fill="none" stroke="#1B2335" strokeWidth="10" />
                  <circle
                    cx="64"
                    cy="64"
                    r="54"
                    fill="none"
                    stroke={ringPct >= 100 ? '#34D399' : '#F59E0B'}
                    strokeWidth="10"
                    strokeLinecap="round"
                    strokeDasharray={2 * Math.PI * 54}
                    strokeDashoffset={2 * Math.PI * 54 * (1 - ringProgress)}
                    className="transition-all duration-500"
                  />
                </svg>
                <div className="absolute inset-0 flex flex-col items-center justify-center">
                  <span className="text-xl font-bold font-mono tabular-nums text-white">{ringPct}%</span>
                  <span className="text-[11px] text-slate-400">complete</span>
                </div>
              </div>

              <div className="flex-1 min-w-0 space-y-3">
                <div>
                  <div className="text-xs text-slate-400">Focused Today</div>
                  <div className="text-2xl font-bold font-mono tabular-nums text-white mt-0.5">
                    {Math.floor(todayMinutes / 60)}h {Math.round(todayMinutes % 60)}m
                    <span className="text-sm font-normal text-slate-500"> / {dailyTargetHours}h</span>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 pt-2 border-t border-[#1E2638]">
                  <div>
                    <div className="text-[11px] text-slate-400 flex items-center gap-1">
                      <ShieldAlert className="w-3.5 h-3.5 text-slate-400" />
                      Distractions
                    </div>
                    <div
                      className={`text-base font-semibold font-mono tabular-nums mt-0.5 ${
                        todayDistractionsTotal > 3 ? 'text-rose-400' : 'text-slate-100'
                      }`}
                    >
                      {todayDistractionsTotal} today
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-400 flex items-center gap-1">
                      <Flame className="w-3.5 h-3.5 text-amber-400" />
                      Streak
                    </div>
                    <div className="text-base font-semibold font-mono tabular-nums text-slate-100 mt-0.5">
                      {streakDays} days
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* Built-in Web Audio API Ambient Noise Engine */}
          <section className="rounded-2xl bg-[#111622] border border-[#1E2638] p-5 sm:p-6 flex-1 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold text-white">Focus Soundscape</h2>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Synthesized locally via Web Audio API · works offline
                  </p>
                </div>
                {soundType === 'off' ? (
                  <VolumeX className="w-4 h-4 text-slate-500" />
                ) : (
                  <Volume2 className="w-4 h-4 text-amber-400" />
                )}
              </div>

              <div className="mt-4 grid grid-cols-2 gap-2">
                {(
                  [
                    { id: 'off', label: 'Silent', desc: 'Audio off' },
                    { id: 'white', label: 'White Noise', desc: 'Masks room chatter' },
                    { id: 'brown', label: 'Brown Noise', desc: 'Deep warm focus' },
                    { id: 'rain', label: 'Soft Rain', desc: 'Calm library rain' },
                  ] as const
                ).map((item) => {
                  const active = soundType === item.id;
                  return (
                    <button
                      key={item.id}
                      onClick={() => handleSoundSelect(item.id)}
                      className={`min-h-[54px] px-3.5 py-2.5 rounded-xl border text-left transition-colors ${
                        active
                          ? 'bg-amber-500/15 border-amber-500/50 text-amber-200'
                          : 'bg-[#0B0F19] border-[#1A2233] text-slate-300 hover:border-[#2A354C]'
                      }`}
                    >
                      <div className="text-xs font-semibold">{item.label}</div>
                      <div className="text-[11px] text-slate-400 mt-0.5">{item.desc}</div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="mt-4 pt-3 border-t border-[#1E2638]">
              <div className="flex items-center justify-between text-xs text-slate-400 mb-1.5">
                <label htmlFor="ambient-vol">Output Volume</label>
                <span className="font-mono tabular-nums text-slate-200">
                  {Math.round(soundVolume * 100)}%
                </span>
              </div>
              <input
                id="ambient-vol"
                type="range"
                min={0.05}
                max={1}
                step={0.05}
                value={soundVolume}
                onChange={(e) => handleVolumeChange(Number(e.target.value))}
                className="w-full accent-amber-500 cursor-pointer"
              />
            </div>
          </section>
        </div>
      </div>

      {/* Bottom Row: Subject Pie Chart + 30-Day Consistency Heatmap */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Subject Distribution Donut Chart */}
        <section className="lg:col-span-5 rounded-2xl bg-[#111622] border border-[#1E2638] p-5 sm:p-6">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-white">Subject Distribution</h2>
              <p className="text-xs text-slate-400 mt-0.5">Last 30 days · {formatHoursMinutes(subjectBreakdown.total)} total</p>
            </div>
            <button
              onClick={() => setShowManualModal(true)}
              className="px-3 py-2 rounded-lg bg-[#192234] hover:bg-[#23304A] border border-[#2B3750] text-xs font-medium text-slate-200 flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              Log Offline
            </button>
          </div>

          <div className="mt-6 flex flex-col sm:flex-row items-center gap-6">
            <div className="relative w-44 h-44 shrink-0">
              <svg viewBox="0 0 160 160" className="w-full h-full -rotate-90">
                <circle cx="80" cy="80" r={donutRadius} fill="none" stroke="#1B2335" strokeWidth="18" />
                {subjectBreakdown.total > 0 &&
                  subjectBreakdown.items.map((item) => {
                    if (item.minutes <= 0) return null;
                    const fraction = item.minutes / subjectBreakdown.total;
                    const dashLength = fraction * donutCircumference;
                    const dashOffset = -cumulativeFraction * donutCircumference;
                    cumulativeFraction += fraction;
                    const isHighlighted = hoveredSubject === null || hoveredSubject === item.subject;
                    return (
                      <circle
                        key={item.subject}
                        cx="80"
                        cy="80"
                        r={donutRadius}
                        fill="none"
                        stroke={item.color}
                        strokeWidth={hoveredSubject === item.subject ? 21 : 18}
                        strokeDasharray={`${Math.max(0, dashLength - 1.5)} ${donutCircumference}`}
                        strokeDashoffset={dashOffset}
                        opacity={isHighlighted ? 1 : 0.35}
                        className="transition-all duration-200 cursor-pointer"
                        onMouseEnter={() => setHoveredSubject(item.subject)}
                        onMouseLeave={() => setHoveredSubject(null)}
                      />
                    );
                  })}
              </svg>
              <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-2 pointer-events-none">
                <span className="text-[11px] text-slate-400">
                  {hoveredSubject ? SUBJECT_SHORT[hoveredSubject] : '30-Day Total'}
                </span>
                <span className="text-lg font-bold font-mono tabular-nums text-white mt-0.5">
                  {hoveredSubject
                    ? formatHoursMinutes(
                        subjectBreakdown.items.find((i) => i.subject === hoveredSubject)?.minutes || 0
                      )
                    : formatHoursMinutes(subjectBreakdown.total)}
                </span>
              </div>
            </div>

            <div className="flex-1 w-full space-y-2.5">
              {subjectBreakdown.items.map((item) => (
                <div
                  key={item.subject}
                  onMouseEnter={() => setHoveredSubject(item.subject)}
                  onMouseLeave={() => setHoveredSubject(null)}
                  className="flex items-center justify-between text-xs py-1 border-b border-[#1A2233] last:border-b-0 cursor-default"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="w-2.5 h-2.5 rounded-sm shrink-0"
                      style={{ backgroundColor: item.color }}
                      aria-hidden="true"
                    />
                    <span className="text-slate-200 truncate">{item.subject}</span>
                  </div>
                  <div className="font-mono tabular-nums text-slate-400 whitespace-nowrap ml-2">
                    <span className="text-slate-100">{formatHoursMinutes(item.minutes)}</span>
                    <span className="mx-1.5 text-slate-600">·</span>
                    <span>{item.pct}%</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* 30-Day Consistency Heatmap */}
        <section className="lg:col-span-7 rounded-2xl bg-[#111622] border border-[#1E2638] p-5 sm:p-6 flex flex-col justify-between">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-white">30-Day Consistency Heatmap</h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Tap any day to inspect hours logged against your {dailyTargetHours}h daily target
                </p>
              </div>
              <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                <span>Less</span>
                <span className="w-3 h-3 rounded-sm bg-[#161E2E] border border-[#222D42]" />
                <span className="w-3 h-3 rounded-sm bg-amber-950/90 border border-amber-800/50" />
                <span className="w-3 h-3 rounded-sm bg-amber-700/80" />
                <span className="w-3 h-3 rounded-sm bg-amber-500" />
                <span className="w-3 h-3 rounded-sm bg-emerald-400" />
                <span>{dailyTargetHours}h+</span>
              </div>
            </div>

            <div className="mt-5 grid grid-cols-6 sm:grid-cols-10 gap-2">
              {heatmapDays.map((day) => {
                const isSelected = day.date === selectedDayInfo.date;
                const levelClasses: Record<number, string> = {
                  0: 'bg-[#141B2B] border-[#1F293E] text-slate-500',
                  1: 'bg-amber-950/75 border-amber-800/40 text-amber-200/80',
                  2: 'bg-amber-700/65 border-amber-600/50 text-amber-100',
                  3: 'bg-amber-500/90 border-amber-400/60 text-slate-950 font-semibold',
                  4: 'bg-emerald-400 border-emerald-300 text-slate-950 font-semibold',
                };
                return (
                  <button
                    key={day.date}
                    onClick={() => setSelectedHeatmapDate(day.date)}
                    className={`h-11 rounded-lg border text-xs font-mono tabular-nums flex flex-col items-center justify-center transition-transform active:scale-95 ${
                      levelClasses[day.level]
                    } ${isSelected ? 'ring-2 ring-white ring-offset-2 ring-offset-[#111622]' : ''}`}
                    title={`${day.shortLabel}: ${formatHoursMinutes(day.minutes)}`}
                  >
                    <span>{day.dayNum}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="mt-5 pt-4 border-t border-[#1E2638] flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="text-slate-300">
              <span className="font-semibold text-white">{selectedDayInfo.shortLabel}</span>
              <span className="mx-2 text-slate-600">·</span>
              <span className="font-mono tabular-nums text-amber-300">
                {formatHoursMinutes(selectedDayInfo.minutes)}
              </span>
              <span className="mx-2 text-slate-600">·</span>
              <span className="text-slate-400">
                {selectedDayInfo.count} {selectedDayInfo.count === 1 ? 'session' : 'sessions'}
              </span>
            </div>
            <span className="text-slate-400 font-mono tabular-nums">
              {selectedDayInfo.minutes >= dailyTargetMinutes
                ? 'Target Met'
                : `${formatHoursMinutes(Math.max(0, dailyTargetMinutes - selectedDayInfo.minutes))} short of target`}
            </span>
          </div>
        </section>
      </div>

      {/* Today's Study Log */}
      <section className="rounded-2xl bg-[#111622] border border-[#1E2638] p-5 sm:p-6">
        <div className="flex items-center justify-between gap-3 mb-4">
          <h2 className="text-base font-semibold text-white">Today&apos;s Focus Sessions</h2>
          <span className="text-xs font-mono tabular-nums text-slate-400">
            {todaySessions.length} entries · {formatHoursMinutes(todayMinutes)}
          </span>
        </div>

        {todaySessions.length === 0 ? (
          <p className="text-sm text-slate-400 py-4">
            No sessions logged today yet. Start the Pomodoro timer or Deep Work stopwatch to record your first block.
          </p>
        ) : (
          <div className="divide-y divide-[#1A2233]">
            {todaySessions.map((s) => (
              <div key={s.id} className="py-3 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: SUBJECT_COLORS[s.subject] }}
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-slate-100 truncate">
                      {s.label || `${s.subject} Study Session`}
                    </div>
                    <div className="text-xs text-slate-400 flex items-center gap-2 mt-0.5">
                      <span>{s.subject}</span>
                      <span aria-hidden="true">·</span>
                      <span className="capitalize">{s.mode}</span>
                      {s.distractions > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-rose-400">{s.distractions} distractions</span>
                        </>
                      )}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <span className="text-sm font-mono tabular-nums text-slate-200 flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5 text-slate-500" />
                    {formatHoursMinutes(s.durationMinutes)}
                  </span>
                  <button
                    onClick={() => onDeleteSession(s.id)}
                    className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:text-rose-400 hover:bg-[#192234] transition-colors"
                    aria-label="Delete session"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Manual Offline Log Modal */}
      {showManualModal && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="w-full sm:max-w-md rounded-t-3xl sm:rounded-2xl bg-[#111622] border border-[#243047] p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-semibold text-white">Log Offline Study Session</h3>
              <button
                onClick={() => setShowManualModal(false)}
                className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleManualSubmit} className="space-y-4">
              <div>
                <label className="block text-xs text-slate-400 mb-1.5">Subject</label>
                <select
                  value={manualSubject}
                  onChange={(e) => setManualSubject(e.target.value as Subject)}
                  className="w-full h-11 px-3 rounded-xl bg-[#0B0F19] border border-[#23304A] text-sm text-white"
                >
                  {SUBJECTS.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1.5">Duration (minutes)</label>
                <input
                  type="number"
                  min={5}
                  max={480}
                  value={manualMinutes}
                  onChange={(e) => setManualMinutes(Number(e.target.value))}
                  className="w-full h-11 px-3 rounded-xl bg-[#0B0F19] border border-[#23304A] text-sm font-mono tabular-nums text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1.5">Chapter / Activity (optional)</label>
                <input
                  type="text"
                  placeholder="e.g. Coaching class notes revision"
                  value={manualLabel}
                  onChange={(e) => setManualLabel(e.target.value)}
                  className="w-full h-11 px-3 rounded-xl bg-[#0B0F19] border border-[#23304A] text-sm text-white placeholder:text-slate-500"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowManualModal(false)}
                  className="px-4 py-2.5 rounded-xl text-sm text-slate-300 hover:bg-[#192234]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-sm"
                >
                  Save Session
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
