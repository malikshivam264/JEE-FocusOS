import React, { useState, useMemo } from 'react';
import {
  Plus,
  CheckCircle2,
  Circle,
  Trash2,
  Play,
  ArrowUpRight,
  RotateCcw,
  Sparkles,
  X,
  Loader2,
  AlertCircle,
  Clock,
} from 'lucide-react';
import {
  SUBJECTS,
  SUBJECT_COLORS,
  TASK_TYPES,
  PRIORITIES,
  normalizeSubject,
  normalizeTaskType,
  normalizePriority,
  type StudyTask,
  type Subject,
  type TaskType,
  type Priority,
  type SyllabusRoadmap,
} from '../types';
import { getTodayISO } from '../utils/storage';
import { MathText } from './MathText';
import { SyllabusRoadmapPanel } from './SyllabusRoadmapPanel';

interface PlannerWorkspaceProps {
  tasks: StudyTask[];
  roadmap: SyllabusRoadmap | null;
  onAddTask: (task: Omit<StudyTask, 'id' | 'createdAt'>) => void;
  onAddMultipleTasks: (tasks: Array<Omit<StudyTask, 'id' | 'createdAt'>>) => void;
  onToggleTask: (id: string) => void;
  onDeleteTask: (id: string) => void;
  onMoveToToday: (id: string) => void;
  onMoveToBacklog: (id: string) => void;
  onStartFocusForTask: (task: StudyTask) => void;
  onUpdateRoadmap: (roadmap: SyllabusRoadmap) => void;
  onLaunchQuizForChapter: (chapter: string, subject: Subject) => void;
}

interface GeneratedSchedule {
  dayTheme: string;
  coachNote: string;
  blocks: Array<{
    timeSlot: string;
    title: string;
    subject: string;
    type: string;
    priority: string;
    estimatedMinutes: number;
    focusTip: string;
  }>;
}

