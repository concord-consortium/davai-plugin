import { summarizeExecution, summarizeRun } from "./stats";
import { steps } from "./steps";
import {
  kCellLimit, runRows, runsHeader, sheetTables, summaryHeader, summaryRow, toCsv, transcriptColumns,
  transcriptFirstColumn
} from "./sheet-rows";
import { ExecutionMeta, ExecutionResult, StepResult, TurnKind, TurnRecord } from "./types";

const meta: ExecutionMeta = {
  id: "20261226-135732-claude-haiku-5-5", startedAt: new Date(2026, 11, 26, 13, 7).toISOString(),
  model: "claude-haiku-5-5", effort: "medium", pluginUrl: "http://localhost:8080/", backend: "staging",
  imageTag: "20261225-cc0f22e", instructionsSource: "deployed commit", instructionsHash: "189517db",
  judgeModel: "claude-opus-5-6", rubricVersion: 1, checksVersion: 2
};

const turn = (kind: TurnKind, overrides: Partial<TurnRecord> = {}): TurnRecord => ({
  kind, prompt: "p", reply: "r", firstTokenMs: 1234, completedMs: 2000, costUsd: 0.001, inputTokens: 100,
  outputTokens: 10, modelCalls: 1, toolCalls: [], codapRequests: [], codapResponses: [], datasetSummary: null, graphData: [],
  backendAnswered: true, errored: false, timedOut: false, ...overrides
});

const step = (number: number, overrides: Partial<StepResult> = {}): StepResult => {
  const scored = number <= 14;
  return {
    step: number, text: steps[number - 1].text, scored, turns: [turn("scripted")], stockReplyUsed: false,
    completed: scored ? true : null, quality: scored ? 4.25 : null, judge: null,
    judgeReason: scored ? "Does what was asked." : "", judgeFailed: false, ...overrides
  };
};

const execution = (changes: Record<number, Partial<StepResult>> = {}, runs = 1): ExecutionResult =>
  summarizeExecution(meta, Array.from({ length: runs }, (_, run) =>
    summarizeRun(run + 1, steps.map(({ step: number }) => step(number, changes[number])))), 3);

const cellOf = (header: string[], row: unknown[], name: string) => {
  expect(header).toContain(name);
  return row[header.indexOf(name)];
};
const summaryCell = (result: ExecutionResult, name: string) => cellOf(summaryHeader, summaryRow(result), name);
const runCell = (result: ExecutionResult, name: string) => cellOf(runsHeader, runRows(result)[0], name);
const transcriptCell = (result: ExecutionResult, label: string) =>
  transcriptColumns(result)[0][transcriptFirstColumn().indexOf(label)];

const replyLabel = (number: number) => `${number}. ${steps[number - 1].text}`;
const scoreLabel = (number: number) => `${number}. score`;
const perStepNames = (from: number, to: number, names: string[]) =>
  Array.from({ length: to - from + 1 }, (_, i) => names.map(name => `S${from + i} ${name}`)).flat();

describe("headers", () => {
  it("puts the summary columns in the decided order", () => {
    expect(summaryHeader).toEqual([
      "Execution", "Date", "Model", "Effort", "Plugin", "Backend", "Image tag", "Instructions source",
      "Instructions hash", "Judge model", "Rubric version", "Checks version", "Runs", "Runs discarded",
      "Mean cost ($)", "Mean time to first token (s)", "Median time to first token (s)", "Quality (1-5)",
      "Steps without timing", "Steps not graded", "Steps completed (of 14)", "Stock replies",
      ...perStepNames(1, 14, ["quality", "lowest", "completed (of runs)"])
    ]);
  });

  it("puts the run columns in the decided order", () => {
    expect(runsHeader).toEqual([
      "Execution", "Run", "Model", "Effort", "Cost ($)", "Input tokens", "Output tokens", "Mean time to first token (s)",
      "Median time to first token (s)", "Steps without timing", "Steps not graded", "Steps completed (of 14)",
      "Quality (1-5)", "Stock replies", ...perStepNames(1, 14, ["completed", "quality"]), ...perStepNames(1, 15, ["first token (s)"])
    ]);
  });

  it("labels two transcript rows per step", () => {
    const labels = transcriptFirstColumn();
    expect(labels.slice(0, 7)).toEqual(
      ["Execution", "Run", "Model", "Effort", "Date", "1. Describe the dataset", "1. score"]);
    expect(labels).toHaveLength(5 + steps.length * 2);
    expect(labels.slice(-2)).toEqual([replyLabel(15), "15. score"]);
  });
});

