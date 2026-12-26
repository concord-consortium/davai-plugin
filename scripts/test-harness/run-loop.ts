// Runs the scripted conversation: sends each step through a DavaiSession, records the turns, and
// checks and judges what came back.
import { CodapState, readCodapState } from "./codap-state";
import { InstructionSet, instructionsForStep } from "./instructions";
import { askedInsteadOfActing, evidenceFromTurns, judgeStep, ModelClient, studentFollowup } from "./judge";
import { summarizeRun } from "./stats";
import { kMaxFollowups, kStockReply, StepDefinition, steps } from "./steps";
import { turnFromEntries } from "./transcript";
import {
  DavaiSession, DiscardedAttempt, RunResult, SessionLostError, StepResult, TimeoutError, TurnKind, TurnRecord
} from "./types";

export interface RunDeps {
  openSession(): Promise<DavaiSession>;
  client: ModelClient;
  instructions: InstructionSet;
  log(line: string): void;
}

async function sendTurn(session: DavaiSession, kind: TurnKind, prompt: string): Promise<TurnRecord> {
  const start = (await session.messages()).length;
  let timedOut = false;
  try {
    await session.send(prompt);
  } catch (error) {
    if (!(error instanceof TimeoutError)) throw error;
    timedOut = true;
  }
  return turnFromEntries(kind, prompt, (await session.messages()).slice(start), timedOut);
}

const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);

async function codapState(session: DavaiSession): Promise<CodapState> {
  try {
    return await readCodapState(session);
  } catch (error) {
    // Without CODAP's state the step cannot be checked, so the run cannot be used.
    if (error instanceof SessionLostError) throw error;
    throw new SessionLostError(`Could not read CODAP's state: ${messageOf(error)}`);
  }
}

const failed = (turn: TurnRecord) => turn.errored || turn.timedOut;

// This many unanswered steps in a row is taken for an outage rather than DAVAI's own failures.
const kMaxUnansweredInARow = 3;
const kOutage = "three steps in a row failed with no answer from the backend";

// A step that failed after the model answered, or that ran out of time, is DAVAI's failure.
const unanswered = (turns: TurnRecord[]) => {
  const last = turns[turns.length - 1];
  return last.errored && !last.timedOut && !turns.some(turn => turn.backendAnswered);
};

async function converse(
  session: DavaiSession, step: StepDefinition, client: ModelClient, before: CodapState, first: CodapState,
  log: (line: string) => void
) {
  const turns = [await sendTurn(session, "scripted", step.text)];
  let stockReplyUsed = false;
  let after: CodapState;

  if (step.scored) {
    after = await codapState(session);
    // A completed step needs no answer: a question its reply ends with only offers what to do next.
    // Where any reply completes the step, that says nothing about the question, so the helper decides.
    const mayNeedAnswer = step.repliedIsEnough || !step.completed({ turns, before, after, first });
    if (!failed(turns[0]) && mayNeedAnswer
        && await askedInsteadOfActing(client, step.text, turns[0].reply,
          reason => log(`could not tell whether DAVAI asked a question (${reason})`))) {
      turns.push(await sendTurn(session, "stock", kStockReply));
      stockReplyUsed = true;
      after = await codapState(session);
    }
  } else {
    // The unscored step is explored instead: a model plays the student for a few more turns.
    while (turns.length <= kMaxFollowups && !failed(turns[turns.length - 1])) {
      const message = await studentFollowup(client, turns.map(({ prompt, reply }) => ({ prompt, reply })),
        reason => log(`could not write the student's follow-up (${reason})`));
      if (message === null) break;
      turns.push(await sendTurn(session, "followup", message));
    }
    after = await codapState(session);
  }

  return { turns, stockReplyUsed, after };
}

const graphTypeOf = (turns: TurnRecord[]): string | null => {
  const data = turns.flatMap(turn => turn.graphData);
  try {
    return JSON.parse(data[data.length - 1]).graphType ?? null;
  } catch {
    return null;
  }
};

type Grade = Pick<StepResult, "quality" | "judge" | "judgeReason" | "judgeFailed">;

async function grade(
  step: StepDefinition, turns: TurnRecord[], earlier: string[], { client, instructions }: RunDeps
): Promise<Grade> {
  const ungraded = { judge: null, judgeReason: "", judgeFailed: false };
  if (!step.scored) return { ...ungraded, quality: null };

  const last = turns[turns.length - 1];
  if (failed(last)) {
    const judgeReason = last.timedOut ? "DAVAI did not reply in time" : "DAVAI returned an error";
    return { ...ungraded, quality: 1, judgeReason };
  }

  const verdict = await judgeStep(
    client, step, turns, instructionsForStep(instructions, step.describes, graphTypeOf(turns)), earlier);
  return { quality: verdict.quality, judge: verdict.answers, judgeReason: verdict.reason, judgeFailed: verdict.failed };
}

/** With `keep`, a run that looks like an outage is scored to its end and flagged, not given up. */
export async function runOnce(run: number, deps: RunDeps, keep = false): Promise<RunResult> {
  const session = await deps.openSession();
  try {
    const results: StepResult[] = [];
    const earlier: string[] = [];
    let first: CodapState | undefined;
    const flags: string[] = [];
    let unansweredInARow = 0;

    for (const step of steps) {
      const before = await codapState(session);
      first ??= before;
      const { turns, stockReplyUsed, after } = await converse(session, step, deps.client, before, first,
        line => deps.log(`Run ${run} step ${step.step}: ${line}`));
      const completed = step.scored ? step.completed({ turns, before, after, first }) : null;
      const graded = await grade(step, turns, [...earlier], deps);
      earlier.push(...evidenceFromTurns(turns));

      results.push({ step: step.step, text: step.text, turns, scored: step.scored, stockReplyUsed, completed, ...graded });
      const done = completed === null ? "n/a" : completed ? "yes" : "no";
      deps.log(`Run ${run} step ${step.step}: completed ${done}, quality ${graded.quality ?? "n/a"}`);

      unansweredInARow = step.scored && unanswered(turns) ? unansweredInARow + 1 : 0;
      if (unansweredInARow === kMaxUnansweredInARow && !flags.length) {
        if (!keep) throw new SessionLostError(kOutage);
        flags.push(`kept after a retry, although ${kOutage}`);
        deps.log(`Run ${run}: keeping the retry, although ${kOutage}`);
      }
    }

    return summarizeRun(run, results, await session.messages(), flags);
  } finally {
    // A lost session may not close cleanly, and that must not hide why the run ended.
    await session.close().catch(() => deps.log(`Run ${run}: the session did not close cleanly`));
  }
}

export async function runAll(
  runsRequested: number, deps: RunDeps
): Promise<{ runs: RunResult[]; discarded: DiscardedAttempt[] }> {
  const runs: RunResult[] = [];
  const discarded: DiscardedAttempt[] = [];
  for (let run = 1; run <= runsRequested; run++) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        // Failures that a retry does not clear may be DAVAI's own, so the second attempt keeps them.
        runs.push(await runOnce(run, deps, attempt === 2));
        break;
      } catch (error) {
        discarded.push({ run, reason: messageOf(error) });
        if (!(error instanceof SessionLostError)) {
          // Not a fault a retry is known to clear; the runs already paid for are still returned.
          deps.log(`Run ${run}: failed, stopping (${messageOf(error)})`);
          return { runs, discarded };
        }
        const next = attempt === 1 ? "retrying" : "dropping the run";
        deps.log(`Run ${run}: session lost, ${next} (${messageOf(error)})`);
      }
    }
  }
  return { runs, discarded };
}
