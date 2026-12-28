import * as dotenv from "dotenv";
dotenv.config();

import { ChatOpenAI } from "@langchain/openai";
import { START, END, StateGraph, Annotation } from "@langchain/langgraph";
import { ChatGoogleGenerativeAI } from "@langchain/google-genai";
import { ChatAnthropic } from "@langchain/anthropic";
import { AIMessage, BaseMessage, SystemMessage, ToolMessage } from "@langchain/core/messages";
import { MemorySaver } from "@langchain/langgraph";
import { instructions, instructionsToolset2 } from "../text/instructions.js";
import { descriptionGuidance } from "../text/description-templates.js";
import { codapApiDoc } from "../text/codap-api-documentation.js";
import {
  extractToolCalls,
  toolCallResponse,
  toolsFor,
  TOOL_NOT_COMPLETED_ERROR,
  type Toolset,
} from "./tool-utils.js";
import { kApiReferenceToolName } from "./toolset-schemas.js";
import { trimHistory } from "./utils.js";
import { kReferenceLoopReply } from "../constants.js";
import { getAnthropicKey, getGoogleKey, getOpenAIKey } from "./env-utils.js";

// In-VM checkpointer: conversation state lives in this microVM's memory for the
// session's life. AgentCore pins every request carrying the same runtimeSessionId
// (== thread_id) to this same VM, so no shared/serialized store is needed.
const checkpointer = new MemorySaver();

let llmInstances: Record<string, any> = {};

// The system prompt is split at a cache boundary: the stable prefix (identical for every
// request using the same tool set) versus the per-request CODAP state. Built as plain
// strings, not a ChatPromptTemplate, so the API doc's braces need no escaping and
// Anthropic's cache_control content blocks can be attached directly. Tool set 2 leaves the
// API doc out: its focused tools don't need it, and the model can fetch it with a tool.
const STABLE_SYSTEM_PREFIXES: Record<Toolset, string> = {
  1: `${instructions}

${descriptionGuidance}

      ### CODAP API documentation:
      ${codapApiDoc}`,
  2: `${instructionsToolset2}

${descriptionGuidance}`,
};

const volatileSystemSuffix = (dataContexts: any, graphs: any) => `

      ### Current CODAP Data Contexts:
      ${JSON.stringify(dataContexts || {}, null, 2)}

      ### Current CODAP Graphs:
      ${JSON.stringify(graphs || [], null, 2)}`;

// Anthropic prompt caching is opt-in per request: the cache_control breakpoint on the
// stable block caches everything before it (the static tool definitions render ahead of
// the system prompt, so they are covered too). Reads bill at ~0.1x input, and the
// prefix is identical across users and turns, so every turn after the first within the
// cache TTL hits it. Other providers cache automatically on their side and get the
// same text as a single plain string — the split must not change prompt bytes.
export const buildSystemMessage = (provider: string, dataContexts: any, graphs: any, toolset: Toolset = 1) => {
  const stable = STABLE_SYSTEM_PREFIXES[toolset];
  const volatile = volatileSystemSuffix(dataContexts, graphs);
  if (provider === "Anthropic") {
    return new SystemMessage({
      content: [
        { type: "text", text: stable, cache_control: { type: "ephemeral" } },
        { type: "text", text: volatile },
      ] as any,
    });
  }
  return new SystemMessage({ content: stable + volatile });
};

// OpenAI reasoning models (gpt-5 and later families, and the o-series). These are routed through
// the Responses API and built without a temperature — they only accept the default, and
// Responses can reject the parameter outright (see createModelInstance). Standard chat
// models stay on Chat Completions with temperature 0.
const isOpenAIReasoningModel = (id: string) => /^(gpt-[5-9]|o\d)/i.test(id);

// Anthropic models that accept output_config.effort (Opus 4.5+, Sonnet 4.6+, every
// generation-5 model including Haiku 5.5; NOT Haiku 4.5 or earlier Haiku models, which
// have no effort parameter).
const isAnthropicEffortModel = (id: string) => !/^claude-haiku-[1-4](?:-|$)/.test(id);

