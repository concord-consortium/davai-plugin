// Turn orchestration for the AgentCore container.
//
// State lives in the in-VM MemorySaver keyed by thread_id: no jobs table, no queue.
// Runs the turn loop, the tool-repair self-heal and streaming accumulation, and
// builds the response the client expects.

import { HumanMessage, ToolMessage, type UsageMetadata } from "@langchain/core/messages";
import { getLangApp } from "./agent/utils/llm-utils.js";
import {
  buildToolRepairMessages,
  extractToolCalls,
  toolCallResponse,
  toToolset,
  type Toolset,
} from "./agent/utils/tool-utils.js";
import {
  messageTextToString,
  shouldFlush,
  isAbortError,
  withAccumulatedResponse,
} from "./agent/utils/stream-utils.js";
import { kReferenceLoopReply } from "./agent/constants.js";
import type { TurnInput } from "./types.js";

// A tool call becomes a requires_action payload; otherwise coerce content to a
// string (Anthropic can return content-block arrays). Exported for testing.
export const buildResponse = async (message: any, toolset: Toolset = 1) => {
  const toolCalls = extractToolCalls(message);
  // Provider-reported token usage (LangChain-normalized) rides along on every
  // turn output so the client can price the session.
  const usage = message.usage_metadata;
  const base = toolCalls?.[0]
    ? await toolCallResponse(toolCalls[0], toolset)
    : { response: messageTextToString(message.content) };
  return usage ? { ...base, usage } : base;
};

const addCounts = (total: Record<string, any>, counts: Record<string, any>) => {
  for (const [key, value] of Object.entries(counts)) {
    if (typeof value === "number") total[key] = (total[key] ?? 0) + value;
    else if (value && typeof value === "object") total[key] = addCounts(total[key] ?? {}, value);
  }
  return total;
};

// A turn can take several model calls, and the client prices a turn from one usage record.
export const sumUsage = (messages: any[]): UsageMetadata | undefined => {
  const usages = messages.map((message) => message?.usage_metadata).filter(Boolean);
  return usages.length ? usages.reduce(addCounts, {}) as UsageMetadata : undefined;
};

// The separator between the text of one model call and the next, so what is streamed
// stays a prefix of the finished reply.
const kReplySeparator = "\n\n";

export interface RunTurnOpts {
  signal?: AbortSignal;
  // Called with the accumulated user-facing text as it streams (for SSE / WebSocket).
  onToken?: (accumulatedText: string) => void;
}

/**
 * Run one conversational turn (a user message or a tool result) and return the
 * output the client already understands: `{ response }` or a requires_action
 * tool-call payload, with any pre-tool text attached via withAccumulatedResponse.
 */
