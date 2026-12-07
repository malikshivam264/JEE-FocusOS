export type Subject =
  | 'Physics'
  | 'Physical Chem'
  | 'Organic Chem'
  | 'Inorganic Chem'
  | 'Maths';

export const SUBJECTS: Subject[] = [
  'Physics',
  'Physical Chem',
  'Organic Chem',
  'Inorganic Chem',
  'Maths',
];

export const SUBJECT_COLORS: Record<Subject, string> = {
  Physics: '#38BDF8',
  'Physical Chem': '#A78BFA',
  'Organic Chem': '#34D399',
  'Inorganic Chem': '#FBBF24',
  Maths: '#FB7185',
};

export const SUBJECT_SHORT: Record<Subject, string> = {
  Physics: 'PHY',
  'Physical Chem': 'PC',
  'Organic Chem': 'OC',
  'Inorganic Chem': 'IOC',
  Maths: 'MATH',
};

export type TaskType = 'Lecture' | 'DPP' | 'PYQs' | 'Revision' | 'Mock Test';
export const TASK_TYPES: TaskType[] = ['Lecture', 'DPP', 'PYQs', 'Revision', 'Mock Test'];

export type Priority = 'High' | 'Medium' | 'Low';
export const PRIORITIES: Priority[] = ['High', 'Medium', 'Low'];

export type WorkspaceId = 'focus' | 'planner' | 'studio' | 'cbt' | 'profile';

export interface StudySession {
  id: string;
  date: string; // YYYY-MM-DD
  subject: Subject;
  durationMinutes: number;
  mode: 'pomodoro' | 'stopwatch' | 'manual';
  distractions: number;
  completedAt: string; // ISO
  label?: string;
}

export interface StudyTask {
  id: string;
  title: string;
  subject: Subject;
  type: TaskType;
  priority: Priority;
  estimatedMinutes: number;
  completed: boolean;
  scheduledDate: string; // YYYY-MM-DD — tasks with date < today and !completed roll over to Backlog
  isBacklogPinned?: boolean;
  focusTip?: string;
  createdAt: string;
}

export interface RoadmapTopic {
  id: string;
  subject: Subject;
  chapter: string;
  weightageLabel: string;
  targetPractice: string;
  taskType: TaskType;
  keyFormula: string;
  completed: boolean;
}

export interface RoadmapWeek {
  weekNumber: number;
  label: string;
  phase: string;
  goal: string;
  topics: RoadmapTopic[];
}

export interface HighWeightageChapter {
  id: string;
  subject: Subject;
  chapter: string;
  weightage: string;
  roiTier: 'Must Master' | 'High ROI' | 'Score Booster';
  keySubtopics: string;
  status: 'Not Started' | 'In Progress' | 'Mastered';
}

export interface SyllabusRoadmap {
  id: string;
  gradeLevel: 'Class 11' | 'Class 12' | 'Dropper / Repeater';
  targetExamType: string;
  targetExamDate: string; // YYYY-MM-DD
  dailyHours: number;
  roadmapTitle: string;
  strategySummary: string;
  daysRemaining: number;
  highWeightageChapters: HighWeightageChapter[];
  weeks: RoadmapWeek[];
  createdAt: string;
}

export interface FormulaItem {
  name: string;
  latex: string;
  variables: string;
}

export interface DetailedSolvedExample {
  problem: string;
  solution: string;
}

export interface DetailedNoteSection {
  heading: string;
  concepts: string[];
  derivationsOrMechanisms: string;
  exceptionsOrEdgeCases: string[];
  solvedExample?: DetailedSolvedExample;
}

export interface HandwrittenPageBlock {
  topic: string;
  bullets: string[];
  formulaBoxLatex?: string;
  formulaBoxNote?: string;
}

export interface HandwrittenPage {
  pageNumber: number;
  pageTitle: string;
  marginTips: string[];
  blocks: HandwrittenPageBlock[];
  jeeTrapCallout: string;
}

export interface FlashcardItem {
  id: string;
  front: string;
  back: string;
  tag: string;
  mastered: boolean;
}

