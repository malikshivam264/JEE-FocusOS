import React, { useState, useMemo } from 'react';
import {
  Calendar,
  CheckCircle2,
  Circle,
  Loader2,
  Plus,
  Compass,
  PlayCircle,
  ArrowRight,
  Target,
  AlertCircle,
} from 'lucide-react';
import {
  SUBJECT_COLORS,
  normalizeSubject,
  normalizeTaskType,
  type SyllabusRoadmap,
  type StudyTask,
  type Subject,
  type HighWeightageChapter,
} from '../types';
import { getFutureDateISO, getTodayISO } from '../utils/storage';
import { MathText } from './MathText';

interface SyllabusRoadmapPanelProps {
  roadmap: SyllabusRoadmap | null;
  onUpdateRoadmap: (roadmap: SyllabusRoadmap) => void;
  onAddTasksToToday: (tasks: Array<Omit<StudyTask, 'id' | 'createdAt'>>) => void;
  onLaunchQuizForChapter: (chapter: string, subject: Subject) => void;
}

const GRADE_LEVELS: SyllabusRoadmap['gradeLevel'][] = [
  'Class 11',
  'Class 12',
  'Dropper / Repeater',
];

const EXAM_PRESETS = [
  { label: 'JEE Main Session 1 (Jan)', date: '2027-01-24' },
  { label: 'JEE Main Session 2 (Apr)', date: '2027-04-04' },
  { label: 'JEE Advanced (May)', date: '2027-05-18' },
];

