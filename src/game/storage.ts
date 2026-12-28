import { PALETTE_COLORS } from './palette';

export const SAVE_STORAGE_KEY = 'ev_talk_and_trace_cat_save_v1';

export interface WhiskersSaveState {
  version: 1;
  completedLetters: string[];
  completedShapes: string[];
  stars: number;
  tickets: number;
  echoEnabled: boolean;
  selectedColorId: string;
  soundEnabled: boolean;
}

export function createDefaultSaveState(): WhiskersSaveState {
  return {
    version: 1,
    completedLetters: [],
    completedShapes: [],
    stars: 0,
    tickets: 0,
    echoEnabled: true,
    selectedColorId: PALETTE_COLORS[0].id,
    soundEnabled: true,
  };
}

function sanitizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function sanitizeNonNegativeInt(value: unknown, fallback = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.floor(value));
}

export function loadSaveState(): WhiskersSaveState {
  const defaults = createDefaultSaveState();
  if (typeof window === 'undefined' || !window.localStorage) {
    return defaults;
  }
  try {
    const raw = window.localStorage.getItem(SAVE_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<WhiskersSaveState> | null;
    if (!parsed || typeof parsed !== 'object') return defaults;

    const validColor = PALETTE_COLORS.some(
      (c) => c.id === parsed.selectedColorId
    )
      ? (parsed.selectedColorId as string)
      : defaults.selectedColorId;

    return {
      version: 1,
      completedLetters: sanitizeStringArray(parsed.completedLetters),
      completedShapes: sanitizeStringArray(parsed.completedShapes),
      stars: sanitizeNonNegativeInt(parsed.stars, 0),
      tickets: sanitizeNonNegativeInt(parsed.tickets, 0),
      echoEnabled:
        typeof parsed.echoEnabled === 'boolean'
          ? parsed.echoEnabled
          : defaults.echoEnabled,
      selectedColorId: validColor,
      soundEnabled:
        typeof parsed.soundEnabled === 'boolean'
          ? parsed.soundEnabled
          : defaults.soundEnabled,
    };
  } catch {
    return defaults;
  }
}

export function saveState(state: WhiskersSaveState): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(SAVE_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota / private mode errors
  }
}

export function updateSaveState(
  patch: Partial<Omit<WhiskersSaveState, 'version'>>
): WhiskersSaveState {
  const current = loadSaveState();
  const next: WhiskersSaveState = {
    ...current,
    ...patch,
    version: 1,
  };
  saveState(next);
  return next;
}

export function resetSaveState(): WhiskersSaveState {
  const fresh = createDefaultSaveState();
  saveState(fresh);
  return fresh;
}
