import { create } from 'zustand';
import { Interview, Question, Answer, Evaluation } from '../types';

interface InterviewState {
  // Current interview session
  currentInterview: Interview | null;
  currentQuestion: Question | null;
  currentAnswer: string;
  currentEvaluation: Evaluation | null;
  
  // Interview flow
  questions: Question[];
  answers: Map<string, Answer>;
  evaluations: Map<string, Evaluation>;
  
  // UI state
  isRecording: boolean;
  isProcessing: boolean;
  isSpeaking: boolean;
  
  // Actions
  setCurrentInterview: (interview: Interview | null) => void;
  setCurrentQuestion: (question: Question | null) => void;
  setCurrentAnswer: (answer: string) => void;
  setCurrentEvaluation: (evaluation: Evaluation | null) => void;
  addQuestion: (question: Question) => void;
  addAnswer: (questionId: string, answer: Answer) => void;
  addEvaluation: (answerId: string, evaluation: Evaluation) => void;
  setIsRecording: (isRecording: boolean) => void;
  setIsProcessing: (isProcessing: boolean) => void;
  setIsSpeaking: (isSpeaking: boolean) => void;
  resetInterview: () => void;
}

export const useInterviewStore = create<InterviewState>((set) => ({
  // Initial state
  currentInterview: null,
  currentQuestion: null,
  currentAnswer: '',
  currentEvaluation: null,
  questions: [],
  answers: new Map(),
  evaluations: new Map(),
  isRecording: false,
  isProcessing: false,
  isSpeaking: false,

  // Actions
  setCurrentInterview: (interview) => set({ currentInterview: interview }),
  
  setCurrentQuestion: (question) => set({ currentQuestion: question }),
  
  setCurrentAnswer: (answer) => set({ currentAnswer: answer }),
  
  setCurrentEvaluation: (evaluation) => set({ currentEvaluation: evaluation }),
  
  addQuestion: (question) =>
    set((state) => ({
      questions: [...state.questions, question],
    })),
  
  addAnswer: (questionId, answer) =>
    set((state) => {
      const newAnswers = new Map(state.answers);
      newAnswers.set(questionId, answer);
      return { answers: newAnswers };
    }),
  
  addEvaluation: (answerId, evaluation) =>
    set((state) => {
      const newEvaluations = new Map(state.evaluations);
      newEvaluations.set(answerId, evaluation);
      return { evaluations: newEvaluations };
    }),
  
  setIsRecording: (isRecording) => set({ isRecording }),
  
  setIsProcessing: (isProcessing) => set({ isProcessing }),
  
  setIsSpeaking: (isSpeaking) => set({ isSpeaking }),
  
  resetInterview: () =>
    set({
      currentInterview: null,
      currentQuestion: null,
      currentAnswer: '',
      currentEvaluation: null,
      questions: [],
      answers: new Map(),
      evaluations: new Map(),
      isRecording: false,
      isProcessing: false,
      isSpeaking: false,
    }),
}));

// Settings store
interface SettingsState {
  theme: 'light' | 'dark';
  voiceEnabled: boolean;
  selectedVoice: string | null;
  toggleTheme: () => void;
  setVoiceEnabled: (enabled: boolean) => void;
  setSelectedVoice: (voice: string) => void;
}

/**
 * Theme persistence (UI-1). The chosen theme is stored under the `theme` key
 * and re-applied on load. public/theme-init.js applies the same key to <html>
 * before the first paint, so a dark-mode user never sees a light flash; this
 * module re-applies it in case that script did not run. Default stays light.
 * Storage can be unavailable (private mode, blocked cookies): every access is
 * guarded and the app then simply does not remember the choice.
 */
export const THEME_STORAGE_KEY = 'theme';

function readStoredTheme(): 'light' | 'dark' {
  try {
    return window.localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

function applyTheme(theme: 'light' | 'dark'): void {
  if (typeof document !== 'undefined') {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }
}

function storeTheme(theme: 'light' | 'dark'): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Storage unavailable: the theme still applies for this visit.
  }
}

const initialTheme = typeof window !== 'undefined' ? readStoredTheme() : 'light';
applyTheme(initialTheme);

export const useSettingsStore = create<SettingsState>((set) => ({
  theme: initialTheme,
  voiceEnabled: true,
  selectedVoice: null,
  
  toggleTheme: () =>
    set((state) => {
      const newTheme = state.theme === 'light' ? 'dark' : 'light';
      applyTheme(newTheme);
      storeTheme(newTheme);
      return { theme: newTheme };
    }),
  
  setVoiceEnabled: (enabled) => set({ voiceEnabled: enabled }),
  
  setSelectedVoice: (voice) => set({ selectedVoice: voice }),
}));
