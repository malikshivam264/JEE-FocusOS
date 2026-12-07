import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  Upload,
  FileText,
  Sparkles,
  Loader2,
  Volume2,
  Pause,
  Play,
  Square,
  RotateCw,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Trash2,
  AlertCircle,
  X,
  ArrowRight,
  BookOpen,
  Youtube,
  Printer,
  AlertTriangle,
  Grid2x2,
  ListTree,
  Zap,
  ExternalLink,
  ClipboardPaste,
  Headphones,
  FileAudio,
  Server,
} from 'lucide-react';
import {
  DEFAULT_LECTURE_API_URL,
  SUBJECTS,
  SUBJECT_COLORS,
  normalizeSubject,
  type NotePack,
  type Subject,
  type DetailedNoteSection,
  type HandwrittenPage,
} from '../types';
import { prepareFileForAI, type EncodedFile } from '../utils/fileHelpers';
import { MathText } from './MathText';

interface StudioWorkspaceProps {
  notePacks: NotePack[];
  lectureApiUrl?: string;
  onAddNotePack: (pack: NotePack) => void;
  onUpdateNotePack: (pack: NotePack) => void;
  onDeleteNotePack: (id: string) => void;
  onLaunchQuizFromNote: (pack: NotePack) => void;
}

type StudioOutputTab = 'detailed' | 'handwritten' | 'flashcards';

interface ParsedChapter {
  timestamp: string;
  seconds: number;
  title: string;
}

interface ProgressState {
  label: string;
  sublabel: string;
  percent: number;
}

interface TranscriptNotice {
  type: 'fetched' | 'unavailable';
  videoId: string;
  canonicalUrl: string;
  videoTitle: string;
  authorName?: string;
  durationSeconds?: number;
  language?: string;
  wordCount?: number;
  reason?: string;
  chaptersAutoFilled?: boolean;
}

interface TranscriptApiResponse {
  success: boolean;
  captionsUnavailable: boolean;
  shouldFallbackToAudio?: boolean;
  transcriptApiStatus?: number;
  apiBaseUrl?: string;
  canonicalUrl: string;
  videoId: string;
  videoTitle: string;
  authorName?: string;
  durationSeconds?: number;
  language?: string;
  transcript?: string;
  wordCount?: number;
  descriptionChaptersText?: string;
  reason?: string;
  error?: string;
}

function extractYouTubeVideoIdClient(rawUrl: string): string | null {
  try {
    const trimmed = rawUrl.trim();
    if (!trimmed) return null;
    const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const u = new URL(withProtocol);
    const host = u.hostname.replace(/^www\./, '').replace(/^m\./, '');
    if (host === 'youtu.be') {
      const id = u.pathname.replace(/^\//, '').split('/')[0];
      return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
    }
    if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
      const v = u.searchParams.get('v');
      if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
      const parts = u.pathname.split('/').filter(Boolean);
      if (parts.length >= 2 && ['shorts', 'embed', 'live', 'v'].includes(parts[0])) {
        return /^[a-zA-Z0-9_-]{11}$/.test(parts[1]) ? parts[1] : null;
      }
    }
    return null;
  } catch {
    return null;
  }
}

function normalizeYouTubeUrlClient(rawUrl: string): string {
  const id = extractYouTubeVideoIdClient(rawUrl);
  return id ? `https://www.youtube.com/watch?v=${id}` : rawUrl.trim();
}

function formatDurationCompact(seconds?: number): string {
  if (!seconds || seconds <= 0) return '';
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (hrs > 0) return `${hrs}h ${String(mins).padStart(2, '0')}m`;
  return `${Math.max(1, mins)}m`;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const AUDIO_FILE_API_THRESHOLD_BYTES = 15 * 1024 * 1024;
const AUDIO_MAX_FILE_BYTES = 600 * 1024 * 1024;

function uploadAudioWithProgress<T>(
  formData: FormData,
  options: {
    signal?: AbortSignal;
    onUploadProgress?: (loaded: number, total: number, percent: number) => void;
    onUploadComplete?: () => void;
  } = {}
): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/ai/lecture-audio-pack', true);

    const onAbort = () => {
      xhr.abort();
      reject(new DOMException('Aborted', 'AbortError'));
    };

    if (options.signal) {
      if (options.signal.aborted) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }
      options.signal.addEventListener('abort', onAbort, { once: true });
    }

    const cleanup = () => {
      options.signal?.removeEventListener('abort', onAbort);
    };

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        const pct = Math.min(100, Math.round((ev.loaded / ev.total) * 100));
        options.onUploadProgress?.(ev.loaded, ev.total, pct);
      }
    };

    xhr.upload.onload = () => {
      options.onUploadComplete?.();
    };

    xhr.onload = () => {
      cleanup();
      let parsed: Record<string, unknown> = {};
      try {
        parsed = xhr.responseText ? (JSON.parse(xhr.responseText) as Record<string, unknown>) : {};
      } catch {
        parsed = { error: xhr.responseText || `Upload failed (${xhr.status})` };
      }

      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(parsed as T);
      } else {
        const msg =
          typeof parsed.error === 'string'
            ? parsed.error
            : `Audio processing failed (HTTP ${xhr.status}).`;
        reject(new Error(msg));
      }
    };

    xhr.onerror = () => {
      cleanup();
      reject(new Error('Network error while uploading lecture audio. Please check your connection and retry.'));
    };

    xhr.onabort = () => {
      cleanup();
      reject(new DOMException('Aborted', 'AbortError'));
    };

    xhr.send(formData);
  });
}

function parseYouTubeTimestamps(raw: string): ParsedChapter[] {
  if (!raw.trim()) return [];
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const chapters: ParsedChapter[] = [];
  for (const line of lines) {
    const leadMatch = line.match(/^[\[(]?(\d{1,2}:\d{2}(?::\d{2})?)[\])]?\s*[-–—:|]?\s*(.+)$/);
    const trailMatch = !leadMatch
      ? line.match(/^(.+?)\s*[-–—:|]?\s*[\[(]?(\d{1,2}:\d{2}(?::\d{2})?)[\])]?$/)
      : null;

    const tsStr = leadMatch ? leadMatch[1] : trailMatch ? trailMatch[2] : null;
    const titleStr = (leadMatch ? leadMatch[2] : trailMatch ? trailMatch[1] : '').trim();

    if (!tsStr || !titleStr) continue;
    const parts = tsStr.split(':').map((n) => Number(n));
    if (parts.some((n) => Number.isNaN(n))) continue;

    const seconds =
      parts.length === 3
        ? parts[0] * 3600 + parts[1] * 60 + parts[2]
        : parts[0] * 60 + parts[1];

    chapters.push({
      timestamp: tsStr,
      seconds,
      title: titleStr.replace(/^[-–—:|•*]+\s*/, '').trim(),
    });
  }

  return chapters.sort((a, b) => a.seconds - b.seconds);
}

async function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function fetchJsonWithRetry<T>(
  url: string,
  payload: Record<string, unknown>,
  options: {
    signal?: AbortSignal;
    maxAttempts?: number;
    timeoutMs?: number;
    onRetry?: (attempt: number, maxAttempts: number, status: number) => void;
  } = {}
): Promise<T> {
  const maxAttempts = options.maxAttempts ?? 3;
  let lastError: Error | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const attemptController = new AbortController();
    let timedOut = false;
    const onParentAbort = () => attemptController.abort();
    if (options.signal) {
      if (options.signal.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      options.signal.addEventListener('abort', onParentAbort, { once: true });
    }
    const timer =
      options.timeoutMs && options.timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            attemptController.abort();
          }, options.timeoutMs)
        : null;

    let res: Response;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: attemptController.signal,
      });
    } catch (err) {
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener('abort', onParentAbort);

      if (err instanceof DOMException && err.name === 'AbortError' && !timedOut) {
        throw err;
      }
      lastError = timedOut
        ? new Error('Request timed out while waiting for the server. Please retry.')
        : err instanceof Error
          ? err
          : new Error('Network error');
      if (attempt === maxAttempts) {
        throw lastError;
      }
      options.onRetry?.(attempt + 1, maxAttempts, timedOut ? 504 : 503);
      await sleepWithAbort(2000 * attempt, options.signal);
      continue;
    }

    if (timer) clearTimeout(timer);
    options.signal?.removeEventListener('abort', onParentAbort);

    const text = await res.text();
    let data: Record<string, unknown> = {};
    try {
      data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      data = { error: text || `Request failed (${res.status})` };
    }

    if (res.ok) {
      return data as T;
    }

    const errMsg = typeof data.error === 'string' ? data.error : `Server returned ${res.status}`;
    lastError = new Error(errMsg);

    const retryableStatus =
      res.status === 429 || res.status === 503 || res.status === 502 || res.status === 504;
    if (!retryableStatus || attempt === maxAttempts) {
      throw lastError;
    }

    options.onRetry?.(attempt + 1, maxAttempts, res.status);
    const delayMs = res.status === 429 ? 3500 * attempt : 2000 * attempt;
    await sleepWithAbort(delayMs, options.signal);
  }

  throw lastError || new Error('Request failed after retries.');
}

function getLectureApiHostLabel(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname;
  } catch {
    return 'jee-lecture-api.onrender.com';
  }
}

