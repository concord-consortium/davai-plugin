// Runs the test conversation against DAVAI in a browser and writes the results to a folder.
//   npm run test:harness -- [--model <id>] [--effort <level>] [--plugin <url>] [--runs 1-5] [--headless]
import { mkdirSync, writeFileSync } from "fs";
import path from "path";
import { parseArgs as parseFlags } from "util";
import { backendForPlugin, readImageTag } from "./backend-info";
import { openBrowserSession } from "./browser-session";
import { ensureDevServer, kDevServerUrl } from "./dev-server";
import { loadInstructions } from "./instructions";
import { createAnthropicClient, kJudgeModel, kRubricVersion, readApiKey } from "./judge";
import { runAll } from "./run-loop";
import { summarizeExecution } from "./stats";
import { kChecksVersion, steps } from "./steps";
import { ExecutionResult } from "./types";

const kRepoRoot = path.resolve(__dirname, "../..");
const kResultsDir = path.join(kRepoRoot, "test-harness-results");
const kTurnTimeoutMs = 120_000;
const kMaxRuns = 5;

export interface HarnessArgs { model: string; effort: string | null; plugin: string; runs: number; headed: boolean; }

export function parseArgs(argv: string[]): HarnessArgs {
  const { values } = parseFlags({
    args: argv,
    options: {
      model: { type: "string" },
      effort: { type: "string" },
      plugin: { type: "string" },
      runs: { type: "string" },
      headless: { type: "boolean" }
    }
  });
  const { model = "claude-haiku-5-5", effort = null, plugin = kDevServerUrl, headless = false } = values;
  const runs = Number(values.runs ?? 3);
  if (!Number.isInteger(runs) || runs < 1 || runs > kMaxRuns) {
    throw new Error(`--runs must be a whole number from 1 to ${kMaxRuns}`);
  }
  if (!URL.canParse(plugin)) throw new Error("--plugin must be a full URL");
  return { model, effort, plugin, runs, headed: !headless };
}

export function folderName(date: Date, model: string): string {
  const two = (value: number) => String(value).padStart(2, "0");
  const day = [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(two).join("");
  const time = [date.getHours(), date.getMinutes(), date.getSeconds()].map(two).join("");
  return `${day}-${time}-${model.replace(/[^\w.-]/g, "-")}`;
}

const seconds = (ms: number | null) => ms === null ? "unknown" : `${(ms / 1000).toFixed(2)} s`;
const count = (n: number, noun: string, plural = `${noun}s`) => `${n} ${n === 1 ? noun : plural}`;

export function summaryLines(result: ExecutionResult): string[] {
  const { meta, runs, runsRequested, meanCostUsd, quality, stepsWithoutTiming, stepsNotGraded } = result;
  return [
    `Based on ${runs.length} of ${count(runsRequested, "run")}`,
    `Mean cost per run: ${meanCostUsd === null ? "unpriced" : `$${meanCostUsd.toFixed(4)}`}`,
    `Mean time to first token: ${seconds(result.meanFirstTokenMs)}`,
    `Median time to first token: ${seconds(result.medianFirstTokenMs)}`,
    `Steps completed: ${result.stepsCompleted.toFixed(1)} of ${steps.filter(step => step.scored).length}`,
    `Quality: ${quality === null ? "unknown" : `${quality.toFixed(2)} of 5`}`,
    ...(stepsWithoutTiming
      ? [`Left out of the timing: ${count(stepsWithoutTiming, "reply", "replies")} had no time to first token`]
      : []),
    ...(stepsNotGraded ? [`Left out of the quality: ${count(stepsNotGraded, "step")} could not be graded`] : []),
    ...result.discarded.map(({ run, reason }) => `Discarded an attempt at run ${run}: ${reason}`),
    ...runs.flatMap(({ run, flags }) => flags.map(flag => `Run ${run}: ${flag}`)),
    ...(meta.instructionsSource === "working tree"
      ? ["Warning: the judge graded against the instructions in the local working tree, not the deployed ones"]
      : [])
  ];
}

function writeResults(result: ExecutionResult): string {
  const folder = path.join(kResultsDir, result.meta.id);
  const write = (name: string, data: unknown) =>
    writeFileSync(path.join(folder, name), JSON.stringify(data, null, 2));
  mkdirSync(folder, { recursive: true });
  write("results.json", { ...result, runs: result.runs.map(run => ({ ...run, transcript: [] })) });
  result.runs.forEach(run => write(`transcript-run${run.run}.json`, run.transcript));
  return folder;
}

const log = (line: string) => process.stdout.write(`${line}\n`);

/** Returns the exit code. */
async function main(argv: string[]): Promise<number> {
  const args = parseArgs(argv);
  const client = createAnthropicClient(readApiKey(kRepoRoot));
  const backend = backendForPlugin(args.plugin);
  const image = await readImageTag(backend);
  const load = (toolset: number) => loadInstructions(image?.commit ?? null, kRepoRoot, toolset);
  const instructionsFor = { 1: await load(1), 2: await load(2) };
  log(`Testing ${args.model} on ${backend}, image ${image?.imageTag ?? "unknown"}`);

  const started = new Date();
  let effort = args.effort ?? "default";
  const isLocal = new URL(args.plugin).origin === new URL(kDevServerUrl).origin;
  const stopServer = isLocal ? await ensureDevServer(log) : async () => undefined;
  // Replaced when a session says which tool set the plugin asks for, before anything is judged.
  let instructions = instructionsFor[1];
  try {
    const { runs, discarded } = await runAll(args.runs, {
      client, log,
      get instructions() { return instructions.set; },
      openSession: async () => {
        const session = await openBrowserSession({
          pluginUrl: args.plugin, model: args.model, effort: args.effort, headed: args.headed,
          turnTimeoutMs: kTurnTimeoutMs, backend
        });
        effort = session.effort ?? effort;
        instructions = instructionsFor[session.toolset];
        return session;
      }
    });
    if (!runs.length) {
      log(`No run finished (0 of ${args.runs}), so there are no results`);
      return 1;
    }

    const result = summarizeExecution({
      id: folderName(started, args.model), startedAt: started.toISOString(), model: args.model, effort,
      pluginUrl: args.plugin, backend, imageTag: image?.imageTag ?? "unknown",
      instructionsSource: instructions.source, instructionsHash: instructions.hash,
      judgeModel: kJudgeModel, rubricVersion: kRubricVersion, checksVersion: kChecksVersion
    }, runs, args.runs, discarded);
    const folder = writeResults(result);
    summaryLines(result).forEach(log);
    log(`Results: ${folder}`);
    return 0;
  } finally {
    await stopServer();
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    code => { process.exitCode = code; },
    error => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    }
  );
}
