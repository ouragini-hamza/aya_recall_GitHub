export type Strictness = "easy" | "normal" | "strict";
export type PlaceholderStyle = "line" | "block";
export type WordStatus =
  | "hidden"
  | "current"
  | "correct"
  | "red-placeholder"
  | "red-text"
  | "brown-resume"
  | "uncertain";
export type ErrorKind = "substitution" | "deletion" | "insertion";
export type Judgment =
  | { kind: "correct" }
  | { kind: "error"; error: ErrorKind; spoken?: string }
  | { kind: "uncertain"; reason: "low-confidence" | "not-settled" | "no-token" };

export interface RecognizedToken {
  text: string;
  startMs: number;
  endMs: number;
  confidence: number;
  settled: boolean;
  isFinal: boolean;
}

export interface ModelCalibration {
  confidenceThresholds: Record<Strictness, number>;
}

export interface QuranLabRecognizerPort {
  subscribe(listener: (tokens: readonly RecognizedToken[]) => void): () => void;
  start(): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  stop(): Promise<void>;
}

export interface ReferenceProvider {
  getWords(surah: string, fromVerse: number, toVerse: number): Promise<readonly string[]>;
}

export interface Position {
  id: string;
  surah: string;
  fromVerse: number;
  toVerse: number;
}

export interface WordRecord {
  status: WordStatus;
  error?: ErrorKind;
  spoken?: string;
  changedAt?: number;
}

export interface ArchivedPosition {
  position: Position;
  errors: Array<{ index: number; kind: ErrorKind }>;
  correctCount: number;
  evaluatedCount: number;
  archivedAt: number;
}

export interface TrainingState {
  words: WordRecord[];
  currentPosition: Position;
  visitedPositions: string[];
  archivedPositions: ArchivedPosition[];
  alertedWords: number[];
  positionSwapCount: number;
  maxPositionSwaps: number;
  strictTest: boolean;
  muted: boolean;
  paused: boolean;
  rememberPositionDecision: boolean;
}

export interface EvaluationResult {
  state: TrainingState;
  playAlert: boolean;
}

export type AlignmentOperation = "match" | "substitution" | "deletion" | "insertion";

export interface AlignmentStep {
  operation: AlignmentOperation;
  referenceIndex: number | null;
  tokenIndex: number | null;
}

export type PositionSwapResult =
  | { ok: true; state: TrainingState }
  | {
      ok: false;
      reason: "strict-test" | "limit" | "same-position" | "already-visited" | "cancelled";
    };

const PERMANENT_STATUSES = new Set<WordStatus>(["red-placeholder", "red-text", "brown-resume"]);

