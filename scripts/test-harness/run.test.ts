import { folderName, summaryLines } from "./run";
import { ExecutionResult } from "./types";

const result = (overrides: Partial<ExecutionResult> = {}): ExecutionResult => ({
  meta: {
    id: "x", startedAt: "t", model: "m", effort: "medium", pluginUrl: "p", backend: "staging", imageTag: "tag",
    instructionsSource: "deployed commit", instructionsHash: "abcd1234", judgeModel: "j", rubricVersion: 1,
    checksVersion: 1
  },
  runs: [{ run: 1, flags: [], steps: [{ judgeFailed: false }] } as any], runsRequested: 3, discarded: [],
  meanCostUsd: 0.12345, meanFirstTokenMs: 4321, medianFirstTokenMs: 3000, stepsWithoutTiming: 0,
  stepsCompleted: 12, quality: 4.256, stockReplies: 1, perStep: [], ...overrides
});

describe("folderName", () => {
  it("is the local time and the model, safe as one folder", () => {
    expect(folderName(new Date(2026, 0, 2, 3, 4, 5), "org/model-1.5")).toBe("20260102-030405-org-model-1.5");
  });
});

describe("summaryLines", () => {
  it("gives the five numbers and the runs they are based on", () => {
    const text = summaryLines(result()).join("\n");
    expect(text).toContain("Based on 1 of 3 runs");
    expect(text).toContain("Mean cost per run: $0.1235");
    expect(text).toContain("Mean time to first token: 4.32 s");
    expect(text).toContain("Median time to first token: 3.00 s");
    expect(text).toContain("Steps completed: 12.0 of 14");
    expect(text).toContain("Quality: 4.26 of 5");
    expect(text).not.toContain("Warning");
  });

  it("says what is unknown rather than printing a number", () => {
    const text = summaryLines(result({
      meanCostUsd: null, meanFirstTokenMs: null, medianFirstTokenMs: null, quality: null
    })).join("\n");
    expect(text).toContain("Mean cost per run: unpriced");
    expect(text).toContain("Mean time to first token: unknown");
    expect(text).toContain("Quality: unknown");
  });

  it("says which attempts were discarded and what is unusual about a run", () => {
    const lines = summaryLines(result({
      runs: [{ run: 2, flags: ["kept after a retry"], steps: [] } as any],
      discarded: [{ run: 1, reason: "The page crashed" }, { run: 2, reason: "three steps failed" }]
    }));
    expect(lines).toEqual(expect.arrayContaining([
      "Discarded an attempt at run 1: The page crashed",
      "Discarded an attempt at run 2: three steps failed",
      "Run 2: kept after a retry"
    ]));
    expect(summaryLines(result()).join("\n")).not.toMatch(/Discarded|Run 1:/);
  });

  it("warns about local instructions, untimed steps and steps the judge could not grade", () => {
    const base = result();
    const text = summaryLines(result({
      meta: { ...base.meta, instructionsSource: "working tree" },
      stepsWithoutTiming: 2,
      runs: [{ run: 1, flags: [], steps: [{ judgeFailed: true }, { judgeFailed: false }] } as any]
    })).join("\n");
    expect(text).toMatch(/Warning: .*working tree/);
    expect(text).toContain("2 replies had no time to first token");
    expect(text).toContain("1 step could not be graded");
  });
});
