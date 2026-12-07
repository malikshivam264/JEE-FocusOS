import 'dotenv/config';
import express from 'express';
import type { Request, Response } from 'express';
import dns from 'dns';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import multer from 'multer';
import { GoogleGenAI, Type, ThinkingLevel, createPartFromUri } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = 3000;
const MODEL_NAME = 'gemini-3.5-flash-lite';
const TRANSCRIPT_MODEL_NAME = 'gemini-3.5-flash-lite';
const TRANSCRIPT_FALLBACK_MODEL_NAME = 'gemini-3.5-flash-lite';
const DEFAULT_LECTURE_API_URL = 'https://jee-lecture-api.onrender.com';

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured. Please check Settings > Secrets.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function isRateLimit429Error(err: unknown): boolean {
  const raw = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    raw.includes('429') ||
    raw.includes('resource_exhausted') ||
    raw.includes('rate limit') ||
    raw.includes('rate-limit') ||
    raw.includes('quota')
  );
}

function isRetryableBusyError(err: unknown): boolean {
  if (isRateLimit429Error(err)) return false; // 429 handled separately with backoff retry
  const raw = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    raw.includes('503') ||
    raw.includes('unavailable') ||
    raw.includes('overloaded') ||
    raw.includes('deadline_exceeded') ||
    raw.includes('fetch failed') ||
    raw.includes('timeout')
  );
}

async function withRetry<T>(fn: () => Promise<T>, maxAttempts = 3, baseDelayMs = 2200): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts && isRetryableBusyError(err)) {
        const waitMs = baseDelayMs * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 500);
        await new Promise((resolve) => setTimeout(resolve, waitMs));
        continue;
      }
      throw err;
    }
  }
  throw lastError;
}

function parseApiError(err: unknown): { status: number; message: string; rateLimited?: boolean; retryAfterSeconds?: number } {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes('API_KEY_INVALID') || raw.includes('PERMISSION_DENIED') || raw.includes('403')) {
    return {
      status: 403,
      message: 'Gemini API key error. Please verify your API key in Settings > Secrets.',
    };
  }
  if (isRateLimit429Error(err)) {
    return {
      status: 429,
      rateLimited: true,
      retryAfterSeconds: 30,
      message:
        'Rate-limited (429) on Gemini API. Please wait a few seconds and retry with gemini-3.5-flash-lite.',
    };
  }
  if (raw.includes('503') || raw.includes('UNAVAILABLE') || raw.toLowerCase().includes('overloaded')) {
    return {
      status: 503,
      message: 'Gemini video servers are busy (503) after automatic retries. Please retry in a few seconds.',
    };
  }
  if (raw.includes('GEMINI_API_KEY is not configured')) {
    return { status: 503, message: raw };
  }
  return { status: 500, message: raw || 'AI request failed. Please try again.' };
}

function safeJsonParse<T>(rawText: string | undefined, fallbackError: string): T {
  if (!rawText) throw new Error(fallbackError);
  const trimmed = rawText.trim();
  const cleaned = trimmed
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```$/i, '')
    .trim();
  return JSON.parse(cleaned) as T;
}

const app = express();
app.use(express.json({ limit: '25mb' }));

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ ok: true, model: MODEL_NAME });
});

// 1. AI Smart Day Planner (Workspace 2)
app.post('/api/ai/plan-day', async (req: Request, res: Response) => {
  try {
    const { availableHours, weakChapters, examFocus, notes } = req.body as {
      availableHours?: number;
      weakChapters?: string;
      examFocus?: string;
      notes?: string;
    };

    const hours = Math.min(Math.max(Number(availableHours) || 8, 2), 16);
    const ai = getAiClient();

    const prompt = `Create a realistic, high-yield JEE ${examFocus || 'Main & Advanced'} daily study schedule for a student with ${hours} available hours today.
Weak chapters/topics to prioritize: ${weakChapters?.trim() || 'Balanced revision across Physics, Chemistry, and Maths'}.
Additional student context: ${notes?.trim() || 'None'}.

Rules:
- Strictly balance all 3 JEE subjects (Physics, Chemistry [specify Physical Chem, Organic Chem, or Inorganic Chem], and Maths) across the day.
- Total duration across all blocks should closely match ${hours * 60} minutes (with realistic 50-90 min study slots).
- Include a mix of task types strictly from: "Lecture", "DPP", "PYQs", "Revision", "Mock Test".
- Assign priority strictly from: "High", "Medium", "Low".
- For each task, write an actionable title (e.g. "Electrostatics — Gauss Law PYQs (2019-2024)") and a crisp 1-line strategy note (may include simple LaTeX like $E = \\frac{\\sigma}{2\\varepsilon_0}$).`;

    const response = await ai.models.generateContent({
      model: MODEL_NAME,
      contents: prompt,
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        systemInstruction:
          'You are an elite JEE Main & Advanced academic mentor from Kota/IIT. Produce concise, practical, high-ROI study schedules strictly adhering to the JSON schema.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            dayTheme: { type: Type.STRING, description: 'Short inspiring theme for today.' },
            coachNote: { type: Type.STRING, description: '2-sentence practical strategy note.' },
            blocks: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  timeSlot: { type: Type.STRING, description: 'Suggested slot e.g. Block 1 (90 min)' },
                  title: { type: Type.STRING, description: 'Concrete chapter + action title' },
                  subject: {
                    type: Type.STRING,
                    description: 'Exact value: Physics, Physical Chem, Organic Chem, Inorganic Chem, or Maths',
                  },
                  type: {
                    type: Type.STRING,
                    description: 'Exact value: Lecture, DPP, PYQs, Revision, or Mock Test',
                  },
                  priority: {
                    type: Type.STRING,
                    description: 'Exact value: High, Medium, or Low',
                  },
                  estimatedMinutes: { type: Type.INTEGER },
                  focusTip: { type: Type.STRING, description: 'Short tactical tip or key formula in LaTeX' },
                },
                required: ['timeSlot', 'title', 'subject', 'type', 'priority', 'estimatedMinutes', 'focusTip'],
              },
            },
          },
          required: ['dayTheme', 'coachNote', 'blocks'],
        },
      },
    });

    const data = safeJsonParse(response.text, 'Could not generate daily schedule.');
    res.json(data);
  } catch (err) {
    const parsed = parseApiError(err);
    res.status(parsed.status).json({ error: parsed.message });
  }
});

// 2. AI Syllabus Roadmap (Workspace 2)
app.post('/api/ai/syllabus-roadmap', async (req: Request, res: Response) => {
  try {
    const { gradeLevel, targetExamDate, targetExamType, dailyHours, weakSubjects } = req.body as {
      gradeLevel?: string;
      targetExamDate?: string;
      targetExamType?: string;
      dailyHours?: number;
      weakSubjects?: string;
    };

    const ai = getAiClient();
    const todayIso = new Date().toISOString().slice(0, 10);
    const targetIso = targetExamDate || '2027-04-05';
    const diffMs = new Date(targetIso).getTime() - new Date(todayIso).getTime();
    const daysLeft = Math.max(7, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));
    const totalWeeks = Math.max(2, Math.ceil(daysLeft / 7));
    const planWeeksCount = Math.min(Math.max(totalWeeks, 4), 10);

    const prompt = `Generate a prioritized JEE Syllabus Roadmap based on historical JEE Main & Advanced chapter weightage from past papers (2019-2025).
Student Profile:
- Current Grade Level: ${gradeLevel || 'Class 12'}
- Target Exam: ${targetExamType || 'JEE Main & Advanced'}
- Target Exam Date: ${targetIso} (Today is ${todayIso}, ~${daysLeft} days / ${totalWeeks} weeks remaining)
- Daily Study Capacity: ${dailyHours || 8} hours/day
- Focus / Weak Areas: ${weakSubjects?.trim() || 'Maximize high-weightage score across PCM'}

Requirements:
1. Tailor the roadmap to the student's grade level (Class 11 = strong mechanics/GOC/algebra foundation + high-ROI Class 11 chapters; Class 12 = Class 12 board-aligned high-weightage + Class 11 revision; Dropper = aggressive high-weightage PYQ + full-syllabus mock progression).
2. Produce a "highWeightageChapters" priority list of 9 highest-ROI chapters (3 Physics, 3 Chemistry across Physical/Organic/Inorganic, 3 Maths) with realistic past-paper weightage (e.g. "2-3 Qs / paper · ~10%"), priority tier ("Must Master", "High ROI", "Score Booster"), and key subtopics.
3. Produce ${planWeeksCount} structured weekly milestones in "weeks" covering the path toward ${targetIso} (if ${totalWeeks} > ${planWeeksCount}, group later weeks into clear multi-week phases like "Weeks 9-12" in dateRange so the entire timeline up to exam day is covered).
4. Each week must include 3 balanced topics (Physics, Chemistry [Physical Chem / Organic Chem / Inorganic Chem], and Maths) with historical weightage label, target PYQ/problem count, taskType ("Lecture", "DPP", "PYQs", "Revision", or "Mock Test"), and a concise key concept/formula in LaTeX.`;

    const response = await ai.models.generateContent({
      model: MODEL_NAME,
      contents: prompt,
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        systemInstruction:
          'You are a senior JEE curriculum strategist who tracks NTA JEE Main and IIT JEE Advanced paper weightage trends. Output clean, accurate JSON strictly matching the schema.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            roadmapTitle: { type: Type.STRING },
            strategySummary: { type: Type.STRING, description: '2-3 sentences tailored to grade level and days left.' },
            daysRemaining: { type: Type.INTEGER },
            highWeightageChapters: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  subject: {
                    type: Type.STRING,
                    description: 'Exact: Physics, Physical Chem, Organic Chem, Inorganic Chem, or Maths',
                  },
                  chapter: { type: Type.STRING },
                  weightage: { type: Type.STRING, description: 'e.g. 2-3 Qs/paper · ~9%' },
                  roiTier: { type: Type.STRING, description: 'Must Master, High ROI, or Score Booster' },
                  keySubtopics: { type: Type.STRING },
                },
                required: ['subject', 'chapter', 'weightage', 'roiTier', 'keySubtopics'],
              },
            },
            weeks: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  weekNumber: { type: Type.INTEGER },
                  label: { type: Type.STRING, description: 'e.g. Week 1 or Weeks 9-10' },
                  phase: { type: Type.STRING, description: 'e.g. High-Weightage Foundation, PYQ Drill, Mock Sprint' },
                  goal: { type: Type.STRING },
                  topics: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        subject: {
                          type: Type.STRING,
                          description: 'Exact: Physics, Physical Chem, Organic Chem, Inorganic Chem, or Maths',
                        },
                        chapter: { type: Type.STRING },
                        weightageLabel: { type: Type.STRING, description: 'e.g. 8-10% weightage' },
                        targetPractice: { type: Type.STRING, description: 'e.g. 45 PYQs + 1 DPP' },
                        taskType: {
                          type: Type.STRING,
                          description: 'Exact: Lecture, DPP, PYQs, Revision, or Mock Test',
                        },
                        keyFormula: { type: Type.STRING, description: 'Key concept or LaTeX formula' },
                      },
                      required: ['subject', 'chapter', 'weightageLabel', 'targetPractice', 'taskType', 'keyFormula'],
                    },
                  },
                },
                required: ['weekNumber', 'label', 'phase', 'goal', 'topics'],
              },
            },
          },
          required: ['roadmapTitle', 'strategySummary', 'daysRemaining', 'highWeightageChapters', 'weeks'],
        },
      },
    });

    const data = safeJsonParse(response.text, 'Could not generate syllabus roadmap.');
    res.json(data);
  } catch (err) {
    const parsed = parseApiError(err);
    res.status(parsed.status).json({ error: parsed.message });
  }
});

function extractYouTubeVideoId(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (host === 'youtu.be') {
      const id = parsed.pathname.split('/').filter(Boolean)[0] || '';
      return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
    }
    if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
      const vParam = parsed.searchParams.get('v');
      if (vParam && /^[a-zA-Z0-9_-]{11}$/.test(vParam)) return vParam;
      const segs = parsed.pathname.split('/').filter(Boolean);
      if ((segs[0] === 'live' || segs[0] === 'shorts' || segs[0] === 'embed') && segs[1]) {
        return /^[a-zA-Z0-9_-]{11}$/.test(segs[1]) ? segs[1] : null;
      }
    }
    return null;
  } catch {
    return null;
  }
}

async function fetchYouTubeContext(
  ai: GoogleGenAI,
  videoId: string,
  subjectHint?: string,
  titleHint?: string
): Promise<{ canonicalUrl: string; videoTitle: string; authorName: string; lectureBrief: string }> {
  const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;
  let videoTitle = titleHint?.trim() || '';
  let authorName = '';

  // Step 1: Public YouTube oEmbed metadata (safe canonical URL)
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const oembedRes = await fetch(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}&format=json`,
      { signal: controller.signal }
    );
    clearTimeout(timer);
    if (oembedRes.ok) {
      const meta = (await oembedRes.json()) as { title?: string; author_name?: string };
      if (meta.title) videoTitle = meta.title;
      if (meta.author_name) authorName = meta.author_name;
    }
  } catch {
    // Proceed gracefully to Gemini URL/Search grounding
  }

  // Step 2: Use Gemini urlContext + googleSearch to extract lecture syllabus, derivations, and topic flow
  let lectureBrief = '';
  try {
    const lookupPrompt = `Analyze this JEE YouTube lecture video: ${canonicalUrl}
${videoTitle ? `Video Title: "${videoTitle}"` : ''}
${authorName ? `Channel / Teacher: "${authorName}"` : ''}
${subjectHint ? `Subject Hint: ${subjectHint}` : ''}

Summarize the exact JEE Main & Advanced chapter, subtopics, formulas, derivations, mechanisms, exceptions, and key numerical problem types covered in this lecture. Be thorough and specific to JEE Main & Advanced curriculum.`;

    const lookupRes = await ai.models.generateContent({
      model: MODEL_NAME,
      contents: lookupPrompt,
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        tools: [{ urlContext: {} }, { googleSearch: {} }],
      },
    });
    lectureBrief = lookupRes.text?.trim() || '';
  } catch {
    lectureBrief = `JEE Lecture on ${videoTitle || titleHint || subjectHint || 'JEE Topic'} (${canonicalUrl}).`;
  }

  return {
    canonicalUrl,
    videoTitle: videoTitle || titleHint?.trim() || 'YouTube JEE Lecture',
    authorName,
    lectureBrief,
  };
}

