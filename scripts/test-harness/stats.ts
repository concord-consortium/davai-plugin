import {
  DiscardedAttempt, ExecutionMeta, ExecutionResult, RunResult, StepResult, TranscriptEntry, TurnRecord
} from "./types";

// An unscored step is explored, so it differs from run to run and no statistic counts any of it.
// Results from checks version 1 do not mark it, but only an unscored step has no `completed`.
const isScored = (step: StepResult) => step.scored ?? step.completed !== null;

export function mean(values: number[]): number | null {
  return values.length ? values.reduce((total, value) => total + value, 0) / values.length : null;
}

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

const known = (values: (number | null)[]) => values.filter((value): value is number => value !== null);
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
// A total or mean that would silently leave out an unpriced item is unknown instead.
const allKnown = (values: (number | null)[]) => values.includes(null) ? null : known(values);

const scriptedTurns = (steps: StepResult[]) =>
  steps.flatMap(step => step.turns.filter(turn => turn.kind === "scripted"));

const timing = (turns: TurnRecord[]) => {
  const times = known(turns.map(turn => turn.firstTokenMs));
  return { meanFirstTokenMs: mean(times), medianFirstTokenMs: median(times) };
};

export function summarizeRun(
  run: number, steps: StepResult[], transcript: TranscriptEntry[] = [], flags: string[] = []
): RunResult {
  const scored = steps.filter(isScored);
  const counted = scored.flatMap(step => step.turns);
  const costs = allKnown(counted.map(turn => turn.costUsd));
  const scripted = scriptedTurns(scored);

  return {
    run,
    steps,
    costUsd: costs && sum(costs),
    inputTokens: sum(counted.map(turn => turn.inputTokens)),
    outputTokens: sum(counted.map(turn => turn.outputTokens)),
    ...timing(scripted),
    stepsWithoutTiming: scripted.filter(turn => turn.firstTokenMs === null).length,
    stepsNotGraded: scored.filter(step => step.judgeFailed).length,
    stepsCompleted: scored.filter(step => step.completed).length,
    quality: mean(known(scored.map(step => step.quality))),
    stockReplies: steps.filter(step => step.stockReplyUsed).length,
    flags,
    transcript
  };
}

export function summarizeExecution(
  meta: ExecutionMeta, runs: RunResult[], runsRequested: number, discarded: DiscardedAttempt[] = []
): ExecutionResult {
  const costs = allKnown(runs.map(run => run.costUsd));
  const allSteps = runs.flatMap(run => run.steps);
  const stepNumbers = [...new Set(allSteps.map(step => step.step))].sort((a, b) => a - b);

  return {
    meta,
    runs,
    runsRequested,
    discarded,
    meanCostUsd: costs && mean(costs),
    ...timing(scriptedTurns(allSteps.filter(isScored))),
    stepsWithoutTiming: sum(runs.map(run => run.stepsWithoutTiming)),
    stepsNotGraded: sum(runs.map(run => run.stepsNotGraded)),
    stepsCompleted: mean(runs.map(run => run.stepsCompleted)) ?? 0,
    quality: mean(known(runs.map(run => run.quality))),
    stockReplies: sum(runs.map(run => run.stockReplies)),
    perStep: stepNumbers.map(number => {
      const results = allSteps.filter(step => step.step === number);
      const qualities = known(results.map(step => step.quality));
      return {
        step: number,
        meanQuality: mean(qualities),
        lowestQuality: qualities.length ? Math.min(...qualities) : null,
        runsCompleted: results.filter(step => step.completed).length
      };
    })
  };
}