export async function runTurn(input: TurnInput, opts: RunTurnOpts = {}): Promise<any> {
  // Transport-testing shortcut (off by default). See fake-agent.ts.
  if (process.env.DAVAI_FAKE_AGENT === "1") {
    const { fakeTurn } = await import("./fake-agent.js");
    return fakeTurn(input, opts);
  }

  const onToken = opts.onToken;
  // Always pass a concrete AbortSignal — LangGraph/checkpointer paths read
  // config.signal.aborted, so an undefined signal throws.
  const signal = opts.signal ?? new AbortController().signal;

  const toolset = toToolset(input.toolset);
  const config: any = {
    configurable: {
      llmId: input.llmId,
      thread_id: input.threadId,
      effort: (input as any).effort,
      toolset,
    },
    signal,
  };

  const app = await getLangApp();

  // Self-heal: inject synthetic error tool_results for any orphaned tool_use at the
  // tail of the thread so this call doesn't 400 on a dangling tool_use.
  let priorMessages: any[] = [];
  try {
    const priorState = await app.getState(config);
    priorMessages = priorState?.values?.messages ?? [];
  } catch (stateError) {
    console.warn("Could not load thread state; skipping tool-call repair:", stateError);
  }

  const answeringToolCallId = input.kind === "tool" ? input.message.tool_call_id : undefined;
  const messages: any[] = [...buildToolRepairMessages(priorMessages, answeringToolCallId)];
  // An undefined value keeps what the thread already holds. Tool set 1 is sent empty state
  // after a tool result, and that must not change while released plugins use it.
  let dataContexts: any = toolset === 2 ? input.dataContexts : {};
  let graphs: any = toolset === 2 ? input.graphs : [];

  if (input.kind === "tool") {
    let toolMessageContent: string;
    let humanMessage: HumanMessage | undefined;
    if (Array.isArray(input.message.content)) {
      toolMessageContent = "ok";
      humanMessage = new HumanMessage({ content: input.message.content });
    } else {
      toolMessageContent = input.message.content;
    }
    messages.push(
      new ToolMessage({
        content: toolMessageContent,
        tool_call_id: input.message.tool_call_id,
      })
    );
    if (humanMessage) messages.push(humanMessage);
  } else {
    dataContexts = input.dataContexts || {};
    graphs = input.graphs || [];
    messages.push(new HumanMessage({ content: input.message }));
  }

  // Stream: "messages" surfaces token chunks (text only); "values" yields the final
  // graph state, whose last message preserves tool_calls/content-block structure.
  let accumulated = "";
  let lastEmitted = 0;
  let textMessageId: string | undefined;
  let finalMessages: any[] = [];
  // The first "values" event is the thread with this turn's input in, before the model runs, so
  // it marks where this turn's output starts even when the earlier state could not be read.
  let inputMessageCount: number | undefined;
  let valuesEvents = 0;

  try {
    const stream = (await app.stream(
      { messages, dataContexts, graphs },
      { ...config, streamMode: ["messages", "values"] }
    )) as AsyncIterable<[string, any]>;
    for await (const [mode, payload] of stream) {
      if (signal.aborted) break;
      if (mode === "messages") {
        const chunk = (payload as any)[0];
        // Tool results the model node produces arrive here too, and are not reply text.
        const chunkText = chunk?.getType?.() === "tool" ? "" : messageTextToString(chunk?.content);
        if (chunkText) {
          // Each model call's chunks share an id of their own.
          if (accumulated && chunk.id !== textMessageId) accumulated += kReplySeparator;
          textMessageId = chunk.id;
          accumulated += chunkText;
          if (onToken && shouldFlush(accumulated, lastEmitted)) {
            onToken(messageTextToString(accumulated));
            lastEmitted = accumulated.length;
          }
        }
      } else if (mode === "values") {
        const msgs = (payload as any)?.messages;
        if (Array.isArray(msgs) && msgs.length) {
          inputMessageCount ??= msgs.length;
          valuesEvents++;
          finalMessages = msgs;
        }
      }
    }
  } catch (streamError) {
    if (isAbortError(streamError, signal)) {
      return { status: "cancelled" };
    }
    throw streamError;
  }

  // Flush trailing text (a mixed text+tool turn's terminal payload carries no text).
  if (onToken && accumulated.length > lastEmitted) {
    onToken(messageTextToString(accumulated));
  }

  if (signal.aborted) {
    return { status: "cancelled" };
  }

  const finalMessage = finalMessages[finalMessages.length - 1];
  let built: Record<string, unknown> = finalMessage
    ? await buildResponse(finalMessage, toolset)
    : { response: messageTextToString(accumulated) };
  let replyText = messageTextToString(accumulated);

  // With no separate starting state, only the last message is known to be this turn's.
  const turnMessages = finalMessages.slice(valuesEvents > 1 ? inputMessageCount : -1);
  const usage = sumUsage(turnMessages);
  if (usage) built = { ...built, usage };
  const replies = turnMessages.filter((message) => message.getType?.() === "ai");
  // `usage` is one total for the turn, so the number of calls behind it is reported beside it.
  const modelCalls = replies.filter((reply) => reply.content !== kReferenceLoopReply).length;
  built = { ...built, modelCalls: Math.max(1, modelCalls) };
  if (replies.length > 1) {
    replyText = replies.map((reply) => messageTextToString(reply.content)).filter(Boolean).join(kReplySeparator);
    if (typeof built.response === "string") built = { ...built, response: replyText };
  }
  return withAccumulatedResponse(built, replyText);
}