// 3. AI Note & Formula Studio (Workspace 3) — YouTube + PDF + Photo + Text -> Detailed Notes + Handwritten 2-3 Pages + 20-25 Flashcards
app.post('/api/ai/study-studio', async (req: Request, res: Response) => {
  try {
    const { text, fileBase64, mimeType, youtubeUrl, subject, titleHint } = req.body as {
      text?: string;
      fileBase64?: string;
      mimeType?: string;
      youtubeUrl?: string;
      subject?: string;
      titleHint?: string;
    };

    const hasYoutube = Boolean(youtubeUrl?.trim());
    if (!text?.trim() && !fileBase64 && !hasYoutube) {
      res
        .status(400)
        .json({ error: 'Please provide a YouTube lecture link, upload an image/PDF, or paste notes first.' });
      return;
    }

    const ai = getAiClient();
    let ytMeta: { canonicalUrl: string; videoTitle: string; authorName: string; lectureBrief: string } | null = null;

    if (hasYoutube) {
      const videoId = extractYouTubeVideoId(youtubeUrl!.trim());
      if (!videoId) {
        res.status(400).json({
          error: 'Please enter a valid YouTube lecture URL (e.g. https://www.youtube.com/watch?v=... or https://youtu.be/...).',
        });
        return;
      }
      ytMeta = await fetchYouTubeContext(ai, videoId, subject, titleHint);
    }

    const sourceParts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
    if (fileBase64 && mimeType) {
      sourceParts.push({
        inlineData: {
          mimeType,
          data: fileBase64,
        },
      });
    }

    const combinedTextContext = [
      ytMeta
        ? `YouTube Lecture Source: ${ytMeta.videoTitle}${ytMeta.authorName ? ` by ${ytMeta.authorName}` : ''} (${ytMeta.canonicalUrl})\nExtracted Lecture Outline & Coverage:\n${ytMeta.lectureBrief}`
        : '',
      text?.trim() ? `Student Pasted Notes:\n${text.trim()}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    // Parallel Call A: Detailed Proper Notes + Handwritten 2-3 Page Short Notes + Formula Sheet + Read-Aloud Summary
    const notesPrompt = `Analyze the provided JEE Main & Advanced study source (Subject hint: ${subject || 'Auto-detect'}, Chapter hint: ${titleHint || ytMeta?.videoTitle || 'Auto-detect'}).
${combinedTextContext || 'Extract all content directly from the attached image/PDF.'}

Generate TWO rich, distinct note modes plus master formulas and a spoken revision script:

1. "detailedSections" (Tab A — Detailed Proper Notes):
   Produce 4 to 5 comprehensive, textbook-grade JEE sections covering the entire topic thoroughly:
   - heading: Clear numbered topic heading
   - concepts: 3–5 thorough conceptual points with clean KaTeX LaTeX ($...$)
   - derivationsOrMechanisms: Full step-by-step derivation, mathematical proof, or reaction mechanism using KaTeX ($...$ and $$...$$)
   - exceptionsOrEdgeCases: 2–3 important exceptions, limiting cases, or sign-convention warnings
   - solvedExample: An authentic JEE Main/Advanced level worked numerical or conceptual example with "problem" and full step-by-step "solution" (KaTeX)

2. "handwrittenPages" (Tab B — Handwritten 2–3 Pages Topper Short Notes):
   Produce EXACTLY 3 condensed, ultra-high-yield revision notebook pages (pageNumber: 1, 2, 3) written in crisp, punchy topper-notebook style (concise phrases, arrows like $\\Rightarrow$, quick memory hooks):
   - pageTitle: Short crisp page header
   - marginTips: 2–3 ultra-short margin sticky tips (under 12 words each)
   - blocks: 3–4 compact topic blocks per page, each with short bullets + an optional "formulaBoxLatex" (pure LaTeX without $$) and "formulaBoxNote"
   - jeeTrapCallout: One punchy red-ink JEE exam trap warning for that page

3. "formulas" (Master Formula List): 6–10 core formulas (pure LaTeX in "latex" without $$).
4. "summaryBullets": 5 crisp chapter takeaways.
5. "examTraps": 3–4 top JEE traps.
6. "readAloudSummary": 150–200 word spoken revision script in plain English with ZERO LaTeX backslashes or dollar signs.`;

    const flashcardsPrompt = `Create an exhaustive active-recall JEE Main & Advanced flashcard deck from this study source (Subject hint: ${subject || 'Auto-detect'}, Chapter hint: ${titleHint || ytMeta?.videoTitle || 'Auto-detect'}).
${combinedTextContext || 'Extract all content directly from the attached image/PDF.'}

STRICT REQUIREMENT:
- You MUST generate EXACTLY 22 to 25 distinct, non-repetitive active-recall flashcards (MINIMUM 20 flashcards, MAXIMUM 25 flashcards).
- Cover a balanced mix of:
  1. Core Formulas & Units (tag: "Formula")
  2. Exceptions & Anomalies (tag: "Exception")
  3. Edge Cases & Limiting Conditions (tag: "Edge Case")
  4. Fast Numerical Tricks & Shortcuts (tag: "Numerical Trick")
  5. Core Conceptual Triggers (tag: "Concept")
- Use crisp KaTeX LaTeX ($...$) for all math, physics, and chemistry expressions (\\ce{...} supported).`;

    const [notesRes, flashcardsRes] = await Promise.all([
      ai.models.generateContent({
        model: MODEL_NAME,
        contents: { parts: [...sourceParts, { text: notesPrompt }] },
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          systemInstruction:
            'You are a top IIT-JEE faculty author and AIR-1 topper note maker. Use clean KaTeX LaTeX ($...$ / $$...$$) everywhere except readAloudSummary (plain spoken English). Strictly obey the JSON schema.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              subject: {
                type: Type.STRING,
                description: 'Exact: Physics, Physical Chem, Organic Chem, Inorganic Chem, or Maths',
              },
              summaryBullets: { type: Type.ARRAY, items: { type: Type.STRING } },
              formulas: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    name: { type: Type.STRING },
                    latex: { type: Type.STRING },
                    variables: { type: Type.STRING },
                  },
                  required: ['name', 'latex', 'variables'],
                },
              },
              examTraps: { type: Type.ARRAY, items: { type: Type.STRING } },
              detailedSections: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    heading: { type: Type.STRING },
                    concepts: { type: Type.ARRAY, items: { type: Type.STRING } },
                    derivationsOrMechanisms: { type: Type.STRING },
                    exceptionsOrEdgeCases: { type: Type.ARRAY, items: { type: Type.STRING } },
                    solvedExample: {
                      type: Type.OBJECT,
                      properties: {
                        problem: { type: Type.STRING },
                        solution: { type: Type.STRING },
                      },
                      required: ['problem', 'solution'],
                    },
                  },
                  required: [
                    'heading',
                    'concepts',
                    'derivationsOrMechanisms',
                    'exceptionsOrEdgeCases',
                    'solvedExample',
                  ],
                },
              },
              handwrittenPages: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    pageNumber: { type: Type.INTEGER },
                    pageTitle: { type: Type.STRING },
                    marginTips: { type: Type.ARRAY, items: { type: Type.STRING } },
                    blocks: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          topic: { type: Type.STRING },
                          bullets: { type: Type.ARRAY, items: { type: Type.STRING } },
                          formulaBoxLatex: { type: Type.STRING },
                          formulaBoxNote: { type: Type.STRING },
                        },
                        required: ['topic', 'bullets'],
                      },
                    },
                    jeeTrapCallout: { type: Type.STRING },
                  },
                  required: ['pageNumber', 'pageTitle', 'marginTips', 'blocks', 'jeeTrapCallout'],
                },
              },
              readAloudSummary: { type: Type.STRING },
            },
            required: [
              'title',
              'subject',
              'summaryBullets',
              'formulas',
              'examTraps',
              'detailedSections',
              'handwrittenPages',
              'readAloudSummary',
            ],
          },
        },
      }),
      ai.models.generateContent({
        model: MODEL_NAME,
        contents: { parts: [...sourceParts, { text: flashcardsPrompt }] },
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          systemInstruction:
            'You are a JEE active-recall flashcard designer. Always output between 20 and 25 distinct, high-yield flashcards using clean KaTeX LaTeX.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              flashcards: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    front: { type: Type.STRING },
                    back: { type: Type.STRING },
                    tag: {
                      type: Type.STRING,
                      description: 'Formula, Exception, Edge Case, Numerical Trick, or Concept',
                    },
                  },
                  required: ['front', 'back', 'tag'],
                },
              },
            },
            required: ['flashcards'],
          },
        },
      }),
    ]);

    const notesData = safeJsonParse<Record<string, unknown>>(
      notesRes.text,
      'Could not generate structured study notes.'
    );
    const fcParsed = safeJsonParse<{ flashcards?: Array<{ front: string; back: string; tag: string }> }>(
      flashcardsRes.text,
      'Could not generate flashcards.'
    );

    let flashcards = Array.isArray(fcParsed.flashcards) ? fcParsed.flashcards : [];

    // Enforce strict minimum of 20 flashcards (top up automatically if model returned < 20)
    if (flashcards.length < 20) {
      const needed = 22 - flashcards.length;
      const existingFronts = flashcards.map((f) => f.front).join(' | ');
      const topUpRes = await ai.models.generateContent({
        model: MODEL_NAME,
        contents: `Generate ${needed} MORE unique JEE flashcards for "${String(notesData.title || titleHint || 'this chapter')}" (${String(notesData.subject || subject || 'JEE')}) focusing on edge cases, exceptions, dimensional checks, and fast numerical tricks. Do NOT duplicate any of these existing prompts: ${existingFronts.slice(0, 2500)}`,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              flashcards: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    front: { type: Type.STRING },
                    back: { type: Type.STRING },
                    tag: { type: Type.STRING },
                  },
                  required: ['front', 'back', 'tag'],
                },
              },
            },
            required: ['flashcards'],
          },
        },
      });
      const extra = safeJsonParse<{ flashcards?: Array<{ front: string; back: string; tag: string }> }>(
        topUpRes.text,
        '{}'
      );
      if (Array.isArray(extra.flashcards)) {
        flashcards = [...flashcards, ...extra.flashcards];
      }
    }

    // Clamp cleanly to max 25 cards
    flashcards = flashcards.slice(0, 25);

    res.json({
      ...notesData,
      flashcards,
      sourceType: hasYoutube ? 'youtube' : fileBase64 ? (mimeType === 'application/pdf' ? 'pdf' : 'photo') : 'text',
      youtubeUrl: ytMeta?.canonicalUrl,
      youtubeTitle: ytMeta?.videoTitle,
    });
  } catch (err) {
    const parsed = parseApiError(err);
    res.status(parsed.status).json({ error: parsed.message });
  }
});

// --- Fast Transcript-First YouTube Helpers ---

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCharCode(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\s+/g, ' ')
    .trim();
}

function formatSecondsStamp(totalSec: number): string {
  const sec = Math.max(0, Math.floor(totalSec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

function extractChaptersFromDescription(description: string): string {
  if (!description) return '';
  const lines = description.split(/\r?\n/).map((l) => l.trim());
  const matched = lines.filter((line) =>
    /^[\[(]?\d{1,2}:\d{2}(?::\d{2})?[\])]?\s*[-–—:|]?\s+\S+/.test(line)
  );
  return matched.length >= 2 ? matched.slice(0, 40).join('\n') : '';
}

function parseTimedTextToTranscript(rawBody: string): string {
  const trimmed = rawBody.trim();
  if (!trimmed) return '';

  // Format 1: YouTube json3 events
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as {
        events?: Array<{ tStartMs?: number; segs?: Array<{ utf8?: string }> }>;
      };
      if (Array.isArray(parsed.events)) {
        const blocks: string[] = [];
        let lastStampSec = -999;
        let currentBucket: string[] = [];

        for (const ev of parsed.events) {
          if (!Array.isArray(ev.segs)) continue;
          const line = decodeHtmlEntities(ev.segs.map((s) => s.utf8 || '').join(''));
          if (!line) continue;
          const sec = Math.floor((ev.tStartMs || 0) / 1000);
          if (sec - lastStampSec >= 90) {
            if (currentBucket.length > 0) {
              blocks.push(currentBucket.join(' '));
              currentBucket = [];
            }
            blocks.push(`[${formatSecondsStamp(sec)}]`);
            lastStampSec = sec;
          }
          currentBucket.push(line);
        }
        if (currentBucket.length > 0) blocks.push(currentBucket.join(' '));
        return blocks.join('\n').trim();
      }
    } catch {
      // Fall through to XML parser
    }
  }

  // Format 2: YouTube XML (<text start="12.3" dur="4.5">...</text> or <p t="12300">)
  if (trimmed.includes('<text') || trimmed.includes('<p ')) {
    const blocks: string[] = [];
    let lastStampSec = -999;
    let currentBucket: string[] = [];

    const textRegex = /<text[^>]*start="([\d.]+)"[^>]*>([\s\S]*?)<\/text>/g;
    let match: RegExpExecArray | null;
    while ((match = textRegex.exec(trimmed)) !== null) {
      const sec = Math.floor(Number(match[1]) || 0);
      const clean = decodeHtmlEntities(match[2].replace(/<[^>]+>/g, ''));
      if (!clean) continue;
      if (sec - lastStampSec >= 90) {
        if (currentBucket.length > 0) {
          blocks.push(currentBucket.join(' '));
          currentBucket = [];
        }
        blocks.push(`[${formatSecondsStamp(sec)}]`);
        lastStampSec = sec;
      }
      currentBucket.push(clean);
    }

    if (currentBucket.length > 0) blocks.push(currentBucket.join(' '));
    return blocks.join('\n').trim();
  }

  return '';
}

interface CaptionTrack {
  baseUrl?: string;
  languageCode?: string;
  kind?: string;
  name?: { simpleText?: string };
}

function pickBestCaptionTrack(tracks: CaptionTrack[]): CaptionTrack | null {
  if (!Array.isArray(tracks) || tracks.length === 0) return null;
  const score = (t: CaptionTrack): number => {
    const lang = (t.languageCode || '').toLowerCase();
    const isAuto = t.kind === 'asr';
    if ((lang === 'en' || lang.startsWith('en-')) && !isAuto) return 100;
    if (lang === 'en' || lang.startsWith('en-')) return 90;
    if ((lang === 'hi' || lang.startsWith('hi-')) && !isAuto) return 80;
    if (lang === 'hi' || lang.startsWith('hi-')) return 70;
    return isAuto ? 20 : 40;
  };
  const sorted = [...tracks].filter((t) => Boolean(t.baseUrl)).sort((a, b) => score(b) - score(a));
  return sorted[0] || null;
}

function isPrivateOrReservedIp(ip: string): boolean {
  const cleanIp = ip.trim().toLowerCase();
  if (cleanIp.startsWith('::ffff:')) {
    return isPrivateOrReservedIp(cleanIp.slice(7));
  }
  const ipVersion = net.isIP(cleanIp);
  if (ipVersion === 4) {
    const parts = cleanIp.split('.').map((n) => Number(n));
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true; // 0.0.0.0/8, 10/8, 127/8
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 (cloud metadata)
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a >= 224) return true; // Multicast & reserved
    return false;
  }
  if (ipVersion === 6) {
    if (cleanIp === '::1' || cleanIp === '::') return true;
    if (cleanIp.startsWith('fc') || cleanIp.startsWith('fd')) return true; // ULA fc00::/7
    if (cleanIp.startsWith('fe8') || cleanIp.startsWith('fe9') || cleanIp.startsWith('fea') || cleanIp.startsWith('feb')) {
      return true; // Link-local fe80::/10
    }
    return false;
  }
  return true;
}

async function validateSafeLectureApiBaseUrl(rawUrl?: string): Promise<string> {
  const candidate = (rawUrl || '').trim() || DEFAULT_LECTURE_API_URL;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error('Invalid Lecture API URL. Enter a valid https:// URL (e.g. https://jee-lecture-api.onrender.com).');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('Lecture API URL must use https:// for security.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Lecture API URL must not contain embedded credentials.');
  }
  if (parsed.search || parsed.hash) {
    throw new Error('Lecture API URL should be a base URL without query parameters.');
  }

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal' ||
    net.isIP(host) !== 0
  ) {
    throw new Error('Lecture API URL must point to a public HTTPS domain (private or local hosts are blocked).');
  }

  // Verify DNS records resolve only to public routable IPs
  try {
    const records = await dns.promises.lookup(host, { all: true });
    if (!records.length || records.some((rec) => isPrivateOrReservedIp(rec.address))) {
      throw new Error('Lecture API host resolves to a restricted network address.');
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('restricted')) throw err;
    throw new Error(`Could not resolve Lecture API host "${host}". Check the URL in Profile.`);
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${cleanPath}`;
}

function extractTranscriptFromApiResponse(rawBody: string, contentType: string): {
  transcript: string;
  language?: string;
  videoTitle?: string;
} {
  const trimmed = rawBody.trim();
  if (!trimmed) return { transcript: '' };

  if (contentType.includes('application/json') || trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (typeof parsed === 'string') {
        return { transcript: parsed.trim() };
      }
      if (Array.isArray(parsed)) {
        const joined = parsed
          .map((item) => {
            if (typeof item === 'string') return item;
            if (item && typeof item === 'object' && 'text' in item) {
              return String((item as { text?: unknown }).text || '');
            }
            return '';
          })
          .filter(Boolean)
          .join(' ')
          .trim();
        return { transcript: joined };
      }
      if (parsed && typeof parsed === 'object') {
        const obj = parsed as Record<string, unknown>;
        const videoTitle =
          typeof obj.title === 'string'
            ? obj.title
            : typeof obj.video_title === 'string'
              ? obj.video_title
              : undefined;
        const language =
          typeof obj.language === 'string'
            ? obj.language
            : typeof obj.lang === 'string'
              ? obj.lang
              : undefined;

        for (const key of ['transcript', 'text', 'captions', 'content', 'subtitles', 'data']) {
          const val = obj[key];
          if (typeof val === 'string' && val.trim().length > 0) {
            return { transcript: val.trim(), language, videoTitle };
          }
          if (Array.isArray(val)) {
            const joined = val
              .map((item) => {
                if (typeof item === 'string') return item;
                if (item && typeof item === 'object' && 'text' in item) {
                  return String((item as { text?: unknown }).text || '');
                }
                return '';
              })
              .filter(Boolean)
              .join(' ')
              .trim();
            if (joined) return { transcript: joined, language, videoTitle };
          }
        }
      }
    } catch {
      // Fall through to plain text check
    }
  }

  // Fallback: plain text transcript (ignore HTML error pages)
  if (!trimmed.startsWith('<!DOCTYPE') && !trimmed.startsWith('<html')) {
    return { transcript: trimmed };
  }
  return { transcript: '' };
}

async function fetchYouTubeMetadataFast(videoId: string): Promise<{
  canonicalUrl: string;
  videoTitle: string;
  authorName: string;
  durationSeconds: number;
  descriptionChaptersText: string;
}> {
  const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;
  let videoTitle = '';
  let authorName = '';
  let durationSeconds = 0;
  let descriptionChaptersText = '';

  const androidUa = 'com.google.android.youtube/20.10.38 (Linux; U; Android 14)';
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 5000);
    const playerRes = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': androidUa,
      },
      body: JSON.stringify({
        context: {
          client: {
            clientName: 'ANDROID',
            clientVersion: '20.10.38',
            hl: 'en',
            gl: 'IN',
          },
        },
        videoId,
      }),
      signal: ctrl.signal,
    });
    clearTimeout(t);

    if (playerRes.ok) {
      const playerJson = (await playerRes.json()) as {
        videoDetails?: {
          title?: string;
          author?: string;
          lengthSeconds?: string;
          shortDescription?: string;
        };
      };
      if (playerJson.videoDetails?.title) videoTitle = playerJson.videoDetails.title;
      if (playerJson.videoDetails?.author) authorName = playerJson.videoDetails.author;
      if (playerJson.videoDetails?.lengthSeconds) {
        durationSeconds = Number(playerJson.videoDetails.lengthSeconds) || 0;
      }
      if (playerJson.videoDetails?.shortDescription) {
        descriptionChaptersText = extractChaptersFromDescription(
          playerJson.videoDetails.shortDescription
        );
      }
    }
  } catch {
    // Fall through to oEmbed
  }

  if (!videoTitle) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 4000);
      const oembedRes = await fetch(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}&format=json`,
        { signal: ctrl.signal }
      );
      clearTimeout(t);
      if (oembedRes.ok) {
        const meta = (await oembedRes.json()) as { title?: string; author_name?: string };
        if (meta.title) videoTitle = meta.title;
        if (meta.author_name && !authorName) authorName = meta.author_name;
      }
    } catch {
      // Ignore
    }
  }

  return {
    canonicalUrl,
    videoTitle: videoTitle || 'YouTube JEE Lecture',
    authorName,
    durationSeconds,
    descriptionChaptersText,
  };
}

// 3a. Lecture API Server Health / Wake-Up Ping (used from Profile tab)
app.post('/api/ai/lecture-api-health', async (req: Request, res: Response) => {
  req.setTimeout(75 * 1000);
  res.setTimeout(75 * 1000);
  try {
    const { lectureApiUrl } = req.body as { lectureApiUrl?: string };
    const safeBase = await validateSafeLectureApiBaseUrl(lectureApiUrl);
    const started = Date.now();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 65_000);
    const pingRes = await fetch(`${safeBase}/`, {
      method: 'GET',
      redirect: 'error',
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    const bodyText = await pingRes.text();
    let statusText = bodyText.slice(0, 120);
    try {
      const json = JSON.parse(bodyText) as { status?: string; message?: string };
      statusText = json.status || json.message || statusText;
    } catch {
      // Keep plain text
    }

    res.json({
      ok: pingRes.ok,
      httpStatus: pingRes.status,
      apiUrl: safeBase,
      latencyMs: Date.now() - started,
      message: statusText || `HTTP ${pingRes.status}`,
    });
  } catch (err) {
    const msg =
      err instanceof Error && err.name === 'AbortError'
        ? 'Lecture server timed out while waking up (>65s). Try again in a few seconds.'
        : err instanceof Error
          ? err.message
          : 'Could not reach Lecture API server.';
    res.status(400).json({ ok: false, error: msg });
  }
});

// 3b. Smart Transcript-First Fetch via Personal Render Lecture API (90s Wake-Up Timeout!)
app.post('/api/ai/youtube-transcript', async (req: Request, res: Response) => {
  // Generous timeout to allow Render free server ~50s cold-start wake-up (90s fetch + buffer)
  req.setTimeout(110 * 1000);
  res.setTimeout(110 * 1000);

  try {
    const { youtubeUrl, lectureApiUrl } = req.body as {
      youtubeUrl?: string;
      lectureApiUrl?: string;
    };
    if (!youtubeUrl?.trim()) {
      res.status(400).json({ error: 'Please provide a YouTube lecture link.' });
      return;
    }

    const videoId = extractYouTubeVideoId(youtubeUrl.trim());
    if (!videoId) {
      res.status(400).json({
        error: 'Invalid YouTube URL. Paste a valid youtube.com/watch?v=... or youtu.be/... link.',
      });
      return;
    }

    const safeApiBase = await validateSafeLectureApiBaseUrl(lectureApiUrl);

    // Fetch YouTube title/chapters metadata + call personal Render API /transcript in parallel!
    const metaPromise = fetchYouTubeMetadataFast(videoId);

    let transcript = '';
    let detectedLanguage = '';
    let apiVideoTitle = '';
    let transcriptApiStatus = 0;
    let apiErrorReason = '';

    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 90_000); // 90-second timeout for Render cold start!
      const transcriptEndpoint = `${safeApiBase}/transcript?url=${encodeURIComponent(
        `https://www.youtube.com/watch?v=${videoId}`
      )}`;
      const trRes = await fetch(transcriptEndpoint, {
        method: 'GET',
        headers: { Accept: 'application/json, text/plain;q=0.9' },
        redirect: 'error',
        signal: ctrl.signal,
      });
      clearTimeout(timer);
      transcriptApiStatus = trRes.status;

      const contentType = trRes.headers.get('content-type') || '';
      const rawBody = await trRes.text();

      if (trRes.ok) {
        const extracted = extractTranscriptFromApiResponse(rawBody, contentType);
        if (extracted.transcript.length >= 40) {
          transcript = extracted.transcript;
          detectedLanguage = extracted.language || 'auto';
          apiVideoTitle = extracted.videoTitle || '';
        } else {
          apiErrorReason = 'Transcript endpoint returned empty captions.';
        }
      } else {
        try {
          const errJson = JSON.parse(rawBody) as { detail?: string; error?: string };
          apiErrorReason = errJson.detail || errJson.error || `Transcript server returned HTTP ${trRes.status}.`;
        } catch {
          apiErrorReason = `Transcript server returned HTTP ${trRes.status}.`;
        }
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        apiErrorReason = 'Lecture API /transcript timed out after 90 seconds while waking up.';
      } else {
        apiErrorReason = err instanceof Error ? err.message : 'Could not fetch transcript from Lecture API.';
      }
    }

    const meta = await metaPromise;
    const finalTitle = apiVideoTitle || meta.videoTitle;

    if (transcript) {
      const wordCount = transcript.split(/\s+/).filter(Boolean).length;
      res.json({
        success: true,
        captionsUnavailable: false,
        shouldFallbackToAudio: false,
        source: 'lecture-api',
        apiBaseUrl: safeApiBase,
        canonicalUrl: meta.canonicalUrl,
        videoId,
        videoTitle: finalTitle,
        authorName: meta.authorName,
        durationSeconds: meta.durationSeconds,
        language: detectedLanguage,
        transcript,
        wordCount,
        descriptionChaptersText: meta.descriptionChaptersText,
      });
      return;
    }

    // /transcript returned 404 or error — signal client to automatically extract audio via /audio!
    res.json({
      success: false,
      captionsUnavailable: true,
      shouldFallbackToAudio: true,
      apiBaseUrl: safeApiBase,
      transcriptApiStatus,
      canonicalUrl: meta.canonicalUrl,
      videoId,
      videoTitle: finalTitle,
      authorName: meta.authorName,
      durationSeconds: meta.durationSeconds,
      descriptionChaptersText: meta.descriptionChaptersText,
      reason: apiErrorReason || 'No captions found for this lecture.',
    });
  } catch (err) {
    const parsed = parseApiError(err);
    res.status(parsed.status).json({ error: parsed.message });
  }
});

// 3c. One-Shot Fast Transcript-First JEE Pack Generator (~10s Total via gemini-3.5-flash-lite)
app.post('/api/ai/youtube-transcript-pack', async (req: Request, res: Response) => {
  try {
    const {
      transcript,
      canonicalUrl,
      videoTitle,
      subject,
      titleHint,
      parsedChapters,
      extraNotes,
    } = req.body as {
      transcript?: string;
      canonicalUrl?: string;
      videoTitle?: string;
      subject?: string;
      titleHint?: string;
      parsedChapters?: Array<{ timestamp: string; title: string }>;
      extraNotes?: string;
    };

    const cleanTranscript = (transcript || '').trim();
    if (cleanTranscript.length < 40) {
      res.status(400).json({
        error: 'Please paste or fetch the lecture transcript (at least a few lines) before generating.',
      });
      return;
    }

    // 360k chars (~90k tokens) easily covers a full 9-hour One-Shot transcript inside gemini-3.5-flash-lite's context window!
    const boundedTranscript = cleanTranscript.slice(0, 360000);
    const hasChapters = Array.isArray(parsedChapters) && parsedChapters.length > 0;

    const chaptersDirective = hasChapters
      ? `\nMANDATORY CHAPTER ORGANIZATION FROM YOUTUBE TIMESTAMPS:\nThe student provided these exact chapter timestamps:\n${parsedChapters!
          .map((ch, idx) => `${idx + 1}. [${ch.timestamp}] ${ch.title}`)
          .join('\n')}\nCRITICAL RULE: In "detailedSections", organize the Detailed Proper Notes using THESE EXACT chapter headings (e.g. "[${parsedChapters![0].timestamp}] ${parsedChapters![0].title}") in chronological order so EVERY timestamped topic is thoroughly covered.`
      : `\nOrganize "detailedSections" chronologically from start to finish of the lecture into 5 to 8 comprehensive topic sections.`;

    const prompt = `Transform this full JEE Main & Advanced YouTube lecture transcript into a complete 3-Mode JEE Study Pack in ONE comprehensive output.

