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

it("gives a describe step the behaviour sections, the shared rules and the matching template only", () => {
  expect(instructionsForStep(set, "graph", "scatterPlot")).toBe("B\n\nS\n\nT4");
  expect(instructionsForStep(set, "dataset", null)).toBe("B\n\nS\n\nTD");
  expect(instructionsForStep(set, "graph", "other")).toBe("B\n\nS");
  expect(instructionsForStep(set, "graph", null)).toBe("B\n\nS");
});

it("gives a describe step the behaviour sections when the commit predates the description rules", () => {
  const old: InstructionSet = {
    behavior: "B", sharedRules: "",
    templates: { dataset: "", dotPlot: "", splitDotPlot: "", categorical: "", scatterPlot: "" }
  };
  expect(instructionsForStep(old, "graph", "scatterPlot")).toBe("B");
  expect(instructionsForStep(old, "dataset", null)).toBe("B");
  expect(instructionsForStep(old, null, null)).toBe("B");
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

describe("a commit in another repository", () => {
  const repo = mkdtempSync(path.join(tmpdir(), "harness-instructions-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" });
  const file = path.join(repo, "backend/src/agent/text/instructions.ts");
  const commitAll = () => {
    git("add", ".");
    git("-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "-m", "x");
  };
  const instructionsOnly = (behavior: string): InstructionSet => ({
    behavior,
    sharedRules: "",
    templates: { dataset: "", dotPlot: "", splitDotPlot: "", categorical: "", scatterPlot: "" }
  });

  beforeAll(() => {
    git("init", "-b", "main");
    writeFileSync(path.join(repo, "README"), "before the instructions\n");
    commitAll();
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "export const instructions = `committed`;\n");
    commitAll();
    writeFileSync(file, "export const instructions = `edited`;\n");
    writeFileSync(path.join(path.dirname(file), "description-templates.ts"), "export const datasetTemplate = `T`;\n");
  });
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  it("is read rather than the working tree, with empty templates if it has none", async () => {
    expect(await loadInstructions("HEAD", repo))
      .toMatchObject({ source: "deployed commit", set: instructionsOnly("committed") });
  });

  it("falls back to the working tree when it has no instructions file", async () => {
    expect(await loadInstructions("HEAD~1", repo))
      .toMatchObject({ source: "working tree", set: { behavior: "edited", templates: { dataset: "T" } } });
  });
});