function normalized(value: string): string {
  return value.normalize("NFC").replace(/[ًٌٍَُِّْـٰۣٓۖۗۚۛۜ۟۠ۡۢۤۥۦۧۨ۩۪ۭ۫۬ٱ]/gu, "").replace(/[.,،؛:!?؟()[\]{}"'«»]/gu, "").trim();
}

function settledTokens(tokens: readonly RecognizedToken[]): RecognizedToken[] {
  const seen = new Set<string>();
  return tokens.filter((token) => {
    if (!token.settled && !token.isFinal) return false;
    const signature = `${normalized(token.text)}:${token.startMs}:${token.endMs}`;
    if (seen.has(signature)) return false;
    seen.add(signature);
    return true;
  });
}

export function getConfidenceThreshold(
  calibration: ModelCalibration,
  strictness: Strictness
): number {
  return calibration.confidenceThresholds[strictness];
}

export function evaluateWordDone(
  referenceWord: string,
  observedTokens: readonly RecognizedToken[],
  settled: boolean,
  calibration: ModelCalibration,
  strictness: Strictness
): Judgment {
  if (!settled) return { kind: "uncertain", reason: "not-settled" };
  if (observedTokens.some((token) => !token.settled && !token.isFinal)) {
    return { kind: "uncertain", reason: "not-settled" };
  }
  const stable = settledTokens(observedTokens);
  if (stable.length === 0) return { kind: "error", error: "deletion" };

  const threshold = getConfidenceThreshold(calibration, strictness);
  if (stable.some((token) => token.confidence < threshold)) {
    return { kind: "uncertain", reason: "low-confidence" };
  }

  const spoken = stable.map((token) => token.text).join(" ");
  const expected = normalized(referenceWord);
  const actual = stable.map((token) => normalized(token.text));
  if (actual.length === 1 && actual[0] === expected) return { kind: "correct" };

  if (actual.length > 1 && actual.some((token) => token === expected)) {
    return { kind: "error", error: "insertion", spoken };
  }
  return { kind: "error", error: "substitution", spoken };
}

export function alignWords(
  referenceWords: readonly string[],
  tokens: readonly RecognizedToken[],
  cursor: number,
  windowSize = 8
): AlignmentStep[] {
  const stableTokens = settledTokens(tokens);
  const start = Math.max(0, cursor);
  const end = Math.min(referenceWords.length, start + Math.max(1, windowSize));
  const referenceWindow = referenceWords.slice(start, end);
  const rows = referenceWindow.length + 1;
  const columns = stableTokens.length + 1;
  const cost = Array.from({ length: rows }, () => new Array<number>(columns).fill(0));
  const back = Array.from({ length: rows }, () => new Array<AlignmentOperation>(columns).fill("match"));

  for (let row = 1; row < rows; row += 1) {
    cost[row][0] = row;
    back[row][0] = "deletion";
  }
  for (let column = 1; column < columns; column += 1) {
    cost[0][column] = column;
    back[0][column] = "insertion";
  }

  for (let row = 1; row < rows; row += 1) {
    for (let column = 1; column < columns; column += 1) {
      const same = normalized(referenceWindow[row - 1]) === normalized(stableTokens[column - 1].text);
      const diagonal = cost[row - 1][column - 1] + (same ? 0 : 1);
      const deletion = cost[row - 1][column] + 1;
      const insertion = cost[row][column - 1] + 1;
      const minimum = Math.min(diagonal, deletion, insertion);
      cost[row][column] = minimum;
      back[row][column] =
        minimum === diagonal ? (same ? "match" : "substitution") : minimum === deletion ? "deletion" : "insertion";
    }
  }

  const result: AlignmentStep[] = [];
  let row = referenceWindow.length;
  let column = stableTokens.length;
  while (row > 0 || column > 0) {
    const operation = back[row][column];
    if (row > 0 && column > 0 && (operation === "match" || operation === "substitution")) {
      result.push({ operation, referenceIndex: start + row - 1, tokenIndex: column - 1 });
      row -= 1;
      column -= 1;
    } else if (row > 0 && (column === 0 || operation === "deletion")) {
      result.push({ operation: "deletion", referenceIndex: start + row - 1, tokenIndex: null });
      row -= 1;
    } else {
      result.push({ operation: "insertion", referenceIndex: null, tokenIndex: column - 1 });
      column -= 1;
    }
  }
  return result.reverse();
}

export function createTrainingState(
  wordCount: number,
  position: Position,
  options: {
    muted?: boolean;
    strictTest?: boolean;
    maxPositionSwaps?: number;
    rememberPositionDecision?: boolean;
  } = {}
): TrainingState {
  return {
    words: Array.from({ length: wordCount }, () => ({ status: "hidden" })),
    currentPosition: position,
    visitedPositions: [position.id],
    archivedPositions: [],
    alertedWords: [],
    positionSwapCount: 0,
    maxPositionSwaps: options.maxPositionSwaps ?? 3,
    strictTest: options.strictTest ?? false,
    muted: options.muted ?? false,
    paused: false,
    rememberPositionDecision: options.rememberPositionDecision ?? false
  };
}

export function setWordCurrent(state: TrainingState, index: number): TrainingState {
  if (index < 0 || index >= state.words.length) return state;
  const words = state.words.map((word, wordIndex) => {
    if (wordIndex !== index || PERMANENT_STATUSES.has(word.status)) return word;
    return { ...word, status: "current" as const };
  });
  return { ...state, words };
}

export function onWordDone(
  state: TrainingState,
  index: number,
  judgment: Judgment,
  now = Date.now()
): EvaluationResult {
  if (index < 0 || index >= state.words.length) return { state, playAlert: false };
  const words = state.words.map((word, wordIndex) => {
    if (wordIndex < index && word.status === "red-placeholder") {
      return { ...word, status: "red-text" as const };
    }
    return word;
  });
  const existing = words[index];
  if (PERMANENT_STATUSES.has(existing.status)) {
    return { state: { ...state, words }, playAlert: false };
  }

  if (judgment.kind === "uncertain") {
    words[index] = { ...existing, status: "uncertain", changedAt: now };
    return { state: { ...state, words }, playAlert: false };
  }
  if (judgment.kind === "correct") {
    words[index] = { ...existing, status: "correct", changedAt: now };
    return { state: { ...state, words }, playAlert: false };
  }

  const alreadyAlerted = state.alertedWords.includes(index);
  words[index] = {
    ...existing,
    status: "red-placeholder",
    error: judgment.error,
    spoken: judgment.spoken,
    changedAt: now
  };
  return {
    state: {
      ...state,
      words,
      alertedWords: alreadyAlerted ? state.alertedWords : [...state.alertedWords, index]
    },
    playAlert: !alreadyAlerted && !state.muted
  };
}

export function finalizeTimedOutError(
  state: TrainingState,
  index: number,
  now: number,
  timeoutMs = 4000
): TrainingState {
  const word = state.words[index];
  if (!word || word.status !== "red-placeholder" || word.changedAt === undefined) return state;
  if (now - word.changedAt < timeoutMs) return state;
  const words = [...state.words];
  words[index] = { ...word, status: "red-text" };
  return { ...state, words };
}

export function markWordResumed(state: TrainingState, index: number, now = Date.now()): TrainingState {
  if (index < 0 || index >= state.words.length) return state;
  const word = state.words[index];
  if (word.status === "red-placeholder" || word.status === "red-text") return state;
  const words = [...state.words];
  words[index] = { status: "brown-resume", changedAt: now };
  return { ...state, words };
}

export function swapPosition(
  state: TrainingState,
  position: Position,
  wordCount: number,
  policy: "archive" | "cancel",
  now = Date.now()
): PositionSwapResult {
  if (state.strictTest) return { ok: false, reason: "strict-test" };
  if (state.positionSwapCount >= state.maxPositionSwaps) return { ok: false, reason: "limit" };
  if (position.id === state.currentPosition.id) return { ok: false, reason: "same-position" };
  if (state.visitedPositions.includes(position.id)) return { ok: false, reason: "already-visited" };

  const errors = state.words.flatMap((word, index) =>
    (word.status === "red-placeholder" || word.status === "red-text") && word.error
      ? [{ index, kind: word.error }]
      : []
  );
  if (errors.length > 0 && policy === "cancel") return { ok: false, reason: "cancelled" };

  const correctCount = state.words.filter((word) => word.status === "correct").length;
  const archivedPositions = [
    ...state.archivedPositions,
    {
      position: state.currentPosition,
      errors,
      correctCount,
      evaluatedCount: correctCount + errors.length,
      archivedAt: now
    }
  ];
  return {
    ok: true,
    state: {
      ...state,
      words: Array.from({ length: wordCount }, () => ({ status: "hidden" })),
      currentPosition: position,
      visitedPositions: [...state.visitedPositions, position.id],
      archivedPositions,
      alertedWords: [],
      positionSwapCount: state.positionSwapCount + 1,
      paused: false
    }
  };
}

export function countErrors(state: TrainingState): number {
  return state.words.filter((word) => word.status === "red-placeholder" || word.status === "red-text").length;
}

export function countResumed(state: TrainingState): number {
  return state.words.filter((word) => word.status === "brown-resume").length;
}

export function calculateAccuracy(state: TrainingState): number {
  const currentCorrect = state.words.filter((word) => word.status === "correct").length;
  const currentErrors = countErrors(state);
  const archivedCorrect = state.archivedPositions.reduce((sum, item) => sum + item.correctCount, 0);
  const archivedEvaluated = state.archivedPositions.reduce((sum, item) => sum + item.evaluatedCount, 0);
  const totalEvaluated = archivedEvaluated + currentCorrect + currentErrors;
  return totalEvaluated === 0 ? 0 : Math.round(((archivedCorrect + currentCorrect) / totalEvaluated) * 100);
}
