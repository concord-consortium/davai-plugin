// Most of these tests never need a model, so the LangGraph app is mocked out. The ones that run
// the real graph load it with requireActual and script the provider client underneath it.
jest.mock("./agent/utils/llm-utils", () => ({
  getLangApp: jest.fn(),
}));

// One entry per model call, in order. `text` is streamed in small chunks.
interface ScriptedReply {
  text: string;
  calls?: { id: string; name: string }[];
  usage?: { input_tokens: number; output_tokens: number; total_tokens: number };
  onStart?: () => void;
}
const mockScript: ScriptedReply[] = [];
// The messages each model call was sent, in order.
const mockSent: any[][] = [];
jest.mock("@langchain/openai", () => {
  const { BaseChatModel } = jest.requireActual("@langchain/core/language_models/chat_models") as any;
  const { AIMessageChunk } = jest.requireActual("@langchain/core/messages") as any;
  const { ChatGenerationChunk } = jest.requireActual("@langchain/core/outputs") as any;
  class ScriptedModel extends BaseChatModel {
    _llmType() { return "scripted"; }
    bindTools() { return this; }
    async _generate(): Promise<any> { throw new Error("The scripted model only streams"); }
    async *_streamResponseChunks(messages: any, _options: any, runManager: any) {
      mockSent.push(messages);
      const reply = mockScript.shift();
      if (!reply) throw new Error("No scripted reply left");
      reply.onStart?.();
      const parts: any[] = (reply.text.match(/.{1,4}/g) ?? []).map((content) => ({ content }));
      parts.push({
        content: "",
        usage_metadata: reply.usage,
        tool_call_chunks: (reply.calls ?? []).map(({ id, name }, index) => ({ id, name, args: "{}", index })),
      });
      for (const part of parts) {
        const chunk = new ChatGenerationChunk({ text: part.content, message: new AIMessageChunk(part) });
        await runManager?.handleLLMNewToken(part.content, undefined, undefined, undefined, undefined, { chunk });
        yield chunk;
      }
    }
  }
  return { ChatOpenAI: jest.fn(() => new (ScriptedModel as any)({})) };
});

