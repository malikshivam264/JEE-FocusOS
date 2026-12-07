import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  Play,
  Flag,
  ChevronLeft,
  ChevronRight,
  CheckCircle2,
  XCircle,
  MinusCircle,
  Loader2,
  Upload,
  RotateCcw,
  Trash2,
  AlertCircle,
  Clock,
  ChevronDown,
  ChevronUp,
  X,
} from 'lucide-react';
import {
  SUBJECTS,
  SUBJECT_COLORS,
  normalizeSubject,
  type Subject,
  type NotePack,
  type QuizQuestion,
  type MistakeItem,
  type MockHistoryItem,
  type DoubtSolution,
} from '../types';
import { prepareFileForAI, type EncodedFile } from '../utils/fileHelpers';
import { MathText } from './MathText';
import { DoubtSolverPanel } from './DoubtSolverPanel';

export interface QuizPrefillRequest {
  chapter?: string;
  subject?: Subject;
  sourceText?: string;
  noteTitle?: string;
}

interface CbtVaultWorkspaceProps {
  notePacks: NotePack[];
  mistakes: MistakeItem[];
  mockHistory: MockHistoryItem[];
  doubts: DoubtSolution[];
  prefillRequest: QuizPrefillRequest | null;
  onClearPrefill: () => void;
  onSaveMistakes: (items: MistakeItem[]) => void;
  onResolveMistakes: (questionIds: string[]) => void;
  onToggleMistakeResolved: (id: string) => void;
  onDeleteMistake: (id: string) => void;
  onAddMockHistory: (item: MockHistoryItem) => void;
  onAddDoubt: (doubt: DoubtSolution) => void;
  onDeleteDoubt: (id: string) => void;
}

type CbtSubTab = 'mock' | 'vault' | 'doubt';

interface ActiveQuiz {
  title: string;
  subject: Subject;
  chapter: string;
  isMistakeRetest: boolean;
  durationSeconds: number;
  questions: QuizQuestion[];
}

interface QuizResultSummary {
  quiz: ActiveQuiz;
  score: number;
  maxScore: number;
  correct: number;
  incorrect: number;
  skipped: number;
  timeTakenSeconds: number;
  answers: Record<string, string>;
  verdicts: Record<string, 'correct' | 'incorrect' | 'skipped'>;
  newlySavedMistakes: number;
  resolvedMistakes: number;
}

