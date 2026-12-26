import { ToolCall, TranscriptEntry, TurnKind, TurnRecord } from "./types";

export const kErrorReply = "Sorry, I ran into an error processing that request.";

export function parseElapsed(text: string): number | null {
  const match = /^(\d+(?:\.\d+)?) s$/.exec(text);
  return match ? Math.round(Number(match[1]) * 1000) : null;
}

const parseJson = (text: string): any => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

// A response that does not parse is kept as text: the judge can still read it.
const parseOrKeep = (text: string): any => {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

export function turnFromEntries(kind: TurnKind, prompt: string, entries: TranscriptEntry[], timedOut: boolean): TurnRecord {
  const contents = (...events: string[]) =>
    entries.filter(entry => events.includes(entry.debugEvent)).map(entry => entry.content);
  const elapsed = (text: string | undefined) => text === undefined ? null : parseElapsed(text);

  const replies = entries.filter(entry => entry.speaker === "DAVAI");
  const reply = replies[replies.length - 1]?.content ?? "";

  const usages = contents("Token usage").map(content => parseJson(content) ?? {});
  const priced = usages.every(usage => typeof usage.estCost === "number");
  const total = (key: string) => usages.reduce((sum, usage) => sum + (usage[key] ?? 0), 0);

  const toolCalls: ToolCall[] = contents("Response from server", "Response to tool output from server")
    .map(parseJson)
    .filter(response => response?.status === "requires_action")
    .map(({ type, request }) => ({ type, request }));

  const completed = contents("Completed response time");

  return {
    kind,
    prompt,
    reply,
    firstTokenMs: elapsed(contents("Begin response time")[0]),
    completedMs: elapsed(completed[completed.length - 1]),
    costUsd: priced ? total("estCost") : null,
    inputTokens: total("input_tokens"),
    outputTokens: total("output_tokens"),
    toolCalls,
    codapRequests: contents("Request sent to CODAP").map(parseJson).filter(request => request !== null),
    codapResponses: contents("Response from CODAP").map(parseOrKeep),
    datasetSummary: contents("Dataset summary generated")[0] ?? null,
    graphData: contents("Graph data generated"),
    errored: reply === kErrorReply || entries.some(entry => entry.debugEvent.startsWith("Failed to")),
    timedOut
  };
}
