import { ToolMessage, type BaseMessage } from "@langchain/core/messages";
import { tool, ToolInputParsingException } from "@langchain/core/tools";
import { kToolset2Specs, type ToolSpec } from "./toolset-schemas.js";

type SimpleTool = {
  invoke: (input: unknown) => Promise<string>;
  name: string;
};
interface CreateRequestParams {
  action: string;
  resource: string;
  values?: Record<string, unknown>;
}

const createRequestJsonSchema = {
  type: "object",
  properties: {
    action: { type: "string" },
    resource: { type: "string" },
    values: { type: "object", additionalProperties: true },
  },
  required: ["action", "resource"],
  additionalProperties: false,
} as const;

const getDatasetSummaryJsonSchema = {
  type: "object",
  properties: {
    dataContext: { type: "string" },
  },
  required: ["dataContext"],
  additionalProperties: false,
} as const;

const sonifyGraphJsonSchema = {
  type: "object",
  properties: {
    graphID: { type: "integer" },
  },
  required: ["graphID"],
  additionalProperties: false,
} as const;

/**
 * Normalize the arguments for a tool invocation. This function will attempt to parse and
 * structure the raw arguments into the correct format since LLMs sometimes use incorrect
 * formats intermittently.
 * @param args The raw arguments to normalize.
 * @returns The normalized arguments.
 */
const normalizeArgs = <T>(args: unknown): Partial<T> => {
  try {
    let a: unknown = args;
    if (typeof a === "string") a = JSON.parse(a);
    if (typeof a !== "object" || a === null) {
      return { value: a } as unknown as Partial<T>;
    }
    if ("input" in (a as Record<string, unknown>)) {
      const inputVal = (a as Record<string, unknown>).input;
      if (typeof inputVal === "string") return normalizeArgs<T>(JSON.parse(inputVal));
      if (typeof inputVal === "object" && inputVal !== null) return normalizeArgs<T>(inputVal);
    }
    return a as Partial<T>;
  } catch {
    return {};
  }
};

