// buildResponse never touches the model, so the LangGraph app (and the provider
// clients it would build) is mocked out entirely.
jest.mock("./agent/utils/llm-utils", () => ({
  getLangApp: jest.fn(),
}));

import { getLangApp } from "./agent/utils/llm-utils";
import { buildResponse, runTurn } from "./runner";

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
