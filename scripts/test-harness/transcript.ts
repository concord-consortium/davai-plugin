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

// The plugin runs one tool call at a time, so an output answers the call before it.
function toolCallsFrom(entries: TranscriptEntry[]): ToolCall[] {
  const calls: ToolCall[] = [];
  for (const { debugEvent, content } of entries) {
    if (debugEvent === "Response from server" || debugEvent === "Response to tool output from server") {
      const response = parseJson(content);
      if (response?.status === "requires_action") {
        calls.push({ type: response.type, request: response.request, output: null });
      }
    } else if (debugEvent === "Tool output generated" && calls.length) {
      const output = parseOrKeep(content);
      calls[calls.length - 1].output = typeof output === "string" ? output : JSON.stringify(output);
    }
  }
  return calls;
}

export function turnFromEntries(kind: TurnKind, prompt: string, entries: TranscriptEntry[], timedOut: boolean): TurnRecord {
  const contents = (event: string) =>
    entries.filter(entry => entry.debugEvent === event).map(entry => entry.content);
  const elapsed = (text: string | undefined) => text === undefined ? null : parseElapsed(text);

  // Text that DAVAI writes before a tool call is a message of its own. Announcements are the
  // plugin's words, not the model's.
  const messages = entries
    .filter(entry => entry.speaker === "DAVAI" && entry.kind !== "announcement" && entry.content.trim())
    .map(entry => entry.content);

  const usages = contents("Token usage").map(content => parseJson(content) ?? {});
  // The plugin writes the error reply itself, so only other output shows that a model ran. Output with
  // no usage recorded was paid for at a price the transcript does not hold.
  const toolCalls = toolCallsFrom(entries);
  const modelRan = toolCalls.length > 0 || contents("Begin response time").length > 0 ||
    messages.some(message => message !== kErrorReply);
  const priced = usages.every(usage => typeof usage.estCost === "number") && (usages.length > 0 || !modelRan);
  const total = (key: string) => usages.reduce((sum, usage) => sum + (usage[key] ?? 0), 0);

  const completed = contents("Completed response time");

  // Only these mean the turn itself died. DAVAI is told about a failed tool call and can go on, and
  // a lost tool output ends up as a failed submit too.
  const errored = messages[messages.length - 1] === kErrorReply || contents("Failed to handle message submit").length > 0;

  // The plugin times every message, and the final answer is the one after the last tool output. A turn
  // that failed has none: what it was writing may have been a message before another tool call.
  const lastOutput = entries.map(entry => entry.debugEvent).lastIndexOf("Tool output generated");
  const finalBegin = errored || timedOut
    ? undefined
    : entries.slice(lastOutput + 1).find(entry => entry.debugEvent === "Begin response time")?.content;

  return {
    kind,
    prompt,
    reply: messages.join("\n\n"),
    firstTokenMs: elapsed(finalBegin),
    completedMs: elapsed(completed[completed.length - 1]),
    costUsd: priced ? total("estCost") : null,
    inputTokens: total("input_tokens"),
    outputTokens: total("output_tokens"),
    // The backend can call the model more than once for one usage entry.
    modelCalls: usages.reduce((sum, usage) => sum + (usage.modelCalls ?? 1), 0),
    toolCalls,
    codapRequests: contents("Request sent to CODAP").map(parseJson).filter(request => request !== null),
    codapResponses: contents("Response from CODAP").map(parseOrKeep),
    datasetSummary: contents("Dataset summary generated")[0] ?? null,
    graphData: contents("Graph data generated"),
    errored,
    backendAnswered: usages.length > 0 || contents("Begin response time").length > 0,
    timedOut
  };
}
