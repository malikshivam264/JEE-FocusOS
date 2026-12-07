import React, { useState, useRef } from 'react';
import {
  Camera,
  Loader2,
  AlertCircle,
  X,
  CheckCircle2,
  Trash2,
  Lightbulb,
  Sparkles,
} from 'lucide-react';
import {
  SUBJECT_COLORS,
  normalizeSubject,
  type DoubtSolution,
} from '../types';
import { prepareFileForAI, type EncodedFile } from '../utils/fileHelpers';
import { MathText } from './MathText';

interface DoubtSolverPanelProps {
  doubts: DoubtSolution[];
  onAddDoubt: (doubt: DoubtSolution) => void;
  onDeleteDoubt: (id: string) => void;
}

export const DoubtSolverPanel: React.FC<DoubtSolverPanelProps> = ({
  doubts,
  onAddDoubt,
  onDeleteDoubt,
}) => {
  const [language, setLanguage] = useState<'hinglish' | 'english'>('hinglish');
  const [questionText, setQuestionText] = useState('');
  const [attachedPhoto, setAttachedPhoto] = useState<EncodedFile | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedDoubtId, setSelectedDoubtId] = useState<string | null>(doubts[0]?.id || null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const activeDoubt = doubts.find((d) => d.id === selectedDoubtId) || doubts[0] || null;

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    try {
      const encoded = await prepareFileForAI(file);
      setAttachedPhoto(encoded);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read image.');
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const handleSolve = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!attachedPhoto && !questionText.trim()) {
      setError('Snap/upload a question photo or type your doubt first.');
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/ai/solve-doubt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: attachedPhoto?.base64,
          mimeType: attachedPhoto?.mimeType,
          questionText,
          language,
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        subject?: string;
        chapter?: string;
        transcribedQuestion?: string;
        keyConcept?: string;
        steps?: { title: string; explanation: string }[];
        finalAnswer?: string;
        shortcutTip?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || 'Failed to solve doubt.');
      }

      const solution: DoubtSolution = {
        id: `dbt-${Date.now()}`,
        subject: normalizeSubject(data.subject),
        chapter: data.chapter || 'JEE Problem',
        language,
        transcribedQuestion: data.transcribedQuestion || questionText || 'Uploaded question',
        keyConcept: data.keyConcept || '',
        steps: data.steps || [],
        finalAnswer: data.finalAnswer || '',
        shortcutTip: data.shortcutTip || '',
        createdAt: new Date().toISOString(),
      };

      onAddDoubt(solution);
      setSelectedDoubtId(solution.id);
      setAttachedPhoto(null);
      setQuestionText('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not solve doubt.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left: Photo / Question Uploader */}
      <section className="lg:col-span-5 rounded-2xl bg-[#111622] border border-[#1E2638] p-5 sm:p-6 space-y-5">
        <div>
          <h2 className="text-base font-semibold text-white">Photo Doubt Solver</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Upload a photo of any JEE question for step-by-step Hinglish or English explanation
          </p>
        </div>

        <form onSubmit={handleSolve} className="space-y-4">
          {/* Language Switcher */}
          <div>
            <label className="block text-xs text-slate-400 mb-1.5">Explanation Style</label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setLanguage('hinglish')}
                className={`min-h-[44px] px-3 py-2 rounded-xl border text-xs font-semibold transition-colors ${
                  language === 'hinglish'
                    ? 'bg-amber-500/15 border-amber-500/50 text-amber-200'
                    : 'bg-[#0B0F19] border-[#1E2638] text-slate-400 hover:text-slate-200'
                }`}
              >
                Simple Hinglish
              </button>
              <button
                type="button"
                onClick={() => setLanguage('english')}
                className={`min-h-[44px] px-3 py-2 rounded-xl border text-xs font-semibold transition-colors ${
                  language === 'english'
                    ? 'bg-amber-500/15 border-amber-500/50 text-amber-200'
                    : 'bg-[#0B0F19] border-[#1E2638] text-slate-400 hover:text-slate-200'
                }`}
              >
                Clear English
              </button>
            </div>
            <p className="text-[11px] text-slate-500 mt-1.5">
              Scientific terms, formulas &amp; laws always stay cleanly in English.
            </p>
          </div>

          {/* Photo Input */}
          <div>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              onChange={handlePhotoUpload}
              className="hidden"
            />
            {!attachedPhoto ? (
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="w-full py-7 px-4 rounded-xl border border-dashed border-[#2C3A57] bg-[#0B0F19] hover:border-amber-500/50 hover:bg-[#0F1524] transition-colors flex flex-col items-center justify-center gap-2 text-center"
              >
                <Camera className="w-6 h-6 text-amber-400" />
                <span className="text-sm font-medium text-slate-200">
                  Snap or Upload Question Image
                </span>
                <span className="text-xs text-slate-500">
                  Works on textbook pages, DPP sheets, screenshots &amp; handwriting
                </span>
              </button>
            ) : (
              <div className="relative rounded-xl overflow-hidden border border-[#23304A] bg-[#0B0F19]">
                {attachedPhoto.previewUrl && (
                  <img
                    src={attachedPhoto.previewUrl}
                    alt="Uploaded JEE question"
                    referrerPolicy="no-referrer"
                    className="w-full max-h-52 object-contain bg-black/40"
                  />
                )}
                <button
                  type="button"
                  onClick={() => setAttachedPhoto(null)}
                  className="absolute top-2 right-2 w-8 h-8 rounded-full bg-black/75 text-white flex items-center justify-center hover:bg-rose-600"
                  aria-label="Remove photo"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}
          </div>

          {/* Optional Text Context */}
          <div>
            <label className="block text-xs text-slate-400 mb-1.5">
              Or Type Your Question / Specific Confusion
            </label>
            <textarea
              rows={3}
              value={questionText}
              onChange={(e) => setQuestionText(e.target.value)}
              placeholder="e.g. A block of mass 2 kg slides down a rough incline of 30 degrees with mu = 0.2..."
              className="w-full p-3.5 rounded-xl bg-[#0B0F19] border border-[#23304A] text-sm text-white placeholder:text-slate-500"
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
            disabled={loading || (!attachedPhoto && !questionText.trim())}
            className="w-full min-h-[46px] px-5 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 font-semibold text-sm flex items-center justify-center gap-2 transition-colors"
          >
            {loading ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Solving Step-by-Step...
              </>
            ) : (
              <>
                <Sparkles className="w-4 h-4" />
                Solve Doubt Step-by-Step
              </>
            )}
          </button>
        </form>

        {/* Past Solved Doubts History */}
        {doubts.length > 0 && (
          <div className="pt-4 border-t border-[#1E2638] space-y-2">
            <div className="text-xs font-medium text-slate-400">Recent Solved Doubts ({doubts.length})</div>
            <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
              {doubts.map((d) => (
                <div
                  key={d.id}
                  onClick={() => setSelectedDoubtId(d.id)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') setSelectedDoubtId(d.id);
                  }}
                  className={`p-3 rounded-xl border flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                    activeDoubt?.id === d.id
                      ? 'bg-[#192234] border-amber-500/50'
                      : 'bg-[#0B0F19] border-[#1A2233] hover:border-[#2A354C]'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-100 truncate">{d.chapter}</div>
                    <div className="text-[11px] text-slate-400 flex items-center gap-1.5 mt-0.5">
                      <span style={{ color: SUBJECT_COLORS[d.subject] }}>{d.subject}</span>
                      <span aria-hidden="true">·</span>
                      <span className="capitalize">{d.language}</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteDoubt(d.id);
                    }}
                    className="min-w-[30px] min-h-[30px] flex items-center justify-center rounded-lg text-slate-500 hover:text-rose-400 shrink-0"
                    aria-label="Delete doubt"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Right: Step-by-Step Solution Board */}
      <section className="lg:col-span-7 rounded-2xl bg-[#111622] border border-[#1E2638] p-5 sm:p-6">
        {!activeDoubt ? (
          <div className="py-16 text-center space-y-2">
            <p className="text-sm font-medium text-slate-300">No doubt solved yet</p>
            <p className="text-xs text-slate-500 max-w-sm mx-auto">
              Upload a question image or type a tricky Physics, Chemistry, or Maths problem to get a clean step-by-step breakdown in Hinglish or English.
            </p>
          </div>
        ) : (
          <div className="space-y-5">
            <div className="pb-4 border-b border-[#1E2638]">
              <div className="text-xs text-slate-400 flex items-center gap-2">
                <span style={{ color: SUBJECT_COLORS[activeDoubt.subject] }}>{activeDoubt.subject}</span>
                <span aria-hidden="true">·</span>
                <span>{activeDoubt.chapter}</span>
                <span aria-hidden="true">·</span>
                <span className="capitalize">{activeDoubt.language} Explanation</span>
              </div>
              <div className="mt-2.5 text-sm sm:text-base text-slate-100 leading-relaxed">
                <MathText text={activeDoubt.transcribedQuestion} />
              </div>
            </div>

            {/* Key Concept */}
            {activeDoubt.keyConcept && (
              <div className="rounded-xl bg-[#0B0F19] border border-[#1E2638] p-4">
                <div className="text-xs font-semibold text-amber-300 mb-1">Core Formula &amp; Concept</div>
                <div className="text-sm text-slate-200 leading-relaxed">
                  <MathText text={activeDoubt.keyConcept} />
                </div>
              </div>
            )}

            {/* Numbered Step-by-Step Walkthrough */}
            <div className="space-y-3">
              <div className="text-xs font-semibold text-slate-400">Step-by-Step Derivation</div>
              {activeDoubt.steps.map((step, idx) => (
                <div
                  key={idx}
                  className="rounded-xl bg-[#0B0F19] border border-[#1A2233] p-4 space-y-1.5"
                >
                  <div className="text-xs font-semibold text-slate-200 flex items-center gap-2">
                    <span className="font-mono text-amber-400">
                      {String(idx + 1).padStart(2, '0')}.
                    </span>
                    <span>{step.title}</span>
                  </div>
                  <div className="text-sm text-slate-300 leading-relaxed">
                    <MathText text={step.explanation} />
                  </div>
                </div>
              ))}
            </div>

            {/* Final Answer */}
            <div className="rounded-xl bg-emerald-950/30 border border-emerald-500/40 p-4 flex items-start gap-3">
              <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
              <div>
                <div className="text-xs font-semibold text-emerald-300">Final Answer</div>
                <div className="text-base font-semibold text-white mt-1">
                  <MathText text={activeDoubt.finalAnswer} />
                </div>
              </div>
            </div>

            {/* Exam Shortcut / Trap */}
            {activeDoubt.shortcutTip && (
              <div className="rounded-xl bg-[#0B0F19] border border-[#1E2638] p-4 flex items-start gap-3">
                <Lightbulb className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <div className="text-xs font-semibold text-amber-300">Exam Shortcut &amp; Tip</div>
                  <div className="text-xs text-slate-300 mt-1 leading-relaxed">
                    <MathText text={activeDoubt.shortcutTip} />
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
};
