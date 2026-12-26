import { execFileSync } from "child_process";
import { createHash } from "crypto";
import { transformSync } from "esbuild";
import { readFileSync } from "fs";
import path from "path";

export interface InstructionSet {
  behavior: string;
  sharedRules: string;
  templates: Record<"dataset" | "dotPlot" | "splitDotPlot" | "categorical" | "scatterPlot", string>;
}
export interface LoadedInstructions { set: InstructionSet; source: "deployed commit" | "working tree"; hash: string; }

const kTextDir = "backend/src/agent/text";
const kInstructionsFile = `${kTextDir}/instructions.ts`;
const kTemplatesFile = `${kTextDir}/description-templates.ts`;
const kGraphTypes = ["dotPlot", "splitDotPlot", "categorical", "scatterPlot"] as const;

type ReadSource = (file: string) => string | null;

const git = (repoRoot: string, ...args: string[]) =>
  execFileSync("git", ["-C", repoRoot, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

const hasInstructions = (repoRoot: string, commit: string) => {
  try {
    git(repoRoot, "cat-file", "-e", `${commit}:${kInstructionsFile}`);
    return true;
  } catch {
    return false;
  }
};

// Returns null for a file the commit does not have.
const readAtCommit = (repoRoot: string, commit: string): ReadSource => file =>
  git(repoRoot, "ls-tree", "--name-only", commit, "--", file).trim()
    ? git(repoRoot, "show", `${commit}:${file}`)
    : null;

// The text files only export strings and import nothing, so they can be evaluated on their own.
const evaluate = (source: string | null): Record<string, string | undefined> => {
  const module = { exports: {} };
  if (source !== null) {
    const { code } = transformSync(source, { loader: "ts", format: "cjs" });
    new Function("module", "exports", code)(module, module.exports);
  }
  return module.exports;
};

const readSet = (read: ReadSource): InstructionSet => {
  const behavior = evaluate(read(kInstructionsFile)).instructions ?? "";
  const templates = evaluate(read(kTemplatesFile));
  return {
    behavior,
    sharedRules: templates.sharedDescriptionRules ?? "",
    templates: {
      dataset: templates.datasetTemplate ?? "",
      dotPlot: templates.dotPlotTemplate ?? "",
      splitDotPlot: templates.splitDotPlotTemplate ?? "",
      categorical: templates.categoricalGraphTemplate ?? "",
      scatterPlot: templates.scatterplotTemplate ?? ""
    }
  };
};

const hashOf = ({ behavior, sharedRules, templates }: InstructionSet) => {
  const { dataset, dotPlot, splitDotPlot, categorical, scatterPlot } = templates;
  const text = [behavior, sharedRules, dataset, dotPlot, splitDotPlot, categorical, scatterPlot].join("");
  return createHash("sha256").update(text).digest("hex").slice(0, 8);
};

/** Loads the instructions as of `commit`, or from the working tree if that commit or its instructions are missing. */
export async function loadInstructions(commit: string | null, repoRoot: string): Promise<LoadedInstructions> {
  const deployed = commit !== null && hasInstructions(repoRoot, commit);
  const set = readSet(deployed
    ? readAtCommit(repoRoot, commit)
    : file => readFileSync(path.join(repoRoot, file), "utf8"));
  return { set, source: deployed ? "deployed commit" : "working tree", hash: hashOf(set) };
}

/** The part of the instructions that a step's reply should be judged against. */
export function instructionsForStep(set: InstructionSet, describes: null | "dataset" | "graph", graphType: string | null): string {
  const join = (...parts: string[]) => parts.filter(part => part !== "").join("\n\n");
  if (describes === null) return join(set.behavior, set.sharedRules);
  const type = kGraphTypes.find(known => known === graphType);
  const template = describes === "dataset" ? set.templates.dataset : type ? set.templates[type] : "";
  // Before the description rules had sections of their own, they were part of the behaviour sections.
  return join(set.sharedRules, template) || set.behavior;
}