Lecture Title: ${titleHint?.trim() || videoTitle || 'JEE One-Shot Lecture'}
Subject: ${subject || 'Auto-detect (Physics, Physical Chem, Organic Chem, Inorganic Chem, or Maths)'}
${chaptersDirective}

Note: The transcript may contain English, Hindi, or Hinglish auto-captions (common in PW, Mohit Tyagi, Eduniti, Unacademy lectures). Synthesize crystal-clear, exam-ready English JEE study notes while keeping all scientific terms, derivations, reaction mechanisms, and mathematical equations accurate in clean KaTeX LaTeX ($...$ and $$...$$).
${extraNotes?.trim() ? `\nExtra Student Notes:\n${extraNotes.trim().slice(0, 6000)}\n` : ''}
LECTURE TRANSCRIPT:
${boundedTranscript}

Generate strictly valid JSON with ALL 3 STUDY MODES:
1. "detailedSections" (Tab A — Complete Detailed Proper Notes):
   Cover the FULL lecture chronologically without skipping topics. Each section has:
   - heading (exact timestamped chapter heading if provided)
   - concepts (4–6 high-density conceptual points with KaTeX $...$)
   - derivationsOrMechanisms (step-by-step derivation or organic/physical mechanism in KaTeX)
   - exceptionsOrEdgeCases (2–4 JEE exceptions, limiting conditions, sign traps)
   - solvedExample (authentic JEE problem + complete step-by-step solution in KaTeX)
