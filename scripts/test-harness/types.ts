export interface TranscriptEntry {
  timestamp: string; speaker: string; debugEvent: string; content: string;
  kind?: string;                                     // "announcement" for status messages the plugin speaks
}

export interface DavaiSession {
  send(text: string): Promise<void>;                 // rejects with TimeoutError after the turn timeout
  messages(): Promise<TranscriptEntry[]>;
  codapRequest(request: unknown): Promise<any>;
  close(): Promise<void>;
}
export class TimeoutError extends Error {}
export class SessionLostError extends Error {}       // page crash or backend connection lost

export type TurnKind = "scripted" | "stock" | "followup";
export interface ToolCall {
  type: string;                                      // the tool's name, such as create_request or get_graph
  request: any;
  output: string | null;                             // what the plugin told the model, or null if the call was not answered
}
export interface TurnRecord {
  kind: TurnKind; prompt: string; reply: string;
  firstTokenMs: number | null;                       // to the first word of the final answer, after any tool calls
  completedMs: number | null;
  costUsd: number | null; inputTokens: number; outputTokens: number;
  modelCalls: number;                                // how many model calls the cost and tokens add up
  toolCalls: ToolCall[]; codapRequests: any[]; codapResponses: any[];
  datasetSummary: string | null; graphData: string[];
  backendAnswered: boolean;                          // a model call was reported, or words arrived
  errored: boolean; timedOut: boolean;
}
export interface JudgeAnswers { rightThing: number | null; followedRules: number | null; numbersSupported: number | null; interpretation: number | null; formatting: number | null; }
export interface StepResult {
  step: number; text: string; turns: TurnRecord[];
  scored: boolean;                                   // false only for step 15, which no statistic counts
  stockReplyUsed: boolean;
  completed: boolean | null;                         // null for step 15
  quality: number | null; judge: JudgeAnswers | null; judgeReason: string; judgeFailed: boolean;
}
export interface RunResult {
  run: number; steps: StepResult[];
  costUsd: number | null; inputTokens: number; outputTokens: number;
  meanFirstTokenMs: number | null; medianFirstTokenMs: number | null; stepsWithoutTiming: number;
  stepsNotGraded: number;                            // scored steps the judge failed on, left out of quality
  stepsCompleted: number; quality: number | null; stockReplies: number;
  flags: string[];                                   // what a reader has to know about how the run went
  transcript: TranscriptEntry[];                     // the whole run, written to its own file and left out of results.json
}
export interface DiscardedAttempt { run: number; reason: string; }
export interface ExecutionMeta {
  id: string; startedAt: string; model: string; effort: string; pluginUrl: string;
  backend: "staging" | "production DEFAULT" | "production"; imageTag: string;
  instructionsSource: "deployed commit" | "working tree"; instructionsHash: string;
  judgeModel: string; rubricVersion: number; checksVersion: number;
}
export interface ExecutionResult {
  meta: ExecutionMeta; runs: RunResult[]; runsRequested: number;
  discarded: DiscardedAttempt[];                     // every attempt at a run that was thrown away
  meanCostUsd: number | null; meanFirstTokenMs: number | null; medianFirstTokenMs: number | null;
  stepsWithoutTiming: number; stepsNotGraded: number; stepsCompleted: number; quality: number | null; stockReplies: number;
  perStep: { step: number; meanQuality: number | null; lowestQuality: number | null; runsCompleted: number }[];
}