// Generation-5 Claude models sign each thinking block against the system prompt, tools and
// messages that came before it, and reject the block (400) if any of those has changed when
// it is sent back. DAVAI's system prompt carries the current datasets and graphs, which do
// change between turns, and long conversations are trimmed. So these models are told to
// drop a block that no longer matches and carry on without that reasoning.
// Setting thinking explicitly also matters on its own: @langchain/anthropic otherwise
// assumes thinking is disabled and refuses the xhigh and max effort levels.
const isAnthropicSignedThinkingModel = (id: string) => /^claude-[a-z]+(?:-[a-z]+)*-(?:[5-9]|\d{2,})(?:-|$)/.test(id);
// Thinking counts against the output limit, so the limit has to cover both the thinking and
// the reply. The library's default left no room for a reply after a long think.
const kAnthropicMaxOutputTokens = 16000;
const kThinkingBindingBeta = "thinking-binding-controls-2026-08-01";
const kDropMismatchedThinking = {
  type: "adaptive",
  block_binding: { prefix_mismatch_behavior: "drop_block" },
};

export const createModelInstance = async (llm: string, effort?: string) => {
  const llmObj = JSON.parse(llm);
  const { id, provider } = llmObj;

  if (provider === "OpenAI") {
    const apiKey = await getOpenAIKey();
    if (isOpenAIReasoningModel(id)) {
      // Reasoning models (gpt-5 and later, o-series) go through the Responses API
      // (/v1/responses): Chat Completions rejects reasoning_effort when function tools are
      // bound (400), while Responses supports it and preserves the model's reasoning across
      // tool-call round trips. Temperature is omitted entirely — these models only accept
      // the default, and Responses can reject the parameter outright.
      return new ChatOpenAI({
        model: id,
        apiKey,
        useResponsesApi: true,
        ...(effort ? { reasoning: { effort: effort as any } } : {}),
      });
    }
    return new ChatOpenAI({
      model: id,
      temperature: 0,
      apiKey,
    });
  }

  if (provider === "Google") {
    const apiKey = await getGoogleKey();
    // No effort/thinking-level here: the installed @langchain/google-genai 2.2.0 only
    // supports LOW/MEDIUM/HIGH (no "minimal") for thinkingLevel, so forwarding the config's
    // Gemini levels would send invalid requests. Gemini effort is disabled for now (its
    // llmList entries carry no effortLevels); leave these models exactly as they were.
    return new ChatGoogleGenerativeAI({
      model: id,
      temperature: 0,
      apiKey,
    });
  }

  if (provider === "Anthropic") {
    const apiKey = await getAnthropicKey();
    // No sampling parameters for any Claude model. The Anthropic SDK that
    // @langchain/anthropic 1.6 uses sends API version 2026-10-21, which answers 400 to
    // temperature, top_p or top_k on every model, older ones included.
    return new ChatAnthropic({
      model: id,
      apiKey,
      maxTokens: kAnthropicMaxOutputTokens,
      ...(effort && isAnthropicEffortModel(id) ? { outputConfig: { effort: effort as any } } : {}),
      ...(isAnthropicSignedThinkingModel(id) ? {
        thinking: kDropMismatchedThinking as any,
        betas: [kThinkingBindingBeta],
      } : {}),
    });
  }

  throw new Error(`Unsupported LLM provider: ${provider}`);
};

export const getOrCreateModelInstance = async (
  llmId: string, effort?: string, toolset: Toolset = 1
): Promise<any> => {
  const cacheKey = `${llmId}::${effort ?? ""}::${toolset}`;
  if (!llmInstances[cacheKey]) {
    const model = await createModelInstance(llmId, effort);
    const { provider } = JSON.parse(llmId);
    const callOptions: Record<string, any> =
      provider === "Anthropic"
        // Anthropic uses disable_parallel_tool_use in tool_choice instead of parallel_tool_calls
        ? { tool_choice: { type: "auto", disable_parallel_tool_use: true } }
        : { parallel_tool_calls: false };
    llmInstances[cacheKey] = (model as any).bindTools(toolsFor(toolset), callOptions);
  }

  return llmInstances[cacheKey];
};