2. "handwrittenPages" (Tab B — Condensed 2–3 Pages Topper Handwritten Short Notes):
   EXACTLY 3 ultra-high-yield topper revision pages (pageNumber: 1, 2, 3) covering the full lecture with punchy notebook bullets, yellow highlighted formula boxes (pure LaTeX without $$), 3–4 margin quick-tips per page, and 1 red-ink JEE Trap Callout per page.
3. "flashcards" (Tab C — Active Recall Deck):
   EXACTLY 25 to 30 distinct, non-repetitive active-recall JEE flashcards spanning the ENTIRE lecture (early basics, middle derivations/mechanisms, and late PYQ tricks). Tag each as "Formula", "Exception", "Edge Case", "Numerical Trick", or "Concept". Use clean KaTeX $...$.
4. "formulas": 8–14 master formulas from the lecture (pure LaTeX without $$).
5. "summaryBullets": 6 high-yield chapter takeaways.
6. "examTraps": 4–5 critical JEE traps from the lecture.
7. "readAloudSummary": 180–230 word spoken revision summary in plain English with ZERO LaTeX backslashes or dollar signs.`;

    const ai = getAiClient();

    const { text: genText, modelUsed } = await generateThreeModePackWithRetry(
      ai,
      prompt,
      'You are an IIT-JEE faculty author converting a full YouTube lecture transcript into complete Detailed Proper Notes, 3 condensed Topper Handwritten Short Note pages, and 25–30 JEE active-recall flashcards in a single JSON response using clean KaTeX math.'
    );

    const packData = safeJsonParse<
      Record<string, unknown> & {
        flashcards?: Array<{ front: string; back: string; tag: string }>;
      }
    >(genText, 'Could not generate 3-mode JEE pack from transcript.');

    let flashcards = Array.isArray(packData.flashcards) ? packData.flashcards : [];
    flashcards = flashcards.slice(0, 30);

    res.json({
      ...packData,
      flashcards,
      sourceType: 'youtube',
      youtubeUrl: canonicalUrl || undefined,
      youtubeTitle: videoTitle || undefined,
      modelUsed,
    });
  } catch (err) {
    const parsed = parseApiError(err);
    res.status(parsed.status).json({
      error: parsed.message,
      rateLimited: parsed.rateLimited,
      retryAfterSeconds: parsed.retryAfterSeconds,
    });
  }
});

// --- Shared 3-Mode JEE Pack Response Schema (Audio & Chapter Fallback) ---
const THREE_MODE_JEE_PACK_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    title: { type: Type.STRING },
    subject: {
      type: Type.STRING,
      description: 'Exact: Physics, Physical Chem, Organic Chem, Inorganic Chem, or Maths',
    },
    summaryBullets: { type: Type.ARRAY, items: { type: Type.STRING } },
    formulas: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          name: { type: Type.STRING },
          latex: { type: Type.STRING },
          variables: { type: Type.STRING },
        },
        required: ['name', 'latex', 'variables'],
      },
    },
    examTraps: { type: Type.ARRAY, items: { type: Type.STRING } },
    detailedSections: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          heading: { type: Type.STRING },
          concepts: { type: Type.ARRAY, items: { type: Type.STRING } },
          derivationsOrMechanisms: { type: Type.STRING },
          exceptionsOrEdgeCases: { type: Type.ARRAY, items: { type: Type.STRING } },
          solvedExample: {
            type: Type.OBJECT,
            properties: {
              problem: { type: Type.STRING },
              solution: { type: Type.STRING },
            },
            required: ['problem', 'solution'],
          },
        },
        required: [
          'heading',
          'concepts',
          'derivationsOrMechanisms',
          'exceptionsOrEdgeCases',
          'solvedExample',
        ],
      },
    },
    handwrittenPages: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          pageNumber: { type: Type.INTEGER },
          pageTitle: { type: Type.STRING },
          marginTips: { type: Type.ARRAY, items: { type: Type.STRING } },
          blocks: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                topic: { type: Type.STRING },
                bullets: { type: Type.ARRAY, items: { type: Type.STRING } },
                formulaBoxLatex: { type: Type.STRING },
                formulaBoxNote: { type: Type.STRING },
              },
              required: ['topic', 'bullets'],
            },
          },
          jeeTrapCallout: { type: Type.STRING },
        },
        required: ['pageNumber', 'pageTitle', 'marginTips', 'blocks', 'jeeTrapCallout'],
      },
    },
    flashcards: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          front: { type: Type.STRING },
          back: { type: Type.STRING },
          tag: { type: Type.STRING },
        },
        required: ['front', 'back', 'tag'],
      },
    },
    readAloudSummary: { type: Type.STRING },
  },
  required: [
    'title',
    'subject',
    'summaryBullets',
    'formulas',
    'examTraps',
    'detailedSections',
    'handwrittenPages',
    'flashcards',
    'readAloudSummary',
  ],
};

// --- Lecture Audio Streaming Upload (Disk-backed via multer — zero RAM crash for 3–9 hr audio!) ---
const AUDIO_INLINE_LIMIT_BYTES = 15 * 1024 * 1024; // 15 MB threshold for Gemini File API
const AUDIO_MAX_BYTES = 600 * 1024 * 1024; // Up to 600 MB (~9+ hours MP3/M4A)

const audioDiskStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, os.tmpdir());
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase() || '.mp3';
    const safeExt = /^\.[a-z0-9]{2,5}$/.test(ext) ? ext : '.mp3';
    cb(null, `jee-lecture-audio-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${safeExt}`);
  },
});

const audioUpload = multer({
  storage: audioDiskStorage,
  limits: {
    fileSize: AUDIO_MAX_BYTES,
    files: 1,
  },
});

function normalizeAudioMimeType(fileName: string, reportedMime?: string): string | null {
  const ext = path.extname(fileName || '').toLowerCase();
  const mime = (reportedMime || '').toLowerCase().trim();

  if (ext === '.mp3' || mime === 'audio/mpeg' || mime === 'audio/mp3') return 'audio/mp3';
  if (ext === '.m4a' || mime === 'audio/x-m4a' || mime === 'audio/m4a' || mime === 'audio/mp4') {
    return 'audio/mp4';
  }
  if (ext === '.aac' || mime === 'audio/aac' || mime === 'audio/x-aac') return 'audio/aac';
  if (ext === '.wav' || mime === 'audio/wav' || mime === 'audio/x-wav' || mime === 'audio/wave') {
    return 'audio/wav';
  }
  if (ext === '.ogg' || mime === 'audio/ogg') return 'audio/ogg';
  if (ext === '.flac' || mime === 'audio/flac') return 'audio/flac';
  if (ext === '.webm' || mime === 'audio/webm') return 'audio/webm';
  if (mime.startsWith('audio/')) return mime;
  return null;
}

// 3d. Lecture Audio Mode (Works Without Transcripts) — Full 3 to 9 hr Hinglish Audio via gemini-3.5-flash-lite + Gemini File API (>15MB)
app.post('/api/ai/lecture-audio-pack', (req: Request, res: Response) => {
  // Allow generous timeout for uploading & processing multi-hour lecture audio
  req.setTimeout(15 * 60 * 1000);
  res.setTimeout(15 * 60 * 1000);

  audioUpload.single('audio')(req, res, async (uploadErr: unknown) => {
    if (uploadErr) {
      const msg =
        uploadErr instanceof multer.MulterError && uploadErr.code === 'LIMIT_FILE_SIZE'
          ? 'Audio file exceeds 600 MB limit. Compress to MP3/M4A (64–128 kbps) and retry.'
          : uploadErr instanceof Error
            ? uploadErr.message
            : 'Audio upload failed.';
      res.status(400).json({ error: msg });
      return;
    }

    const uploadedDiskFile = req.file;
    if (!uploadedDiskFile) {
      res.status(400).json({ error: 'Please upload a lecture audio file (.mp3, .m4a, .wav, or .aac).' });
      return;
    }

    const tempPath = uploadedDiskFile.path;
    let remoteGeminiFileName: string | null = null;

    try {
      const normalizedMime = normalizeAudioMimeType(
        uploadedDiskFile.originalname,
        uploadedDiskFile.mimetype
      );
      if (!normalizedMime) {
        res.status(400).json({
          error: 'Unsupported audio format. Please upload an .mp3, .m4a, .wav, or .aac lecture audio file.',
        });
        return;
      }

      const body = req.body as {
        subject?: string;
        titleHint?: string;
        youtubeUrl?: string;
        videoTitle?: string;
        parsedChapters?: string;
        extraNotes?: string;
      };

      let chapters: Array<{ timestamp: string; title: string }> = [];
      if (body.parsedChapters) {
        try {
          const parsed = JSON.parse(body.parsedChapters);
          if (Array.isArray(parsed)) chapters = parsed;
        } catch {
          chapters = [];
        }
      }

      const ai = getAiClient();
      const useGeminiFileApi = uploadedDiskFile.size > AUDIO_INLINE_LIMIT_BYTES;
      let audioPart: ReturnType<typeof createPartFromUri> | { inlineData: { mimeType: string; data: string } };

      if (useGeminiFileApi) {
        // Upload directly from disk to Gemini File API (zero browser or server RAM explosion!)
        const uploaded = await ai.files.upload({
          file: tempPath,
          config: {
            mimeType: normalizedMime,
            displayName: uploadedDiskFile.originalname.slice(0, 120),
          },
        });

        if (!uploaded.name) {
          throw new Error('Gemini File API did not return a file handle for the lecture audio.');
        }
        remoteGeminiFileName = uploaded.name;

        // Poll until the audio file is ACTIVE on Gemini servers
        let currentFile = uploaded;
        const maxPollAttempts = 60; // up to ~2 minutes for very large 9-hr files
        for (let poll = 0; poll < maxPollAttempts; poll++) {
          if (currentFile.state === 'ACTIVE') break;
          if (currentFile.state === 'FAILED') {
            throw new Error(
              'Gemini could not process this audio file. Try exporting it as standard .mp3 or .m4a.'
            );
          }
          await new Promise((resolve) => setTimeout(resolve, 2000));
          currentFile = await ai.files.get({ name: remoteGeminiFileName });
        }

        if (currentFile.state !== 'ACTIVE' || !currentFile.uri) {
          throw new Error('Lecture audio took too long to finish indexing on Gemini. Please try again.');
        }

        audioPart = createPartFromUri(currentFile.uri, currentFile.mimeType || normalizedMime);
      } else {
        const audioBuffer = await fs.promises.readFile(tempPath);
        audioPart = {
          inlineData: {
            mimeType: normalizedMime,
            data: audioBuffer.toString('base64'),
          },
        };
      }

      const chaptersDirective =
        chapters.length > 0
          ? `\nMANDATORY CHAPTER ORGANIZATION FROM TIMESTAMPS:\nThe student provided these chapter timestamps:\n${chapters
              .map((ch, idx) => `${idx + 1}. [${ch.timestamp}] ${ch.title}`)
              .join('\n')}\nCRITICAL RULE: Organize "detailedSections" using THESE EXACT timestamped chapter headings in chronological order so every part of the audio lecture is covered.`
          : `\nOrganize "detailedSections" chronologically from start to finish of the entire audio lecture into 5 to 8 comprehensive topic sections without skipping later topics.`;

      const lectureLabel =
        body.titleHint?.trim() ||
        body.videoTitle?.trim() ||
        uploadedDiskFile.originalname.replace(/\.[^.]+$/, '') ||
        'JEE Hinglish Lecture Audio';

      const audioPrompt = `Listen carefully to this ENTIRE JEE Main & Advanced lecture audio from start to finish (0:00 through the very end).

