import { mean, median, summarizeExecution, summarizeRun } from "./stats";
import { ExecutionMeta, StepResult, TurnKind, TurnRecord } from "./types";

interface TurnOptions { firstTokenMs?: number | null; costUsd?: number | null; }
interface StepOptions extends TurnOptions {
  completed?: boolean | null; quality?: number | null; judgeFailed?: boolean; stock?: TurnOptions; followups?: TurnOptions[];
}

const turn = (kind: TurnKind, { firstTokenMs = 1000, costUsd = 0.01 }: TurnOptions): TurnRecord => ({
  kind, prompt: "p", reply: "r", firstTokenMs, completedMs: null, costUsd, inputTokens: 100, outputTokens: 10,
  modelCalls: 1, toolCalls: [], codapRequests: [], codapResponses: [], datasetSummary: null, graphData: [], backendAnswered: true, errored: false, timedOut: false
});

const step = (n: number, options: StepOptions): StepResult => {
  const { completed = true, quality = 4, judgeFailed = false, stock, followups = [] } = options;
  return {
    step: n, text: `step ${n}`, scored: n !== 15,
    turns: [turn("scripted", options), ...(stock ? [turn("stock", stock)] : []), ...followups.map(f => turn("followup", f))],
    stockReplyUsed: !!stock, completed, quality, judge: null, judgeReason: "", judgeFailed
  };
};

const meta: ExecutionMeta = {
  id: "x", startedAt: "t", model: "m", effort: "low", pluginUrl: "u", backend: "staging", imageTag: "tag",
  instructionsSource: "working tree", instructionsHash: "h", judgeModel: "j", rubricVersion: 1, checksVersion: 1
};

it("takes mean and median, and null for nothing", () => {
  expect(mean([1, 2, 6])).toBe(3); expect(median([5, 1, 3])).toBe(3); expect(median([1, 2, 3, 10])).toBe(2.5);
  expect(mean([])).toBeNull(); expect(median([])).toBeNull();
});

it("leaves the unscored step out of cost, tokens and timing, first reply included", () => {
  const run = summarizeRun(1, [
    step(1, { firstTokenMs: 1000, costUsd: 0.01, completed: true, quality: 5 }),
    step(2, { firstTokenMs: 3000, costUsd: 0.02, completed: false, quality: 2 }),
    step(15, { firstTokenMs: 8000, costUsd: 0.03, completed: null, quality: null, followups: [{ firstTokenMs: 9000, costUsd: 0.5 }, { firstTokenMs: 9000, costUsd: 0.5 }] }),
  ]);
  expect(run).toMatchObject({ meanFirstTokenMs: 2000, medianFirstTokenMs: 2000, stepsCompleted: 1, quality: 3.5, stepsWithoutTiming: 0 });
  expect(run.costUsd).toBeCloseTo(0.03);
  expect(run).toMatchObject({ inputTokens: 200, outputTokens: 20 });
  // Pooled over the scored replies only.
  expect(summarizeExecution(meta, [run, run], 2)).toMatchObject({ meanFirstTokenMs: 2000, medianFirstTokenMs: 2000 });
});

it("is not unpriced or untimed because of the unscored step", () => {
  const run = summarizeRun(1, [
    step(1, {}), step(15, { costUsd: null, firstTokenMs: null, completed: null, quality: null })
  ]);
  expect(run).toMatchObject({ costUsd: 0.01, stepsWithoutTiming: 0 });
  expect(summarizeExecution(meta, [run], 1).meanCostUsd).toBe(0.01);
});

it("goes by the step's own mark, not its number, and by completed where the mark is missing", () => {
  const unscored = { ...step(3, { costUsd: 0.5 }), scored: false };
  expect(summarizeRun(1, [step(1, {}), unscored]).costUsd).toBe(0.01);
  const { scored: _, ...unmarked } = step(15, { costUsd: 0.5, completed: null, quality: null });
  expect(summarizeRun(1, [step(1, {}), unmarked as StepResult]).costUsd).toBe(0.01);
});