export interface NotePack {
  id: string;
  title: string;
  subject: Subject;
  createdAt: string;
  sourceType?: 'text' | 'photo' | 'pdf' | 'youtube' | 'audio';
  youtubeUrl?: string;
  youtubeTitle?: string;
  audioFileName?: string;
  summaryBullets: string[];
  formulas: FormulaItem[];
  examTraps: string[];
  detailedSections?: DetailedNoteSection[];
  handwrittenPages?: HandwrittenPage[];
  flashcards: FlashcardItem[];
  readAloudSummary: string;
  rawSourceSnippet?: string;
}

export interface QuizQuestion {
  id: string;
  type: 'single_choice' | 'numerical';
  questionText: string;
  options: string[];
  correctOptionIndex: number; // 0-3 or -1 for numerical
  numericalAnswer: string;
  solution: string;
  conceptTag: string;
  subject: Subject;
  chapter: string;
}

export interface MistakeItem {
  id: string;
  question: QuizQuestion;
  userAnswer: string;
  reason: 'Wrong' | 'Skipped';
  savedAt: string;
  resolved: boolean;
  attempts: number;
}

export interface MockHistoryItem {
  id: string;
  quizTitle: string;
  subject: Subject;
  chapter: string;
  score: number;
  maxScore: number;
  correct: number;
  incorrect: number;
  skipped: number;
  timeTakenSeconds: number;
  completedAt: string;
}

export interface DoubtSolution {
  id: string;
  subject: Subject;
  chapter: string;
  language: 'hinglish' | 'english';
  transcribedQuestion: string;
  keyConcept: string;
  steps: { title: string; explanation: string }[];
  finalAnswer: string;
  shortcutTip: string;
  createdAt: string;
}

export type AuthMethod = 'email' | 'phone';

export const DEFAULT_LECTURE_API_URL = 'https://jee-lecture-api.onrender.com';

export interface StudentProfile {
  id: string; // isolated storage key derived from unique email or +91 phone
  authMethod: AuthMethod;
  identifier: string; // normalized lowercase email OR "+91XXXXXXXXXX"
  email?: string;
  phone?: string; // 10-digit Indian mobile number
  name: string;
  targetExam: string; // e.g. "JEE 2027", "JEE 2028"
  targetGoal: string; // e.g. "99.5+ %ile / AIR < 1500"
  dailyTargetHours: number;
  pinHash: string;
  lectureApiUrl?: string;
  createdAt: string;
}

export interface FocusOSData {
  version: number;
  dailyTargetHours: number;
  sessions: StudySession[];
  tasks: StudyTask[];
  roadmap: SyllabusRoadmap | null;
  notePacks: NotePack[];
  mistakes: MistakeItem[];
  mockHistory: MockHistoryItem[];
  doubts: DoubtSolution[];
}

export interface ProfileBackupPayload {
  format: 'jee-focusos-account-backup' | 'jee-focusos-profile-backup';
  version: number;
  exportedAt: string;
  profile: Omit<StudentProfile, 'pinHash'>;
  data: FocusOSData;
}

export function normalizeSubject(input?: string): Subject {
  if (!input) return 'Physics';
  const lower = input.toLowerCase();
  if (lower.includes('physic') && !lower.includes('chem')) return 'Physics';
  if (lower.includes('physical')) return 'Physical Chem';
  if (lower.includes('organic') && !lower.includes('inorganic')) return 'Organic Chem';
  if (lower.includes('inorganic')) return 'Inorganic Chem';
  if (lower.includes('math')) return 'Maths';
  if (lower.includes('chem')) return 'Physical Chem';
  return 'Physics';
}

export function normalizeTaskType(input?: string): TaskType {
  if (!input) return 'PYQs';
  const lower = input.toLowerCase();
  if (lower.includes('lect')) return 'Lecture';
  if (lower.includes('dpp')) return 'DPP';
  if (lower.includes('pyq')) return 'PYQs';
  if (lower.includes('mock') || lower.includes('test')) return 'Mock Test';
  return 'Revision';
}

export function normalizePriority(input?: string): Priority {
  if (!input) return 'Medium';
  const lower = input.toLowerCase();
  if (lower.includes('high')) return 'High';
  if (lower.includes('low')) return 'Low';
  return 'Medium';
}
