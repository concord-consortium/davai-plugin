// buildResponse never touches the model, so the LangGraph app (and the provider
// clients it would build) is mocked out entirely.
jest.mock("./agent/utils/llm-utils", () => ({
  getLangApp: jest.fn(),
}));

import { getLangApp } from "./agent/utils/llm-utils";
import { AIMessage, AIMessageChunk, HumanMessage, ToolMessage } from "@langchain/core/messages";
import { buildResponse, runTurn, sumUsage } from "./runner";

describe("buildResponse usage passthrough", () => {
  it("attaches usage_metadata to plain responses", async () => {
    const message: any = {
      content: "hi",
      usage_metadata: {
        input_tokens: 100,
        output_tokens: 5,
        input_token_details: { cache_read: 80, cache_creation: 0 },
      },
    };
    const out: any = await buildResponse(message);
    expect(out.response).toBe("hi");
    expect(out.usage).toEqual(message.usage_metadata);
  });

  it("omits usage when the message has none", async () => {
    const out: any = await buildResponse({ content: "hi" });
    expect(out.usage).toBeUndefined();
  });

  it("still coerces Anthropic content-block arrays to a string", async () => {
    const message: any = {
      content: [{ type: "text", text: "hello" }, { type: "text", text: " world" }],
      usage_metadata: { input_tokens: 10, output_tokens: 2 },
    };
    const out: any = await buildResponse(message);
    expect(out.response).toBe("hello world");
    expect(out.usage).toEqual(message.usage_metadata);
  });
});

describe("runTurn tool set", () => {
  const useReply = (reply: any) => {
    const app = {
      getState: jest.fn(async () => ({ values: { messages: [] } })),
      stream: jest.fn(async (..._args: any[]) => (async function* () {
        yield ["values", { messages: [reply] }];
      })()),
    };
    (getLangApp as jest.Mock).mockResolvedValue(app);
    return app;
  };
  const turn = { llmId: "{}", threadId: "t1", message: "hi" };

  it("hands the turn's tool set to the model", async () => {
    const app = useReply({ content: "ok" });
    await runTurn({ ...turn, toolset: 2 });
    expect(app.stream.mock.calls[0][1].configurable.toolset).toBe(2);
  });

  it("uses tool set 1 when the turn names none", async () => {
    const app = useReply({ content: "ok" });
    await runTurn(turn);
    expect(app.stream.mock.calls[0][1].configurable.toolset).toBe(1);
  });

  it("answers a tool turn's next call from that tool set's tools", async () => {
    useReply({
      content: "",
      tool_calls: [{ id: "call-2", name: "create_graph", args: { dataContext: "Mammals", xAttribute: "Mass" } }],
    });
    const out = await runTurn({
      kind: "tool", llmId: "{}", threadId: "t1", toolset: 2,
      message: { content: "done", tool_call_id: "call-1" },
    });
    expect(out.type).toBe("create_graph");
    expect(out.request).toEqual({ dataContext: "Mammals", xAttribute: "Mass" });
  });
});

describe("runTurn over several model calls", () => {
  const useStream = (prior: any[], events: [string, any][]) => {
    (getLangApp as jest.Mock).mockResolvedValue({
      getState: jest.fn(async () => ({ values: { messages: prior } })),
      stream: jest.fn(async () => (async function* () { yield* events; })()),
    });
  };
  const turn = { llmId: "{}", threadId: "t1", message: "hi", toolset: 2 };
  const usage = (input: number, output: number) =>
    ({ input_tokens: input, output_tokens: output, total_tokens: input + output });
  const chunk = (id: string, content: string): [string, any] => ["messages", [new AIMessageChunk({ id, content }), {}]];
  const referenceReply = (content: string) => new AIMessage({
    content,
    tool_calls: [{ id: "r1", name: "get_codap_api_reference", args: {} }],
    usage_metadata: usage(10, 2),
  });
  // LangGraph reports a node's tool results on the "messages" stream as well as model text.
  const toolResult = new ToolMessage({ content: "API DOCUMENTATION", tool_call_id: "r1" });
  const events = (first: string, last: AIMessage): [string, any][] => [
    ...(first ? [chunk("a", first)] : []),
    ["messages", [toolResult, {}]],
    chunk("b", "Done"),
    chunk("b", "."),
    ["values", { messages: [new HumanMessage("hi"), referenceReply(first), toolResult, last] }],
  ];

  it("streams and returns the text of every model call in the turn as one reply", async () => {
    useStream([], events("Let me check.", new AIMessage("Done.")));
    const tokens: string[] = [];
    const out = await runTurn(turn, { onToken: text => tokens.push(text) });

    expect(out.response).toBe("Let me check.\n\nDone.");
    expect(tokens[tokens.length - 1]).toBe(out.response);
    expect(tokens.every(text => out.response.startsWith(text))).toBe(true);
    expect(out.status).toBeUndefined();
  });

  it("adds no blank line for a model call that wrote nothing", async () => {
    useStream([], events("", new AIMessage("Done.")));
    const tokens: string[] = [];
    const out = await runTurn(turn, { onToken: text => tokens.push(text) });

    expect(out.response).toBe("Done.");
    expect(tokens.every(text => out.response.startsWith(text))).toBe(true);
  });

  it("attaches the whole turn's text to a tool call", async () => {
    const last = new AIMessage({
      content: "Done.",
      tool_calls: [{ id: "c1", name: "create_request", args: { action: "get", resource: "x" } }],
    });
    useStream([], events("Let me check.", last));
    const out = await runTurn(turn);

    expect(out.status).toBe("requires_action");
    expect(out.response).toBe("Let me check.\n\nDone.");
  });

  it("reports the usage of this turn's model calls only", async () => {
    const earlier = [new HumanMessage("earlier"), new AIMessage({ content: "ok", usage_metadata: usage(1000, 100) })];
    useStream(earlier, [["values", { messages: [
      ...earlier,
      new HumanMessage("hi"),
      referenceReply(""),
      toolResult,
      new AIMessage({ content: "Done.", usage_metadata: usage(30, 5) }),
    ] }]]);
    const out = await runTurn(turn);

    expect(out.usage).toEqual(usage(40, 7));
    expect(out.response).toBe("Done.");
  });

  it("adds up token usage over every model call in the turn", () => {
    expect(sumUsage([
      { usage_metadata: { input_tokens: 10, output_tokens: 2, total_tokens: 12, input_token_details: { cache_read: 4 } } },
      { content: "tool result" },
      { usage_metadata: { input_tokens: 30, output_tokens: 5, total_tokens: 35, input_token_details: { cache_read: 6 } } },
    ])).toEqual({ input_tokens: 40, output_tokens: 7, total_tokens: 47, input_token_details: { cache_read: 10 } });
    expect(sumUsage([{ content: "x" }])).toBeUndefined();
  });
});