describe("rows", () => {
  it("agree in length with their headers", () => {
    const result = execution({}, 2);
    expect(summaryRow(result)).toHaveLength(summaryHeader.length);
    expect(runRows(result)).toHaveLength(2);
    runRows(result).forEach(row => expect(row).toHaveLength(runsHeader.length));
    expect(transcriptColumns(result)).toHaveLength(2);
    transcriptColumns(result).forEach(column => expect(column).toHaveLength(transcriptFirstColumn().length));
  });

  it("identify the execution", () => {
    const result = execution();
    expect(summaryRow(result).slice(0, 13)).toEqual([
      "20261226-135732-claude-haiku-5-5", "2026-12-26 13:07", "claude-haiku-5-5", "medium", "http://localhost:8080/",
      "staging", "20261225-cc0f22e", "deployed commit", "189517db", "claude-opus-5-6", 1, 2, 1
    ]);
    expect(runRows(result)[0].slice(0, 4)).toEqual([meta.id, 1, meta.model, "medium"]);
    expect(transcriptColumns(result)[0].slice(0, 5)).toEqual([meta.id, 1, meta.model, "medium", "2026-12-26 13:07"]);
  });

  it("round times to 2 places, cost to 4 and means to 2", () => {
    const result = execution({ 1: { quality: 5 } });
    expect(summaryCell(result, "Mean cost ($)")).toBe(0.014);
    expect(summaryCell(result, "Mean time to first token (s)")).toBe(1.23);
    expect(summaryCell(result, "Median time to first token (s)")).toBe(1.23);
    expect(summaryCell(result, "Quality (1-5)")).toBe(4.3);
    expect(summaryCell(result, "Steps completed (of 14)")).toBe(14);
    expect(runCell(result, "Cost ($)")).toBe(0.014);
    expect(runCell(result, "Quality (1-5)")).toBe(4.3);
    expect(runCell(result, "Input tokens")).toBe(1400);
    expect(runCell(result, "S15 first token (s)")).toBe(1.23);
  });

  it("count the discarded attempts, and none in results from before they were recorded", () => {
    const discarded = [{ run: 1, reason: "The page crashed" }, { run: 1, reason: "The page crashed" }];
    expect(summaryCell({ ...execution(), discarded }, "Runs discarded")).toBe(2);
    const { discarded: _, ...old } = execution();
    expect(summaryCell(old as ExecutionResult, "Runs discarded")).toBe(0);
  });

  it("put every value under its own header", () => {
    // No two measurements are alike, so a swapped pair of columns shows.
    const [n, scoredNumbers] = [steps.map(({ step: number }) => number), steps.slice(0, 14).map(s => s.step)];
    const run = {
      run: 7, costUsd: 0.1234, inputTokens: 50001, outputTokens: 6002, meanFirstTokenMs: 41000,
      medianFirstTokenMs: 42000, stepsWithoutTiming: 43, stepsNotGraded: 44, stepsCompleted: 45, quality: 46,
      stockReplies: 47, flags: [], transcript: [],
      steps: n.map(number => step(number, {
        completed: number % 3 === 0, quality: 100 + number, turns: [turn("scripted", { firstTokenMs: (200 + number) * 1000 })]
      }))
    };
    const result: ExecutionResult = {
      meta: { ...meta, rubricVersion: 21, checksVersion: 22 }, runs: [run], runsRequested: 3,
      discarded: [1, 1, 2].map(number => ({ run: number, reason: "lost" })),
      meanCostUsd: 0.5678, meanFirstTokenMs: 31000, medianFirstTokenMs: 32000, stepsWithoutTiming: 33,
      stepsNotGraded: 34, stepsCompleted: 35, quality: 36, stockReplies: 37,
      perStep: scoredNumbers.map(number => ({
        step: number, meanQuality: 300 + number, lowestQuality: 400 + number, runsCompleted: 500 + number
      }))
    };

    expect(summaryRow(result)).toEqual([
      meta.id, "2026-12-26 13:07", "claude-haiku-5-5", "medium", "http://localhost:8080/", "staging",
      "20261225-cc0f22e", "deployed commit", "189517db", "claude-opus-5-6", 21, 22, 1, 3, 0.5678, 31, 32, 36, 33,
      34, 35, 37,
      ...scoredNumbers.flatMap(number => [300 + number, 400 + number, 500 + number])
    ]);
    expect(runRows(result)).toEqual([[
      meta.id, 7, "claude-haiku-5-5", "medium", 0.1234, 50001, 6002, 41, 42, 43, 44, 45, 46, 47,
      ...scoredNumbers.flatMap(number => [number % 3 === 0 ? "yes" : "no", 100 + number]),
      ...n.map(number => 200 + number)
    ]]);
  });

  it("count no ungraded steps in results from before they were counted", () => {
    const result = execution({}, 1);
    const old: any = { ...result, runs: result.runs.map(({ stepsNotGraded: _, ...run }) => run) };
    delete old.stepsNotGraded;
    expect(summaryCell(old, "Steps not graded")).toBe(0);
    expect(runCell(old, "Steps not graded")).toBe(0);
  });

  it("report each scored step", () => {
    const result = execution({ 2: { completed: false, quality: null } }, 2);
    expect(summaryCell(result, "S1 quality")).toBe(4.25);
    expect(summaryCell(result, "S1 lowest")).toBe(4.25);
    expect(summaryCell(result, "S1 completed (of runs)")).toBe(2);
    expect(summaryCell(result, "S2 quality")).toBe("");
    expect(summaryCell(result, "S2 lowest")).toBe("");
    expect(summaryCell(result, "S2 completed (of runs)")).toBe(0);
    expect(runCell(result, "S1 completed")).toBe("yes");
    expect(runCell(result, "S2 completed")).toBe("no");
    expect(runCell(result, "S2 quality")).toBe("");
  });

  it("show unpriced for a cost that is unknown", () => {
    const result = execution({ 3: { turns: [turn("scripted", { costUsd: null })] } });
    expect(summaryCell(result, "Mean cost ($)")).toBe("unpriced");
    expect(runCell(result, "Cost ($)")).toBe("unpriced");
  });

  it("leave a missing first-token time empty", () => {
    const result = execution({ 3: { turns: [turn("scripted", { firstTokenMs: null })] } });
    expect(runCell(result, "S3 first token (s)")).toBe("");
    expect(runCell(result, "Steps without timing")).toBe(1);
  });

  it("leave the measurements empty when no run finished", () => {
    const result = execution({}, 0);
    const row = summaryRow(result);
    expect(row).toHaveLength(summaryHeader.length);
    expect(row.slice(0, 12).every(cell => cell !== "")).toBe(true);
    expect(summaryCell(result, "Runs")).toBe(0);
    expect(summaryCell(result, "Runs discarded")).toBe(0);
    expect(row.slice(14).every(cell => cell === "")).toBe(true);
    expect(runRows(result)).toEqual([]);
    expect(transcriptColumns(result)).toEqual([]);
  });
});

