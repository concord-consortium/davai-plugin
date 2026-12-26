// Lays a test execution out as the rows and columns of the results spreadsheet's Summary, Runs and
// Transcripts tabs. Cells hold values only, never formulas. Results from checks version 1 have no
// `discarded` or `stepsNotGraded`; here that reads as none.
import { kStockReply, steps } from "./steps";
import { ExecutionResult, RunResult, StepResult } from "./types";

export type Cell = string | number;
/** Just under the 50,000 characters Google Sheets allows in a cell. */
export const kCellLimit = 49000;

const scoredSteps = steps.filter(step => step.scored);

export const summaryHeader: string[] = [
  "Execution", "Date", "Model", "Effort", "Plugin", "Backend", "Image tag", "Instructions source",
  "Instructions hash", "Judge model", "Rubric version", "Checks version", "Runs", "Runs discarded",
  // The four measures to compare executions by come first, together.
  "Mean cost ($)", "Mean time to first token (s)", "Median time to first token (s)", "Quality (1-5)",
  "Steps without timing", "Steps not graded", `Steps completed (of ${scoredSteps.length})`, "Stock replies",
  ...scoredSteps.flatMap(({ step }) => [`S${step} quality`, `S${step} lowest`, `S${step} completed (of runs)`])
];

export const runsHeader: string[] = [
  "Execution", "Run", "Model", "Effort", "Cost ($)", "Input tokens", "Output tokens", "Mean time to first token (s)",
  "Median time to first token (s)", "Steps without timing", "Steps not graded",
  `Steps completed (of ${scoredSteps.length})`, "Quality (1-5)", "Stock replies",
  ...scoredSteps.flatMap(({ step }) => [`S${step} completed`, `S${step} quality`]),
  ...steps.map(({ step }) => `S${step} first token (s)`)
];

const rounded = (value: number | null | undefined, places = 2): Cell =>
  value === null || value === undefined ? "" : Number(value.toFixed(places));
const seconds = (ms: number | null | undefined) => rounded(ms === null || ms === undefined ? null : ms / 1000);
const cost = (usd: number | null): Cell => usd === null ? "unpriced" : rounded(usd, 4);
const yesNo = (completed: boolean | null | undefined) =>
  completed === null || completed === undefined ? "" : completed ? "yes" : "no";

// Sheets reads a cell that starts with one of these as a formula.
const notFormula = (cell: Cell): Cell => typeof cell === "string" && /^[=+\-@]/.test(cell) ? `'${cell}` : cell;

const date = (iso: string) => {
  const when = new Date(iso);
  const two = (value: number) => String(value).padStart(2, "0");
  return `${when.getFullYear()}-${two(when.getMonth() + 1)}-${two(when.getDate())} ` +
    `${two(when.getHours())}:${two(when.getMinutes())}`;
};

export function summaryRow(result: ExecutionResult): Cell[] {
  const { meta, runs, perStep } = result;
  const identity = [
    meta.id, date(meta.startedAt), meta.model, meta.effort, meta.pluginUrl, meta.backend, meta.imageTag,
    meta.instructionsSource, meta.instructionsHash, meta.judgeModel, meta.rubricVersion, meta.checksVersion
  ];
  const measurements = [
    cost(result.meanCostUsd), seconds(result.meanFirstTokenMs), seconds(result.medianFirstTokenMs),
    rounded(result.quality), result.stepsWithoutTiming, result.stepsNotGraded ?? 0, rounded(result.stepsCompleted),
    result.stockReplies,
    ...scoredSteps.flatMap(({ step }) => {
      const found = perStep.find(entry => entry.step === step);
      return [rounded(found?.meanQuality), rounded(found?.lowestQuality), found?.runsCompleted ?? ""];
    })
  ];
  const discarded = result.discarded?.length ?? 0;
  // With no finished run there is nothing to measure, and a zero would read as a measurement.
  const measured = runs.length ? measurements : measurements.map(() => "");
  return [...identity, runs.length, discarded, ...measured].map(notFormula);
}

const stepOf = (run: RunResult, number: number) => run.steps.find(step => step.step === number);

export function runRows(result: ExecutionResult): Cell[][] {
  const { meta } = result;
  return result.runs.map(run => [
    meta.id, run.run, meta.model, meta.effort, cost(run.costUsd), run.inputTokens, run.outputTokens,
    seconds(run.meanFirstTokenMs), seconds(run.medianFirstTokenMs), run.stepsWithoutTiming,
    run.stepsNotGraded ?? 0, run.stepsCompleted, rounded(run.quality), run.stockReplies,
    ...scoredSteps.flatMap(({ step }) => {
      const found = stepOf(run, step);
      return [yesNo(found?.completed), rounded(found?.quality)];
    }),
    ...steps.map(({ step }) => seconds(stepOf(run, step)?.turns.find(turn => turn.kind === "scripted")?.firstTokenMs))
  ].map(notFormula));
}

export function transcriptFirstColumn(): string[] {
  return ["Execution", "Run", "Model", "Effort", "Date",
    ...steps.flatMap(({ step, text }) => [`${step}. ${text}`, `${step}. score`])];
}

const cut = (text: string) =>
  text.length > kCellLimit ? `${text.slice(0, kCellLimit)}\n[cut: ${text.length} characters]` : text;

function replyText(result: StepResult, scored: boolean): string {
  // The unscored step is a whole exchange, so the student's side of it is shown too.
  if (!scored) return result.turns.map(({ prompt, reply }) => `[Student: ${prompt}]\n${reply}`).join("\n\n");
  const between = result.stockReplyUsed ? `\n\n[Harness: ${kStockReply}]\n\n` : "\n\n";
  return result.turns.map(turn => turn.reply).join(between);
}

function scoreText(result: StepResult, scored: boolean): string {
  if (!scored) return "not scored";
  const { completed, quality, judgeReason, judgeFailed } = result;
  // The judge's own failure reason already says that it failed.
  const reason = judgeFailed ? `judge failed: ${judgeReason.replace(/^judge failed: /, "")}` : judgeReason;
  return `completed: ${yesNo(completed)} | quality: ${quality ?? "none"} | ${reason}`;
}

export function transcriptColumns(result: ExecutionResult): Cell[][] {
  const { meta } = result;
  return result.runs.map(run => [
    meta.id, run.run, meta.model, meta.effort, date(meta.startedAt),
    ...steps.flatMap(({ step, scored }) => {
      const found = stepOf(run, step);
      return found ? [cut(replyText(found, scored)), cut(scoreText(found, scored))] : ["", ""];
    })
  ].map(notFormula));
}

/** The three tables as whole rows, headers and labels included, for upload as files. */
export function sheetTables(result: ExecutionResult): Record<"summary" | "runs" | "transcripts", Cell[][]> {
  const columns = transcriptColumns(result);
  return {
    summary: [summaryHeader, summaryRow(result)],
    runs: [runsHeader, ...runRows(result)],
    transcripts: transcriptFirstColumn().map((label, row) => [label, ...columns.map(column => column[row])])
  };
}

const csvField = (cell: Cell) => {
  const text = String(cell);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, "\"\"")}"` : text;
};

/** RFC 4180. */
export const toCsv = (rows: Cell[][]) => rows.map(row => `${row.map(csvField).join(",")}\r\n`).join("");
