import { describe, expect, it } from "vitest";
import {
  createTrainingState,
  alignWords,
  calculateAccuracy,
  evaluateWordDone,
  finalizeTimedOutError,
  markWordResumed,
  onWordDone,
  swapPosition,
  type ModelCalibration,
  type Position,
  type RecognizedToken
} from "./training";

const calibration: ModelCalibration = {
  confidenceThresholds: { easy: 0.4, normal: 0.65, strict: 0.85 }
};
const first: Position = { id: "s:1", surah: "سورة تجريبية", fromVerse: 1, toVerse: 1 };
const second: Position = { id: "s:2", surah: "سورة تجريبية", fromVerse: 2, toVerse: 2 };
const token = (text: string, confidence = 0.95, settled = true): RecognizedToken => ({
  text,
  confidence,
  settled,
  isFinal: settled,
  startMs: 0,
  endMs: 100
});

describe("word evaluation", () => {
  it("uses the supplied calibration and keeps low-confidence results neutral", () => {
    const judgment = evaluateWordDone("كلمة", [token("كلمة", 0.6)], true, calibration, "normal");
    expect(judgment).toEqual({
      kind: "uncertain",
      reason: "low-confidence"
    });
    expect(evaluateWordDone("كلمة", [token("كلمة")], false, calibration, "easy").kind).toBe("uncertain");
    const result = onWordDone(createTrainingState(1, first), 0, judgment);
    expect(result.playAlert).toBe(false);
    expect(result.state.words[0].status).toBe("uncertain");
  });

  it("does not judge an unsettled empty gap as a deletion", () => {
    expect(evaluateWordDone("كلمة", [], false, calibration, "normal")).toEqual({
      kind: "uncertain",
      reason: "not-settled"
    });
  });

  it("classifies an omitted word only after the word boundary is settled", () => {
    expect(evaluateWordDone("كلمة", [], true, calibration, "normal")).toEqual({
      kind: "error",
      error: "deletion"
    });
  });

  it("uses final tokens, ignores duplicate emissions, and waits for unsettled tokens", () => {
    const duplicate = token("كلمة");
    const finalToken = { ...token("كلمة", 0.95, false), isFinal: true };
    expect(evaluateWordDone("كلمة", [duplicate, duplicate], true, calibration, "normal")).toEqual({
      kind: "correct"
    });
    expect(evaluateWordDone("كلمة", [finalToken], true, calibration, "normal")).toEqual({ kind: "correct" });
    expect(evaluateWordDone("كلمة", [token("كلمة", 0.95, false)], true, calibration, "normal")).toEqual({
      kind: "uncertain",
      reason: "not-settled"
    });
  });

  it("aligns settled tokens within the requested sliding reference window", () => {
    const result = alignWords(["alpha", "beta", "gamma", "delta"], [token("gamma"), token("delta")], 2, 2);
    expect(result).toEqual([
      { operation: "match", referenceIndex: 2, tokenIndex: 0 },
      { operation: "match", referenceIndex: 3, tokenIndex: 1 }
    ]);
  });
});

describe("session word transitions", () => {
  it("keeps a confirmed red error permanent and plays at most one alert per word", () => {
    const initial = createTrainingState(2, first);
    const firstResult = onWordDone(initial, 0, { kind: "error", error: "substitution" }, 100);
    expect(firstResult.playAlert).toBe(true);
    expect(onWordDone(firstResult.state, 0, { kind: "error", error: "substitution" }, 200).playAlert).toBe(false);
    const afterCorrect = onWordDone(firstResult.state, 0, { kind: "correct" }, 300);
    expect(afterCorrect.state.words[0].status).toBe("red-placeholder");
  });

  it("turns an error into permanent red text after the next word completes", () => {
    const error = onWordDone(createTrainingState(2, first), 0, {
      kind: "error",
      error: "substitution"
    }).state;
    const next = onWordDone(error, 1, { kind: "correct" }).state;
    expect(next.words[0].status).toBe("red-text");
  });

  it("finalizes a placeholder only after the configured silence timeout", () => {
    const state = onWordDone(createTrainingState(1, first), 0, {
      kind: "error",
      error: "deletion"
    }, 1000).state;
    expect(finalizeTimedOutError(state, 0, 4999).words[0].status).toBe("red-placeholder");
    expect(finalizeTimedOutError(state, 0, 5000).words[0].status).toBe("red-text");
  });

  it("marks a resumed correct word brown and never converts a red word to brown", () => {
    const state = createTrainingState(2, first);
    expect(markWordResumed(state, 0).words[0].status).toBe("brown-resume");
    const red = onWordDone(state, 1, { kind: "error", error: "insertion" }).state;
    expect(markWordResumed(red, 1).words[1].status).toBe("red-placeholder");
  });
});

describe("position swapping", () => {
  it("archives errors and resets the next position without exceeding the default limit", () => {
    let state = createTrainingState(2, first);
    state = onWordDone(state, 0, { kind: "error", error: "substitution" }).state;
    const result = swapPosition(state, second, 2, "archive", 50);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.archivedPositions[0].errors).toEqual([{ index: 0, kind: "substitution" }]);
    expect(result.state.words.every((word) => word.status === "hidden")).toBe(true);
    expect(result.state.positionSwapCount).toBe(1);
    expect(result.state.alertedWords).toEqual([]);
    expect(result.state.archivedPositions[0].evaluatedCount).toBe(1);
    expect(calculateAccuracy(result.state)).toBe(0);
  });

  it("supports cancellation, blocks repeats and strict-test swaps, and enforces the limit", () => {
    let state = createTrainingState(1, first, { strictTest: true });
    expect(swapPosition(state, second, 1, "archive")).toMatchObject({ ok: false, reason: "strict-test" });

    state = createTrainingState(1, first, { maxPositionSwaps: 0 });
    expect(swapPosition(state, second, 1, "archive")).toMatchObject({ ok: false, reason: "limit" });

    state = createTrainingState(1, first);
    state = onWordDone(state, 0, { kind: "error", error: "deletion" }).state;
    expect(swapPosition(state, second, 1, "cancel")).toMatchObject({ ok: false, reason: "cancelled" });
    const moved = swapPosition(state, second, 1, "archive");
    if (moved.ok) {
      expect(swapPosition(moved.state, first, 1, "archive")).toMatchObject({
        ok: false,
        reason: "already-visited"
      });
    }

    let defaultLimit = createTrainingState(1, first);
    for (let verse = 2; verse <= 4; verse += 1) {
      const next = { ...first, id: `s:${verse}`, fromVerse: verse, toVerse: verse };
      const step = swapPosition(defaultLimit, next, 1, "archive");
      expect(step.ok).toBe(true);
      if (step.ok) defaultLimit = step.state;
    }
    expect(swapPosition(defaultLimit, { ...first, id: "s:5", fromVerse: 5, toVerse: 5 }, 1, "archive")).toMatchObject({
      ok: false,
      reason: "limit"
    });
  });
});