const coerceGraphIdtoInteger = (v: unknown): number => {
  if (typeof v === "number" && Number.isInteger(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    if (Number.isFinite(n)) return Math.trunc(n);
  }

  throw new Error("Invalid or missing graphID");
};

const makeCreateRequestTool = (description: string) => tool(
  async (rawArgs: unknown) => {
    try {
      const args = normalizeArgs<CreateRequestParams>(rawArgs);
      const { action, resource, values } = args;
      return JSON.stringify({ action, resource, values });
    } catch (error) {
      return JSON.stringify({
        status: "error",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  },
  {
    name: "create_request",
    description,
    schema: createRequestJsonSchema as any,
  }
);

export const createRequestTool = makeCreateRequestTool(
  "Create a request to send to the CODAP Data Interactive API"
);

// In tool set 2 the generic tool is the fallback, and the system prompt does not include the
// API reference, so the model needs to be told both things here.
const fallbackCreateRequestTool = makeCreateRequestTool(
  "Send any other request to the CODAP Data Interactive API. Use this only when no other tool fits. " +
  "Call get_codap_api_reference first if you have not seen the API reference in this conversation."
);

export const sonifyGraphTool = tool(
  async (rawArgs: unknown) => {
    try {
      const args = normalizeArgs<{ graphID?: unknown; value?: unknown }>(rawArgs);
      const graphID = args.graphID ?? args.value;
      const finalGraphID = coerceGraphIdtoInteger(graphID);
      return JSON.stringify({ graphID: finalGraphID });
    } catch (error) {
      return JSON.stringify({
        status: "error",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  },
  {
    name: "sonify_graph",
    description: "Sonify the graph requested by the user",
    schema: sonifyGraphJsonSchema as any,
  }
);

// The plugin computes the summary from CODAP's cases; the server only passes the name on.
// Arguments are schema-validated before this runs, and toolCallResponse turns a validation
// failure or a throw here into an answerable error result.
export const getDatasetSummaryTool = tool(
  async (rawArgs: unknown) => {
    const { dataContext } = normalizeArgs<{ dataContext?: unknown }>(rawArgs);
    const name = typeof dataContext === "string" ? dataContext.trim() : "";
    if (!name) throw new Error("Invalid or missing dataContext");
    return JSON.stringify({ dataContext: name });
  },
  {
    name: "get_dataset_summary",
    description: "Get a summary of a dataset for describing it: the number of cases at each level, " +
      "and each attribute's type, unit, range or categories, and number of missing values. " +
      "Use this instead of requesting the dataset's cases.",
    schema: getDatasetSummaryJsonSchema as any,
  }
);

// Models sometimes send a list of names as JSON text, on its own or inside a list. The plugin does
// the same in create-adornment.ts, which cannot be imported here.
const unwrapNames = (raw: unknown): string[] => {
  if (Array.isArray(raw)) return raw.flatMap(unwrapNames);
  const text = String(raw).trim();
  if (/^["[]/.test(text)) {
    try {
      return unwrapNames(JSON.parse(text));
    } catch {
      // Not JSON after all, so it is read as a plain name.
    }
  }
  return [text.replace(/^(["'])(.*)\1$/, "$2").trim()];
};

// The plugin does the work of these tools; the server only passes the validated arguments on.
const makePassThroughTool = ({ name, description, schema }: ToolSpec) => tool(
  async (rawArgs: unknown) => {
    const args = { ...normalizeArgs<Record<string, unknown>>(rawArgs) };
    if (name === "get_graph") {
      if (!/^\s*\d+\s*$/.test(String(args.graphID))) {
        throw new ToolInputParsingException("graphID must be a graph's numeric ID");
      }
      args.graphID = Number(args.graphID);
    }
    if (typeof args.graph === "number") args.graph = String(args.graph);
    if (Array.isArray(args.types)) args.types = unwrapNames(args.types);
    return JSON.stringify(args);
  },
  { name, description, schema: schema as any }
);

export type Toolset = 1 | 2;

export const toToolset = (value: unknown): Toolset => value === 2 ? 2 : 1;

const toolsets: Record<Toolset, SimpleTool[]> = {
  1: [createRequestTool as any, sonifyGraphTool as any, getDatasetSummaryTool as any],
  2: [
    ...kToolset2Specs.map((spec) => makePassThroughTool(spec) as any),
    getDatasetSummaryTool as any,
    sonifyGraphTool as any,
    fallbackCreateRequestTool as any,
  ],
};

export const toolsFor = (toolset: Toolset): SimpleTool[] => toolsets[toolset];

export const tools: SimpleTool[] = toolsFor(1);

const describeType = (schema: any): string => {
  if (schema.anyOf) return schema.anyOf.map(describeType).join(" or ");
  if (schema.enum) return schema.enum.map((value: unknown) => JSON.stringify(value)).join(" or ");
  if (schema.type === "array") return `array of ${describeType(schema.items)}s`;
  return schema.type;
};

const describeArguments = ({ name, schema }: { name: string; schema: any }) => {
  const args = Object.entries(schema.properties).map(([key, value]) =>
    `${key} (${describeType(value)}, ${schema.required.includes(key) ? "required" : "optional"})`);
  return `Arguments of ${name}: ${args.join(", ") || "none"}.`;
};

// The schema asks for the adornment types only as a list, but some models send a string anyway. It is
// made a list before the arguments are validated, which would reject it.
const listAdornmentTypes = (toolCall: any) =>
  toolCall?.name === "create_adornment" && typeof toolCall.args?.types === "string"
    ? { ...toolCall.args, types: unwrapNames(toolCall.args.types) }
    : toolCall.args;

export const toolCallResponse = async (toolCall: any, toolset: Toolset = 1) => {
  const definedTool = toolsFor(toolset).find((t) => t.name === toolCall?.name);
  try {
    if (!definedTool) throw new Error(`Tool ${toolCall.name} not found`);

    const toolResult = await (definedTool as any).invoke(toolset === 2 ? listAdornmentTypes(toolCall) : toolCall.args);
    const parsedResult = JSON.parse(toolResult);

    return {
      request: parsedResult,
      status: "requires_action",
      tool_call_id: toolCall.id,
      type: definedTool.name,
    };
  } catch (error) {
    // A tool_use MUST be answered by a tool_result or the Anthropic thread is left
    // permanently broken (INVALID_TOOL_RESULTS). Throwing here would skip the client's
    // tool round-trip and orphan the tool_use. Instead return an answerable error
    // response: the client forwards it back as the tool result and the model recovers.
    let message = error instanceof Error ? error.message : String(error);
    // LangChain does not say what was wrong with the arguments, so the model is told what the
    // tool takes. Tool set 1's text must not change while released plugins use it.
    if (toolset === 2 && definedTool && error instanceof ToolInputParsingException) {
      message = `${message}. ${describeArguments(definedTool as any)}`;
    }
    return {
      request: { status: "error", error: message },
      status: "requires_action",
      tool_call_id: toolCall?.id,
      type: toolCall?.name ?? "unknown",
    };
  }
};

export const extractToolCalls = (lastMessage: BaseMessage | undefined): any[] => {
  if (!lastMessage || !("tool_calls" in lastMessage) || !Array.isArray((lastMessage as any).tool_calls)) {
    return [];
  }
  return (lastMessage as any).tool_calls;
};

/**
 * Find tool_call ids in the thread that were never answered by a ToolMessage.
 * Anthropic rejects any thread where a tool_use lacks a following tool_result, so
 * these are the ids the server must synthesize results for. Order = first
 * appearance; duplicates removed. Pure: accepts plain message-shaped objects.
 */
export function getUnansweredToolCallIds(messages: BaseMessage[]): string[] {
  const answered = new Set<string>();
  for (const message of messages) {
    const toolCallId = (message as any).tool_call_id;
    if (typeof toolCallId === "string") answered.add(toolCallId);
  }

  const unanswered: string[] = [];
  const seen = new Set<string>();
  for (const message of messages) {
    const toolCalls = (message as any).tool_calls;
    if (!Array.isArray(toolCalls)) continue;
    for (const toolCall of toolCalls) {
      const id = toolCall?.id;
      if (typeof id === "string" && !answered.has(id) && !seen.has(id)) {
        seen.add(id);
        unanswered.push(id);
      }
    }
  }
  return unanswered;
}

export const TOOL_NOT_COMPLETED_ERROR =
  "The previous tool call did not complete and produced no result.";

/**
 * Synthesize an error tool_result (ToolMessage) for every tool_use in the thread
 * that was never answered, so the next model call satisfies Anthropic's
 * "every tool_use needs a tool_result" rule. Pass the id the current tool-job is
 * already answering as `answeringToolCallId` so it is not double-answered.
 */
export function buildToolRepairMessages(
  priorMessages: BaseMessage[],
  answeringToolCallId?: string
): ToolMessage[] {
  return getUnansweredToolCallIds(priorMessages)
    .filter((id) => id !== answeringToolCallId)
    .map((id) =>
      new ToolMessage({
        tool_call_id: id,
        content: JSON.stringify({ status: "error", error: TOOL_NOT_COMPLETED_ERROR }),
      })
    );
}