export const kMaxReferenceFetchesPerTurn = 2;
// Room for every fetch, one refusal, and one more chance to act on it.
const kMaxModelCallsPerTurn = kMaxReferenceFetchesPerTurn + 2;
const kReferenceAlreadyGiven = "The API reference is already in this conversation.";

// Every call in the reply needs a result, or the provider rejects the next request.
const answerReferenceCalls = (reply: BaseMessage, referenceContent: string) =>
  extractToolCalls(reply).map((toolCall) => new ToolMessage({
    name: toolCall.name,
    tool_call_id: toolCall.id,
    content: toolCall.name === kApiReferenceToolName
      ? referenceContent
      : JSON.stringify({ status: "error", error: TOOL_NOT_COMPLETED_ERROR }),
  }));

const isReference = (message: BaseMessage) =>
  message.getType() === "tool" && message.content === codapApiDoc;

// Anthropic caches only up to a marked block, and the system prompt's mark comes before the
// conversation. Marking the latest copy alone keeps a request within Anthropic's limit of four
// marks. The mark is added to what is sent, not to the stored conversation, because no other
// provider takes it.
const withReferenceCached = (provider: string, messages: BaseMessage[]) => {
  const latest = provider === "Anthropic" ? messages.map(isReference).lastIndexOf(true) : -1;
  return messages.map((message, index) => index !== latest ? message : new ToolMessage({
    name: message.name,
    tool_call_id: (message as ToolMessage).tool_call_id,
    content: [{ type: "text", text: codapApiDoc, cache_control: { type: "ephemeral" } }] as any,
  }));
};

// The API reference is text this server already holds, so a request for it is answered
// here and the model is asked again, rather than sending the call to the plugin. The
// number of model calls is bounded so a model that keeps asking cannot run up cost.
export const callModel = async (state: any, modelConfig: any) => {
  const { llmId, effort, toolset } = modelConfig.configurable;
  const llm = await getOrCreateModelInstance(llmId, effort, toolset);

  const { provider } = JSON.parse(llmId);
  const systemMessage = buildSystemMessage(provider, state.dataContexts, state.graphs, toolset);

  const added: BaseMessage[] = [];
  for (let modelCalls = 1; ; modelCalls++) {
    const trimmedMessages = await trimHistory(state.messages.concat(added));
    const reply = await llm.invoke([systemMessage, ...withReferenceCached(provider, trimmedMessages)]);
    added.push(reply);

    if (toolset !== 2 || extractToolCalls(reply)[0]?.name !== kApiReferenceToolName) break;

    // The reference is long, so it is sent again only when the next call would not carry it.
    const alreadyGiven = (await trimHistory(state.messages.concat(added))).some(isReference);
    added.push(...answerReferenceCalls(
      reply, alreadyGiven || modelCalls > kMaxReferenceFetchesPerTurn ? kReferenceAlreadyGiven : codapApiDoc
    ));
    if (modelCalls === kMaxModelCallsPerTurn) {
      added.push(new AIMessage(kReferenceLoopReply));
      break;
    }
  }

  return { messages: added };
};

export const buildResponse = async (message: BaseMessage) => {
  const toolCalls = extractToolCalls(message);

  // If there are tool calls, we need to handle them first.
  if (toolCalls?.[0]) {
    return await toolCallResponse(toolCalls[0]);
  } else {
    return { response: message.content };
  }
};

// define custom state annotation that includes CODAP data
const StateAnnotation = Annotation.Root({
  messages: Annotation<BaseMessage[]>({
    reducer: (x, y) => x.concat(y),
  }),
  dataContexts: Annotation<Record<string, any>>({
    reducer: (x, y) => y || x || {},
  }),
  graphs: Annotation<any[]>({
    reducer: (x, y) => y || x || [],
  }),
});

const workflow = new StateGraph(StateAnnotation)
  .addNode("model", callModel)
  .addEdge(START, "model")
  .addEdge("model", END);

const devMode = process.env.DEV_MODE === "true";
if (devMode) {
  console.log("DEV_MODE: langApp instances will be cached per sessionId");
}

export const getLangApp = async () => {
  // MemorySaver needs no async setup.
  return workflow.compile({ checkpointer });
};