export const PlannerWorkspace: React.FC<PlannerWorkspaceProps> = ({
  tasks,
  roadmap,
  onAddTask,
  onAddMultipleTasks,
  onToggleTask,
  onDeleteTask,
  onMoveToToday,
  onMoveToBacklog,
  onStartFocusForTask,
  onUpdateRoadmap,
  onLaunchQuizForChapter,
}) => {
  const [subTab, setSubTab] = useState<'daily' | 'roadmap'>('daily');

  // New Task Form
  const [title, setTitle] = useState('');
  const [subject, setSubject] = useState<Subject>('Physics');
  const [taskType, setTaskType] = useState<TaskType>('PYQs');
  const [priority, setPriority] = useState<Priority>('High');
  const [estimatedMinutes, setEstimatedMinutes] = useState<number>(60);

  // Filters
  const [filterSubject, setFilterSubject] = useState<'All' | Subject>('All');
  const [filterType, setFilterType] = useState<'All' | TaskType>('All');

  // AI Smart Day Planner Modal State
  const [showAiPlanner, setShowAiPlanner] = useState(false);
  const [availableHours, setAvailableHours] = useState<number>(8);
  const [weakChapters, setWeakChapters] = useState<string>('');
  const [examFocus, setExamFocus] = useState<'JEE Main' | 'JEE Advanced' | 'Main & Advanced'>('Main & Advanced');
  const [plannerNotes, setPlannerNotes] = useState<string>('');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [generatedPlan, setGeneratedPlan] = useState<GeneratedSchedule | null>(null);

  const todayISO = getTodayISO();

  const { todayTasks, backlogTasks } = useMemo(() => {
    const filtered = tasks.filter((t) => {
      if (filterSubject !== 'All' && t.subject !== filterSubject) return false;
      if (filterType !== 'All' && t.type !== filterType) return false;
      return true;
    });

    const priorityRank: Record<Priority, number> = { High: 0, Medium: 1, Low: 2 };
    const sorter = (a: StudyTask, b: StudyTask) => {
      if (a.completed !== b.completed) return a.completed ? 1 : -1;
      return priorityRank[a.priority] - priorityRank[b.priority];
    };

    const today: StudyTask[] = [];
    const backlog: StudyTask[] = [];

    for (const t of filtered) {
      const isRolledOver = !t.completed && (t.scheduledDate < todayISO || t.isBacklogPinned);
      if (isRolledOver) {
        backlog.push(t);
      } else if (t.scheduledDate >= todayISO || t.completed) {
        if (t.scheduledDate === todayISO || (!t.isBacklogPinned && t.scheduledDate > todayISO)) {
          today.push(t);
        }
      }
    }

    return {
      todayTasks: today.sort(sorter),
      backlogTasks: backlog.sort(sorter),
    };
  }, [tasks, filterSubject, filterType, todayISO]);

  const completedTodayCount = todayTasks.filter((t) => t.completed).length;
  const totalTodayMinutes = todayTasks.reduce((acc, t) => acc + t.estimatedMinutes, 0);

  const handleAddSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    onAddTask({
      title: title.trim(),
      subject,
      type: taskType,
      priority,
      estimatedMinutes: Math.max(10, estimatedMinutes),
      completed: false,
      scheduledDate: todayISO,
    });
    setTitle('');
  };

  const handleGenerateSmartDay = async (e: React.FormEvent) => {
    e.preventDefault();
    setAiLoading(true);
    setAiError(null);
    setGeneratedPlan(null);

    try {
      const res = await fetch('/api/ai/plan-day', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          availableHours,
          weakChapters,
          examFocus,
          notes: plannerNotes,
        }),
      });
      const data = (await res.json()) as GeneratedSchedule & { error?: string };
      if (!res.ok) {
        throw new Error(data.error || 'Could not generate daily plan.');
      }
      setGeneratedPlan(data);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Failed to generate plan.');
    } finally {
      setAiLoading(false);
    }
  };

  const handleCommitGeneratedPlan = () => {
    if (!generatedPlan) return;
    const newTasks: Array<Omit<StudyTask, 'id' | 'createdAt'>> = generatedPlan.blocks.map((b) => ({
      title: `${b.timeSlot}: ${b.title}`,
      subject: normalizeSubject(b.subject),
      type: normalizeTaskType(b.type),
      priority: normalizePriority(b.priority),
      estimatedMinutes: b.estimatedMinutes || 60,
      completed: false,
      scheduledDate: todayISO,
      focusTip: b.focusTip,
    }));
    onAddMultipleTasks(newTasks);
    setShowAiPlanner(false);
    setGeneratedPlan(null);
  };

  const priorityTextColor = (p: Priority) =>
    p === 'High' ? 'text-rose-400' : p === 'Medium' ? 'text-amber-300' : 'text-slate-400';

  return (
    <div className="space-y-6">
      {/* Workspace 2 Header + Sub-Tab Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="inline-flex items-center p-1 rounded-xl bg-[#111622] border border-[#1E2638]">
          <button
            onClick={() => setSubTab('daily')}
            className={`px-4 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 ${
              subTab === 'daily'
                ? 'bg-amber-500 text-slate-950'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Daily To-Do & Backlog
          </button>
          <button
            onClick={() => setSubTab('roadmap')}
            className={`px-4 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 ${
              subTab === 'roadmap'
                ? 'bg-amber-500 text-slate-950'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            AI Syllabus Roadmap
          </button>
        </div>

        {subTab === 'daily' && (
          <button
            onClick={() => setShowAiPlanner(true)}
            className="min-h-[44px] px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs sm:text-sm flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
          >
            <Sparkles className="w-4 h-4" />
            AI Smart Day Planner
          </button>
        )}
      </div>

      {subTab === 'roadmap' ? (
        <SyllabusRoadmapPanel
          roadmap={roadmap}
          onUpdateRoadmap={onUpdateRoadmap}
          onAddTasksToToday={(newTasks) => {
            onAddMultipleTasks(newTasks);
            setSubTab('daily');
          }}
          onLaunchQuizForChapter={onLaunchQuizForChapter}
        />
      ) : (
        <>
          {/* Add Task Composer */}
          <section className="rounded-2xl bg-[#111622] border border-[#1E2638] p-5">
            <form onSubmit={handleAddSubmit} className="space-y-3.5">
              <div className="flex flex-col sm:flex-row gap-3">
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Add JEE task — e.g. Rotational Motion HC Verma Q1–25..."
                  className="flex-1 h-11 px-4 rounded-xl bg-[#0B0F19] border border-[#23304A] text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-500/60"
                />
                <button
                  type="submit"
                  disabled={!title.trim()}
                  className="h-11 px-5 rounded-xl bg-[#1C263B] hover:bg-[#25334F] disabled:opacity-40 text-white border border-[#2F3E5D] font-medium text-sm flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
                >
                  <Plus className="w-4 h-4" />
                  Add Task
                </button>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <select
                  value={subject}
                  onChange={(e) => setSubject(e.target.value as Subject)}
                  className="h-10 px-3 rounded-xl bg-[#0B0F19] border border-[#1E2638] text-xs text-slate-200"
                  aria-label="Task Subject"
                >
                  {SUBJECTS.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>

                <select
                  value={taskType}
                  onChange={(e) => setTaskType(e.target.value as TaskType)}
                  className="h-10 px-3 rounded-xl bg-[#0B0F19] border border-[#1E2638] text-xs text-slate-200"
                  aria-label="Task Type"
                >
                  {TASK_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>

                <select
                  value={priority}
                  onChange={(e) => setPriority(e.target.value as Priority)}
                  className="h-10 px-3 rounded-xl bg-[#0B0F19] border border-[#1E2638] text-xs text-slate-200"
                  aria-label="Task Priority"
                >
                  {PRIORITIES.map((p) => (
                    <option key={p} value={p}>
                      {p} Priority
                    </option>
                  ))}
                </select>

                <div className="relative flex items-center">
                  <input
                    type="number"
                    min={10}
                    max={300}
                    step={5}
                    value={estimatedMinutes}
                    onChange={(e) => setEstimatedMinutes(Number(e.target.value))}
                    className="w-full h-10 pl-3 pr-10 rounded-xl bg-[#0B0F19] border border-[#1E2638] text-xs font-mono tabular-nums text-slate-200"
                    aria-label="Estimated minutes"
                  />
                  <span className="absolute right-3 text-[11px] text-slate-500 pointer-events-none">min</span>
                </div>
              </div>
            </form>
          </section>

          {/* Filter Strip */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {(['All', ...SUBJECTS] as const).map((s) => (
                <button
                  key={s}
                  onClick={() => setFilterSubject(s)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    filterSubject === s
                      ? 'bg-[#1D273B] text-white border border-slate-600'
                      : 'text-slate-400 hover:text-slate-200 border border-transparent'
                  }`}
                >
                  {s}
                </button>
              ))}
            </div>

            <select
              value={filterType}
              onChange={(e) => setFilterType(e.target.value as 'All' | TaskType)}
              className="h-9 px-3 rounded-lg bg-[#111622] border border-[#1E2638] text-xs text-slate-300"
              aria-label="Filter by Task Type"
            >
              <option value="All">All Types</option>
              {TASK_TYPES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </div>

          {/* Main 2-Column Grid: Today's Tasks + Auto-Rolled Backlog */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Today's Plan */}
            <section className="lg:col-span-7 rounded-2xl bg-[#111622] border border-[#1E2638] p-5 sm:p-6">
              <div className="flex items-center justify-between gap-2 pb-4 border-b border-[#1A2233]">
                <div>
                  <h2 className="text-base font-semibold text-white">Today&apos;s Study Queue</h2>
                  <p className="text-xs text-slate-400 mt-0.5 font-mono tabular-nums">
                    {completedTodayCount}/{todayTasks.length} completed · {Math.round(totalTodayMinutes / 60 * 10) / 10}h planned
                  </p>
                </div>
              </div>

              {todayTasks.length === 0 ? (
                <div className="py-10 text-center space-y-3">
                  <p className="text-sm text-slate-400">
                    No tasks scheduled for today matching your filters.
                  </p>
                  <button
                    onClick={() => setShowAiPlanner(true)}
                    className="px-4 py-2 rounded-xl bg-[#192234] hover:bg-[#23304A] border border-[#2B3750] text-xs font-medium text-amber-300"
                  >
                    Generate a balanced 3-subject schedule with AI
                  </button>
                </div>
              ) : (
                <div className="divide-y divide-[#1A2233] mt-1">
                  {todayTasks.map((task) => (
                    <div key={task.id} className="py-4 flex items-start justify-between gap-3">
                      <div className="flex items-start gap-3 min-w-0">
                        <button
                          onClick={() => onToggleTask(task.id)}
                          className="mt-0.5 min-w-[28px] min-h-[28px] flex items-center justify-center text-slate-400 hover:text-amber-400 shrink-0"
                          aria-label={task.completed ? 'Mark incomplete' : 'Mark complete'}
                        >
                          {task.completed ? (
                            <CheckCircle2 className="w-5 h-5 text-emerald-400" />
                          ) : (
                            <Circle className="w-5 h-5" />
                          )}
                        </button>
                        <div className="min-w-0">
                          <div
                            className={`text-sm font-medium leading-snug ${
                              task.completed ? 'line-through text-slate-500' : 'text-slate-100'
                            }`}
                          >
                            {task.title}
                          </div>
                          {/* Unboxed metadata with typographic separators */}
                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-400">
                            <span style={{ color: SUBJECT_COLORS[task.subject] }}>{task.subject}</span>
                            <span aria-hidden="true">·</span>
                            <span>{task.type}</span>
                            <span aria-hidden="true">·</span>
                            <span className={priorityTextColor(task.priority)}>{task.priority} Priority</span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums flex items-center gap-1">
                              <Clock className="w-3 h-3" />
                              {task.estimatedMinutes}m
                            </span>
                          </div>
                          {task.focusTip && (
                            <div className="mt-2 text-xs text-slate-300 bg-[#0B0F19] border border-[#1A2233] rounded-lg px-3 py-1.5">
                              <MathText text={task.focusTip} />
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        {!task.completed && (
                          <button
                            onClick={() => onStartFocusForTask(task)}
                            className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-amber-400 hover:bg-amber-500/15 transition-colors"
                            title="Start Focus Timer for this task"
                            aria-label="Start Focus Timer for this task"
                          >
                            <Play className="w-4 h-4 fill-current" />
                          </button>
                        )}
                        {!task.completed && (
                          <button
                            onClick={() => onMoveToBacklog(task.id)}
                            className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-200 hover:bg-[#192234] transition-colors"
                            title="Defer to Backlog"
                            aria-label="Defer to Backlog"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          onClick={() => onDeleteTask(task.id)}
                          className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:text-rose-400 hover:bg-[#192234] transition-colors"
                          aria-label="Delete task"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Backlog Section (Automatic Rollover) */}
            <section className="lg:col-span-5 rounded-2xl bg-[#111622] border border-[#1E2638] p-5 sm:p-6">
              <div className="flex items-center justify-between gap-2 pb-4 border-b border-[#1A2233]">
                <div>
                  <h2 className="text-base font-semibold text-white">Backlog Rollover</h2>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Unfinished past tasks automatically collect here — pull them into today when ready
                  </p>
                </div>
                <span className="text-sm font-mono tabular-nums font-semibold text-amber-300 shrink-0">
                  {backlogTasks.length}
                </span>
              </div>

              {backlogTasks.length === 0 ? (
                <p className="text-sm text-slate-400 py-8 text-center">
                  Zero backlog! You are completely caught up on past JEE targets.
                </p>
              ) : (
                <div className="divide-y divide-[#1A2233] mt-1">
                  {backlogTasks.map((task) => (
                    <div key={task.id} className="py-3.5 space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-slate-200 leading-snug">
                            {task.title}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-slate-400">
                            <span style={{ color: SUBJECT_COLORS[task.subject] }}>{task.subject}</span>
                            <span aria-hidden="true">·</span>
                            <span>{task.type}</span>
                            <span aria-hidden="true">·</span>
                            <span className={priorityTextColor(task.priority)}>{task.priority}</span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums">From {task.scheduledDate}</span>
                          </div>
                        </div>
                        <button
                          onClick={() => onDeleteTask(task.id)}
                          className="min-w-[32px] min-h-[32px] flex items-center justify-center rounded-lg text-slate-500 hover:text-rose-400 shrink-0"
                          aria-label="Delete backlog task"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => onMoveToToday(task.id)}
                          className="px-3 py-1.5 rounded-lg bg-[#192234] hover:bg-[#23304A] border border-[#2B3750] text-xs font-medium text-amber-300 flex items-center gap-1 transition-colors"
                        >
                          Pull to Today
                          <ArrowUpRight className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => onToggleTask(task.id)}
                          className="px-3 py-1.5 rounded-lg bg-[#0B0F19] hover:bg-[#192234] border border-[#1E2638] text-xs text-slate-300 transition-colors"
                        >
                          Mark Done
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        </>
      )}

      {/* AI Smart Day Planner Modal */}
      {showAiPlanner && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="w-full sm:max-w-2xl max-h-[90vh] overflow-y-auto rounded-t-3xl sm:rounded-2xl bg-[#111622] border border-[#243047] p-6">
            <div className="flex items-center justify-between gap-3 pb-4 border-b border-[#1E2638]">
              <div>
                <h3 className="text-base font-semibold text-white">AI Smart Day Planner</h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Auto-generates a balanced Physics, Chemistry & Maths schedule around your weak chapters
                </p>
              </div>
              <button
                onClick={() => setShowAiPlanner(false)}
                className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleGenerateSmartDay} className="mt-5 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs text-slate-400 mb-1.5">Available Study Hours Today</label>
                  <input
                    type="number"
                    min={2}
                    max={16}
                    value={availableHours}
                    onChange={(e) => setAvailableHours(Number(e.target.value))}
                    className="w-full h-11 px-3.5 rounded-xl bg-[#0B0F19] border border-[#23304A] text-sm font-mono tabular-nums text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1.5">Target Focus</label>
                  <select
                    value={examFocus}
                    onChange={(e) => setExamFocus(e.target.value as typeof examFocus)}
                    className="w-full h-11 px-3.5 rounded-xl bg-[#0B0F19] border border-[#23304A] text-sm text-white"
                  >
                    <option value="Main & Advanced">JEE Main & Advanced</option>
                    <option value="JEE Main">JEE Main Only</option>
                    <option value="JEE Advanced">JEE Advanced Intensive</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs text-slate-400 mb-1.5">Weak Chapters / Topics to Prioritize</label>
                <textarea
                  rows={2}
                  value={weakChapters}
                  onChange={(e) => setWeakChapters(e.target.value)}
                  placeholder="e.g. Rotational Mechanics, Ionic Equilibrium, Aldol Reaction, Definite Integration"
                  className="w-full p-3.5 rounded-xl bg-[#0B0F19] border border-[#23304A] text-sm text-white placeholder:text-slate-500 resize-none"
                />
              </div>

              <div>
                <label className="block text-xs text-slate-400 mb-1.5">Constraints / Coaching Notes (optional)</label>
                <input
                  type="text"
                  value={plannerNotes}
                  onChange={(e) => setPlannerNotes(e.target.value)}
                  placeholder="e.g. Have coaching from 4 PM to 7 PM, prefer Maths in the morning"
                  className="w-full h-11 px-3.5 rounded-xl bg-[#0B0F19] border border-[#23304A] text-sm text-white placeholder:text-slate-500"
                />
              </div>

              {aiError && (
                <div className="rounded-xl bg-rose-950/60 border border-rose-500/40 px-4 py-3 text-xs text-rose-200 flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  {aiError}
                </div>
              )}

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowAiPlanner(false)}
                  className="px-4 py-2.5 rounded-xl text-sm text-slate-300 hover:bg-[#192234]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={aiLoading}
                  className="px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-semibold text-sm flex items-center gap-2"
                >
                  {aiLoading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Building 3-Subject Schedule...
                    </>
                  ) : (
                    <>
                      <Sparkles className="w-4 h-4" />
                      Generate Schedule
                    </>
                  )}
                </button>
              </div>
            </form>

            {/* Generated Preview */}
            {generatedPlan && (
              <div className="mt-6 pt-5 border-t border-[#1E2638] space-y-4">
                <div>
                  <div className="text-sm font-semibold text-amber-300">{generatedPlan.dayTheme}</div>
                  <p className="text-xs text-slate-300 mt-1">{generatedPlan.coachNote}</p>
                </div>

                <div className="divide-y divide-[#1A2233] rounded-xl bg-[#0B0F19] border border-[#1E2638] px-4">
                  {generatedPlan.blocks.map((block, idx) => {
                    const normSub = normalizeSubject(block.subject);
                    return (
                      <div key={idx} className="py-3 space-y-1">
                        <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
                          <span className="font-mono text-slate-300">{block.timeSlot}</span>
                          <span className="font-mono tabular-nums">{block.estimatedMinutes} min</span>
                        </div>
                        <div className="text-sm font-medium text-white">{block.title}</div>
                        <div className="text-xs text-slate-400 flex items-center gap-2">
                          <span style={{ color: SUBJECT_COLORS[normSub] }}>{normSub}</span>
                          <span aria-hidden="true">·</span>
                          <span>{block.type}</span>
                          <span aria-hidden="true">·</span>
                          <span>{block.priority} Priority</span>
                        </div>
                        {block.focusTip && (
                          <div className="text-xs text-slate-300 pt-1">
                            <MathText text={block.focusTip} />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                <button
                  onClick={handleCommitGeneratedPlan}
                  className="w-full h-12 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-sm flex items-center justify-center gap-2 transition-colors"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  Add All {generatedPlan.blocks.length} Blocks to Today&apos;s To-Do
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