function formatTimer(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function isNumericalCorrect(userVal: string, expectedVal: string): boolean {
  const a = Number(userVal.trim());
  const b = Number(expectedVal.trim());
  if (Number.isNaN(a) || Number.isNaN(b)) {
    return userVal.trim().toLowerCase() === expectedVal.trim().toLowerCase();
  }
  return Math.abs(a - b) <= Math.max(0.02, Math.abs(b) * 0.01);
}

export const CbtVaultWorkspace: React.FC<CbtVaultWorkspaceProps> = ({
  notePacks,
  mistakes,
  mockHistory,
  doubts,
  prefillRequest,
  onClearPrefill,
  onSaveMistakes,
  onResolveMistakes,
  onToggleMistakeResolved,
  onDeleteMistake,
  onAddMockHistory,
  onAddDoubt,
  onDeleteDoubt,
}) => {
  const [subTab, setSubTab] = useState<CbtSubTab>('mock');

  // Quiz Generator State
  const [chapterInput, setChapterInput] = useState('');
  const [subjectInput, setSubjectInput] = useState<Subject>('Physics');
  const [difficulty, setDifficulty] = useState<'JEE Main' | 'JEE Advanced'>('JEE Main');
  const [durationMins, setDurationMins] = useState<number>(25);
  const [selectedNoteId, setSelectedNoteId] = useState<string>('');
  const [uploadedNoteFile, setUploadedNoteFile] = useState<EncodedFile | null>(null);
  const [generating, setGenerating] = useState(false);
  const [genError, setGenError] = useState<string | null>(null);
  const noteFileRef = useRef<HTMLInputElement | null>(null);

  // Live CBT State
  const [activeQuiz, setActiveQuiz] = useState<ActiveQuiz | null>(null);
  const [currentIdx, setCurrentIdx] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [markedReview, setMarkedReview] = useState<Record<string, boolean>>({});
  const [visited, setVisited] = useState<Record<string, boolean>>({});
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [result, setResult] = useState<QuizResultSummary | null>(null);

  // Mistake Vault Filters
  const [vaultSubjectFilter, setVaultSubjectFilter] = useState<'All' | Subject>('All');
  const [vaultShowResolved, setVaultShowResolved] = useState<boolean>(false);
  const [expandedMistakeId, setExpandedMistakeId] = useState<string | null>(null);

  // Handle Prefill from Roadmap or Note Studio
  useEffect(() => {
    if (prefillRequest) {
      setSubTab('mock');
      setResult(null);
      if (prefillRequest.chapter) setChapterInput(prefillRequest.chapter);
      if (prefillRequest.subject) setSubjectInput(prefillRequest.subject);
      if (prefillRequest.noteTitle) {
        const match = notePacks.find((n) => n.title === prefillRequest.noteTitle);
        if (match) setSelectedNoteId(match.id);
      }
      onClearPrefill();
    }
  }, [prefillRequest, notePacks, onClearPrefill]);

  // Countdown timer for active CBT mock
  useEffect(() => {
    if (!activeQuiz || result) return;
    const id = window.setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          window.clearInterval(id);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [activeQuiz, result]);

  // Auto-submit when timer hits 0
  useEffect(() => {
    if (activeQuiz && !result && secondsLeft === 0) {
      submitQuiz();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [secondsLeft]);

  const startLiveQuiz = (quiz: ActiveQuiz) => {
    setActiveQuiz(quiz);
    setResult(null);
    setCurrentIdx(0);
    setAnswers({});
    setMarkedReview({});
    setVisited(quiz.questions[0] ? { [quiz.questions[0].id]: true } : {});
    setSecondsLeft(quiz.durationSeconds);
    setSubTab('mock');
  };

  const handleUploadQuizNote = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setGenError(null);
    try {
      const encoded = await prepareFileForAI(file);
      setUploadedNoteFile(encoded);
      setSelectedNoteId('');
    } catch (err) {
      setGenError(err instanceof Error ? err.message : 'Could not attach note.');
    } finally {
      if (noteFileRef.current) noteFileRef.current.value = '';
    }
  };

  const handleGenerateQuiz = async (e: React.FormEvent) => {
    e.preventDefault();
    const chosenNote = notePacks.find((n) => n.id === selectedNoteId);
    if (!chapterInput.trim() && !chosenNote && !uploadedNoteFile) {
      setGenError('Enter a chapter name or select/upload a note.');
      return;
    }

    setGenerating(true);
    setGenError(null);
    try {
      const sourceText = chosenNote
        ? `${chosenNote.title}\nFormulas:\n${chosenNote.formulas
            .map((f) => `${f.name}: ${f.latex} (${f.variables})`)
            .join('\n')}\nKey concepts:\n${chosenNote.summaryBullets.join('\n')}`
        : undefined;

      const res = await fetch('/api/ai/generate-quiz', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chapter: chosenNote ? chosenNote.title : chapterInput.trim(),
          subject: chosenNote ? chosenNote.subject : subjectInput,
          difficulty,
          sourceText,
          fileBase64: uploadedNoteFile?.base64,
          mimeType: uploadedNoteFile?.mimeType,
        }),
      });

      const data = (await res.json()) as {
        error?: string;
        quizTitle?: string;
        subject?: string;
        chapter?: string;
        questions?: Array<{
          type: string;
          questionText: string;
          options: string[];
          correctOptionIndex: number;
          numericalAnswer: string;
          solution: string;
          conceptTag: string;
        }>;
      };

      if (!res.ok) {
        throw new Error(data.error || 'Failed to generate CBT quiz.');
      }

      const normSub = normalizeSubject(data.subject || (chosenNote ? chosenNote.subject : subjectInput));
      const normChapter = data.chapter || chapterInput.trim() || 'JEE Mock';

      const questions: QuizQuestion[] = (data.questions || []).map((q, idx) => ({
        id: `q-${Date.now()}-${idx}`,
        type: q.type === 'numerical' ? 'numerical' : 'single_choice',
        questionText: q.questionText,
        options: Array.isArray(q.options) ? q.options : [],
        correctOptionIndex: typeof q.correctOptionIndex === 'number' ? q.correctOptionIndex : 0,
        numericalAnswer: q.numericalAnswer || '',
        solution: q.solution || '',
        conceptTag: q.conceptTag || normChapter,
        subject: normSub,
        chapter: normChapter,
      }));

      if (questions.length === 0) {
        throw new Error('No questions returned. Please try again.');
      }

      startLiveQuiz({
        title: data.quizTitle || `${normChapter} — 10-Q JEE CBT Mock`,
        subject: normSub,
        chapter: normChapter,
        isMistakeRetest: false,
        durationSeconds: durationMins * 60,
        questions,
      });
    } catch (err) {
      setGenError(err instanceof Error ? err.message : 'Failed to generate quiz.');
    } finally {
      setGenerating(false);
    }
  };

  const handleRetestMistakes = () => {
    const unresolved = mistakes.filter((m) => !m.resolved);
    if (unresolved.length === 0) return;
    const selected = unresolved.slice(0, 10);
    startLiveQuiz({
      title: `Mistake Vault Re-test (${selected.length} Questions)`,
      subject: selected[0].question.subject,
      chapter: 'Mistake Vault Drill',
      isMistakeRetest: true,
      durationSeconds: Math.max(5, selected.length * 2.5) * 60,
      questions: selected.map((m) => m.question),
    });
  };

  const submitQuiz = () => {
    if (!activeQuiz) return;

    let score = 0;
    let correct = 0;
    let incorrect = 0;
    let skipped = 0;
    const verdicts: Record<string, 'correct' | 'incorrect' | 'skipped'> = {};
    const toSaveMistakes: MistakeItem[] = [];
    const correctIds: string[] = [];

    for (const q of activeQuiz.questions) {
      const rawAns = answers[q.id];
      if (rawAns === undefined || rawAns.trim() === '') {
        skipped++;
        verdicts[q.id] = 'skipped';
        toSaveMistakes.push({
          id: `mk-${Date.now()}-${q.id}`,
          question: q,
          userAnswer: 'Skipped',
          reason: 'Skipped',
          savedAt: new Date().toISOString(),
          resolved: false,
          attempts: 1,
        });
      } else if (q.type === 'single_choice') {
        const chosenIdx = Number(rawAns);
        if (chosenIdx === q.correctOptionIndex) {
          correct++;
          score += 4;
          verdicts[q.id] = 'correct';
          correctIds.push(q.id);
        } else {
          incorrect++;
          score -= 1;
          verdicts[q.id] = 'incorrect';
          toSaveMistakes.push({
            id: `mk-${Date.now()}-${q.id}`,
            question: q,
            userAnswer: q.options[chosenIdx] || `Option ${String.fromCharCode(65 + chosenIdx)}`,
            reason: 'Wrong',
            savedAt: new Date().toISOString(),
            resolved: false,
            attempts: 1,
          });
        }
      } else {
        // Numerical value question (+4 / -1 marking)
        if (isNumericalCorrect(rawAns, q.numericalAnswer)) {
          correct++;
          score += 4;
          verdicts[q.id] = 'correct';
          correctIds.push(q.id);
        } else {
          incorrect++;
          score -= 1;
          verdicts[q.id] = 'incorrect';
          toSaveMistakes.push({
            id: `mk-${Date.now()}-${q.id}`,
            question: q,
            userAnswer: rawAns,
            reason: 'Wrong',
            savedAt: new Date().toISOString(),
            resolved: false,
            attempts: 1,
          });
        }
      }
    }

    if (toSaveMistakes.length > 0) {
      onSaveMistakes(toSaveMistakes);
    }
    if (activeQuiz.isMistakeRetest && correctIds.length > 0) {
      onResolveMistakes(correctIds);
    }

    const timeTaken = Math.max(1, activeQuiz.durationSeconds - secondsLeft);
    const maxScore = activeQuiz.questions.length * 4;

    onAddMockHistory({
      id: `mh-${Date.now()}`,
      quizTitle: activeQuiz.title,
      subject: activeQuiz.subject,
      chapter: activeQuiz.chapter,
      score,
      maxScore,
      correct,
      incorrect,
      skipped,
      timeTakenSeconds: timeTaken,
      completedAt: new Date().toISOString(),
    });

    setResult({
      quiz: activeQuiz,
      score,
      maxScore,
      correct,
      incorrect,
      skipped,
      timeTakenSeconds: timeTaken,
      answers: { ...answers },
      verdicts,
      newlySavedMistakes: toSaveMistakes.length,
      resolvedMistakes: activeQuiz.isMistakeRetest ? correctIds.length : 0,
    });
  };

  const navigateToQuestion = (idx: number) => {
    if (!activeQuiz) return;
    const bounded = Math.max(0, Math.min(activeQuiz.questions.length - 1, idx));
    setCurrentIdx(bounded);
    const qId = activeQuiz.questions[bounded].id;
    setVisited((v) => ({ ...v, [qId]: true }));
  };

  const unresolvedCount = useMemo(
    () => mistakes.filter((m) => !m.resolved).length,
    [mistakes]
  );

  const filteredMistakes = useMemo(() => {
    return mistakes.filter((m) => {
      if (!vaultShowResolved && m.resolved) return false;
      if (vaultSubjectFilter !== 'All' && m.question.subject !== vaultSubjectFilter) return false;
      return true;
    });
  }, [mistakes, vaultSubjectFilter, vaultShowResolved]);

  const currentQuestion = activeQuiz?.questions[currentIdx] || null;

  return (
    <div className="space-y-6">
      {/* Workspace 4 Sub-Tab Header */}
      {(!activeQuiz || result) && (
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="inline-flex flex-wrap items-center p-1 rounded-xl bg-[#111622] border border-[#1E2638]">
            <button
              onClick={() => setSubTab('mock')}
              className={`px-4 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                subTab === 'mock'
                  ? 'bg-amber-500 text-slate-950'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              CBT Mock Engine
            </button>
            <button
              onClick={() => setSubTab('vault')}
              className={`px-4 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                subTab === 'vault'
                  ? 'bg-amber-500 text-slate-950'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Mistake Vault ({unresolvedCount})
            </button>
            <button
              onClick={() => setSubTab('doubt')}
              className={`px-4 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                subTab === 'doubt'
                  ? 'bg-amber-500 text-slate-950'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Photo Doubt Solver
            </button>
          </div>

          {unresolvedCount > 0 && subTab !== 'doubt' && (
            <button
              onClick={handleRetestMistakes}
              className="min-h-[44px] px-4 py-2 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-rose-200 font-semibold text-xs sm:text-sm flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
            >
              <RotateCcw className="w-4 h-4" />
              Re-test Mistakes ({Math.min(10, unresolvedCount)})
            </button>
          )}
        </div>
      )}

      {/* SUB-TAB 3: PHOTO DOUBT SOLVER */}
      {subTab === 'doubt' && (!activeQuiz || result) && (
        <DoubtSolverPanel
          doubts={doubts}
          onAddDoubt={onAddDoubt}
          onDeleteDoubt={onDeleteDoubt}
        />
      )}

      {/* SUB-TAB 2: MISTAKE VAULT */}
      {subTab === 'vault' && (!activeQuiz || result) && (
        <div className="space-y-5">
          <div className="rounded-2xl bg-[#111622] border border-[#1E2638] p-5 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-white">JEE Mistake Vault</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Every wrong or skipped CBT question auto-saves here until you master it in a re-test
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={vaultSubjectFilter}
                onChange={(e) => setVaultSubjectFilter(e.target.value as 'All' | Subject)}
                className="h-10 px-3 rounded-xl bg-[#0B0F19] border border-[#23304A] text-xs text-slate-200"
              >
                <option value="All">All Subjects</option>
                {SUBJECTS.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
              <button
                onClick={() => setVaultShowResolved((v) => !v)}
                className={`h-10 px-3.5 rounded-xl border text-xs font-medium transition-colors ${
                  vaultShowResolved
                    ? 'bg-[#192234] border-slate-500 text-white'
                    : 'bg-[#0B0F19] border-[#1E2638] text-slate-400'
                }`}
              >
                {vaultShowResolved ? 'Showing Resolved' : 'Hide Resolved'}
              </button>
            </div>
          </div>

          {filteredMistakes.length === 0 ? (
            <div className="rounded-2xl bg-[#111622] border border-[#1E2638] p-12 text-center space-y-2">
              <CheckCircle2 className="w-8 h-8 text-emerald-400 mx-auto" />
              <p className="text-sm font-medium text-slate-200">Your Mistake Vault is clear!</p>
              <p className="text-xs text-slate-400">
                Take a 10-question CBT Mock to uncover weak concepts — any wrong or skipped questions will appear here automatically.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {filteredMistakes.map((item) => {
                const expanded = expandedMistakeId === item.id;
                const q = item.question;
                const correctText =
                  q.type === 'single_choice'
                    ? q.options[q.correctOptionIndex] || ''
                    : q.numericalAnswer;

                return (
                  <div
                    key={item.id}
                    className="rounded-2xl bg-[#111622] border border-[#1E2638] p-5 space-y-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="text-xs text-slate-400 flex flex-wrap items-center gap-x-2">
                        <span style={{ color: SUBJECT_COLORS[q.subject] }}>{q.subject}</span>
                        <span aria-hidden="true">·</span>
                        <span>{q.chapter}</span>
                        <span aria-hidden="true">·</span>
                        <span className={item.reason === 'Wrong' ? 'text-rose-400' : 'text-amber-300'}>
                          {item.reason}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{q.type === 'numerical' ? 'Numerical' : 'Single Choice'}</span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          onClick={() => onToggleMistakeResolved(item.id)}
                          className={`px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors ${
                            item.resolved
                              ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                              : 'bg-[#0B0F19] border-[#23304A] text-slate-300 hover:text-white'
                          }`}
                        >
                          {item.resolved ? 'Mastered' : 'Mark Mastered'}
                        </button>
                        <button
                          onClick={() => onDeleteMistake(item.id)}
                          className="min-w-[34px] min-h-[34px] flex items-center justify-center rounded-lg text-slate-500 hover:text-rose-400"
                          aria-label="Delete mistake"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    <div className="text-sm sm:text-base text-slate-100 leading-relaxed">
                      <MathText text={q.questionText} />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#1A2233] text-xs">
                      <div className="text-slate-400 flex flex-wrap items-center gap-x-3">
                        <span>
                          Your answer:{' '}
                          <span className="text-rose-300">
                            <MathText text={item.userAnswer} />
                          </span>
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          Correct:{' '}
                          <span className="text-emerald-300 font-medium">
                            <MathText text={correctText} />
                          </span>
                        </span>
                      </div>
                      <button
                        onClick={() => setExpandedMistakeId(expanded ? null : item.id)}
                        className="text-amber-300 hover:text-amber-200 font-medium flex items-center gap-1"
                      >
                        {expanded ? 'Hide Solution' : 'View Solution'}
                        {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                      </button>
                    </div>

                    {expanded && (
                      <div className="rounded-xl bg-[#0B0F19] border border-[#1A2233] p-4 text-sm text-slate-300 leading-relaxed">
                        <div className="text-xs font-semibold text-amber-300 mb-1.5">Step-by-Step Solution</div>
                        <MathText text={q.solution} />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* SUB-TAB 1: CBT MOCK ENGINE */}
      {subTab === 'mock' && (
        <>
          {/* STATE A: QUIZ GENERATOR & HISTORY (no active test, no result screen) */}
          {!activeQuiz && !result && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              <section className="lg:col-span-7 rounded-2xl bg-[#111622] border border-[#1E2638] p-5 sm:p-6">
                <h2 className="text-base font-semibold text-white">Generate 10-Question JEE CBT Mock</h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  7 Single Choice + 3 Numerical Value · Official +4 / −1 marking · Live countdown timer
                </p>

                <form onSubmit={handleGenerateQuiz} className="mt-5 space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs text-slate-400 mb-1.5">Subject</label>
                      <select
                        value={subjectInput}
                        onChange={(e) => setSubjectInput(e.target.value as Subject)}
                        className="w-full h-11 px-3.5 rounded-xl bg-[#0B0F19] border border-[#23304A] text-sm text-white"
                      >
                        {SUBJECTS.map((s) => (
                          <option key={s} value={s}>
                            {s}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs text-slate-400 mb-1.5">Difficulty &amp; Time</label>
                      <div className="grid grid-cols-2 gap-2">
                        <select
                          value={difficulty}
                          onChange={(e) => setDifficulty(e.target.value as typeof difficulty)}
                          className="h-11 px-3 rounded-xl bg-[#0B0F19] border border-[#23304A] text-xs text-white"
                        >
                          <option value="JEE Main">JEE Main</option>
                          <option value="JEE Advanced">JEE Advanced</option>
                        </select>
                        <select
                          value={durationMins}
                          onChange={(e) => setDurationMins(Number(e.target.value))}
                          className="h-11 px-3 rounded-xl bg-[#0B0F19] border border-[#23304A] text-xs font-mono text-white"
                        >
                          <option value={20}>20 min</option>
                          <option value={25}>25 min</option>
                          <option value={30}>30 min</option>
                        </select>
                      </div>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs text-slate-400 mb-1.5">Chapter or Topic Name</label>
                    <input
                      type="text"
                      value={chapterInput}
                      onChange={(e) => {
                        setChapterInput(e.target.value);
                        if (selectedNoteId) setSelectedNoteId('');
                      }}
                      placeholder="e.g. Rotational Motion, Chemical Kinetics, Definite Integration"
                      className="w-full h-11 px-4 rounded-xl bg-[#0B0F19] border border-[#23304A] text-sm text-white placeholder:text-slate-500"
                    />
                  </div>

                  {/* Or pick from Studio Note Pack / Upload Note */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                    <div>
                      <label className="block text-xs text-slate-400 mb-1.5">Or Generate from Saved Studio Note</label>
                      <select
                        value={selectedNoteId}
                        onChange={(e) => {
                          setSelectedNoteId(e.target.value);
                          setUploadedNoteFile(null);
                          const pack = notePacks.find((n) => n.id === e.target.value);
                          if (pack) {
                            setSubjectInput(pack.subject);
                            setChapterInput(pack.title);
                          }
                        }}
                        className="w-full h-11 px-3 rounded-xl bg-[#0B0F19] border border-[#23304A] text-xs text-slate-200"
                      >
                        <option value="">— Use chapter name above —</option>
                        {notePacks.map((n) => (
                          <option key={n.id} value={n.id}>
                            {n.title} ({n.subject})
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs text-slate-400 mb-1.5">Or Upload Note Image / PDF</label>
                      <input
                        ref={noteFileRef}
                        type="file"
                        accept="image/*,application/pdf"
                        onChange={handleUploadQuizNote}
                        className="hidden"
                      />
                      {!uploadedNoteFile ? (
                        <button
                          type="button"
                          onClick={() => noteFileRef.current?.click()}
                          className="w-full h-11 px-3 rounded-xl bg-[#0B0F19] hover:bg-[#141B2B] border border-dashed border-[#2C3A57] text-xs text-slate-300 flex items-center justify-center gap-2"
                        >
                          <Upload className="w-3.5 h-3.5 text-amber-400" />
                          Attach Note File
                        </button>
                      ) : (
                        <div className="h-11 px-3 rounded-xl bg-[#0B0F19] border border-amber-500/40 flex items-center justify-between gap-2 text-xs text-amber-200">
                          <span className="truncate">{uploadedNoteFile.fileName}</span>
                          <button type="button" onClick={() => setUploadedNoteFile(null)}>
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  {genError && (
                    <div className="rounded-xl bg-rose-950/60 border border-rose-500/40 px-4 py-3 text-xs text-rose-200 flex items-center gap-2">
                      <AlertCircle className="w-4 h-4 shrink-0" />
                      {genError}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={generating}
                    className="w-full sm:w-auto min-h-[48px] px-6 py-3 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-semibold text-sm flex items-center justify-center gap-2 transition-colors"
                  >
                    {generating ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Preparing 10 Verified JEE Questions...
                      </>
                    ) : (
                      <>
                        <Play className="w-4 h-4 fill-current" />
                        Launch 10-Q CBT Mock
                      </>
                    )}
                  </button>
                </form>
              </section>

              {/* Right Column: Recent CBT Attempts */}
              <section className="lg:col-span-5 rounded-2xl bg-[#111622] border border-[#1E2638] p-5 sm:p-6">
                <h2 className="text-base font-semibold text-white">Recent CBT Scorecards</h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Scores tracked locally with +4 / −1 marking
                </p>

                {mockHistory.length === 0 ? (
                  <p className="text-xs text-slate-400 py-8 text-center">
                    No mock tests attempted yet. Launch your first 10-question CBT mock or re-test your Mistake Vault.
                  </p>
                ) : (
                  <div className="divide-y divide-[#1A2233] mt-4">
                    {mockHistory.slice(0, 8).map((h) => {
                      const pct = Math.max(0, Math.round((h.score / Math.max(1, h.maxScore)) * 100));
                      return (
                        <div key={h.id} className="py-3 flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <div className="text-sm font-medium text-slate-100 truncate">{h.quizTitle}</div>
                            <div className="text-xs text-slate-400 flex items-center gap-2 mt-0.5 font-mono tabular-nums">
                              <span style={{ color: SUBJECT_COLORS[h.subject] }}>{h.subject}</span>
                              <span>·</span>
                              <span className="text-emerald-400">+{h.correct}</span>
                              <span className="text-rose-400">−{h.incorrect}</span>
                              <span className="text-slate-500">{h.skipped} skip</span>
                            </div>
                          </div>
                          <div className="text-right font-mono tabular-nums shrink-0">
                            <div className="text-base font-bold text-white">
                              {h.score}/{h.maxScore}
                            </div>
                            <div className="text-[11px] text-slate-400">{pct}%</div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          )}

          {/* STATE B: LIVE NTA-STYLE CBT EXAM SCREEN */}
          {activeQuiz && !result && currentQuestion && (
            <div className="space-y-5">
              {/* CBT Exam Sticky Header */}
              <div className="rounded-2xl bg-[#111622] border border-[#1E2638] px-5 py-4 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-white truncate">{activeQuiz.title}</div>
                  <div className="text-xs text-slate-400 mt-0.5">
                    {activeQuiz.subject} · +4 Correct / −1 Incorrect · 0 Unattempted
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <div
                    className={`px-3.5 py-2 rounded-xl border font-mono tabular-nums text-sm font-bold flex items-center gap-2 ${
                      secondsLeft < 60
                        ? 'bg-rose-950/60 border-rose-500/50 text-rose-300'
                        : secondsLeft < 300
                        ? 'bg-amber-950/60 border-amber-500/50 text-amber-300'
                        : 'bg-[#0B0F19] border-[#23304A] text-white'
                    }`}
                  >
                    <Clock className="w-4 h-4" />
                    {formatTimer(secondsLeft)}
                  </div>
                  <button
                    onClick={submitQuiz}
                    className="min-h-[42px] px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs sm:text-sm whitespace-nowrap"
                  >
                    Submit Test
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                {/* Active Question Stage */}
                <section className="lg:col-span-8 rounded-2xl bg-[#111622] border border-[#1E2638] p-5 sm:p-7 space-y-6">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-[#1A2233] text-xs text-slate-400">
                    <span className="font-mono font-semibold text-amber-300">
                      Question {currentIdx + 1} of {activeQuiz.questions.length}
                    </span>
                    <span>
                      {currentQuestion.type === 'numerical'
                        ? 'Numerical Value Type · +4 / −1'
                        : 'Single Choice MCQ · +4 / −1'}
                      {' · '}
                      {currentQuestion.conceptTag}
                    </span>
                  </div>

                  {/* Question Stem */}
                  <div className="text-base sm:text-lg text-slate-100 leading-relaxed">
                    <MathText text={currentQuestion.questionText} />
                  </div>

                  {/* Single Choice Options OR Numerical Input */}
                  {currentQuestion.type === 'single_choice' ? (
                    <div className="space-y-3">
                      {currentQuestion.options.map((opt, oIdx) => {
                        const isSelected = answers[currentQuestion.id] === String(oIdx);
                        const letter = String.fromCharCode(65 + oIdx);
                        return (
                          <button
                            key={oIdx}
                            onClick={() =>
                              setAnswers((prev) => ({ ...prev, [currentQuestion.id]: String(oIdx) }))
                            }
                            className={`w-full text-left p-4 rounded-xl border transition-colors flex items-start gap-3.5 ${
                              isSelected
                                ? 'bg-amber-500/15 border-amber-500 text-white'
                                : 'bg-[#0B0F19] border-[#1E2638] text-slate-200 hover:border-[#324363]'
                            }`}
                          >
                            <span
                              className={`w-7 h-7 rounded-lg font-mono text-xs font-bold flex items-center justify-center shrink-0 mt-0.5 ${
                                isSelected
                                  ? 'bg-amber-500 text-slate-950'
                                  : 'bg-[#161E2E] text-slate-400'
                              }`}
                            >
                              {letter}
                            </span>
                            <div className="text-sm sm:text-base leading-relaxed">
                              <MathText text={opt} />
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="rounded-xl bg-[#0B0F19] border border-[#1E2638] p-5 space-y-3">
                      <label className="block text-xs font-medium text-slate-400">
                        Enter Numerical Value (integer or up to 2 decimal places)
                      </label>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={answers[currentQuestion.id] || ''}
                        onChange={(e) =>
                          setAnswers((prev) => ({ ...prev, [currentQuestion.id]: e.target.value }))
                        }
                        placeholder="e.g. 12 or 4.5"
                        className="w-full sm:max-w-xs h-12 px-4 rounded-xl bg-[#111622] border border-[#2C3A57] text-lg font-mono tabular-nums text-white focus:outline-none focus:border-amber-500"
                      />
                    </div>
                  )}

                  {/* CBT Action Footer */}
                  <div className="pt-4 border-t border-[#1A2233] flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() =>
                          setMarkedReview((prev) => ({
                            ...prev,
                            [currentQuestion.id]: !prev[currentQuestion.id],
                          }))
                        }
                        className={`min-h-[42px] px-3.5 rounded-xl border text-xs font-medium flex items-center gap-1.5 transition-colors ${
                          markedReview[currentQuestion.id]
                            ? 'bg-violet-500/20 border-violet-400/60 text-violet-200'
                            : 'bg-[#0B0F19] border-[#1E2638] text-slate-300 hover:text-white'
                        }`}
                      >
                        <Flag className="w-3.5 h-3.5" />
                        {markedReview[currentQuestion.id] ? 'Marked for Review' : 'Mark for Review'}
                      </button>
                      <button
                        onClick={() =>
                          setAnswers((prev) => {
                            const copy = { ...prev };
                            delete copy[currentQuestion.id];
                            return copy;
                          })
                        }
                        className="min-h-[42px] px-3.5 rounded-xl bg-[#0B0F19] border border-[#1E2638] text-xs text-slate-400 hover:text-slate-200"
                      >
                        Clear
                      </button>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => navigateToQuestion(currentIdx - 1)}
                        disabled={currentIdx === 0}
                        className="min-h-[42px] px-4 rounded-xl bg-[#0B0F19] border border-[#1E2638] disabled:opacity-35 text-xs font-medium text-slate-200 flex items-center gap-1"
                      >
                        <ChevronLeft className="w-4 h-4" />
                        Prev
                      </button>
                      {currentIdx < activeQuiz.questions.length - 1 ? (
                        <button
                          onClick={() => navigateToQuestion(currentIdx + 1)}
                          className="min-h-[42px] px-5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs flex items-center gap-1"
                        >
                          Save &amp; Next
                          <ChevronRight className="w-4 h-4" />
                        </button>
                      ) : (
                        <button
                          onClick={submitQuiz}
                          className="min-h-[42px] px-5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs"
                        >
                          Finish &amp; Submit
                        </button>
                      )}
                    </div>
                  </div>
                </section>

                {/* Question Palette */}
                <aside className="lg:col-span-4 rounded-2xl bg-[#111622] border border-[#1E2638] p-5 space-y-4">
                  <h3 className="text-sm font-semibold text-white">Question Palette</h3>

                  <div className="grid grid-cols-5 gap-2">
                    {activeQuiz.questions.map((q, idx) => {
                      const isCurrent = idx === currentIdx;
                      const isAnswered = Boolean(answers[q.id] && answers[q.id].trim() !== '');
                      const isMarked = Boolean(markedReview[q.id]);
                      const isVisited = Boolean(visited[q.id]);

                      let cls = 'bg-[#0B0F19] border-[#222E44] text-slate-400';
                      if (isMarked) {
                        cls = 'bg-violet-600/30 border-violet-400 text-violet-100';
                      } else if (isAnswered) {
                        cls = 'bg-emerald-500/25 border-emerald-400 text-emerald-100';
                      } else if (isVisited) {
                        cls = 'bg-rose-500/15 border-rose-500/50 text-rose-200';
                      }

                      return (
                        <button
                          key={q.id}
                          onClick={() => navigateToQuestion(idx)}
                          className={`h-11 rounded-xl border font-mono text-xs font-semibold transition-all ${cls} ${
                            isCurrent ? 'ring-2 ring-amber-400 ring-offset-2 ring-offset-[#111622]' : ''
                          }`}
                        >
                          {idx + 1}
                        </button>
                      );
                    })}
                  </div>

                  {/* Explicit Text + Color Legend */}
                  <div className="pt-3 border-t border-[#1A2233] grid grid-cols-2 gap-2 text-[11px] text-slate-400">
                    <div className="flex items-center gap-2">
                      <span className="w-3 h-3 rounded bg-emerald-500/35 border border-emerald-400" />
                      Answered
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="w-3 h-3 rounded bg-violet-600/35 border border-violet-400" />
                      Marked Review
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="w-3 h-3 rounded bg-rose-500/20 border border-rose-500/50" />
                      Visited / Blank
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="w-3 h-3 rounded bg-[#0B0F19] border border-[#222E44]" />
                      Not Visited
                    </div>
                  </div>
                </aside>
              </div>
            </div>
          )}

          {/* STATE C: SCORECARD & FULL SOLUTION REVIEW */}
          {result && (
            <div className="space-y-6">
              <section className="rounded-2xl bg-[#111622] border border-[#1E2638] p-6">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <div className="text-xs text-slate-400">
                      {result.quiz.subject} · {result.quiz.chapter} · Time {formatTimer(result.timeTakenSeconds)}
                    </div>
                    <h2 className="text-xl font-bold text-white mt-1">{result.quiz.title}</h2>
                    {result.newlySavedMistakes > 0 && (
                      <p className="text-xs text-amber-300 mt-2">
                        Auto-saved {result.newlySavedMistakes} wrong/skipped{' '}
                        {result.newlySavedMistakes === 1 ? 'question' : 'questions'} to your Mistake Vault.
                      </p>
                    )}
                    {result.resolvedMistakes > 0 && (
                      <p className="text-xs text-emerald-300 mt-1">
                        Mastered {result.resolvedMistakes} Mistake Vault{' '}
                        {result.resolvedMistakes === 1 ? 'question' : 'questions'}!
                      </p>
                    )}
                  </div>

                  <div className="flex items-center gap-3">
                    <button
                      onClick={() => {
                        setActiveQuiz(null);
                        setResult(null);
                      }}
                      className="min-h-[44px] px-4 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs sm:text-sm"
                    >
                      New CBT Mock
                    </button>
                    <button
                      onClick={() => {
                        setActiveQuiz(null);
                        setResult(null);
                        setSubTab('vault');
                      }}
                      className="min-h-[44px] px-4 rounded-xl bg-[#192234] hover:bg-[#23304A] border border-[#2B3750] text-xs sm:text-sm text-slate-100"
                    >
                      Open Mistake Vault
                    </button>
                  </div>
                </div>

                {/* 4-Column Score Strip */}
                <div className="mt-6 grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="rounded-xl bg-[#0B0F19] border border-[#1E2638] p-4">
                    <div className="text-xs text-slate-400">Total Score</div>
                    <div className="text-2xl font-bold font-mono tabular-nums text-white mt-1">
                      {result.score} <span className="text-sm font-normal text-slate-500">/ {result.maxScore}</span>
                    </div>
                  </div>
                  <div className="rounded-xl bg-[#0B0F19] border border-[#1E2638] p-4">
                    <div className="text-xs text-emerald-400">Correct (+4)</div>
                    <div className="text-2xl font-bold font-mono tabular-nums text-emerald-300 mt-1">
                      {result.correct}
                    </div>
                  </div>
                  <div className="rounded-xl bg-[#0B0F19] border border-[#1E2638] p-4">
                    <div className="text-xs text-rose-400">Incorrect (−1)</div>
                    <div className="text-2xl font-bold font-mono tabular-nums text-rose-300 mt-1">
                      {result.incorrect}
                    </div>
                  </div>
                  <div className="rounded-xl bg-[#0B0F19] border border-[#1E2638] p-4">
                    <div className="text-xs text-slate-400">Skipped (0)</div>
                    <div className="text-2xl font-bold font-mono tabular-nums text-slate-300 mt-1">
                      {result.skipped}
                    </div>
                  </div>
                </div>
              </section>

              {/* Question-by-Question Solutions */}
              <div className="space-y-4">
                <h3 className="text-base font-semibold text-white">Detailed Solutions</h3>
                {result.quiz.questions.map((q, idx) => {
                  const verdict = result.verdicts[q.id];
                  const rawAns = result.answers[q.id];
                  const userDisplay =
                    rawAns === undefined || rawAns === ''
                      ? 'Skipped'
                      : q.type === 'single_choice'
                      ? q.options[Number(rawAns)] || ''
                      : rawAns;
                  const correctDisplay =
                    q.type === 'single_choice' ? q.options[q.correctOptionIndex] || '' : q.numericalAnswer;

                  return (
                    <div
                      key={q.id}
                      className="rounded-2xl bg-[#111622] border border-[#1E2638] p-5 space-y-3"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-mono text-slate-400">
                          Q{idx + 1} · {q.type === 'numerical' ? 'Numerical' : 'Single Choice'} · {q.conceptTag}
                        </span>
                        <span
                          className={`font-semibold flex items-center gap-1 ${
                            verdict === 'correct'
                              ? 'text-emerald-400'
                              : verdict === 'incorrect'
                              ? 'text-rose-400'
                              : 'text-amber-300'
                          }`}
                        >
                          {verdict === 'correct' && <CheckCircle2 className="w-3.5 h-3.5" />}
                          {verdict === 'incorrect' && <XCircle className="w-3.5 h-3.5" />}
                          {verdict === 'skipped' && <MinusCircle className="w-3.5 h-3.5" />}
                          {verdict === 'correct' ? '+4 Correct' : verdict === 'incorrect' ? '−1 Incorrect' : '0 Skipped'}
                        </span>
                      </div>

                      <div className="text-sm sm:text-base text-slate-100 leading-relaxed">
                        <MathText text={q.questionText} />
                      </div>

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-400">
                        <span>
                          Your answer:{' '}
                          <span className={verdict === 'correct' ? 'text-emerald-300' : 'text-rose-300'}>
                            <MathText text={userDisplay} />
                          </span>
                        </span>
                        <span>
                          Correct answer:{' '}
                          <span className="text-emerald-300 font-medium">
                            <MathText text={correctDisplay} />
                          </span>
                        </span>
                      </div>

                      <div className="rounded-xl bg-[#0B0F19] border border-[#1A2233] p-4 text-sm text-slate-300 leading-relaxed">
                        <div className="text-xs font-semibold text-amber-300 mb-1">Solution</div>
                        <MathText text={q.solution} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};
