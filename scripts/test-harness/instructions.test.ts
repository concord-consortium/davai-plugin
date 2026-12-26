import { execFileSync } from "child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import { InstructionSet, instructionsForStep, loadInstructions } from "./instructions";

const set: InstructionSet = {
  behavior: "B",
  sharedRules: "S",
  templates: { dataset: "TD", dotPlot: "T1", splitDotPlot: "T2", categorical: "T3", scatterPlot: "T4" }
};

it("gives a describe step the shared rules and the matching template only", () => {
  expect(instructionsForStep(set, "graph", "scatterPlot")).toBe("S\n\nT4");
  expect(instructionsForStep(set, "dataset", null)).toBe("S\n\nTD");
  expect(instructionsForStep(set, "graph", "other")).toBe("S");
  expect(instructionsForStep(set, "graph", null)).toBe("S");
});

it("gives any other step the behaviour sections and the shared rules", () => {
  expect(instructionsForStep(set, null, null)).toBe("B\n\nS");
});

it("loads the working tree when no commit is given, with a stable hash", async () => {
  const a = await loadInstructions(null, process.cwd());
  const b = await loadInstructions(null, process.cwd());
  expect(a.source).toBe("working tree");
  expect(a.hash).toMatch(/^[0-9a-f]{8}$/);
  expect(a.hash).toBe(b.hash);
  expect(a.set.behavior).toContain("You are DAVAI");
});

it("falls back to the working tree for a commit that is not in the repository", async () => {
  expect((await loadInstructions("0000000", process.cwd())).source).toBe("working tree");
});

it("loads the files as they were at a commit", async () => {
  const loaded = await loadInstructions("HEAD", process.cwd());
  expect(loaded.source).toBe("deployed commit");
});

it("reads the commit rather than the working tree, with empty templates if the commit has none", async () => {
  const repo = mkdtempSync(path.join(tmpdir(), "harness-instructions-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" });
  const file = path.join(repo, "backend/src/agent/text/instructions.ts");
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "export const instructions = `committed`;\n");
    git("init", "-b", "main");
    git("add", ".");
    git("-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "-m", "one");
    writeFileSync(file, "export const instructions = `edited`;\n");

    const loaded = await loadInstructions("HEAD", repo);
    expect(loaded.source).toBe("deployed commit");
    expect(loaded.set).toEqual({
      behavior: "committed",
      sharedRules: "",
      templates: { dataset: "", dotPlot: "", splitDotPlot: "", categorical: "", scatterPlot: "" }
    });
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