Lecture Name: ${lectureLabel}
Subject: ${body.subject || 'Auto-detect (Physics, Physical Chem, Organic Chem, Inorganic Chem, or Maths)'}
${chaptersDirective}

FULL HINGLISH AUDIO COMPREHENSION INSTRUCTIONS:
- The teacher may speak in Hinglish (Hindi + English mix common in Indian JEE coaching lectures like Physics Wallah, Mohit Tyagi, Eduniti, Unacademy, Allen, Resonance), pure Hindi, or English.
- Listen attentively to EVERY spoken concept, board formula read aloud, mathematical derivation, organic/inorganic reaction mechanism, exception, JEE PYQ trick, and numerical worked out across the ENTIRE audio duration.
- Synthesize crystal-clear, exam-ready English JEE study notes while accurately rendering all equations, vectors, units, and chemical reactions in clean KaTeX LaTeX ($...$ and $$...$$).
${body.extraNotes?.trim() ? `\nExtra Student Notes:\n${body.extraNotes.trim().slice(0, 6000)}\n` : ''}
Generate strictly valid JSON with ALL 3 STUDY MODES:
1. "detailedSections" (Tab A — Complete Detailed Proper Notes):
   Cover the FULL lecture audio chronologically from beginning to end. Each section must include:
   - heading (exact timestamped chapter heading if provided, else clear numbered heading)
   - concepts (4–6 high-density conceptual points with KaTeX $...$)
   - derivationsOrMechanisms (step-by-step derivation or chemical reaction mechanism in KaTeX)
   - exceptionsOrEdgeCases (2–4 JEE exceptions, limiting conditions, sign traps mentioned or relevant)
   - solvedExample (authentic JEE Main/Advanced numerical or conceptual problem discussed or aligned with that section + full step-by-step solution in KaTeX)