export const StudioWorkspace: React.FC<StudioWorkspaceProps> = ({
  notePacks,
  lectureApiUrl = DEFAULT_LECTURE_API_URL,
  onAddNotePack,
  onUpdateNotePack,
  onDeleteNotePack,
  onLaunchQuizFromNote,
}) => {
  const activeLectureApiUrl = (lectureApiUrl || DEFAULT_LECTURE_API_URL).trim().replace(/\/+$/, '');
  const activeLectureApiHost = useMemo(
    () => getLectureApiHostLabel(activeLectureApiUrl),
    [activeLectureApiUrl]
  );
  const [selectedPackId, setSelectedPackId] = useState<string | null>(notePacks[0]?.id || null);
  const [showUploadPanel, setShowUploadPanel] = useState<boolean>(notePacks.length === 0);
  const [activeTab, setActiveTab] = useState<StudioOutputTab>('detailed');

  // Importer State (Transcript-First YouTube + Lecture Audio Mode + PDF + Photo + Pasted Text)
  const [youtubeUrl, setYoutubeUrl] = useState('');
  const [lectureTranscript, setLectureTranscript] = useState('');
  const [showTranscriptBox, setShowTranscriptBox] = useState(false);
  const [fetchingTranscript, setFetchingTranscript] = useState(false);
  const [transcriptNotice, setTranscriptNotice] = useState<TranscriptNotice | null>(null);
  const [pastedTimestamps, setPastedTimestamps] = useState('');
  const [pastedText, setPastedText] = useState('');
  const [subjectHint, setSubjectHint] = useState<Subject>('Physics');
  const [titleHint, setTitleHint] = useState('');
  const [attachedFile, setAttachedFile] = useState<EncodedFile | null>(null);
  const [attachedAudioFile, setAttachedAudioFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState<ProgressState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const audioInputRef = useRef<HTMLInputElement | null>(null);
  const transcriptTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Flashcard Deck State (20-30 cards)
  const [cardIndex, setCardIndex] = useState(0);
  const [isFlipped, setIsFlipped] = useState(false);
  const [cardTagFilter, setCardTagFilter] = useState<string>('All');
  const [unmasteredOnly, setUnmasteredOnly] = useState(false);
  const [showCardGrid, setShowCardGrid] = useState(false);

  // Voice Read-Aloud Player State (compact player inside Detailed Notes)
  const [showAudioPlayer, setShowAudioPlayer] = useState(false);
  const [speechRate, setSpeechRate] = useState<number>(1.0);
  const [isSpeaking, setIsSpeaking] = useState<boolean>(false);
  const [isPaused, setIsPaused] = useState<boolean>(false);
  const [activeSentenceIdx, setActiveSentenceIdx] = useState<number>(-1);
  const [availableVoices, setAvailableVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [selectedVoiceURI, setSelectedVoiceURI] = useState<string>('');
  const speechSupported = typeof window !== 'undefined' && 'speechSynthesis' in window;

  const activePack = notePacks.find((p) => p.id === selectedPackId) || notePacks[0] || null;
  const parsedChapters = useMemo(() => parseYouTubeTimestamps(pastedTimestamps), [pastedTimestamps]);
  const detectedYouTubeId = useMemo(() => extractYouTubeVideoIdClient(youtubeUrl), [youtubeUrl]);
  const transcriptWordCount = useMemo(
    () => (lectureTranscript.trim() ? lectureTranscript.trim().split(/\s+/).filter(Boolean).length : 0),
    [lectureTranscript]
  );

  useEffect(() => {
    if (!activePack && notePacks.length > 0) {
      setSelectedPackId(notePacks[0].id);
    }
  }, [activePack, notePacks]);

  useEffect(() => {
    if (!speechSupported) return;
    const loadVoices = () => {
      const voices = window.speechSynthesis.getVoices().filter((v) => v.lang.startsWith('en'));
      setAvailableVoices(voices);
      if (voices.length > 0 && !selectedVoiceURI) {
        const preferred =
          voices.find((v) => v.lang === 'en-IN') ||
          voices.find((v) => v.name.toLowerCase().includes('google') || v.name.toLowerCase().includes('samantha')) ||
          voices[0];
        if (preferred) setSelectedVoiceURI(preferred.voiceURI);
      }
    };
    loadVoices();
    window.speechSynthesis.onvoiceschanged = loadVoices;
    return () => {
      window.speechSynthesis.cancel();
    };
  }, [speechSupported, selectedVoiceURI]);

  useEffect(() => {
    setCardIndex(0);
    setIsFlipped(false);
    setCardTagFilter('All');
    setUnmasteredOnly(false);
    setShowCardGrid(false);
    if (speechSupported) {
      window.speechSynthesis.cancel();
      setIsSpeaking(false);
      setIsPaused(false);
      setActiveSentenceIdx(-1);
    }
  }, [selectedPackId, speechSupported]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    try {
      const encoded = await prepareFileForAI(file);
      setAttachedFile(encoded);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load file.');
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleAudioFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);

    const lowerName = file.name.toLowerCase();
    const validExt = /\.(mp3|m4a|wav|aac|ogg|flac|webm)$/i.test(lowerName);
    const validMime = file.type.startsWith('audio/') || file.type === 'video/mp4';

    if (!validExt && !validMime) {
      setError('Please select a supported lecture audio file (.mp3, .m4a, .wav, or .aac).');
      if (audioInputRef.current) audioInputRef.current.value = '';
      return;
    }

    if (file.size > AUDIO_MAX_FILE_BYTES) {
      setError('Audio file exceeds 600 MB limit. Export at 64–128 kbps MP3/M4A and try again.');
      if (audioInputRef.current) audioInputRef.current.value = '';
      return;
    }

    // Store raw File directly (never read into base64 in browser RAM!)
    setAttachedAudioFile(file);
    if (audioInputRef.current) audioInputRef.current.value = '';
  };

  const handleCancelGeneration = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setLoading(false);
    setProgress(null);
  };

  type PackApiResponse = {
    error?: string;
    title?: string;
    subject?: string;
    sourceType?: 'text' | 'photo' | 'pdf' | 'youtube' | 'audio';
    youtubeUrl?: string;
    youtubeTitle?: string;
    audioFileName?: string;
    summaryBullets?: string[];
    formulas?: Array<{ name: string; latex: string; variables: string }>;
    examTraps?: string[];
    detailedSections?: DetailedNoteSection[];
    handwrittenPages?: HandwrittenPage[];
    flashcards?: Array<{ front: string; back: string; tag: string }>;
    readAloudSummary?: string;
  };

  const commitGeneratedPack = (data: PackApiResponse) => {
    const newPack: NotePack = {
      id: `pack-${Date.now()}`,
      title:
        data.title ||
        data.youtubeTitle ||
        titleHint ||
        (attachedAudioFile ? attachedAudioFile.name.replace(/\.[^.]+$/, '') : `${subjectHint} Study Pack`),
      subject: normalizeSubject(data.subject || subjectHint),
      createdAt: new Date().toISOString(),
      sourceType: data.sourceType,
      youtubeUrl: data.youtubeUrl,
      youtubeTitle: data.youtubeTitle,
      audioFileName: data.audioFileName,
      summaryBullets: data.summaryBullets || [],
      formulas: data.formulas || [],
      examTraps: data.examTraps || [],
      detailedSections: data.detailedSections || [],
      handwrittenPages: data.handwrittenPages || [],
      flashcards: (data.flashcards || []).map((fc, i) => ({
        id: `fc-${Date.now()}-${i}`,
        front: fc.front,
        back: fc.back,
        tag: fc.tag || 'Concept',
        mastered: false,
      })),
      readAloudSummary: data.readAloudSummary || '',
      rawSourceSnippet: (pastedText.trim() || lectureTranscript.trim()).slice(0, 4000) || undefined,
    };

    onAddNotePack(newPack);
    setSelectedPackId(newPack.id);
    setShowUploadPanel(false);
    setActiveTab('detailed');
    setYoutubeUrl('');
    setLectureTranscript('');
    setShowTranscriptBox(false);
    setTranscriptNotice(null);
    setPastedTimestamps('');
    setPastedText('');
    setTitleHint('');
    setAttachedFile(null);
    setAttachedAudioFile(null);
  };

  type TranscriptFetchOutcome =
    | {
        status: 'ok';
        transcript: string;
        canonicalUrl: string;
        videoId: string;
        videoTitle: string;
        authorName?: string;
        durationSeconds?: number;
        chaptersText: string;
      }
    | {
        status: 'fallback_audio';
        canonicalUrl: string;
        videoId: string;
        videoTitle: string;
        authorName?: string;
        durationSeconds?: number;
        chaptersText: string;
        reason: string;
        chaptersAutoFilled: boolean;
      };

  const fetchTranscriptFromYouTube = async (
    rawUrl: string,
    signal?: AbortSignal,
    options: { silentUnavailable?: boolean } = {}
  ): Promise<TranscriptFetchOutcome> => {
    const canonicalInputUrl = normalizeYouTubeUrlClient(rawUrl);
    if (!extractYouTubeVideoIdClient(canonicalInputUrl)) {
      throw new Error('Invalid YouTube URL. Paste a valid youtube.com/watch?v=... or youtu.be/... link.');
    }

    const trData = await fetchJsonWithRetry<TranscriptApiResponse>(
      '/api/ai/youtube-transcript',
      {
        youtubeUrl: canonicalInputUrl,
        lectureApiUrl: activeLectureApiUrl,
      },
      {
        signal,
        maxAttempts: 1,
        timeoutMs: 98_000, // 90s Render cold-start wake-up budget + buffer
      }
    );

    const chaptersAutoFilled = Boolean(trData.descriptionChaptersText && !pastedTimestamps.trim());
    if (chaptersAutoFilled && trData.descriptionChaptersText) {
      setPastedTimestamps(trData.descriptionChaptersText);
    }

    if (trData.success && trData.transcript) {
      setLectureTranscript(trData.transcript);
      setTranscriptNotice({
        type: 'fetched',
        videoId: trData.videoId,
        canonicalUrl: trData.canonicalUrl,
        videoTitle: trData.videoTitle,
        authorName: trData.authorName,
        durationSeconds: trData.durationSeconds,
        language: trData.language,
        wordCount: trData.wordCount,
        chaptersAutoFilled,
      });
      return {
        status: 'ok',
        transcript: trData.transcript,
        canonicalUrl: trData.canonicalUrl,
        videoId: trData.videoId,
        videoTitle: trData.videoTitle,
        authorName: trData.authorName,
        durationSeconds: trData.durationSeconds,
        chaptersText: trData.descriptionChaptersText || '',
      };
    }

    const reason = trData.reason || 'No captions found for this YouTube lecture.';
    if (!options.silentUnavailable) {
      setTranscriptNotice({
        type: 'unavailable',
        videoId: trData.videoId,
        canonicalUrl: trData.canonicalUrl,
        videoTitle: trData.videoTitle,
        authorName: trData.authorName,
        durationSeconds: trData.durationSeconds,
        reason,
        chaptersAutoFilled,
      });
    }

    return {
      status: 'fallback_audio',
      canonicalUrl: trData.canonicalUrl,
      videoId: trData.videoId,
      videoTitle: trData.videoTitle,
      authorName: trData.authorName,
      durationSeconds: trData.durationSeconds,
      chaptersText: trData.descriptionChaptersText || '',
      reason,
      chaptersAutoFilled,
    };
  };

  const runAutoAudioFallbackFromApi = async (
    fetched: Extract<TranscriptFetchOutcome, { status: 'fallback_audio' }>,
    effectiveChapters: ParsedChapter[],
    signal: AbortSignal
  ): Promise<PackApiResponse | null> => {
    setProgress({
      label: 'No captions found — extracting lecture audio instead...',
      sublabel: `Fetching .m4a audio via ${activeLectureApiHost}/audio & uploading to gemini-3.5-flash-lite via Gemini File API (up to 3 min)...`,
      percent: 46,
    });

    try {
      const audioPack = await fetchJsonWithRetry<PackApiResponse>(
        '/api/ai/youtube-audio-from-api',
        {
          youtubeUrl: fetched.canonicalUrl,
          lectureApiUrl: activeLectureApiUrl,
          videoTitle: fetched.videoTitle || undefined,
          subject: subjectHint,
          titleHint,
          parsedChapters: effectiveChapters.map((c) => ({
            timestamp: c.timestamp,
            title: c.title,
          })),
          extraNotes: pastedText,
        },
        {
          signal,
          maxAttempts: 3,
          timeoutMs: 10 * 60 * 1000,
          onRetry: (attempt, maxAttempts, status) => {
            setProgress({
              label: 'No captions found — extracting lecture audio instead...',
              sublabel: `Server busy (${status}) — auto-retrying attempt ${attempt} of ${maxAttempts}...`,
              percent: 58,
            });
          },
        }
      );

      setProgress({
        label: 'Finalizing audio study pack...',
        sublabel: 'Saving Detailed Notes, Handwritten Short Notes & 25–30 Flashcards locally',
        percent: 100,
      });

      return audioPack;
    } catch (audioErr) {
      if (audioErr instanceof DOMException && audioErr.name === 'AbortError') {
        throw audioErr;
      }
      // Both /transcript AND /audio failed on the cloud server -> show clean cloud-block fallback UI
      setError(null);
      setShowTranscriptBox(true);
      setTranscriptNotice({
        type: 'unavailable',
        videoId: fetched.videoId,
        canonicalUrl: fetched.canonicalUrl,
        videoTitle: fetched.videoTitle,
        authorName: fetched.authorName,
        durationSeconds: fetched.durationSeconds,
        reason: 'YouTube blocked cloud server extraction for this video.',
        chaptersAutoFilled: fetched.chaptersAutoFilled,
      });
      return null;
    }
  };

  const handleFetchTranscriptClick = async () => {
    if (!youtubeUrl.trim() || fetchingTranscript || loading) return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setError(null);
    setFetchingTranscript(true);
    setLoading(true);
    try {
      setProgress({
        label: 'Waking up lecture server & fetching transcript...',
        sublabel: `Calling ${activeLectureApiHost}/transcript (up to 90s if Render server is waking up)`,
        percent: 22,
      });

      const fetched = await fetchTranscriptFromYouTube(youtubeUrl, controller.signal, {
        silentUnavailable: true,
      });

      if (fetched.status === 'fallback_audio') {
        // Do NOT stop on /transcript 404/failure — automatically chain /audio -> Gemini File API -> 3-Mode Pack!
        const effectiveChapters =
          parsedChapters.length > 0
            ? parsedChapters
            : fetched.chaptersText
              ? parseYouTubeTimestamps(fetched.chaptersText)
              : [];

        const audioPack = await runAutoAudioFallbackFromApi(fetched, effectiveChapters, controller.signal);
        if (audioPack) {
          commitGeneratedPack(audioPack);
        }
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      setError(err instanceof Error ? err.message : 'Could not fetch YouTube lecture.');
    } finally {
      abortRef.current = null;
      setFetchingTranscript(false);
      setLoading(false);
      setProgress(null);
    }
  };

  const handleGenerateFromChaptersAnyway = async () => {
    if (loading) return;
    const topicTitle = titleHint.trim() || transcriptNotice?.videoTitle || '';
    if (!topicTitle && parsedChapters.length === 0) {
      setError('Enter a Chapter / Topic Title or paste YouTube Timestamps first.');
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setError(null);

    try {
      setProgress({
        label: 'Generating 3-Mode JEE Pack from Chapter & Timestamps...',
        sublabel:
          parsedChapters.length > 0
            ? `gemini-3.5-flash-lite · ${parsedChapters.length} chapter headings · Detailed Notes + 3 Handwritten Pages + 25–30 Flashcards`
            : `gemini-3.5-flash-lite · ${topicTitle} · Detailed Notes + 3 Handwritten Pages + 25–30 Flashcards`,
        percent: 58,
      });

      const data = await fetchJsonWithRetry<PackApiResponse>(
        '/api/ai/youtube-chapter-pack',
        {
          canonicalUrl:
            transcriptNotice?.canonicalUrl ||
            (youtubeUrl.trim() ? normalizeYouTubeUrlClient(youtubeUrl) : undefined),
          videoTitle: transcriptNotice?.videoTitle || undefined,
          authorName: transcriptNotice?.authorName || undefined,
          subject: subjectHint,
          titleHint,
          parsedChapters: parsedChapters.map((c) => ({ timestamp: c.timestamp, title: c.title })),
          extraNotes: pastedText,
        },
        {
          signal: controller.signal,
          maxAttempts: 3,
          onRetry: (attempt, maxAttempts, status) => {
            setProgress({
              label: 'Generating from Chapter & Timestamps...',
              sublabel: `Server busy (${status}) — auto-retrying attempt ${attempt} of ${maxAttempts}...`,
              percent: 65,
            });
          },
        }
      );

      setProgress({
        label: 'Finalizing study pack...',
        sublabel: 'Saving Detailed Notes, Handwritten Short Notes & Flashcards locally',
        percent: 100,
      });

      commitGeneratedPack(data);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      setError(err instanceof Error ? err.message : 'Generation from chapters failed.');
    } finally {
      abortRef.current = null;
      setLoading(false);
      setProgress(null);
    }
  };

  const handleGeneratePack = async (e: React.FormEvent) => {
    e.preventDefault();
    if (
      !attachedAudioFile &&
      !youtubeUrl.trim() &&
      !lectureTranscript.trim() &&
      !pastedText.trim() &&
      !attachedFile
    ) {
      setError(
        'Upload a lecture audio file, enter a YouTube link, upload a handwritten photo/PDF, or paste notes first.'
      );
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setError(null);

    try {
      let data: PackApiResponse | null = null;

      // === PIPELINE 1: LECTURE AUDIO MODE (WORKS WITHOUT TRANSCRIPTS — HINGLISH 3–9 HR LECTURES) ===
      if (attachedAudioFile) {
        const usesFileApi = attachedAudioFile.size > AUDIO_FILE_API_THRESHOLD_BYTES;
        const sizeLabel = formatFileSize(attachedAudioFile.size);

        setProgress({
          label: `Uploading lecture audio (${sizeLabel})...`,
          sublabel: usesFileApi
            ? 'Streaming large audio via Gemini File API (>15 MB) — zero browser memory crash'
            : 'Sending audio directly to gemini-3.5-flash-lite (Hinglish/Hindi/English comprehension)',
          percent: 6,
        });

        const formData = new FormData();
        formData.append('audio', attachedAudioFile);
        formData.append('subject', subjectHint);
        if (titleHint.trim()) formData.append('titleHint', titleHint.trim());
        if (youtubeUrl.trim()) formData.append('youtubeUrl', normalizeYouTubeUrlClient(youtubeUrl));
        if (transcriptNotice?.videoTitle) formData.append('videoTitle', transcriptNotice.videoTitle);
        if (parsedChapters.length > 0) {
          formData.append(
            'parsedChapters',
            JSON.stringify(parsedChapters.map((c) => ({ timestamp: c.timestamp, title: c.title })))
          );
        }
        if (pastedText.trim()) formData.append('extraNotes', pastedText.trim());

        data = await uploadAudioWithProgress<PackApiResponse>(formData, {
          signal: controller.signal,
          onUploadProgress: (loaded, total, pct) => {
            const mappedPercent = Math.max(6, Math.round(6 + pct * 0.44)); // 6% -> 50%
            setProgress({
              label: `Uploading lecture audio: ${pct}% (${formatFileSize(loaded)} / ${formatFileSize(total)})`,
              sublabel: usesFileApi
                ? 'Streaming to Gemini File API (>15 MB) for full Hinglish audio comprehension'
                : 'Uploading audio directly to gemini-3.5-flash-lite...',
              percent: mappedPercent,
            });
          },
          onUploadComplete: () => {
            setProgress({
              label: 'Listening to full Hinglish lecture audio via gemini-3.5-flash-lite...',
              sublabel: usesFileApi
                ? 'Indexing via Gemini File API & generating Detailed Notes, 3 Handwritten Pages & 25–30 Flashcards'
                : 'Synthesizing Detailed Notes, 3 Handwritten Pages & 25–30 Flashcards',
              percent: 64,
            });
          },
        });

        setProgress({
          label: 'Finalizing audio study pack...',
          sublabel: 'Saving Detailed Notes, Handwritten Short Notes & 25–30 Flashcards locally',
          percent: 100,
        });
      } else if (youtubeUrl.trim() || lectureTranscript.trim()) {
        // === PIPELINE 2: SMART TRANSCRIPT-FIRST + AUTOMATIC RENDER /AUDIO FALLBACK ===
        let resolvedTranscript = lectureTranscript.trim();
        let resolvedCanonicalUrl = youtubeUrl.trim() ? normalizeYouTubeUrlClient(youtubeUrl) : '';
        let resolvedVideoTitle = transcriptNotice?.videoTitle || '';
        let effectiveChapters = parsedChapters;
        let usedAutoAudioFallback = false;

        // Step 1: If no transcript pasted yet, call personal Render API /transcript (90s wake-up timeout)
        if (resolvedTranscript.length < 40 && youtubeUrl.trim()) {
          setProgress({
            label: 'Waking up lecture server & fetching transcript...',
            sublabel: `Calling ${activeLectureApiHost}/transcript (up to 90s if Render server is waking up)`,
            percent: 20,
          });

          const fetched = await fetchTranscriptFromYouTube(youtubeUrl, controller.signal, {
            silentUnavailable: true,
          });

          resolvedCanonicalUrl = fetched.canonicalUrl;
          resolvedVideoTitle = fetched.videoTitle;
          if (effectiveChapters.length === 0 && fetched.chaptersText) {
            effectiveChapters = parseYouTubeTimestamps(fetched.chaptersText);
          }

          if (fetched.status === 'fallback_audio') {
            // Step 2 (Auto Fallback): Call Render API /audio -> Gemini File API -> gemini-3.5-flash-lite
            const audioPack = await runAutoAudioFallbackFromApi(fetched, effectiveChapters, controller.signal);
            if (!audioPack) {
              // Both /transcript and /audio blocked on cloud server — clean fallback UI is already displayed
              return;
            }
            data = audioPack;
            usedAutoAudioFallback = true;
          } else {
            resolvedTranscript = fetched.transcript;
          }
        }

        if (!usedAutoAudioFallback) {
          if (resolvedTranscript.length < 40) {
            setShowTranscriptBox(true);
            setTimeout(() => transcriptTextareaRef.current?.focus(), 60);
            throw new Error(
              'Paste the lecture transcript, upload lecture audio (.mp3/.m4a), or tap "Generate from Chapter & Timestamps Anyway".'
            );
          }

          // Step 2 (Transcript Path): Single fast request to gemini-3.5-flash-lite with 3-attempt retry on 503/429
          setProgress({
            label: 'Generating 3-Mode JEE Pack via gemini-3.5-flash-lite...',
            sublabel:
              effectiveChapters.length > 0
                ? `${effectiveChapters.length} chapters · Detailed Notes + 3 Handwritten Pages + 25–30 Flashcards`
                : 'Detailed Notes + 3 Handwritten Pages + 25–30 Flashcards',
            percent: 68,
          });

          data = await fetchJsonWithRetry<PackApiResponse>(
            '/api/ai/youtube-transcript-pack',
            {
              transcript: resolvedTranscript,
              canonicalUrl: resolvedCanonicalUrl || undefined,
              videoTitle: resolvedVideoTitle || undefined,
              subject: subjectHint,
              titleHint,
              parsedChapters: effectiveChapters.map((c) => ({ timestamp: c.timestamp, title: c.title })),
              extraNotes: pastedText,
            },
            {
              signal: controller.signal,
              maxAttempts: 3,
              onRetry: (attempt, maxAttempts, status) => {
                setProgress({
                  label: 'Generating 3-Mode JEE Pack...',
                  sublabel: `Server busy (${status}) — auto-retrying attempt ${attempt} of ${maxAttempts}...`,
                  percent: 72,
                });
              },
            }
          );

          setProgress({
            label: 'Finalizing study pack...',
            sublabel: 'Saving Detailed Notes, Handwritten Short Notes & Flashcards locally',
            percent: 100,
          });
        }
      } else {
        // === PIPELINE 3: STANDARD PHOTO / PDF / PASTED TEXT PIPELINE ===
        setProgress({
          label: 'Analyzing uploaded notes & generating 3-Mode JEE Pack...',
          sublabel: 'Building Detailed Notes, 3 Handwritten Pages & 20–25 Flashcards',
          percent: 45,
        });

        data = await fetchJsonWithRetry<PackApiResponse>(
          '/api/ai/study-studio',
          {
            text: pastedText,
            fileBase64: attachedFile?.base64,
            mimeType: attachedFile?.mimeType,
            subject: subjectHint,
            titleHint,
          },
          {
            signal: controller.signal,
            maxAttempts: 3,
            onRetry: (attempt, maxAttempts, status) => {
              setProgress({
                label: 'Generating 3-Mode JEE Pack...',
                sublabel: `Server busy (${status}) — auto-retrying attempt ${attempt} of ${maxAttempts}...`,
                percent: 50,
              });
            },
          }
        );
      }

      if (data) {
        commitGeneratedPack(data);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      setError(err instanceof Error ? err.message : 'Generation failed.');
    } finally {
      abortRef.current = null;
      setLoading(false);
      setProgress(null);
    }
  };

  // --- Filtered Flashcards (20-30 cards) ---
  const cardTags = useMemo(() => {
    if (!activePack) return ['All'];
    const unique = Array.from(new Set(activePack.flashcards.map((c) => c.tag).filter(Boolean)));
    return ['All', ...unique];
  }, [activePack]);

  const filteredCards = useMemo(() => {
    if (!activePack) return [];
    return activePack.flashcards.filter((c) => {
      if (cardTagFilter !== 'All' && c.tag !== cardTagFilter) return false;
      if (unmasteredOnly && c.mastered) return false;
      return true;
    });
  }, [activePack, cardTagFilter, unmasteredOnly]);

  const safeCardIdx = filteredCards.length > 0 ? Math.min(cardIndex, filteredCards.length - 1) : 0;
  const currentCard = filteredCards[safeCardIdx] || null;
  const masteredCount = activePack ? activePack.flashcards.filter((c) => c.mastered).length : 0;

  const toggleMastered = (cardId: string) => {
    if (!activePack) return;
    onUpdateNotePack({
      ...activePack,
      flashcards: activePack.flashcards.map((c) =>
        c.id === cardId ? { ...c, mastered: !c.mastered } : c
      ),
    });
  };

  // --- Print / Download Handwritten Short Notes PDF ---
  const handlePrintHandwrittenPdf = () => {
    window.print();
  };

  // --- Voice Read-Aloud Engine ---
  const sentences = activePack?.readAloudSummary
    ? activePack.readAloudSummary
        .split(/(?<=[.!?])\s+/)
        .map((s) => s.trim())
        .filter(Boolean)
    : [];

  const speakFromIndex = (startIdx: number) => {
    if (!speechSupported || !activePack || sentences.length === 0) return;
    window.speechSynthesis.cancel();
    setIsSpeaking(true);
    setIsPaused(false);

    const voice = availableVoices.find((v) => v.voiceURI === selectedVoiceURI) || null;
    const speakNext = (idx: number) => {
      if (idx >= sentences.length) {
        setIsSpeaking(false);
        setIsPaused(false);
        setActiveSentenceIdx(-1);
        return;
      }
      setActiveSentenceIdx(idx);
      const utter = new SpeechSynthesisUtterance(sentences[idx]);
      utter.rate = speechRate;
      if (voice) utter.voice = voice;
      utter.onend = () => speakNext(idx + 1);
      utter.onerror = () => {
        setIsSpeaking(false);
        setIsPaused(false);
        setActiveSentenceIdx(-1);
      };
      window.speechSynthesis.speak(utter);
    };
    speakNext(startIdx);
  };

  const handleTogglePlayPause = () => {
    if (!speechSupported) return;
    if (!isSpeaking) {
      speakFromIndex(activeSentenceIdx >= 0 ? activeSentenceIdx : 0);
    } else if (isPaused) {
      window.speechSynthesis.resume();
      setIsPaused(false);
    } else {
      window.speechSynthesis.pause();
      setIsPaused(true);
    }
  };

  const handleStopSpeech = () => {
    if (!speechSupported) return;
    window.speechSynthesis.cancel();
    setIsSpeaking(false);
    setIsPaused(false);
    setActiveSentenceIdx(-1);
  };

  // Fallback builder for older imported packs that might not have handwrittenPages
  const handwrittenPages: HandwrittenPage[] = useMemo(() => {
    if (!activePack) return [];
    if (activePack.handwrittenPages && activePack.handwrittenPages.length > 0) {
      return activePack.handwrittenPages;
    }
    return [
      {
        pageNumber: 1,
        pageTitle: `${activePack.title} — Formula & Concept Quick Sheet`,
        marginTips: ['Revise formulas daily', 'Check units & signs'],
        blocks: activePack.formulas.slice(0, 4).map((f) => ({
          topic: f.name,
          bullets: [f.variables],
          formulaBoxLatex: f.latex,
        })),
        jeeTrapCallout: activePack.examTraps[0] || 'Watch limiting conditions & sign conventions in JEE numericals.',
      },
    ];
  }, [activePack]);

  const hasAnyInput = Boolean(
    attachedAudioFile || youtubeUrl.trim() || lectureTranscript.trim() || pastedText.trim() || attachedFile
  );
  const isTranscriptPipeline = Boolean(!attachedAudioFile && (youtubeUrl.trim() || lectureTranscript.trim()));

  return (
    <div className="space-y-6">
      {/* Studio Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 no-print">
        <div>
          <h1 className="text-lg font-bold text-white">AI Note &amp; Formula Studio</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            YouTube Transcript Engine, Lecture Audio Mode (3–9 hr Hinglish audio), handwritten photo, or PDF → Detailed Notes, 3 Handwritten Pages &amp; 25–30 Flashcards
          </p>
        </div>

        <button
          onClick={() => setShowUploadPanel((v) => !v)}
          className="min-h-[44px] px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs sm:text-sm flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
        >
          {showUploadPanel ? <X className="w-4 h-4" /> : <Upload className="w-4 h-4" />}
          {showUploadPanel ? 'Close Importer' : 'New Note Pack'}
        </button>
      </div>

      {/* Importer Card: Fast Transcript-First YouTube Lecture Engine + Timestamps + PDF + Photo + Text */}
      {showUploadPanel && (
        <section className="rounded-2xl bg-[#111622] border border-[#1E2638] p-5 sm:p-6 no-print">
          <form onSubmit={handleGeneratePack} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs text-slate-400 mb-1.5">Subject</label>
                <select
                  value={subjectHint}
                  onChange={(e) => setSubjectHint(e.target.value as Subject)}
                  disabled={loading}
                  className="w-full h-11 px-3.5 rounded-xl bg-[#0B0F19] border border-[#23304A] text-sm text-white disabled:opacity-60"
                >
                  {SUBJECTS.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1.5">Chapter / Topic Title (optional)</label>
                <input
                  type="text"
                  value={titleHint}
                  onChange={(e) => setTitleHint(e.target.value)}
                  disabled={loading}
                  placeholder="e.g. Rotational Motion or Aldehydes & Ketones"
                  className="w-full h-11 px-3.5 rounded-xl bg-[#0B0F19] border border-[#23304A] text-sm text-white placeholder:text-slate-500 disabled:opacity-60"
                />
              </div>
            </div>

            {/* Fast Transcript-First YouTube Lecture Block */}
            <div className="rounded-xl bg-[#0B0F19] border border-[#1E2638] p-4 space-y-4">
              {/* YouTube Lecture Link Input + Instant Fetch Transcript Action */}
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                  <label htmlFor="yt-lecture-link" className="text-xs font-medium text-slate-300 flex items-center gap-1.5">
                    <Youtube className="w-4 h-4 text-rose-400" />
                    YouTube Lecture Link (Smart Transcript + Auto Audio Fallback)
                  </label>
                  <span className="text-[11px] text-emerald-300/90 flex items-center gap-1.5 font-mono">
                    <Server className="w-3 h-3 text-emerald-400 shrink-0" />
                    <span className="truncate max-w-[220px]">{activeLectureApiHost}</span>
                    <span className="text-slate-500 font-sans">· Profile</span>
                  </span>
                </div>

                <div className="flex flex-col sm:flex-row gap-2">
                  <div className="relative flex-1 min-w-0">
                    <Youtube className="w-4 h-4 text-rose-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      id="yt-lecture-link"
                      type="text"
                      inputMode="url"
                      value={youtubeUrl}
                      disabled={loading || fetchingTranscript}
                      onChange={(e) => {
                        const nextVal = e.target.value;
                        setYoutubeUrl(nextVal);
                        const nextId = extractYouTubeVideoIdClient(nextVal);
                        if (transcriptNotice && nextId !== transcriptNotice.videoId) {
                          setTranscriptNotice(null);
                        }
                      }}
                      onBlur={() => {
                        if (youtubeUrl.trim() && extractYouTubeVideoIdClient(youtubeUrl)) {
                          setYoutubeUrl(normalizeYouTubeUrlClient(youtubeUrl));
                        }
                      }}
                      placeholder="https://www.youtube.com/watch?v=... or https://youtu.be/..."
                      className="w-full h-11 pl-10 pr-10 rounded-xl bg-[#111622] border border-[#23304A] text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-500/60 disabled:opacity-60"
                    />
                    {youtubeUrl && !loading && !fetchingTranscript && (
                      <button
                        type="button"
                        onClick={() => {
                          setYoutubeUrl('');
                          setTranscriptNotice(null);
                        }}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 w-7 h-7 flex items-center justify-center rounded-lg text-slate-400 hover:text-white"
                        aria-label="Clear YouTube link"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={!detectedYouTubeId || fetchingTranscript || loading}
                    onClick={handleFetchTranscriptClick}
                    className="h-11 px-4 rounded-xl bg-[#192234] hover:bg-[#22304A] border border-[#2D3D5C] disabled:opacity-40 text-xs font-semibold text-amber-200 flex items-center justify-center gap-2 transition-colors whitespace-nowrap shrink-0"
                  >
                    {fetchingTranscript ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Waking Server...
                      </>
                    ) : (
                      <>
                        <Zap className="w-3.5 h-3.5 text-amber-400" />
                        Fetch Transcript
                      </>
                    )}
                  </button>
                </div>

                <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
                  {detectedYouTubeId ? (
                    <p className="text-[11px] text-emerald-400/90 font-mono truncate">
                      Normalized: https://www.youtube.com/watch?v={detectedYouTubeId}
                    </p>
                  ) : (
                    <span className="text-[11px] text-slate-500">
                      Calls /transcript first (90s wake-up) → auto-falls back to /audio + Gemini File API if no captions
                    </span>
                  )}

                  {!showTranscriptBox && !lectureTranscript.trim() && (
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => {
                        setShowTranscriptBox(true);
                        setTimeout(() => transcriptTextareaRef.current?.focus(), 60);
                      }}
                      className="text-[11px] font-medium text-sky-400 hover:text-sky-300 underline underline-offset-2 whitespace-nowrap"
                    >
                      Or paste transcript manually
                    </button>
                  )}
                </div>
              </div>

              {/* Transcript Extraction Feedback Banner (Auto-Fetched OR Instant Paste Fallback) */}
              {transcriptNotice?.type === 'fetched' && (
                <div className="rounded-xl bg-emerald-950/35 border border-emerald-500/35 p-3.5 flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 space-y-0.5">
                    <div className="text-xs font-semibold text-emerald-300 flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      <span className="truncate">{transcriptNotice.videoTitle}</span>
                    </div>
                    <p className="text-[11px] text-emerald-200/80 font-mono tabular-nums">
                      Transcript ready · {(transcriptNotice.wordCount || transcriptWordCount).toLocaleString()} words
                      {transcriptNotice.language ? ` · ${transcriptNotice.language}` : ''}
                      {transcriptNotice.durationSeconds
                        ? ` · ${formatDurationCompact(transcriptNotice.durationSeconds)}`
                        : ''}
                      {transcriptNotice.chaptersAutoFilled ? ' · Chapters auto-filled' : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowTranscriptBox((v) => !v)}
                    className="px-3 py-1.5 rounded-lg bg-[#111622] hover:bg-[#192234] border border-emerald-500/30 text-[11px] font-medium text-emerald-200 whitespace-nowrap"
                  >
                    {showTranscriptBox ? 'Hide Transcript' : 'View / Edit Transcript'}
                  </button>
                </div>
              )}

              {transcriptNotice?.type === 'unavailable' && (
                <div className="rounded-xl bg-amber-950/35 border border-amber-500/40 p-4 space-y-3">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                    <div className="min-w-0 space-y-1">
                      <div className="text-xs font-semibold text-amber-200">
                        YouTube blocked cloud server extraction for this video
                      </div>
                      <p className="text-xs text-amber-100/85 leading-relaxed">
                        {transcriptNotice.videoTitle}
                        {transcriptNotice.durationSeconds
                          ? ` (${formatDurationCompact(transcriptNotice.durationSeconds)})`
                          : ''}{' '}
                        — both server transcript &amp; audio extraction were blocked. Use either instant option below:
                      </p>
                    </div>
                  </div>

                  {/* Two Instant Fallback Options: (a) Paste Transcript Manually w/ youtubetotranscript.com, OR (b) Blue Generate from Chapter & Timestamps Anyway */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div className="rounded-xl bg-[#111622] border border-amber-500/35 p-3 flex flex-col justify-between gap-2">
                      <a
                        href="https://youtubetotranscript.com"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
                      >
                        <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                        Copy Transcript (youtubetotranscript.com)
                      </a>
                      <button
                        type="button"
                        onClick={() => {
                          setShowTranscriptBox(true);
                          setTimeout(() => transcriptTextareaRef.current?.focus(), 60);
                        }}
                        className="text-[11px] text-amber-200/90 hover:text-white underline underline-offset-2 text-left"
                      >
                        Then paste into the Paste Transcript Manually box below
                      </button>
                    </div>

                    <div className="rounded-xl bg-[#111622] border border-sky-500/40 p-3 flex flex-col justify-between gap-2">
                      <button
                        type="button"
                        disabled={loading}
                        onClick={handleGenerateFromChaptersAnyway}
                        className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-40 text-white text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
                      >
                        <Sparkles className="w-3.5 h-3.5 shrink-0" />
                        Generate from Chapter &amp; Timestamps Anyway
                      </button>
                      <p className="text-[11px] text-slate-400">
                        {parsedChapters.length > 0
                          ? `Powered by gemini-3.5-flash-lite · ${parsedChapters.length} detected chapters`
                          : 'Powered by gemini-3.5-flash-lite · uses video title & timestamps'}
                      </p>
                    </div>
                  </div>

                  {/* Secondary helper: Local Lecture Audio Upload */}
                  <div className="flex flex-wrap items-center gap-3 pt-0.5 text-[11px] text-slate-400">
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => audioInputRef.current?.click()}
                      className="inline-flex items-center gap-1 text-violet-300 hover:text-violet-200 underline underline-offset-2"
                    >
                      <Headphones className="w-3 h-3" />
                      Or upload local .mp3/.m4a lecture audio
                    </button>
                    <span aria-hidden="true">·</span>
                    <a
                      href="https://cobalt.tools/"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 hover:text-amber-200"
                    >
                      Extract audio on iPhone
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                </div>
              )}

              {/* Paste Lecture Transcript Box */}
              {(showTranscriptBox || lectureTranscript.trim().length > 0) && (
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                    <label
                      htmlFor="yt-transcript-box"
                      className="text-xs font-medium text-slate-200 flex items-center gap-1.5"
                    >
                      <ClipboardPaste className="w-3.5 h-3.5 text-amber-400" />
                      Paste Lecture Transcript
                    </label>
                    <div className="flex items-center gap-2.5">
                      {transcriptWordCount > 0 && (
                        <span className="text-[11px] text-emerald-300 font-mono tabular-nums">
                          {transcriptWordCount.toLocaleString()} words ready
                        </span>
                      )}
                      {lectureTranscript && !loading && (
                        <button
                          type="button"
                          onClick={() => setLectureTranscript('')}
                          className="text-[11px] text-slate-400 hover:text-rose-300"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  </div>
                  <textarea
                    ref={transcriptTextareaRef}
                    id="yt-transcript-box"
                    rows={5}
                    value={lectureTranscript}
                    disabled={loading}
                    onChange={(e) => setLectureTranscript(e.target.value)}
                    placeholder="Paste the copied YouTube lecture transcript here (English, Hindi, or Hinglish auto-captions work cleanly). Even a full 8–9 hour One-Shot lecture processes in ~10 seconds!"
                    className="w-full p-3 rounded-xl bg-[#111622] border border-[#23304A] text-xs sm:text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-500/60 disabled:opacity-60"
                  />
                </div>
              )}

              {/* Optional Video Chapter Timestamps Box */}
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                  <label htmlFor="yt-timestamps-box" className="text-xs font-medium text-slate-300 flex items-center gap-1.5">
                    <ListTree className="w-3.5 h-3.5 text-sky-400" />
                    Paste YouTube Timestamps / Chapters (Optional)
                  </label>
                  {parsedChapters.length > 0 && (
                    <span className="text-[11px] text-sky-300 font-mono tabular-nums">
                      {parsedChapters.length} chapters detected · Exact headings enforced
                    </span>
                  )}
                </div>
                <textarea
                  id="yt-timestamps-box"
                  rows={3}
                  value={pastedTimestamps}
                  disabled={loading}
                  onChange={(e) => setPastedTimestamps(e.target.value)}
                  placeholder={'0:00 Basic Concepts\n2:15 Derivations\n5:40 PYQs'}
                  className="w-full p-3 rounded-xl bg-[#111622] border border-[#23304A] text-xs sm:text-sm font-mono text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-500/60 disabled:opacity-60"
                />
              </div>
            </div>

            {/* Side-by-Side Uploaders: Lecture Audio Mode (Works Without Transcripts) + Handwritten Photo/PDF */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Lecture Audio Mode Uploader (.mp3, .m4a, .wav, .aac) */}
              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <label className="text-xs font-medium text-slate-300 flex items-center gap-1.5">
                    <Headphones className="w-3.5 h-3.5 text-violet-400" />
                    Lecture Audio Mode (Works Without Transcripts)
                  </label>
                  <span className="text-[11px] text-violet-300/90">3–9 hr Hinglish</span>
                </div>
                <input
                  ref={audioInputRef}
                  type="file"
                  accept=".mp3,.m4a,.wav,.aac,audio/mpeg,audio/mp4,audio/x-m4a,audio/wav,audio/aac"
                  onChange={handleAudioFileChange}
                  className="hidden"
                />
                {!attachedAudioFile ? (
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => audioInputRef.current?.click()}
                    className="w-full py-5 px-4 rounded-xl border border-dashed border-violet-500/40 bg-[#0B0F19] hover:border-violet-400/70 hover:bg-[#0F1524] transition-colors flex flex-col items-center justify-center text-center gap-1.5 disabled:opacity-60"
                  >
                    <Headphones className="w-5 h-5 text-violet-400" />
                    <div className="text-sm font-medium text-slate-200">
                      Upload Lecture Audio (.mp3, .m4a, .wav, .aac)
                    </div>
                    <div className="text-xs text-slate-500">
                      Auto-uses Gemini File API (&gt;15 MB) · Full 8–9 hr audio up to 600 MB
                    </div>
                  </button>
                ) : (
                  <div className="rounded-xl bg-[#0B0F19] border border-violet-500/45 p-3.5 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-12 h-12 rounded-lg bg-violet-500/15 border border-violet-500/30 flex items-center justify-center shrink-0">
                        <FileAudio className="w-5 h-5 text-violet-300" />
                      </div>
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-white truncate">{attachedAudioFile.name}</div>
                        <div className="text-xs text-violet-300/90 font-mono tabular-nums">
                          {formatFileSize(attachedAudioFile.size)} ·{' '}
                          {attachedAudioFile.size > AUDIO_FILE_API_THRESHOLD_BYTES
                            ? 'Gemini File API (>15 MB)'
                            : 'Direct Audio (≤15 MB)'}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => setAttachedAudioFile(null)}
                      className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-rose-400 disabled:opacity-40"
                      aria-label="Remove lecture audio file"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                )}
              </div>

              {/* Handwritten Photo / PDF Upload Zone */}
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Upload Handwritten Note Photo or Chapter PDF
                </label>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*,application/pdf"
                  onChange={handleFileChange}
                  className="hidden"
                />
                {!attachedFile ? (
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => fileInputRef.current?.click()}
                    className="w-full py-5 px-4 rounded-xl border border-dashed border-[#2C3A57] bg-[#0B0F19] hover:border-amber-500/50 hover:bg-[#0F1524] transition-colors flex flex-col items-center justify-center text-center gap-1.5 disabled:opacity-60"
                  >
                    <Upload className="w-5 h-5 text-amber-400" />
                    <div className="text-sm font-medium text-slate-200">
                      Tap to snap/upload handwritten notes photo or PDF
                    </div>
                    <div className="text-xs text-slate-500">
                      Supports JPG, PNG, WebP (auto-optimized) and PDF up to 15 MB
                    </div>
                  </button>
                ) : (
                  <div className="rounded-xl bg-[#0B0F19] border border-[#23304A] p-3.5 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      {attachedFile.previewUrl ? (
                        <img
                          src={attachedFile.previewUrl}
                          alt="Uploaded coaching note preview"
                          referrerPolicy="no-referrer"
                          className="w-12 h-12 rounded-lg object-cover border border-[#23304A] shrink-0"
                        />
                      ) : (
                        <div className="w-12 h-12 rounded-lg bg-[#192234] flex items-center justify-center shrink-0">
                          <FileText className="w-5 h-5 text-amber-400" />
                        </div>
                      )}
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-white truncate">{attachedFile.fileName}</div>
                        <div className="text-xs text-slate-400">{attachedFile.mimeType} · Ready for AI extraction</div>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => setAttachedFile(null)}
                      className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-rose-400 disabled:opacity-40"
                      aria-label="Remove file"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Or Paste Notes Text */}
            <div>
              <label className="block text-xs text-slate-400 mb-1.5">Or Paste Class Notes / Extra Derivations</label>
              <textarea
                rows={3}
                value={pastedText}
                disabled={loading}
                onChange={(e) => setPastedText(e.target.value)}
                placeholder="Paste coaching notes, chapter text, or extra key points..."
                className="w-full p-3.5 rounded-xl bg-[#0B0F19] border border-[#23304A] text-sm text-white placeholder:text-slate-500 disabled:opacity-60"
              />
            </div>

            {/* Live Single-Pass Progress Bar */}
            {loading && progress && (
              <div className="rounded-xl bg-[#0B0F19] border border-amber-500/35 p-4 space-y-2.5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs sm:text-sm font-semibold text-amber-200 flex items-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin text-amber-400 shrink-0" />
                      <span className="truncate">{progress.label}</span>
                    </div>
                    <p className="text-xs text-slate-400 mt-0.5 truncate">{progress.sublabel}</p>
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0">
                    <span className="text-xs font-mono tabular-nums font-semibold text-amber-300">
                      {progress.percent}%
                    </span>
                    <button
                      type="button"
                      onClick={handleCancelGeneration}
                      className="px-2.5 py-1 rounded-lg bg-[#192234] hover:bg-rose-950/60 border border-[#2B3750] text-[11px] font-medium text-slate-300 hover:text-rose-200 transition-colors"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
                <div className="h-2 rounded-full bg-[#192234] overflow-hidden">
                  <div
                    className="h-full bg-amber-500 transition-all duration-500 ease-out rounded-full"
                    style={{ width: `${Math.max(4, Math.min(100, progress.percent))}%` }}
                  />
                </div>
              </div>
            )}

            {error && (
              <div className="rounded-xl bg-rose-950/60 border border-rose-500/40 px-4 py-3 text-xs text-rose-200 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading || fetchingTranscript || !hasAnyInput}
              className="min-h-[48px] px-6 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 font-semibold text-sm flex items-center gap-2 transition-colors whitespace-nowrap"
            >
              {loading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  {progress?.label || 'Generating 3-Mode JEE Study Pack...'}
                </>
              ) : attachedAudioFile ? (
                <>
                  <Headphones className="w-4 h-4" />
                  Listen &amp; Generate 3-Mode JEE Pack (Hinglish Audio)
                </>
              ) : isTranscriptPipeline ? (
                <>
                  <Zap className="w-4 h-4" />
                  Generate 3-Mode JEE Pack (Transcript + Auto Audio Fallback)
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4" />
                  Generate 3-Mode JEE Study Pack
                </>
              )}
            </button>
          </form>
        </section>
      )}

      {/* Main Two-Column Library + Active Studio Pack */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Saved Packs Rail (Hidden on Print) */}
        <aside className="lg:col-span-3 rounded-2xl bg-[#111622] border border-[#1E2638] p-4 sm:p-5 space-y-3 no-print">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white">Saved Studio Packs</h2>
            <span className="text-xs font-mono tabular-nums text-slate-400">{notePacks.length}</span>
          </div>

          {notePacks.length === 0 ? (
            <p className="text-xs text-slate-400 py-6 text-center">
              No packs yet. Paste a YouTube lecture link, upload a note photo/PDF, or paste text above.
            </p>
          ) : (
            <div className="space-y-2">
              {notePacks.map((pack) => {
                const selected = activePack?.id === pack.id;
                return (
                  <div
                    key={pack.id}
                    onClick={() => setSelectedPackId(pack.id)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') setSelectedPackId(pack.id);
                    }}
                    className={`w-full text-left p-3.5 rounded-xl border transition-colors cursor-pointer ${
                      selected
                        ? 'bg-[#192234] border-amber-500/50'
                        : 'bg-[#0B0F19] border-[#1A2233] hover:border-[#2A354C]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-slate-100 leading-snug">
                          {pack.title}
                        </div>
                        <div className="mt-1 text-xs text-slate-400 flex flex-wrap items-center gap-x-2">
                          <span style={{ color: SUBJECT_COLORS[pack.subject] }}>{pack.subject}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">{pack.flashcards.length} cards</span>
                          {pack.sourceType === 'youtube' && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-rose-300">YouTube</span>
                            </>
                          )}
                          {pack.sourceType === 'audio' && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-violet-300">Audio</span>
                            </>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteNotePack(pack.id);
                        }}
                        className="min-w-[32px] min-h-[32px] flex items-center justify-center rounded-lg text-slate-500 hover:text-rose-400 shrink-0"
                        aria-label="Delete note pack"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </aside>

        {/* Active Pack Content Viewer */}
        <section className="lg:col-span-9 rounded-2xl bg-[#111622] border border-[#1E2638] p-5 sm:p-6 print-only-container">
          {!activePack ? (
            <div className="py-16 text-center space-y-3 no-print">
              <BookOpen className="w-8 h-8 text-slate-500 mx-auto" />
              <p className="text-sm text-slate-400">
                Submit a YouTube lecture link, handwritten note photo, PDF, or pasted notes to generate all 3 JEE study outputs.
              </p>
            </div>
          ) : (
            <div className="space-y-6">
              {/* Pack Title + Quick Action (Hidden on Print) */}
              <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-[#1E2638] no-print">
                <div className="min-w-0">
                  <div className="text-xs text-slate-400 flex flex-wrap items-center gap-2">
                    <span style={{ color: SUBJECT_COLORS[activePack.subject] }}>{activePack.subject}</span>
                    <span aria-hidden="true">·</span>
                    <span>{activePack.formulas.length} Formulas</span>
                    <span aria-hidden="true">·</span>
                    <span>{handwrittenPages.length} Short Note Pages</span>
                    <span aria-hidden="true">·</span>
                    <span>{activePack.flashcards.length} Flashcards</span>
                    {activePack.youtubeUrl && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-rose-300">YouTube Source</span>
                      </>
                    )}
                  </div>
                  <h2 className="text-xl font-bold text-white mt-1">{activePack.title}</h2>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {activePack.readAloudSummary && (
                    <button
                      onClick={() => setShowAudioPlayer((v) => !v)}
                      className={`px-3.5 py-2 rounded-xl border text-xs font-medium flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                        showAudioPlayer
                          ? 'bg-amber-500/15 border-amber-500/50 text-amber-200'
                          : 'bg-[#0B0F19] hover:bg-[#192234] border-[#23304A] text-slate-300'
                      }`}
                    >
                      <Volume2 className="w-3.5 h-3.5" />
                      Read Aloud
                    </button>
                  )}
                  <button
                    onClick={() => onLaunchQuizFromNote(activePack)}
                    className="px-3.5 py-2 rounded-xl bg-[#192234] hover:bg-[#23304A] border border-[#2B3750] text-xs font-medium text-amber-300 flex items-center gap-1.5 whitespace-nowrap"
                  >
                    10-Q CBT Quiz
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Optional Collapsible Voice Read-Aloud Bar */}
              {showAudioPlayer && activePack.readAloudSummary && (
                <div className="rounded-xl bg-[#0B0F19] border border-[#1E2638] p-4 space-y-3 no-print">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <button
                        onClick={handleTogglePlayPause}
                        disabled={!speechSupported}
                        className="min-h-[38px] px-4 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 font-semibold text-xs flex items-center gap-1.5"
                      >
                        {isSpeaking && !isPaused ? (
                          <>
                            <Pause className="w-3.5 h-3.5 fill-current" />
                            Pause
                          </>
                        ) : (
                          <>
                            <Play className="w-3.5 h-3.5 fill-current" />
                            {isPaused ? 'Resume' : 'Listen to Revision Summary'}
                          </>
                        )}
                      </button>
                      {isSpeaking && (
                        <button
                          onClick={handleStopSpeech}
                          className="min-h-[38px] px-3 rounded-xl bg-[#192234] border border-[#2B3750] text-xs text-slate-200 flex items-center gap-1"
                        >
                          <Square className="w-3 h-3 fill-current" />
                          Stop
                        </button>
                      )}
                    </div>
                    <div className="flex items-center gap-1">
                      {[0.85, 1.0, 1.25, 1.5].map((rate) => (
                        <button
                          key={rate}
                          onClick={() => {
                            setSpeechRate(rate);
                            if (isSpeaking) speakFromIndex(Math.max(0, activeSentenceIdx));
                          }}
                          className={`px-2 py-1 rounded-md text-[11px] font-mono tabular-nums ${
                            speechRate === rate
                              ? 'bg-amber-500 text-slate-950 font-semibold'
                              : 'bg-[#141B2B] text-slate-300'
                          }`}
                        >
                          {rate}x
                        </button>
                      ))}
                    </div>
                  </div>
                  <p className="text-xs text-slate-300 leading-6">
                    {sentences.map((s, idx) => (
                      <span
                        key={idx}
                        onClick={() => speakFromIndex(idx)}
                        className={`cursor-pointer rounded px-0.5 ${
                          idx === activeSentenceIdx ? 'bg-amber-500/25 text-amber-100' : 'hover:bg-[#161E2E]'
                        }`}
                      >
                        {s}{' '}
                      </span>
                    ))}
                  </p>
                </div>
              )}

              {/* 3 Complete Study Output Mode Tabs */}
              <div className="flex flex-wrap items-center justify-between gap-3 no-print">
                <div className="inline-flex flex-wrap items-center p-1 rounded-xl bg-[#0B0F19] border border-[#1E2638]">
                  <button
                    onClick={() => setActiveTab('detailed')}
                    className={`px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                      activeTab === 'detailed'
                        ? 'bg-amber-500 text-slate-950'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Detailed Proper Notes
                  </button>
                  <button
                    onClick={() => setActiveTab('handwritten')}
                    className={`px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                      activeTab === 'handwritten'
                        ? 'bg-amber-500 text-slate-950'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Handwritten Short Notes ({handwrittenPages.length} Pages)
                  </button>
                  <button
                    onClick={() => setActiveTab('flashcards')}
                    className={`px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                      activeTab === 'flashcards'
                        ? 'bg-amber-500 text-slate-950'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    JEE Flashcards ({masteredCount}/{activePack.flashcards.length})
                  </button>
                </div>

                {activeTab === 'handwritten' && (
                  <button
                    onClick={handlePrintHandwrittenPdf}
                    className="min-h-[40px] px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
                  >
                    <Printer className="w-4 h-4" />
                    Download / Print PDF
                  </button>
                )}
              </div>

              {/* ============================================================ */}
              {/* TAB A — DETAILED PROPER NOTES                                */}
              {/* ============================================================ */}
              {activeTab === 'detailed' && (
                <div className="space-y-6 no-print">
                  {/* Structured Deep Sections */}
                  {activePack.detailedSections && activePack.detailedSections.length > 0 ? (
                    <div className="space-y-5">
                      {activePack.detailedSections.map((sec, sIdx) => (
                        <article
                          key={sIdx}
                          className="rounded-2xl bg-[#0B0F19] border border-[#1B2436] p-5 sm:p-6 space-y-4"
                        >
                          <h3 className="text-base sm:text-lg font-bold text-white">
                            {String(sIdx + 1).padStart(2, '0')}. {sec.heading}
                          </h3>

                          {/* Concepts */}
                          {sec.concepts && sec.concepts.length > 0 && (
                            <ul className="space-y-2 text-sm text-slate-200 leading-relaxed">
                              {sec.concepts.map((c, cIdx) => (
                                <li key={cIdx} className="flex items-start gap-2.5">
                                  <span className="text-amber-400 mt-1 text-xs shrink-0">•</span>
                                  <div>
                                    <MathText text={c} />
                                  </div>
                                </li>
                              ))}
                            </ul>
                          )}

                          {/* Derivations & Mechanisms */}
                          {sec.derivationsOrMechanisms && (
                            <div className="rounded-xl bg-[#111726] border border-[#212D44] p-4 space-y-1.5">
                              <div className="text-xs font-semibold text-sky-300">
                                Derivation / Mechanism
                              </div>
                              <div className="text-sm text-slate-200 leading-relaxed">
                                <MathText text={sec.derivationsOrMechanisms} />
                              </div>
                            </div>
                          )}

                          {/* Exceptions & Edge Cases */}
                          {sec.exceptionsOrEdgeCases && sec.exceptionsOrEdgeCases.length > 0 && (
                            <div className="rounded-xl bg-rose-950/20 border border-rose-500/25 p-4 space-y-1.5">
                              <div className="text-xs font-semibold text-rose-300">
                                Exceptions &amp; Edge Cases
                              </div>
                              <ul className="space-y-1.5 text-xs sm:text-sm text-slate-200 leading-relaxed">
                                {sec.exceptionsOrEdgeCases.map((ex, eIdx) => (
                                  <li key={eIdx}>
                                    <MathText text={ex} />
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}

                          {/* Solved JEE Example */}
                          {sec.solvedExample && sec.solvedExample.problem && (
                            <div className="rounded-xl bg-emerald-950/20 border border-emerald-500/25 p-4 space-y-2">
                              <div className="text-xs font-semibold text-emerald-300">
                                Solved JEE Example
                              </div>
                              <div className="text-sm font-medium text-white leading-relaxed">
                                <MathText text={sec.solvedExample.problem} />
                              </div>
                              <div className="pt-2 border-t border-emerald-500/20 text-xs sm:text-sm text-slate-300 leading-relaxed">
                                <span className="font-semibold text-emerald-200">Solution: </span>
                                <MathText text={sec.solvedExample.solution} />
                              </div>
                            </div>
                          )}
                        </article>
                      ))}
                    </div>
                  ) : (
                    /* Backwards-compatible view for older packs */
                    activePack.summaryBullets.length > 0 && (
                      <div className="space-y-2.5">
                        <h3 className="text-sm font-semibold text-slate-200">Core Concept Takeaways</h3>
                        <ul className="space-y-2 text-sm text-slate-300 leading-relaxed">
                          {activePack.summaryBullets.map((b, i) => (
                            <li key={i} className="flex items-start gap-2.5">
                              <span className="font-mono text-xs text-amber-400 mt-1 shrink-0">
                                {String(i + 1).padStart(2, '0')}.
                              </span>
                              <div>
                                <MathText text={b} />
                              </div>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )
                  )}

                  {/* Master Formula Reference */}
                  {activePack.formulas.length > 0 && (
                    <div className="space-y-3 pt-4 border-t border-[#1A2233]">
                      <h3 className="text-sm font-semibold text-slate-200">Master Formula Reference</h3>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        {activePack.formulas.map((f, idx) => (
                          <div
                            key={idx}
                            className="rounded-xl bg-[#0B0F19] border border-[#1B2436] p-4 space-y-2"
                          >
                            <div className="text-xs font-semibold text-amber-300">{f.name}</div>
                            <div className="py-1 text-slate-100">
                              <MathText text={f.latex} blockLatex />
                            </div>
                            <div className="text-xs text-slate-400 leading-relaxed">
                              <MathText text={f.variables} />
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Top JEE Exam Traps */}
                  {activePack.examTraps.length > 0 && (
                    <div className="space-y-2.5 pt-4 border-t border-[#1A2233]">
                      <h3 className="text-sm font-semibold text-rose-300">High-Alert JEE Traps</h3>
                      <ul className="space-y-2 text-sm text-slate-300 leading-relaxed">
                        {activePack.examTraps.map((trap, i) => (
                          <li key={i} className="rounded-xl bg-rose-950/20 border border-rose-500/20 px-4 py-3">
                            <MathText text={trap} />
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}

              {/* ============================================================ */}
              {/* TAB B — HANDWRITTEN 2–3 PAGES SHORT NOTES (TOPPER NOTEBOOK)  */}
              {/* ============================================================ */}
              {activeTab === 'handwritten' && (
                <div className="space-y-6">
                  <div className="space-y-6">
                    {handwrittenPages.map((page) => (
                      <article
                        key={page.pageNumber}
                        className="notebook-paper notebook-page-sheet rounded-2xl border border-amber-200/40 shadow-2xl overflow-hidden"
                      >
                        {/* Top Notebook Header Strip */}
                        <div className="px-6 sm:pl-16 sm:pr-7 pt-5 pb-3 border-b-2 border-rose-400/40 flex flex-wrap items-baseline justify-between gap-2">
                          <div>
                            <div className="font-handwriting text-xs font-bold text-rose-700 tracking-wide">
                              {activePack.subject} · JEE Topper Short Notes
                            </div>
                            <h3 className="font-handwriting text-2xl sm:text-3xl font-bold text-[#132240] leading-tight mt-0.5">
                              {page.pageTitle}
                            </h3>
                          </div>
                          <div className="font-handwriting text-sm font-bold text-slate-600">
                            Page {page.pageNumber} / {handwrittenPages.length}
                          </div>
                        </div>

                        {/* Notebook Body: Main Lined Column + Handwritten Margin Tips */}
                        <div className="px-6 sm:pl-16 sm:pr-7 py-5 grid grid-cols-1 md:grid-cols-12 gap-6">
                          {/* Main Handwritten Content */}
                          <div className="md:col-span-9 space-y-5">
                            {page.blocks.map((block, bIdx) => (
                              <div key={bIdx} className="space-y-2">
                                <h4 className="font-handwriting text-lg sm:text-xl font-bold text-[#1D3557] underline decoration-amber-400 decoration-2 underline-offset-4">
                                  {bIdx + 1}. {block.topic}
                                </h4>

                                <ul className="space-y-1.5 font-handwriting text-base sm:text-[17px] leading-7 text-[#1B2A4A]">
                                  {block.bullets.map((bullet, i) => (
                                    <li key={i} className="flex items-start gap-2">
                                      <span className="text-rose-600 font-bold shrink-0">→</span>
                                      <div className="min-w-0">
                                        <MathText text={bullet} />
                                      </div>
                                    </li>
                                  ))}
                                </ul>

                                {/* Yellow Highlighted Formula Box */}
                                {block.formulaBoxLatex && (
                                  <div className="mt-2 rounded-xl bg-amber-200/65 border-2 border-amber-500/60 px-4 py-3 text-[#132240]">
                                    <div className="overflow-x-auto">
                                      <MathText text={block.formulaBoxLatex} blockLatex />
                                    </div>
                                    {block.formulaBoxNote && (
                                      <div className="font-handwriting text-sm text-amber-950 mt-1">
                                        ★ <MathText text={block.formulaBoxNote} />
                                      </div>
                                    )}
                                  </div>
                                )}
                              </div>
                            ))}

                            {/* Red/Yellow Ink JEE Trap Callout */}
                            {page.jeeTrapCallout && (
                              <div className="mt-4 rounded-xl bg-rose-50 border-2 border-rose-500/60 px-4 py-3.5 space-y-1">
                                <div className="font-handwriting text-sm font-bold text-rose-700 flex items-center gap-1.5">
                                  <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                                  JEE TRAP ALERT (DON&apos;T LOSE −1 HERE!)
                                </div>
                                <div className="font-handwriting text-base text-rose-950 leading-relaxed">
                                  <MathText text={page.jeeTrapCallout} />
                                </div>
                              </div>
                            )}
                          </div>

                          {/* Handwritten Margin Tips Column */}
                          <aside className="md:col-span-3 md:border-l md:border-dashed md:border-slate-400/50 md:pl-4 space-y-3">
                            <div className="font-handwriting text-sm font-bold text-rose-700 underline decoration-rose-300 underline-offset-2">
                              Margin Quick-Tips
                            </div>
                            <div className="space-y-2.5">
                              {page.marginTips.map((tip, tIdx) => (
                                <div
                                  key={tIdx}
                                  className="rounded-lg bg-amber-100/80 border border-amber-400/60 p-2.5 font-handwriting text-sm leading-snug text-[#1E293B]"
                                >
                                  <span className="font-bold text-rose-700">#{tIdx + 1} </span>
                                  <MathText text={tip} />
                                </div>
                              ))}
                            </div>
                          </aside>
                        </div>
                      </article>
                    ))}
                  </div>
                </div>
              )}

              {/* ============================================================ */}
              {/* TAB C — 20–25 ACTIVE-RECALL JEE FLASHCARDS                   */}
              {/* ============================================================ */}
              {activeTab === 'flashcards' && (
                <div className="space-y-5 no-print">
                  {/* Mastery Bar & Filters */}
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                      <span className="font-mono tabular-nums">
                        {masteredCount} of {activePack.flashcards.length} cards mastered (
                        {activePack.flashcards.length > 0
                          ? Math.round((masteredCount / activePack.flashcards.length) * 100)
                          : 0}
                        %)
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => {
                            setUnmasteredOnly((u) => !u);
                            setCardIndex(0);
                            setIsFlipped(false);
                          }}
                          className={`px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors ${
                            unmasteredOnly
                              ? 'bg-amber-500/15 border-amber-500/50 text-amber-200'
                              : 'bg-[#0B0F19] border-[#1E2638] text-slate-400'
                          }`}
                        >
                          {unmasteredOnly ? 'Unmastered Only' : 'Show All Cards'}
                        </button>
                        <button
                          onClick={() => setShowCardGrid((g) => !g)}
                          className="px-3 py-1.5 rounded-lg bg-[#0B0F19] border border-[#1E2638] text-xs text-slate-300 hover:text-white flex items-center gap-1.5"
                        >
                          <Grid2x2 className="w-3.5 h-3.5" />
                          {showCardGrid ? 'Hide Deck Map' : 'Deck Map'}
                        </button>
                      </div>
                    </div>

                    <div className="h-1.5 rounded-full bg-[#1B2335] overflow-hidden">
                      <div
                        className="h-full bg-emerald-400 transition-all duration-300"
                        style={{
                          width: `${
                            activePack.flashcards.length > 0
                              ? Math.round((masteredCount / activePack.flashcards.length) * 100)
                              : 0
                          }%`,
                        }}
                      />
                    </div>

                    {/* Tag Filter Buttons */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      {cardTags.map((tag) => (
                        <button
                          key={tag}
                          onClick={() => {
                            setCardTagFilter(tag);
                            setCardIndex(0);
                            setIsFlipped(false);
                          }}
                          className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                            cardTagFilter === tag
                              ? 'bg-[#1D273B] text-white border border-slate-600'
                              : 'text-slate-400 hover:text-slate-200 border border-transparent'
                          }`}
                        >
                          {tag}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Quick Jump Deck Map */}
                  {showCardGrid && filteredCards.length > 0 && (
                    <div className="rounded-xl bg-[#0B0F19] border border-[#1E2638] p-4 grid grid-cols-5 sm:grid-cols-9 gap-2">
                      {filteredCards.map((c, idx) => (
                        <button
                          key={c.id}
                          onClick={() => {
                            setCardIndex(idx);
                            setIsFlipped(false);
                          }}
                          className={`h-9 rounded-lg border font-mono text-xs font-semibold transition-colors ${
                            c.mastered
                              ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-200'
                              : 'bg-[#141B2B] border-[#222E44] text-slate-300'
                          } ${idx === safeCardIdx ? 'ring-2 ring-amber-400' : ''}`}
                        >
                          {idx + 1}
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Active Flip Card */}
                  {!currentCard ? (
                    <div className="rounded-2xl bg-[#0B0F19] border border-[#1E2638] p-10 text-center space-y-2">
                      <CheckCircle2 className="w-7 h-7 text-emerald-400 mx-auto" />
                      <p className="text-sm text-slate-200">All cards in this filter are mastered!</p>
                      <button
                        onClick={() => {
                          setCardTagFilter('All');
                          setUnmasteredOnly(false);
                        }}
                        className="text-xs text-amber-300 underline"
                      >
                        Reset flashcard filters
                      </button>
                    </div>
                  ) : (
                    <>
                      <div className="flex items-center justify-between text-xs text-slate-400">
                        <span className="font-mono tabular-nums">
                          Card {safeCardIdx + 1} of {filteredCards.length}
                        </span>
                        <span>
                          {currentCard.tag} · {currentCard.mastered ? 'Mastered' : 'Needs Review'}
                        </span>
                      </div>

                      <div
                        onClick={() => setIsFlipped((f) => !f)}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setIsFlipped((f) => !f);
                          }
                        }}
                        className="min-h-[260px] rounded-2xl bg-[#0B0F19] border border-[#26344F] hover:border-amber-500/50 p-6 sm:p-8 flex flex-col justify-between cursor-pointer transition-colors select-none"
                      >
                        <div className="flex items-center justify-between text-xs text-slate-500">
                          <span>{isFlipped ? 'Answer & Key Formula' : 'Active Recall Prompt'}</span>
                          <span className="flex items-center gap-1 text-amber-400">
                            <RotateCw className="w-3.5 h-3.5" />
                            Tap to flip
                          </span>
                        </div>

                        <div className="my-6 text-base sm:text-lg text-slate-100 leading-relaxed text-center">
                          <MathText text={isFlipped ? currentCard.back : currentCard.front} />
                        </div>

                        <div className="text-center text-xs text-slate-500">
                          {isFlipped
                            ? 'Mark mastered once you can recall this cold in under 5 seconds'
                            : 'Recall the formula, exception, or trick before flipping'}
                        </div>
                      </div>

                      {/* Navigation & Mastery Controls */}
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => {
                              setIsFlipped(false);
                              setCardIndex((safeCardIdx - 1 + filteredCards.length) % filteredCards.length);
                            }}
                            className="min-h-[44px] px-4 rounded-xl bg-[#0B0F19] hover:bg-[#192234] border border-[#1E2638] text-xs font-medium text-slate-200 flex items-center gap-1.5"
                          >
                            <ChevronLeft className="w-4 h-4" />
                            Previous
                          </button>
                          <button
                            onClick={() => {
                              setIsFlipped(false);
                              setCardIndex((safeCardIdx + 1) % filteredCards.length);
                            }}
                            className="min-h-[44px] px-4 rounded-xl bg-[#0B0F19] hover:bg-[#192234] border border-[#1E2638] text-xs font-medium text-slate-200 flex items-center gap-1.5"
                          >
                            Next
                            <ChevronRight className="w-4 h-4" />
                          </button>
                        </div>

                        <button
                          onClick={() => toggleMastered(currentCard.id)}
                          className={`min-h-[44px] px-4 rounded-xl border text-xs font-semibold flex items-center gap-2 transition-colors ${
                            currentCard.mastered
                              ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-300'
                              : 'bg-[#192234] hover:bg-[#23304A] border-[#2B3750] text-slate-200'
                          }`}
                        >
                          <CheckCircle2 className="w-4 h-4" />
                          {currentCard.mastered ? 'Mastered' : 'Mark as Mastered'}
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