export const SyllabusRoadmapPanel: React.FC<SyllabusRoadmapPanelProps> = ({
  roadmap,
  onUpdateRoadmap,
  onAddTasksToToday,
  onLaunchQuizForChapter,
}) => {
  const [gradeLevel, setGradeLevel] = useState<SyllabusRoadmap['gradeLevel']>(
    roadmap?.gradeLevel || 'Class 12'
  );
  const [targetExamType, setTargetExamType] = useState<string>(
    roadmap?.targetExamType || 'JEE Main Session 2'
  );
  const [targetExamDate, setTargetExamDate] = useState<string>(
    roadmap?.targetExamDate || getFutureDateISO(98)
  );
  const [dailyHours, setDailyHours] = useState<number>(roadmap?.dailyHours || 8);
  const [weakSubjects, setWeakSubjects] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pushedWeekNum, setPushedWeekNum] = useState<number | null>(null);
  const [showGenerator, setShowGenerator] = useState<boolean>(!roadmap);

  const liveDaysRemaining = useMemo(() => {
    const today = new Date(getTodayISO() + 'T00:00:00').getTime();
    const target = new Date(targetExamDate + 'T00:00:00').getTime();
    return Math.max(1, Math.ceil((target - today) / (1000 * 60 * 60 * 24)));
  }, [targetExamDate]);

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/ai/syllabus-roadmap', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          gradeLevel,
          targetExamDate,
          targetExamType,
          dailyHours,
          weakSubjects,
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        roadmapTitle?: string;
        strategySummary?: string;
        daysRemaining?: number;
        highWeightageChapters?: Array<{
          subject: string;
          chapter: string;
          weightage: string;
          roiTier: string;
          keySubtopics: string;
        }>;
        weeks?: Array<{
          weekNumber: number;
          label: string;
          phase: string;
          goal: string;
          topics: Array<{
            subject: string;
            chapter: string;
            weightageLabel: string;
            targetPractice: string;
            taskType: string;
            keyFormula: string;
          }>;
        }>;
      };

      if (!res.ok) {
        throw new Error(data.error || 'Could not generate syllabus roadmap.');
      }

      const nextRoadmap: SyllabusRoadmap = {
        id: `rm-${Date.now()}`,
        gradeLevel,
        targetExamType,
        targetExamDate,
        dailyHours,
        roadmapTitle: data.roadmapTitle || `${gradeLevel} JEE High-Weightage Roadmap`,
        strategySummary: data.strategySummary || '',
        daysRemaining: liveDaysRemaining,
        createdAt: new Date().toISOString(),
        highWeightageChapters: (data.highWeightageChapters || []).map((ch, idx) => ({
          id: `hw-${Date.now()}-${idx}`,
          subject: normalizeSubject(ch.subject),
          chapter: ch.chapter,
          weightage: ch.weightage,
          roiTier:
            ch.roiTier === 'Must Master' || ch.roiTier === 'Score Booster'
              ? ch.roiTier
              : 'High ROI',
          keySubtopics: ch.keySubtopics,
          status: 'Not Started',
        })),
        weeks: (data.weeks || []).map((w, wIdx) => ({
          weekNumber: w.weekNumber || wIdx + 1,
          label: w.label || `Week ${wIdx + 1}`,
          phase: w.phase || 'Core Sprint',
          goal: w.goal || '',
          topics: (w.topics || []).map((t, tIdx) => ({
            id: `rt-${Date.now()}-${wIdx}-${tIdx}`,
            subject: normalizeSubject(t.subject),
            chapter: t.chapter,
            weightageLabel: t.weightageLabel,
            targetPractice: t.targetPractice,
            taskType: normalizeTaskType(t.taskType),
            keyFormula: t.keyFormula,
            completed: false,
          })),
        })),
      };

      onUpdateRoadmap(nextRoadmap);
      setShowGenerator(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate roadmap.');
    } finally {
      setLoading(false);
    }
  };

  const toggleTopicComplete = (weekNumber: number, topicId: string) => {
    if (!roadmap) return;
    onUpdateRoadmap({
      ...roadmap,
      weeks: roadmap.weeks.map((w) =>
        w.weekNumber !== weekNumber
          ? w
          : {
              ...w,
              topics: w.topics.map((t) =>
                t.id === topicId ? { ...t, completed: !t.completed } : t
              ),
            }
      ),
    });
  };

  const cycleChapterStatus = (chapterId: string) => {
    if (!roadmap) return;
    const order: HighWeightageChapter['status'][] = ['Not Started', 'In Progress', 'Mastered'];
    onUpdateRoadmap({
      ...roadmap,
      highWeightageChapters: roadmap.highWeightageChapters.map((ch) => {
        if (ch.id !== chapterId) return ch;
        const nextIdx = (order.indexOf(ch.status) + 1) % order.length;
        return { ...ch, status: order[nextIdx] };
      }),
    });
  };

  const pushWeekToToday = (weekNumber: number) => {
    if (!roadmap) return;
    const week = roadmap.weeks.find((w) => w.weekNumber === weekNumber);
    if (!week) return;
    const today = getTodayISO();
    const newTasks: Array<Omit<StudyTask, 'id' | 'createdAt'>> = week.topics
      .filter((t) => !t.completed)
      .map((t) => ({
        title: `${t.chapter} — ${t.targetPractice}`,
        subject: t.subject,
        type: t.taskType,
        priority: 'High',
        estimatedMinutes: 75,
        completed: false,
        scheduledDate: today,
        focusTip: t.keyFormula,
      }));
    if (newTasks.length > 0) {
      onAddTasksToToday(newTasks);
      setPushedWeekNum(weekNumber);
      window.setTimeout(() => setPushedWeekNum(null), 2500);
    }
  };

  const completionStats = useMemo(() => {
    if (!roadmap) return { done: 0, total: 0, pct: 0 };
    const all = roadmap.weeks.flatMap((w) => w.topics);
    const done = all.filter((t) => t.completed).length;
    return {
      done,
      total: all.length,
      pct: all.length > 0 ? Math.round((done / all.length) * 100) : 0,
    };
  }, [roadmap]);

  return (
    <div className="space-y-6">
      {/* Configuration Header / Generator Card */}
      <section className="rounded-2xl bg-[#111622] border border-[#1E2638] p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-white">AI Syllabus Roadmap</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Prioritized weekly JEE study plan anchored on past-paper chapter weightage
            </p>
          </div>
          {roadmap && (
            <button
              onClick={() => setShowGenerator((s) => !s)}
              className="px-3.5 py-2 rounded-xl bg-[#192234] hover:bg-[#23304A] border border-[#2B3750] text-xs font-medium text-slate-200 whitespace-nowrap shrink-0"
            >
              {showGenerator ? 'Hide Settings' : 'Regenerate Plan'}
            </button>
          )}
        </div>

        {showGenerator && (
          <form onSubmit={handleGenerate} className="mt-5 pt-5 border-t border-[#1E2638] space-y-5">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
              {/* Grade Level */}
              <div>
                <label className="block text-xs text-slate-400 mb-1.5">Current Grade Level</label>
                <div className="grid grid-cols-1 gap-1.5">
                  <select
                    value={gradeLevel}
                    onChange={(e) => setGradeLevel(e.target.value as SyllabusRoadmap['gradeLevel'])}
                    className="w-full h-11 px-3 rounded-xl bg-[#0B0F19] border border-[#23304A] text-sm text-white"
                  >
                    {GRADE_LEVELS.map((g) => (
                      <option key={g} value={g}>
                        {g}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Target Exam Date */}
              <div>
                <label className="block text-xs text-slate-400 mb-1.5">
                  Target Exam Date ({liveDaysRemaining} days · ~{Math.ceil(liveDaysRemaining / 7)} wks)
                </label>
                <input
                  type="date"
                  required
                  value={targetExamDate}
                  onChange={(e) => setTargetExamDate(e.target.value)}
                  className="w-full h-11 px-3 rounded-xl bg-[#0B0F19] border border-[#23304A] text-sm font-mono text-white"
                />
              </div>

              {/* Target Exam */}
              <div>
                <label className="block text-xs text-slate-400 mb-1.5">Target Exam</label>
                <input
                  type="text"
                  value={targetExamType}
                  onChange={(e) => setTargetExamType(e.target.value)}
                  placeholder="e.g. JEE Main Session 1"
                  className="w-full h-11 px-3 rounded-xl bg-[#0B0F19] border border-[#23304A] text-sm text-white"
                />
              </div>

              {/* Daily Capacity */}
              <div>
                <label className="block text-xs text-slate-400 mb-1.5">Daily Study Hours</label>
                <input
                  type="number"
                  min={2}
                  max={15}
                  value={dailyHours}
                  onChange={(e) => setDailyHours(Number(e.target.value))}
                  className="w-full h-11 px-3 rounded-xl bg-[#0B0F19] border border-[#23304A] text-sm font-mono tabular-nums text-white"
                />
              </div>
            </div>

            {/* Quick Exam Date Presets */}
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-slate-500">Quick exam dates:</span>
              {EXAM_PRESETS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => {
                    setTargetExamType(p.label.split(' (')[0]);
                    setTargetExamDate(p.date);
                  }}
                  className="px-3 py-1.5 rounded-lg bg-[#0B0F19] hover:bg-[#192234] border border-[#1E2638] text-slate-300 transition-colors"
                >
                  {p.label}
                </button>
              ))}
            </div>

            <div>
              <label className="block text-xs text-slate-400 mb-1.5">
                Weak chapters or priority focus (optional)
              </label>
              <input
                type="text"
                value={weakSubjects}
                onChange={(e) => setWeakSubjects(e.target.value)}
                placeholder="e.g. Weak in Rotational Mechanics & Organic mechanisms, strong in Algebra"
                className="w-full h-11 px-3.5 rounded-xl bg-[#0B0F19] border border-[#23304A] text-sm text-white placeholder:text-slate-500"
              />
            </div>

            {error && (
              <div className="rounded-xl bg-rose-950/60 border border-rose-500/40 px-4 py-3 text-xs text-rose-200 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="min-h-[46px] px-6 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-semibold text-sm flex items-center gap-2 transition-colors"
            >
              {loading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Analyzing past JEE weightage & building weekly plan...
                </>
              ) : (
                <>
                  <Compass className="w-4 h-4" />
                  Generate High-Weightage Roadmap
                </>
              )}
            </button>
          </form>
        )}
      </section>

      {/* Active Roadmap Output */}
      {roadmap && (
        <>
          {/* Strategy Summary & Progress Bar */}
          <section className="rounded-2xl bg-[#111622] border border-[#1E2638] p-5 sm:p-6">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="max-w-3xl">
                <div className="text-xs text-slate-400 flex flex-wrap items-center gap-2">
                  <span>{roadmap.gradeLevel}</span>
                  <span aria-hidden="true">·</span>
                  <span>{roadmap.targetExamType}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums text-amber-300">
                    Target {roadmap.targetExamDate}
                  </span>
                </div>
                <h3 className="text-lg font-bold text-white mt-1">{roadmap.roadmapTitle}</h3>
                <p className="text-sm text-slate-300 mt-1.5 leading-relaxed">{roadmap.strategySummary}</p>
              </div>
              <div className="text-left sm:text-right shrink-0">
                <div className="text-xs text-slate-400">Roadmap Progress</div>
                <div className="text-2xl font-bold font-mono tabular-nums text-white mt-0.5">
                  {completionStats.pct}%
                </div>
                <div className="text-xs font-mono tabular-nums text-slate-400">
                  {completionStats.done} / {completionStats.total} topics done
                </div>
              </div>
            </div>
            <div className="mt-4 h-2 rounded-full bg-[#1B2335] overflow-hidden">
              <div
                className="h-full bg-amber-500 transition-all duration-300"
                style={{ width: `${completionStats.pct}%` }}
              />
            </div>
          </section>

          {/* High-Weightage Past-Paper Priority Matrix */}
          {roadmap.highWeightageChapters.length > 0 && (
            <section className="rounded-2xl bg-[#111622] border border-[#1E2638] p-5 sm:p-6">
              <div className="flex items-center justify-between gap-2 mb-4">
                <div>
                  <h3 className="text-base font-semibold text-white">High-Weightage Past-Paper Matrix</h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Click any chapter&apos;s status button to track mastery across top-ROI JEE topics
                  </p>
                </div>
                <Target className="w-4 h-4 text-amber-400 shrink-0" />
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                {roadmap.highWeightageChapters.map((ch) => {
                  const statusColor =
                    ch.status === 'Mastered'
                      ? 'text-emerald-400 border-emerald-500/40 bg-emerald-950/30'
                      : ch.status === 'In Progress'
                      ? 'text-amber-300 border-amber-500/40 bg-amber-950/30'
                      : 'text-slate-400 border-[#23304A] bg-[#0B0F19]';
                  return (
                    <div
                      key={ch.id}
                      className="rounded-xl bg-[#0B0F19] border border-[#1B2436] p-4 flex flex-col justify-between gap-3"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
                          <span className="flex items-center gap-1.5 min-w-0 truncate">
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{ backgroundColor: SUBJECT_COLORS[ch.subject] }}
                            />
                            <span className="truncate">{ch.subject}</span>
                            <span aria-hidden="true">·</span>
                            <span className="text-amber-300 shrink-0">{ch.roiTier}</span>
                          </span>
                        </div>
                        <div className="text-sm font-semibold text-white mt-1.5">{ch.chapter}</div>
                        <div className="text-xs font-mono tabular-nums text-slate-400 mt-1">
                          {ch.weightage}
                        </div>
                        <div className="text-xs text-slate-400 mt-2 leading-relaxed">
                          <MathText text={ch.keySubtopics} />
                        </div>
                      </div>
                      <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#182032]">
                        <button
                          onClick={() => cycleChapterStatus(ch.id)}
                          className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-medium transition-colors whitespace-nowrap ${statusColor}`}
                        >
                          {ch.status}
                        </button>
                        <button
                          onClick={() => onLaunchQuizForChapter(ch.chapter, ch.subject)}
                          className="text-xs text-slate-300 hover:text-amber-300 flex items-center gap-1 transition-colors whitespace-nowrap"
                        >
                          CBT Test
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Weekly Prioritized Study Plan */}
          <section className="space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-white">Prioritized Weekly Study Plan</h3>
              <span className="text-xs text-slate-400 font-mono tabular-nums">
                {roadmap.weeks.length} milestones
              </span>
            </div>

            <div className="space-y-4">
              {roadmap.weeks.map((week) => {
                const doneInWeek = week.topics.filter((t) => t.completed).length;
                return (
                  <div
                    key={week.weekNumber}
                    className="rounded-2xl bg-[#111622] border border-[#1E2638] p-5"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-[#1A2233]">
                      <div>
                        <div className="flex items-center gap-2 text-xs text-slate-400">
                          <Calendar className="w-3.5 h-3.5 text-amber-400" />
                          <span className="font-semibold text-amber-300">{week.label}</span>
                          <span aria-hidden="true">·</span>
                          <span>{week.phase}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">
                            {doneInWeek}/{week.topics.length} done
                          </span>
                        </div>
                        <p className="text-sm text-slate-200 mt-1">{week.goal}</p>
                      </div>

                      <button
                        onClick={() => pushWeekToToday(week.weekNumber)}
                        className="px-3.5 py-2 rounded-xl bg-[#192234] hover:bg-[#23304A] border border-[#2B3750] text-xs font-medium text-slate-100 flex items-center gap-1.5 whitespace-nowrap shrink-0"
                      >
                        {pushedWeekNum === week.weekNumber ? (
                          <>
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                            Added to Today
                          </>
                        ) : (
                          <>
                            <Plus className="w-3.5 h-3.5" />
                            Push Week to Today
                          </>
                        )}
                      </button>
                    </div>

                    <div className="divide-y divide-[#1A2233] mt-1">
                      {week.topics.map((topic) => (
                        <div key={topic.id} className="py-3.5 flex items-start justify-between gap-3">
                          <div className="flex items-start gap-3 min-w-0">
                            <button
                              onClick={() => toggleTopicComplete(week.weekNumber, topic.id)}
                              className="mt-0.5 min-w-[28px] min-h-[28px] flex items-center justify-center text-slate-400 hover:text-amber-400 shrink-0"
                              aria-label={topic.completed ? 'Mark incomplete' : 'Mark complete'}
                            >
                              {topic.completed ? (
                                <CheckCircle2 className="w-5 h-5 text-emerald-400" />
                              ) : (
                                <Circle className="w-5 h-5" />
                              )}
                            </button>
                            <div className="min-w-0">
                              <div
                                className={`text-sm font-medium ${
                                  topic.completed ? 'line-through text-slate-500' : 'text-slate-100'
                                }`}
                              >
                                {topic.chapter}
                              </div>
                              <div className="text-xs text-slate-400 flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-0.5">
                                <span style={{ color: SUBJECT_COLORS[topic.subject] }}>{topic.subject}</span>
                                <span aria-hidden="true">·</span>
                                <span>{topic.weightageLabel}</span>
                                <span aria-hidden="true">·</span>
                                <span>{topic.targetPractice}</span>
                                <span aria-hidden="true">·</span>
                                <span>{topic.taskType}</span>
                              </div>
                              {topic.keyFormula && (
                                <div className="mt-1.5 text-xs text-slate-300 bg-[#0B0F19] border border-[#1A2233] rounded-lg px-3 py-2 inline-block max-w-full overflow-x-auto">
                                  <MathText text={topic.keyFormula} />
                                </div>
                              )}
                            </div>
                          </div>

                          <button
                            onClick={() => onLaunchQuizForChapter(topic.chapter, topic.subject)}
                            className="px-3 py-2 rounded-lg bg-[#0B0F19] hover:bg-[#192234] border border-[#1E2638] text-xs text-slate-300 hover:text-amber-300 flex items-center gap-1.5 shrink-0 whitespace-nowrap"
                            title="Take 10-question CBT mock on this chapter"
                          >
                            <PlayCircle className="w-3.5 h-3.5" />
                            Quiz
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        </>
      )}
    </div>
  );
};