2. "handwrittenPages" (Tab B — Condensed 2–3 Pages Topper Handwritten Short Notes):
   EXACTLY 3 ultra-high-yield topper revision notebook pages (pageNumber: 1, 2, 3) spanning the entire lecture with punchy bullets, yellow highlighted formula boxes (pure LaTeX without $$), 3–4 margin quick-tips per page, and 1 red-ink JEE Trap Callout per page.
3. "flashcards" (Tab C — Active Recall Deck):
   EXACTLY 25 to 30 distinct, non-repetitive active-recall JEE flashcards spanning the ENTIRE lecture (early basics, middle derivations/mechanisms, and late PYQ tricks). Tag each as "Formula", "Exception", "Edge Case", "Numerical Trick", or "Concept". Use clean KaTeX $...$.
4. "formulas": 8–14 master formulas spoken or derived in the lecture (pure LaTeX without $$).
5. "summaryBullets": 6 high-yield chapter takeaways.
6. "examTraps": 4–5 critical JEE traps emphasized in the lecture.
7. "readAloudSummary": 180–230 word spoken revision summary in plain English with ZERO LaTeX backslashes or dollar signs.`;

      const runAudioGeneration = (modelName: string) =>
        withRetry(
          () =>
            ai.models.generateContent({
              model: modelName,
              contents: { parts: [audioPart, { text: audioPrompt }] },
              config: {
                systemInstruction:
                  'You are an expert IIT-JEE faculty author fluent in Hinglish, Hindi, and English JEE coaching lectures. Listen to the entire uploaded lecture audio from start to finish and produce Complete Detailed Proper Notes, 3 condensed Topper Handwritten Short Note pages, and 25–30 JEE active-recall flashcards in strict JSON with clean KaTeX math.',
                responseMimeType: 'application/json',
                responseSchema: THREE_MODE_JEE_PACK_SCHEMA,
              },
            }),
          2,
          2500
        );

      let modelUsed = TRANSCRIPT_MODEL_NAME;
      let genRes;
      try {
        genRes = await runAudioGeneration(TRANSCRIPT_MODEL_NAME);
      } catch (err) {
        if (isRateLimit429Error(err)) {
          modelUsed = TRANSCRIPT_FALLBACK_MODEL_NAME;
          genRes = await runAudioGeneration(TRANSCRIPT_FALLBACK_MODEL_NAME);
        } else {
          throw err;
        }
      }

      const packData = safeJsonParse<
        Record<string, unknown> & {
          flashcards?: Array<{ front: string; back: string; tag: string }>;
        }
      >(genRes.text, 'Could not generate 3-mode JEE study pack from lecture audio.');

      let flashcards = Array.isArray(packData.flashcards) ? packData.flashcards : [];
      flashcards = flashcards.slice(0, 30);

      res.json({
        ...packData,
        flashcards,
        sourceType: 'audio',
        audioFileName: uploadedDiskFile.originalname,
        youtubeUrl: body.youtubeUrl?.trim() || undefined,
        youtubeTitle: body.videoTitle?.trim() || undefined,
        usedGeminiFileApi: useGeminiFileApi,
        modelUsed,
      });
    } catch (err) {
      const parsed = parseApiError(err);
      res.status(parsed.status).json({
        error: parsed.message,
        rateLimited: parsed.rateLimited,
        retryAfterSeconds: parsed.retryAfterSeconds,
      });
    } finally {
      // Always clean up local temp audio file & remote Gemini File API file
      fs.promises.unlink(tempPath).catch(() => {});
      if (remoteGeminiFileName) {
        try {
          const aiCleanup = getAiClient();
          await aiCleanup.files.delete({ name: remoteGeminiFileName });
        } catch {
          // Ignore cleanup errors
        }
      }
    }
  });
});

// 3e. Instant Fallback: Generate 3-Mode JEE Pack from Chapter & YouTube Timestamps (when no transcript or audio is uploaded)
app.post('/api/ai/youtube-chapter-pack', async (req: Request, res: Response) => {
  try {
    const { canonicalUrl, videoTitle, authorName, subject, titleHint, parsedChapters, extraNotes } =
      req.body as {
        canonicalUrl?: string;
        videoTitle?: string;
        authorName?: string;
        subject?: string;
        titleHint?: string;
        parsedChapters?: Array<{ timestamp: string; title: string }>;
        extraNotes?: string;
      };

    const topicName = titleHint?.trim() || videoTitle?.trim() || '';
    const hasChapters = Array.isArray(parsedChapters) && parsedChapters.length > 0;

    if (!topicName && !hasChapters) {
      res.status(400).json({
        error: 'Provide a YouTube lecture title, chapter name, or chapter timestamps to generate notes.',
      });
      return;
    }

    const chaptersDirective = hasChapters
      ? `\nMANDATORY CHAPTER TIMESTAMPS TO COVER:\n${parsedChapters!
          .map((ch, idx) => `${idx + 1}. [${ch.timestamp}] ${ch.title}`)
          .join('\n')}\nCRITICAL RULE: Organize "detailedSections" using THESE EXACT chapter headings in chronological order and cover every single timestamped topic at full JEE Main & Advanced depth.`
      : `\nOrganize "detailedSections" into 5 to 7 comprehensive JEE Main & Advanced chapter sections covering fundamentals through advanced applications and PYQ patterns.`;

    const prompt = `Generate a complete, textbook-grade 3-Mode JEE Main & Advanced Study Pack for this JEE One-Shot lecture based on its chapter title, teacher/channel context, and chapter timestamps.

Lecture / Chapter Title: ${topicName || 'JEE Chapter'}
${authorName ? `Channel / Teacher: ${authorName}` : ''}
${canonicalUrl ? `Reference Lecture URL: ${canonicalUrl}` : ''}
Subject: ${subject || 'Auto-detect (Physics, Physical Chem, Organic Chem, Inorganic Chem, or Maths)'}
${chaptersDirective}
${extraNotes?.trim() ? `\nExtra Student Notes:\n${extraNotes.trim().slice(0, 6000)}\n` : ''}

Generate strictly valid JSON with ALL 3 STUDY MODES:
1. "detailedSections" (Tab A — Complete Detailed Proper Notes):
   Comprehensive JEE notes covering all derivations, concepts, reaction mechanisms, exceptions, and authentic JEE solved examples with clean KaTeX LaTeX ($...$ / $$...$$).
2. "handwrittenPages" (Tab B — Condensed 2–3 Pages Topper Handwritten Short Notes):
   EXACTLY 3 condensed topper revision pages (pageNumber: 1, 2, 3) with punchy notebook bullets, highlighted formula boxes (pure LaTeX without $$), 3–4 margin tips per page, and 1 red-ink JEE Trap Callout per page.
3. "flashcards" (Tab C — Active Recall Deck):
   EXACTLY 25 to 30 distinct, non-repetitive active-recall JEE flashcards covering formulas, exceptions, edge cases, numerical tricks, and conceptual triggers with clean KaTeX $...$.