describe("transcript cells", () => {
  it("hold the reply and its score", () => {
    const result = execution();
    expect(transcriptCell(result, replyLabel(1))).toBe("r");
    expect(transcriptCell(result, scoreLabel(1))).toBe("completed: yes | quality: 4.25 | Does what was asked.");
  });

  it("put the stock reply between the two replies", () => {
    const result = execution({ 4: {
      stockReplyUsed: true,
      turns: [turn("scripted", { reply: "Which graph?" }), turn("stock", { reply: "Added both." })]
    } });
    expect(transcriptCell(result, replyLabel(4)))
      .toBe("Which graph?\n\n[Harness: Use your best judgment and go ahead.]\n\nAdded both.");
  });

  it("hold the whole exchange for step 15, which is not scored", () => {
    const result = execution({ 15: { turns: [
      turn("scripted", { prompt: "Can you help me find a curve that fits better?", reply: "Which kind?" }),
      turn("followup", { prompt: "A power curve", reply: "Here it is." })
    ] } });
    expect(transcriptCell(result, replyLabel(15))).toBe(
      "[Student: Can you help me find a curve that fits better?]\nWhich kind?\n\n[Student: A power curve]\nHere it is.");
    expect(transcriptCell(result, scoreLabel(15))).toBe("not scored");
  });

  it("cut a reply that is too long for a cell", () => {
    const result = execution({ 1: { turns: [turn("scripted", { reply: "x".repeat(60000) })] } });
    const cell = String(transcriptCell(result, replyLabel(1)));
    expect(cell.length).toBeLessThanOrEqual(kCellLimit + 40);
    expect(cell.endsWith("\n[cut: 60000 characters]")).toBe(true);
  });

  it.each(["=SUM(A1:A2)", "+1", "-1 is the slope", "@here"])("keep %s from being read as a formula", reply => {
    const result = execution({ 1: { turns: [turn("scripted", { reply })] } });
    expect(transcriptCell(result, replyLabel(1))).toBe(`'${reply}`);
  });

  it("say when the judge failed, once", () => {
    const result = execution({ 5: { quality: null, judgeFailed: true, judgeReason: "judge failed: refused" } });
    expect(transcriptCell(result, scoreLabel(5))).toBe("completed: yes | quality: none | judge failed: refused");
  });
});