it("counts a stock reply's cost but times only the first reply", () => {
  const run = summarizeRun(1, [step(6, { firstTokenMs: 1000, costUsd: 0.01, completed: true, quality: 4, stock: { firstTokenMs: 8000, costUsd: 0.02 } })]);
  expect(run.meanFirstTokenMs).toBe(1000);
  expect(run.costUsd).toBeCloseTo(0.03);
  expect(run).toMatchObject({ stockReplies: 1, inputTokens: 200, outputTokens: 20 });
});

it("leaves a step with no timing out of the timing numbers and counts it", () => {
  const run = summarizeRun(1, [step(1, { firstTokenMs: 1000 }), step(2, { firstTokenMs: null })]);
  expect(run).toMatchObject({ meanFirstTokenMs: 1000, stepsWithoutTiming: 1 });
});

it("reports cost as unknown for the run when any counted turn has no price", () => {
  expect(summarizeRun(1, [step(1, { costUsd: 0.01 }), step(2, { costUsd: null })]).costUsd).toBeNull();
});

it("counts the scored steps the judge failed on, per run and over all runs", () => {
  const ungraded = { quality: null, judgeFailed: true };
  const a = summarizeRun(1, [step(1, ungraded), step(2, ungraded), step(3, { quality: 5 }), step(15, ungraded)]);
  const b = summarizeRun(2, [step(1, ungraded), step(2, {})]);
  expect(a).toMatchObject({ stepsNotGraded: 2, quality: 5 });
  expect(b.stepsNotGraded).toBe(1);
  expect(summarizeExecution(meta, [a, b], 2).stepsNotGraded).toBe(3);
});

it("carries a run's flags and the discarded attempts into the results", () => {
  const run = summarizeRun(2, [step(1, {})], [], ["kept"]);
  expect(run.flags).toEqual(["kept"]);
  const discarded = [{ run: 1, reason: "The page crashed" }];
  expect(summarizeExecution(meta, [run], 2, discarded)).toMatchObject({ discarded, runsRequested: 2 });
});

it("adds up untimed steps and stock replies over the runs", () => {
  const a = summarizeRun(1, [step(1, { firstTokenMs: null, stock: {} }), step(2, { firstTokenMs: null })]);
  const b = summarizeRun(2, [step(1, { firstTokenMs: null, stock: {} }), step(2, { stock: {} })]);
  expect(summarizeExecution(meta, [a, b], 2)).toMatchObject({ stepsWithoutTiming: 3, stockReplies: 3 });
});

it("reports the mean cost as unknown when one run is unpriced", () => {
  const priced = summarizeRun(1, [step(1, {})]);
  const unpriced = summarizeRun(2, [step(1, { costUsd: null })]);
  expect(summarizeExecution(meta, [priced, unpriced], 2).meanCostUsd).toBeNull();
});

it("combines runs: mean cost, pooled timing, per-step mean and lowest", () => {
  const a = summarizeRun(1, [step(1, { firstTokenMs: 1000, costUsd: 0.10, completed: true, quality: 5 })]);
  const b = summarizeRun(2, [step(1, { firstTokenMs: 2000, costUsd: 0.20, completed: false, quality: 3 })]);
  const c = summarizeRun(3, [step(1, { firstTokenMs: 9000, costUsd: 0.30, completed: true, quality: 4 })]);
  const result = summarizeExecution(meta, [a, b, c], 3);
  expect(result.meanCostUsd).toBeCloseTo(0.2);
  expect(result).toMatchObject({ meanFirstTokenMs: 4000, medianFirstTokenMs: 2000, quality: 4 });
  expect(result.stepsCompleted).toBeCloseTo(2 / 3);
  expect(result.perStep[0]).toEqual({ step: 1, meanQuality: 4, lowestQuality: 3, runsCompleted: 2 });
});