4. "formulas": 8–14 master formulas (pure LaTeX without $$).
5. "summaryBullets": 6 high-yield chapter takeaways.
6. "examTraps": 4–5 critical JEE exam traps.
7. "readAloudSummary": 180–230 word spoken revision summary in plain English with ZERO LaTeX backslashes or dollar signs.`;

    const ai = getAiClient();
    const runChapterGen = (modelName: string) =>
      withRetry(
        () =>
          ai.models.generateContent({
            model: modelName,
            contents: prompt,
            config: {
              systemInstruction:
                'You are an IIT-JEE faculty author creating Complete Detailed Proper Notes, 3 condensed Topper Handwritten Short Note pages, and 25–30 JEE active-recall flashcards from a lecture chapter & timestamp outline in strict JSON with clean KaTeX math.',
              responseMimeType: 'application/json',
              responseSchema: THREE_MODE_JEE_PACK_SCHEMA,
            },
          }),
        2,
        2000
      );

    let modelUsed = TRANSCRIPT_MODEL_NAME;
    let genRes;
    try {
      genRes = await runChapterGen(TRANSCRIPT_MODEL_NAME);
    } catch (err) {
      if (isRateLimit429Error(err)) {
        modelUsed = TRANSCRIPT_FALLBACK_MODEL_NAME;
        genRes = await runChapterGen(TRANSCRIPT_FALLBACK_MODEL_NAME);
      } else {
        throw err;
      }
    }

    const packData = safeJsonParse<
      Record<string, unknown> & {
        flashcards?: Array<{ front: string; back: string; tag: string }>;
      }
    >(genRes.text, 'Could not generate 3-mode JEE pack from chapter & timestamps.');

    let flashcards = Array.isArray(packData.flashcards) ? packData.flashcards : [];
    flashcards = flashcards.slice(0, 30);

    res.json({
      ...packData,
      flashcards,
      sourceType: 'youtube',
      youtubeUrl: canonicalUrl || undefined,
      youtubeTitle: videoTitle || undefined,
      modelUsed,
    });
  } catch (err) {
    const parsed = parseApiError(err);
    res.status(parsed.status).json({
      error: parsed.message,
      rateLimited: parsed.rateLimited,
      retryAfterSeconds: parsed.retryAfterSeconds,
    });
  }
});

// Shared 3-attempt auto-retry wrapper for 503 & 429 errors using gemini-3.5-flash-lite
async function generateThreeModePackWithRetry(
  ai: GoogleGenAI,
  contents: Parameters<GoogleGenAI['models']['generateContent']>[0]['contents'],
  systemInstruction: string
): Promise<{ text: string | undefined; modelUsed: string }> {
  let lastError: unknown;
  let modelName = TRANSCRIPT_MODEL_NAME;

  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await ai.models.generateContent({
        model: modelName,
        contents,
        config: {
          systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: THREE_MODE_JEE_PACK_SCHEMA,
        },
      });
      return { text: response.text, modelUsed: modelName };
    } catch (err) {
      lastError = err;
      const is429 = isRateLimit429Error(err);
      const is503 = isRetryableBusyError(err);
      if (attempt < 3 && (is429 || is503)) {
        if (is429) {
          modelName = TRANSCRIPT_FALLBACK_MODEL_NAME;
        }
        const delayMs = is429 ? 4000 * attempt : 2500 * attempt;
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      throw err;
    }
  }
  throw lastError;
}

// 3f. Automatic Audio Fallback via Personal Render Lecture API (/audio?url=... -> Gemini File API -> gemini-3.5-flash-lite)
app.post('/api/ai/youtube-audio-from-api', async (req: Request, res: Response) => {
  // Generous timeout: up to 3 minutes for Render audio extraction + Gemini File API indexing + generation
  req.setTimeout(15 * 60 * 1000);
  res.setTimeout(15 * 60 * 1000);

  let tempAudioPath: string | null = null;
  let remoteGeminiFileName: string | null = null;

  try {
    const {
      youtubeUrl,
      lectureApiUrl,
      videoTitle,
      subject,
      titleHint,
      parsedChapters,
      extraNotes,
    } = req.body as {
      youtubeUrl?: string;
      lectureApiUrl?: string;
      videoTitle?: string;
      subject?: string;
      titleHint?: string;
      parsedChapters?: Array<{ timestamp: string; title: string }>;
      extraNotes?: string;
    };

    if (!youtubeUrl?.trim()) {
      res.status(400).json({ error: 'Please provide a YouTube lecture link.' });
      return;
    }

    const videoId = extractYouTubeVideoId(youtubeUrl.trim());
    if (!videoId) {
      res.status(400).json({
        error: 'Invalid YouTube URL. Paste a valid youtube.com/watch?v=... or youtu.be/... link.',
      });
      return;
    }

    const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;
    const safeApiBase = await validateSafeLectureApiBaseUrl(lectureApiUrl);

    // Step 1: Fetch .m4a audio stream from personal Render Lecture API with 3-minute (180s) timeout!
    const audioEndpoint = `${safeApiBase}/audio?url=${encodeURIComponent(canonicalUrl)}`;
    const ctrl = new AbortController();
    const audioTimeout = setTimeout(() => ctrl.abort(), 180_000); // 3 minutes for 3-9 hr lectures

    let audioRes: globalThis.Response;
    try {
      audioRes = await fetch(audioEndpoint, {
        method: 'GET',
        redirect: 'error',
        signal: ctrl.signal,
      });
    } catch (fetchErr) {
      clearTimeout(audioTimeout);
      const isTimeout = fetchErr instanceof Error && fetchErr.name === 'AbortError';
      res.status(504).json({
        error: isTimeout
          ? 'Audio extraction on your Lecture API timed out after 3 minutes. Try uploading the .m4a/.mp3 directly or generating from Chapter & Timestamps.'
          : `Could not reach Lecture API /audio: ${fetchErr instanceof Error ? fetchErr.message : 'Network error'}`,
        audioApiFailed: true,
      });
      return;
    }

    if (!audioRes.ok || !audioRes.body) {
      clearTimeout(audioTimeout);
      let detail = `Lecture API /audio returned HTTP ${audioRes.status}.`;
      try {
        const errText = await audioRes.text();
        if (errText) {
          try {
            const j = JSON.parse(errText) as { detail?: string; error?: string };
            detail = j.detail || j.error || detail;
          } catch {
            detail = `${detail} ${errText.slice(0, 160)}`;
          }
        }
      } catch {
        // Keep status message
      }
      res.status(502).json({
        error: detail,
        audioApiFailed: true,
      });
      return;
    }

    // Determine normalized MIME type (defaulting to audio/mp4 for .m4a)
    const contentTypeHeader = (audioRes.headers.get('content-type') || 'audio/mp4').split(';')[0].trim().toLowerCase();
    const mimeType =
      contentTypeHeader.startsWith('audio/')
        ? contentTypeHeader === 'audio/x-m4a' || contentTypeHeader === 'audio/m4a'
          ? 'audio/mp4'
          : contentTypeHeader === 'audio/mpeg'
            ? 'audio/mp3'
            : contentTypeHeader
        : 'audio/mp4';

    const ext = mimeType === 'audio/mp3' ? '.mp3' : mimeType === 'audio/wav' ? '.wav' : '.m4a';
    tempAudioPath = path.join(
      os.tmpdir(),
      `jee-render-audio-${videoId}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}${ext}`
    );

    // Stream response directly to disk with hard 600 MB safety cap (zero RAM explosion!)
    let totalBytes = 0;
    const writeStream = fs.createWriteStream(tempAudioPath);
    const reader = audioRes.body.getReader();

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > AUDIO_MAX_BYTES) {
            throw new Error('Extracted lecture audio exceeds 600 MB safety limit.');
          }
          if (!writeStream.write(Buffer.from(value))) {
            await new Promise<void>((resolve) => writeStream.once('drain', resolve));
          }
        }
      }
      await new Promise<void>((resolve, reject) => {
        writeStream.end(() => resolve());
        writeStream.on('error', reject);
      });
    } finally {
      clearTimeout(audioTimeout);
    }

    if (totalBytes < 1024) {
      res.status(502).json({
        error: 'Lecture API returned an empty audio file. Try uploading audio manually or generating from Chapter & Timestamps.',
        audioApiFailed: true,
      });
      return;
    }

    // Step 2: Upload the fetched .m4a audio blob to Gemini File API
    const ai = getAiClient();
    const uploaded = await ai.files.upload({
      file: tempAudioPath,
      config: {
        mimeType,
        displayName: `${(titleHint || videoTitle || videoId).slice(0, 90)}${ext}`,
      },
    });

    if (!uploaded.name) {
      throw new Error('Gemini File API did not return a file handle for the extracted lecture audio.');
    }
    remoteGeminiFileName = uploaded.name;

    // Poll until ACTIVE
    let activeFile = uploaded;
    for (let poll = 0; poll < 60; poll++) {
      if (activeFile.state === 'ACTIVE') break;
      if (activeFile.state === 'FAILED') {
        throw new Error('Gemini File API failed to index the extracted .m4a audio.');
      }
      await new Promise((resolve) => setTimeout(resolve, 2000));
      activeFile = await ai.files.get({ name: remoteGeminiFileName });
    }

    if (activeFile.state !== 'ACTIVE' || !activeFile.uri) {
      throw new Error('Extracted lecture audio timed out while indexing on Gemini File API.');
    }

    const audioPart = createPartFromUri(activeFile.uri, activeFile.mimeType || mimeType);

    // Step 3: Pass Gemini File URI + pasted Chapter Timestamps + Subject to gemini-3.5-flash-lite (3-attempt retry on 503/429)
    const chapters = Array.isArray(parsedChapters) ? parsedChapters : [];
    const chaptersDirective =
      chapters.length > 0
        ? `\nMANDATORY CHAPTER ORGANIZATION FROM YOUTUBE TIMESTAMPS:\nThe student provided these exact chapter timestamps:\n${chapters
            .map((ch, idx) => `${idx + 1}. [${ch.timestamp}] ${ch.title}`)
            .join('\n')}\nCRITICAL RULE: Organize "detailedSections" using THESE EXACT timestamped chapter headings in chronological order so every part of the lecture audio is covered.`
        : `\nOrganize "detailedSections" chronologically from start to finish of the entire audio lecture into 5 to 8 comprehensive topic sections.`;

    const lectureLabel = titleHint?.trim() || videoTitle?.trim() || 'JEE Hinglish One-Shot Lecture';

    const audioPrompt = `Listen carefully to this ENTIRE JEE Main & Advanced YouTube lecture audio from start to finish.

Lecture Title: ${lectureLabel}
Subject: ${subject || 'Auto-detect (Physics, Physical Chem, Organic Chem, Inorganic Chem, or Maths)'}
${chaptersDirective}