// A minimal RFC 4180 reader, so that the writing is checked by reading it back.
const parseCsv = (text: string) => {
  const rows: string[][] = [];
  let row: string[] = [];
  const field = /("(?:[^"]|"")*"|[^",\r\n]*)(,|\r\n)/y;
  let match: RegExpExecArray | null;
  while (field.lastIndex < text.length) {
    match = field.exec(text);
    if (!match) throw new Error("not CSV");
    const [, value, end] = match;
    row.push(value.startsWith("\"") ? value.slice(1, -1).replace(/""/g, "\"") : value);
    if (end === "\r\n") {
      rows.push(row);
      row = [];
    }
  }
  return rows;
};

describe("CSV files", () => {
  it("keep commas, quotes and line breaks inside a cell", () => {
    const rows = [["a,b", "say \"hi\"", "one\ntwo\r\nthree", "cr\rhere", "plain", "", 1.5]];
    const text = toCsv(rows);
    expect(parseCsv(text)).toEqual([rows[0].map(String)]);
    expect(text.endsWith("1.5\r\n")).toBe(true);
    expect(text.startsWith("\"a,b\",\"say \"\"hi\"\"\",")).toBe(true);
  });

  it("put the header above the summary row and the run rows", () => {
    const result = execution({}, 2);
    const { summary, runs } = sheetTables(result);
    expect(summary).toEqual([summaryHeader, summaryRow(result)]);
    expect(runs).toEqual([runsHeader, ...runRows(result)]);
  });

  it("lay the transcripts out as a row per label and a column per run", () => {
    const result = execution({}, 2);
    const { transcripts } = sheetTables(result);
    expect(transcripts.map(row => row[0])).toEqual(transcriptFirstColumn());
    transcripts.forEach(row => expect(row).toHaveLength(3));
    expect(transcripts.map(row => row[2])).toEqual(transcriptColumns(result)[1]);
  });

  it("hold only the labels and headers when no run finished", () => {
    const { runs, transcripts } = sheetTables(execution({}, 0));
    expect(runs).toEqual([runsHeader]);
    expect(transcripts).toEqual(transcriptFirstColumn().map(label => [label]));
  });
});