import { getLangApp } from "./agent/utils/llm-utils";
import { TextEncoder } from "util";
import { ReadableStream } from "node:stream/web";
import { AIMessage, AIMessageChunk, HumanMessage, ToolMessage } from "@langchain/core/messages";
import { buildResponse, runTurn, sumUsage } from "./runner";
import { codapApiDoc } from "./agent/text/codap-api-documentation";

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
        yield ["values", { messages: [] }];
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
  // The graph's state once the turn's input is in, before the model runs.
  const inputState = (earlier: any[] = []): [string, any] =>
    ["values", { messages: [...earlier, new HumanMessage("hi")] }];
  const events = (first: string, last: AIMessage): [string, any][] => [
    inputState(),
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

  const earlierTurn = () =>
    [new HumanMessage("earlier"), new AIMessage({ content: "Before.", usage_metadata: usage(1000, 100) })];
  const finishedState = (earlier: any[]): [string, any] => ["values", { messages: [
    ...earlier,
    new HumanMessage("hi"),
    referenceReply(""),
    toolResult,
    new AIMessage({ content: "Done.", usage_metadata: usage(30, 5) }),
  ] }];

  it("reports the usage of this turn's model calls only", async () => {
    const earlier = earlierTurn();
    useStream(earlier, [inputState(earlier), finishedState(earlier)]);
    const out = await runTurn(turn);

    expect(out.usage).toEqual(usage(40, 7));
    expect(out.response).toBe("Done.");
  });

  it("keeps earlier turns out of the reply when the thread state cannot be read", async () => {
    const earlier = earlierTurn();
    useStream([], [inputState(earlier), finishedState(earlier)]);
    (await getLangApp()).getState = jest.fn(async () => { throw new Error("unreadable"); }) as any;
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    const out = await runTurn(turn);
    warn.mockRestore();

    expect(out.response).toBe("Done.");
    expect(out.usage).toEqual(usage(40, 7));
  });

  it("treats only the last message as this turn's when the graph reports no starting state", async () => {
    useStream([], [finishedState(earlierTurn())]);
    const out = await runTurn(turn);

    expect(out.response).toBe("Done.");
    expect(out.usage).toEqual(usage(30, 5));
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

// The turn's text and usage are worked out from what LangGraph streams, so these run the
// compiled graph itself to hold those assumptions down.
describe("runTurn on the real graph", () => {
  let realApp: any;
  beforeAll(async () => {
    process.env.OPENAI_API_KEY = "dummy-openai-key";
    Object.assign(global, { TextEncoder, ReadableStream });
    realApp = await (jest.requireActual("./agent/utils/llm-utils") as any).getLangApp();
  });
  beforeEach(() => {
    mockScript.length = 0;
    mockSent.length = 0;
    (getLangApp as jest.Mock).mockResolvedValue(realApp);
  });

  const turn = (threadId: string) =>
    ({ llmId: JSON.stringify({ id: "gpt-4.1", provider: "OpenAI" }), threadId, message: "hi", toolset: 2 });
  const usage = (input: number, output: number) =>
    ({ input_tokens: input, output_tokens: output, total_tokens: input + output });
  const reference = (text: string, id: string): ScriptedReply =>
    ({ text, calls: [{ id, name: "get_codap_api_reference" }], usage: usage(10, 2) });
  const run = async (threadId: string, ...replies: ScriptedReply[]) => {
    mockScript.push(...replies);
    const tokens: string[] = [];
    const out = await runTurn(turn(threadId), { onToken: text => tokens.push(text) });
    return { out, tokens };
  };
  const expectOwnReply = (result: { out: any; tokens: string[] }, response: string, input: number, output: number) => {
    expect(result.out.response).toBe(response);
    expect(result.tokens[result.tokens.length - 1]).toBe(response);
    expect(result.tokens.every(text => response.startsWith(text))).toBe(true);
    expect(result.tokens.some(text => text.includes(codapApiDoc.trim().slice(0, 40)))).toBe(false);
    expect(result.out.usage).toMatchObject(usage(input, output));
  };

  it("gives each turn of a thread its own text and usage, across model calls", async () => {
    const first = await run("real-1",
      reference("Let me check.", "r1"), { text: "All done. Bye.", usage: usage(30, 5) });
    expectOwnReply(first, "Let me check.\n\nAll done. Bye.", 40, 7);

    const second = await run("real-1",
      reference("Looking again.", "r2"), { text: "Finished.", usage: usage(50, 6) });
    expectOwnReply(second, "Looking again.\n\nFinished.", 60, 8);

    (getLangApp as jest.Mock).mockResolvedValue({
      getState: async () => { throw new Error("unreadable"); },
      stream: realApp.stream.bind(realApp),
    });
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    const third = await run("real-1", { text: "Just this.", usage: usage(70, 3) });
    warn.mockRestore();
    expectOwnReply(third, "Just this.", 70, 3);
  });

  describe("the CODAP state in a tool turn's prompt", () => {
    const toolTurn = (threadId: string, toolset: number | undefined, extra = {}) => ({
      kind: "tool" as const, llmId: turn(threadId).llmId, threadId, toolset,
      message: { content: "done", tool_call_id: "c1" }, ...extra,
    });
    const promptAfterToolResult = async (threadId: string, toolset: number | undefined, extra = {}) => {
      mockScript.push({ text: "", calls: [{ id: "c1", name: "create_request" }] }, { text: "Done." });
      await runTurn({
        ...turn(threadId), toolset, dataContexts: { Mammals: { name: "Mammals" } } as any, graphs: [{ id: 7 }],
      });
      await runTurn(toolTurn(threadId, toolset, extra));
      expect(mockSent).toHaveLength(2);
      const prompt = mockSent[1][0].content as string;
      return prompt.slice(prompt.indexOf("### Current CODAP Data Contexts:"));
    };
    const stateText = (dataContexts: any, graphs: any) =>
      `### Current CODAP Data Contexts:\n      ${JSON.stringify(dataContexts, null, 2)}\n\n` +
      `      ### Current CODAP Graphs:\n      ${JSON.stringify(graphs, null, 2)}`;

    it("is what the frame carries, in tool set 2", async () => {
      const prompt = await promptAfterToolResult("state-1", 2, {
        dataContexts: { Mammals: { name: "Mammals", changed: true } }, graphs: [{ id: 7 }, { id: 8 }],
      });
      expect(prompt).toBe(stateText({ Mammals: { name: "Mammals", changed: true } }, [{ id: 7 }, { id: 8 }]));
    });

    it("is kept from the earlier turn when the frame carries none, in tool set 2", async () => {
      const prompt = await promptAfterToolResult("state-2", 2);
      expect(prompt).toBe(stateText({ Mammals: { name: "Mammals" } }, [{ id: 7 }]));
    });

    it.each([1, undefined])("is what the frame carries when the tool set is %p", async (toolset) => {
      const prompt = await promptAfterToolResult(`state-3-${toolset}`, toolset, {
        dataContexts: { Mammals: { name: "Mammals", changed: true } }, graphs: [{ id: 8 }],
      });
      expect(prompt).toBe(stateText({ Mammals: { name: "Mammals", changed: true } }, [{ id: 8 }]));
    });

    it.each([1, undefined])("is kept from the earlier turn when the frame carries none and the tool set is %p",
      async (toolset) => {
        const prompt = await promptAfterToolResult(`state-4-${toolset}`, toolset);
        expect(prompt).toBe(stateText({ Mammals: { name: "Mammals" } }, [{ id: 7 }]));
      });
  });

  it("counts the model calls made in a turn", async () => {
    const ordinary = await run("calls-1", { text: "Hi." });
    expect(ordinary.out.modelCalls).toBe(1);
    const withReference = await run("calls-1", reference("", "r1"), { text: "Done." });
    expect(withReference.out.modelCalls).toBe(2);
    // The reply that ends a reference loop is written by the server, not by a model call.
    const loop = await run("calls-1", ...["a", "b", "c", "d"].map((id) => reference("", id)));
    expect(loop.out.modelCalls).toBe(4);
  });

  it("counts one model call for a tool set 1 turn", async () => {
    mockScript.push({ text: "", calls: [{ id: "c1", name: "create_request" }], usage: usage(10, 2) });
    const out = await runTurn({ ...turn("calls-2"), toolset: undefined });
    expect(out).toMatchObject({ status: "requires_action", modelCalls: 1 });
  });

  it("reports a turn cancelled during the model call that follows the reference", async () => {
    const controller = new AbortController();
    mockScript.push(
      reference("Let me check.", "r1"),
      { text: "Never finished.", onStart: () => controller.abort() },
    );
    const out = await runTurn(turn("real-2"), { signal: controller.signal });

    expect(out).toEqual({ status: "cancelled" });
    expect(mockScript).toHaveLength(0);
  });
});