FULL HINGLISH AUDIO COMPREHENSION INSTRUCTIONS:
- The teacher may speak in Hinglish (Hindi + English mix common in Indian JEE coaching like PW, Mohit Tyagi, Eduniti, Unacademy), pure Hindi, or English.
- Capture EVERY spoken concept, formula, derivation, reaction mechanism, exception, and solved numerical across the ENTIRE audio duration.
- Output clean, exam-ready English JEE study notes with KaTeX LaTeX ($...$ and $$...$$).
${extraNotes?.trim() ? `\nExtra Student Notes:\n${extraNotes.trim().slice(0, 6000)}\n` : ''}
Generate strictly valid JSON with ALL 3 STUDY MODES:
1. "detailedSections" (Tab A — Detailed Proper Notes): Full structured JEE Main & Advanced notes organized by timestamps/subtopics, each with concepts, derivationsOrMechanisms, exceptionsOrEdgeCases, and solvedExample (problem + solution in KaTeX).
2. "handwrittenPages" (Tab B — Handwritten 2–3 Pages Short Notes): EXACTLY 3 condensed topper revision pages (pageNumber: 1, 2, 3) with punchy bullets, yellow formula boxes (pure LaTeX without $$), 3–4 margin tips per page, and 1 red-ink JEE Trap Callout per page.
3. "flashcards" (Tab C — 25–30 JEE Flashcards): EXACTLY 25 to 30 active-recall flashcards covering formulas, derivations, exceptions, and PYQ traps across the entire lecture. Tag as "Formula", "Exception", "Edge Case", "Numerical Trick", or "Concept".
4. "formulas": 8–14 master formulas (pure LaTeX without $$).
5. "summaryBullets": 6 high-yield chapter takeaways.
6. "examTraps": 4–5 critical JEE traps.
7. "readAloudSummary": 180–230 word spoken revision summary in plain English with ZERO LaTeX backslashes or dollar signs.`;

    const { text: genText, modelUsed } = await generateThreeModePackWithRetry(
      ai,
      { parts: [audioPart, { text: audioPrompt }] },
      'You are an expert IIT-JEE faculty author fluent in Hinglish, Hindi, and English lectures. Listen to the entire lecture audio from Gemini File API and produce Detailed Proper Notes, 3 condensed Topper Handwritten Short Note pages, and 25–30 JEE flashcards in strict JSON with clean KaTeX math.'
    );

    const packData = safeJsonParse<
      Record<string, unknown> & {
        flashcards?: Array<{ front: string; back: string; tag: string }>;
      }
    >(genText, 'Could not generate 3-mode JEE pack from extracted lecture audio.');

    let flashcards = Array.isArray(packData.flashcards) ? packData.flashcards : [];
    flashcards = flashcards.slice(0, 30);

    res.json({
      ...packData,
      flashcards,
      sourceType: 'audio',
      audioFileName: `${lectureLabel.slice(0, 60)}${ext}`,
      youtubeUrl: canonicalUrl,
      youtubeTitle: videoTitle || lectureLabel,
      usedGeminiFileApi: true,
      audioBytes: totalBytes,
      modelUsed,
    });
  } catch (err) {
    const parsed = parseApiError(err);
    res.status(parsed.status).json({
      error: parsed.message,
      rateLimited: parsed.rateLimited,
      retryAfterSeconds: parsed.retryAfterSeconds,
      audioApiFailed: true,
    });
  } finally {
    if (tempAudioPath) {
      fs.promises.unlink(tempAudioPath).catch(() => {});
    }
    if (remoteGeminiFileName) {
      try {
        const aiCleanup = getAiClient();
        await aiCleanup.files.delete({ name: remoteGeminiFileName });
      } catch {
        // Ignore cleanup errors
      }
    }
  }
});

// 4. CBT Mock Quiz Generator (Workspace 4)
app.post('/api/ai/generate-quiz', async (req: Request, res: Response) => {
  try {
    const { chapter, subject, difficulty, sourceText, fileBase64, mimeType } = req.body as {
      chapter?: string;
      subject?: string;
      difficulty?: string;
      sourceText?: string;
      fileBase64?: string;
      mimeType?: string;
    };

    if (!chapter?.trim() && !sourceText?.trim() && !fileBase64) {
      res.status(400).json({ error: 'Provide a chapter name or upload a note to generate a quiz.' });
      return;
    }

    const ai = getAiClient();
    const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];

    if (fileBase64 && mimeType) {
      parts.push({ inlineData: { mimeType, data: fileBase64 } });
    }

    parts.push({
      text: `Generate an authentic 10-question JEE ${difficulty || 'Main'} CBT Mock Quiz.
Topic / Chapter: ${chapter?.trim() || 'From attached study notes'}
Subject: ${subject || 'Auto-detect'}
${sourceText?.trim() ? `Reference Note Context:\n${sourceText.slice(0, 8000)}` : ''}

Strict Format Requirements:
- Exactly 10 questions total:
  - Questions 1 to 7: type = "single_choice" (4 distinct options A, B, C, D; correctOptionIndex = 0, 1, 2, or 3).
  - Questions 8 to 10: type = "numerical" (numericalAnswer = clean integer or decimal up to 2 decimal places as a string e.g. "12" or "4.5", options = []).
- Every mathematical expression, unit, vector, integral, or chemical formula MUST use valid KaTeX LaTeX enclosed in $...$ (inline) or $$...$$ (display).
- Ensure every calculation is 100% mathematically verified and unambiguous before finalizing the correct answer.
- Provide a clear step-by-step solution for each question.`,
    });

    const response = await ai.models.generateContent({
      model: MODEL_NAME,
      contents: { parts },
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
        systemInstruction:
          'You are an official JEE Main & Advanced question paper setter. Double-check all arithmetic, physics units, organic stereochemistry, and algebra so every answer key is 100% accurate.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            quizTitle: { type: Type.STRING },
            subject: {
              type: Type.STRING,
              description: 'Exact: Physics, Physical Chem, Organic Chem, Inorganic Chem, or Maths',
            },
            chapter: { type: Type.STRING },
            questions: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  type: { type: Type.STRING, description: 'Exact: single_choice or numerical' },
                  questionText: { type: Type.STRING, description: 'Full question prompt with KaTeX $...$' },
                  options: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                    description: 'Exactly 4 options for single_choice, or empty array [] for numerical',
                  },
                  correctOptionIndex: {
                    type: Type.INTEGER,
                    description: '0-3 for single_choice, -1 for numerical',
                  },
                  numericalAnswer: {
                    type: Type.STRING,
                    description: 'Exact numeric string for numerical questions, empty string for single_choice',
                  },
                  solution: { type: Type.STRING, description: 'Step-by-step verified solution with KaTeX' },
                  conceptTag: { type: Type.STRING, description: 'Short subtopic tested' },
                },
                required: [
                  'type',
                  'questionText',
                  'options',
                  'correctOptionIndex',
                  'numericalAnswer',
                  'solution',
                  'conceptTag',
                ],
              },
            },
          },
          required: ['quizTitle', 'subject', 'chapter', 'questions'],
        },
      },
    });

    const data = safeJsonParse(response.text, 'Could not generate CBT mock quiz.');
    res.json(data);
  } catch (err) {
    const parsed = parseApiError(err);
    res.status(parsed.status).json({ error: parsed.message });
  }
});

// 5. Photo Doubt Solver (Workspace 4)
app.post('/api/ai/solve-doubt', async (req: Request, res: Response) => {
  try {
    const { imageBase64, mimeType, questionText, language } = req.body as {
      imageBase64?: string;
      mimeType?: string;
      questionText?: string;
      language?: 'hinglish' | 'english';
    };

    if (!imageBase64 && !questionText?.trim()) {
      res.status(400).json({ error: 'Upload a question photo or type your doubt first.' });
      return;
    }

    const ai = getAiClient();
    const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];

    if (imageBase64 && mimeType) {
      parts.push({ inlineData: { mimeType, data: imageBase64 } });
    }

    const langInstruction =
      language === 'hinglish'
        ? 'Explain in friendly, crystal-clear simple Hinglish (Roman Hindi mixed with English, like a great Indian JEE teacher explaining on a whiteboard — e.g. "Dekho, yahan humein conservation of angular momentum apply karna hai..."). CRITICAL: Keep ALL scientific terms, laws, chemical names, variables, and units strictly in English!'
        : 'Explain in clear, structured, easy-to-follow English like a top JEE faculty mentor.';

    parts.push({
      text: `Solve this JEE Main / Advanced doubt step-by-step.
${questionText?.trim() ? `Student's typed question / context: ${questionText.trim()}` : 'Read the question carefully from the uploaded image.'}

Language rule: ${langInstruction}
Math rule: Format ALL equations, symbols, fractions, vectors, and chemical reactions with KaTeX LaTeX ($...$ inline and $$...$$ display). Verify the final calculation carefully.`,
    });

    const response = await ai.models.generateContent({
      model: MODEL_NAME,
      contents: { parts },
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
        systemInstruction:
          'You are an IITian JEE doubt-solving mentor. Be encouraging, rigorous, and clear. Never skip algebraic steps.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            subject: {
              type: Type.STRING,
              description: 'Exact: Physics, Physical Chem, Organic Chem, Inorganic Chem, or Maths',
            },
            chapter: { type: Type.STRING },
            transcribedQuestion: { type: Type.STRING, description: 'Clean transcription of the question with KaTeX' },
            keyConcept: { type: Type.STRING, description: 'Core formula/theorem used with KaTeX' },
            steps: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  explanation: { type: Type.STRING, description: 'Step explanation with KaTeX' },
                },
                required: ['title', 'explanation'],
              },
            },
            finalAnswer: { type: Type.STRING, description: 'Final answer clearly stated with units and KaTeX' },
            shortcutTip: { type: Type.STRING, description: 'Exam shortcut or common trap to remember' },
          },
          required: ['subject', 'chapter', 'transcribedQuestion', 'keyConcept', 'steps', 'finalAnswer', 'shortcutTip'],
        },
      },
    });

    const data = safeJsonParse(response.text, 'Could not solve doubt.');
    res.json(data);
  } catch (err) {
    const parsed = parseApiError(err);
    res.status(parsed.status).json({ error: parsed.message });
  }
});

// 6. Multi-turn JEE Mentor Chatbot
app.post('/api/ai/chat', async (req: Request, res: Response) => {
  try {
    const { messages, language } = req.body as {
      messages?: Array<{ role: 'user' | 'model'; text: string }>;
      language?: 'english' | 'hinglish';
    };

    if (!Array.isArray(messages) || messages.length === 0) {
      res.status(400).json({ error: 'Please enter a message.' });
      return;
    }

    const ai = getAiClient();
    const langGuide =
      language === 'hinglish'
        ? 'Respond in friendly, simple Hinglish (Roman Hindi mixed with English) while keeping ALL scientific terms, formulas, laws, and chemical names strictly in English.'
        : 'Respond in clear, crisp, structured English.';

    const contents = messages.slice(-16).map((m) => ({
      role: m.role === 'model' ? 'model' : 'user',
      parts: [{ text: m.text }],
    }));

    const response = await ai.models.generateContent({
      model: MODEL_NAME,
      contents,
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        systemInstruction: `You are JEE FocusOS Mentor, an IITian JEE Main & Advanced tutor.
- Help students with Physics, Physical/Organic/Inorganic Chemistry, Maths concepts, derivations, shortcuts, memory tricks, and exam strategy.
- Always format mathematical expressions, vectors, integrals, and chemical equations using KaTeX-compatible LaTeX ($...$ for inline and $$...$$ for block display).
- Keep answers concise, high-yield, and well-structured with bold key takeaways.
- ${langGuide}`,
      },
    });

    res.json({ reply: response.text || 'I could not generate a response. Please try again.' });
  } catch (err) {
    const parsed = parseApiError(err);
    res.status(parsed.status).json({ error: parsed.message });
  }
});

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`JEE FocusOS server listening on http://localhost:${PORT}`);
  });
}

startServer();
