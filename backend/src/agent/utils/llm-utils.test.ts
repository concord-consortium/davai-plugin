process.env.OPENAI_API_KEY = "dummy-openai-key";
process.env.GOOGLE_API_KEY = "dummy-google-key";
process.env.ANTHROPIC_API_KEY = "dummy-anthropic-key";

import { createHash } from "crypto";
import { TextEncoder } from "util";
import { ReadableStream } from "node:stream/web";
global.TextEncoder = TextEncoder as any;
global.ReadableStream = ReadableStream as any;

jest.mock("@langchain/openai", () => ({
  ChatOpenAI: jest.fn(() => ({
    constructor: { name: "ChatOpenAI" },
    invoke: jest.fn(() => ({ response: "Mocked response from OpenAI" })),
    bind: jest.fn(),
    bindTools: jest.fn(),
  })),
  OpenAIEmbeddings: jest.fn(() => ({
    embedQuery: jest.fn(),
    embedDocuments: jest.fn(),
  })),
}));

jest.mock("@langchain/google-genai", () => ({
  ChatGoogleGenerativeAI: jest.fn(() => ({
    constructor: { name: "ChatGoogleGenerativeAI" },
    invoke: jest.fn(() => ({ response: "Mocked response from Google Generative AI" })),
    bind: jest.fn(),
    bindTools: jest.fn(),
  })),
}));

jest.mock("@langchain/anthropic", () => ({
  ChatAnthropic: jest.fn(() => ({
    constructor: { name: "ChatAnthropic" },
    invoke: jest.fn(() => ({ response: "Mocked response from Anthropic" })),
    bind: jest.fn(),
    bindTools: jest.fn(),
  })),
}));

jest.mock("zod", () => ({
  z: {
    object: jest.fn(() => ({
      parse: jest.fn(),
    })),
    string: jest.fn(),
    number: jest.fn(),
  },
}));

import { ChatOpenAI } from "@langchain/openai";
import { ChatGoogleGenerativeAI } from "@langchain/google-genai";
import { ChatAnthropic } from "@langchain/anthropic";
import { AIMessage, HumanMessage, ToolMessage } from "@langchain/core/messages";
import {
  buildSystemMessage,
  callModel,
  createModelInstance,
  getOrCreateModelInstance,
} from "./llm-utils";
import { kReferenceLoopReply, MAX_TOKENS } from "../constants";
import { codapApiDoc } from "../text/codap-api-documentation";
import { kApiReferenceToolName, kToolset2Specs } from "./toolset-schemas";
import { descriptionGuidance } from "../text/description-templates";
import { instructions, instructionsToolset2 } from "../text/instructions";
import { toolsFor } from "./tool-utils";

afterEach(() => {
  jest.clearAllMocks();
  jest.resetModules();
});

describe("buildSystemMessage (Anthropic prompt caching)", () => {
  const dataContexts = { Mammals: { type: "dataContext" } };
  const graphs = [{ id: 42, plotType: "scatterPlot" }];

  it("splits the Anthropic system prompt into a cached stable block and an uncached volatile block", () => {
    const msg = buildSystemMessage("Anthropic", dataContexts, graphs);
    const blocks = msg.content as any[];

    expect(Array.isArray(blocks)).toBe(true);
    expect(blocks).toHaveLength(2);
    // Block 1: instructions + API doc, marked cacheable — identical for every request.
    expect(blocks[0].cache_control).toEqual({ type: "ephemeral" });
    expect(blocks[0].text).toContain("### CODAP API documentation:");
    // Block 2: per-request data, NOT cacheable (any breakpoint here would thrash).
    expect(blocks[1].cache_control).toBeUndefined();
    expect(blocks[1].text).toContain("### Current CODAP Data Contexts:");
    expect(blocks[1].text).toContain("Mammals");
    expect(blocks[1].text).toContain("### Current CODAP Graphs:");
    // The volatile data must not leak into the cached block.
    expect(blocks[0].text).not.toContain("Mammals");
  });

  it("puts the description guidance in the cached block, between the instructions and the API documentation", () => {
    const cached = (buildSystemMessage("Anthropic", dataContexts, graphs).content as any[])[0].text as string;
    const guidanceAt = cached.indexOf(descriptionGuidance);
    expect(cached.indexOf("### Role Description")).toBeGreaterThanOrEqual(0);
    expect(guidanceAt).toBeGreaterThan(cached.indexOf("### Role Description"));
    expect(cached.indexOf("### CODAP API documentation:")).toBeGreaterThan(guidanceAt + descriptionGuidance.length - 1);
  });

  it("describes a graph only when asked, and then from the templates", () => {
    const cached = (buildSystemMessage("Anthropic", dataContexts, graphs).content as any[])[0].text as string;
    expect(cached).toContain(
      "- If successful, tell the user briefly what graph was created. Don't describe it unless they ask.");
    expect(cached).not.toContain("- If successful, describe the graph");
    expect(cached).toContain("Take every number from the graph data sent with the image, not from the image.");
    expect(cached).not.toContain("prepare a response that describes what the graph looks like");
  });

  it("gives other providers a single plain-string system message", () => {
    for (const provider of ["OpenAI", "Google"]) {
      const msg = buildSystemMessage(provider, dataContexts, graphs);
      expect(typeof msg.content).toBe("string");
      expect(msg.content).toContain("### CODAP API documentation:");
      expect(msg.content).toContain("Mammals");
    }
  });

  it("produces byte-identical prompt text for Anthropic and other providers", () => {
    // The split must not change what any model actually reads.
    const anthropic = buildSystemMessage("Anthropic", dataContexts, graphs);
    const openai = buildSystemMessage("OpenAI", dataContexts, graphs);
    const joined = (anthropic.content as any[]).map((b) => b.text).join("");
    expect(joined).toBe(openai.content);
  });
});

describe("system prompt by tool set", () => {
  const text = (m: any) => typeof m.content === "string" ? m.content : m.content.map((b: any) => b.text).join("");

  it("leaves the tool-set-1 prompt exactly as it was", () => {
    expect(text(buildSystemMessage("OpenAI", {}, []))).toBe(text(buildSystemMessage("OpenAI", {}, [], 1)));
    expect(text(buildSystemMessage("OpenAI", {}, [], 1))).toContain("### CODAP API documentation:");
    expect(text(buildSystemMessage("OpenAI", {}, [], 1))).toContain(instructions);
    // Released plugins depend on this text. A deliberate change to tool set 1's prompt means
    // updating these hashes.
    const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
    expect(sha256(instructions)).toBe("61120193272fdf3f63060557b113fbd818129afe947c20b57f50b1f6ceb91373");
    expect(sha256(text(buildSystemMessage("OpenAI", {}, [], 1))))
      .toBe("89104dc553388ab4ec8ccb7e0ec05aaf28bca27330ae46ba8c084a853bd4c6a2");
  });

  it("leaves the API documentation out of the tool-set-2 prompt", () => {
    const prompt = text(buildSystemMessage("OpenAI", {}, [], 2));
    expect(prompt).not.toContain("### CODAP API documentation:");
    expect(prompt).toContain(`${instructionsToolset2}\n\n${descriptionGuidance}`);
    expect(prompt).toContain("### Current CODAP Graphs:");
  });

  it("keeps the Anthropic cache breakpoint on the stable block for both tool sets", () => {
    for (const toolset of [1, 2] as const) {
      const [stable, volatile] = (buildSystemMessage("Anthropic", {}, [], toolset) as any).content;
      expect(stable.cache_control).toEqual({ type: "ephemeral" });
      expect(volatile.cache_control).toBeUndefined();
    }
  });
});

describe("tool-set-2 instructions", () => {
  it("name the focused tools and not the in-prompt documentation", () => {
    for (const name of ["create_graph", "create_adornment", "get_graph", "get_stats", "get_codap_api_reference"]) {
      expect(instructionsToolset2).toContain(name);
    }
    expect(instructionsToolset2).not.toContain("via this system prompt");
  });

  it("answer statistic questions, counts and percentages included, from a graph adornment", () => {
    const example = instructionsToolset2.split("### Example Interaction #4")[1].split("\n### ")[0];
    expect(example).toContain("create_adornment");
    expect(example).toContain("count, or percentage");
    expect(example).not.toContain("create_request");
    expect(example).not.toContain("get_codap_api_reference");
  });

  it("offer count and percent as adornment types", () => {
    const tool = kToolset2Specs.find((spec) => spec.name === "create_adornment")!;
    expect(tool.description).toContain('"count"');
    expect(tool.description).toContain('"percent"');
  });

  it("have a formula CODAP could not evaluate corrected before the attribute is used", () => {
    expect(instructionsToolset2).toMatch(/could not evaluate a formula, correct the formula/);
    expect(instructions).not.toContain("could not evaluate");
  });

  it("name the graph every adornment goes on", () => {
    expect(instructionsToolset2).toContain('Always pass "graph" to "create_adornment"');
    const example = instructionsToolset2.split("### Example Interaction #4")[1].split("\n### ")[0];
    expect(example).toMatch(/with "graph" set to .* and types \["mean"\]/);
  });

  it("keep get_graph for what a graph looks like, and send statistic questions to Example #4", () => {
    for (const line of instructionsToolset2.split("\n").filter((l) => /^- .*(Describe|describe) a graph/.test(l))) {
      expect(line).toContain("how it looks or what it shows");
      expect(line).toContain("Example Interaction #4");
    }
    expect(instructionsToolset2).not.toMatch(/answer (a question|questions) about it/);
  });

  it("share every section outside tool use with tool set 1", () => {
    const section = (text: string, heading: string) => text.split(heading)[1]?.split("\n### ")[0];
    for (const heading of ["### Role Description", "#### Formatting for Screen Readers", "### CODAP Data Entities"]) {
      expect(section(instructionsToolset2, heading)).toBe(section(instructions, heading));
    }
  });
});

describe("createModelInstance", () => {
  it("should create an OpenAI model instance", async () => {
    const llmId = JSON.stringify({ id: "gpt-4", provider: "OpenAI" });
    const model = await createModelInstance(llmId);

    expect(model).toBeDefined();
    expect(model.constructor.name).toBe("ChatOpenAI");
  });

  it("should create a Google Generative AI model instance", async () => {
    const llmId = JSON.stringify({ id: "gemini", provider: "Google" });
    const model = await createModelInstance(llmId);

    expect(model).toBeDefined();
    expect(model.constructor.name).toBe("ChatGoogleGenerativeAI");
  });

  it("should create an Anthropic model instance", async () => {
    const llmId = JSON.stringify({ id: "claude-sonnet-4-6", provider: "Anthropic" });
    const model = await createModelInstance(llmId);

    expect(model).toBeDefined();
    expect(model.constructor.name).toBe("ChatAnthropic");
  });

  // API version 2026-10-21 rejects sampling parameters on every Claude model, so none is
  // sent whatever the model's age or family.
  it.each([
    "claude-haiku-4-5", "claude-sonnet-4-6", "claude-opus-4-6", "claude-opus-4-8",
    "claude-sonnet-5", "claude-opus-5", "claude-haiku-5-5", "claude-opus-5-6",
    "claude-3-5-sonnet-20241022",
  ])("sends no sampling parameters for Anthropic model %s", async (id) => {
    await createModelInstance(JSON.stringify({ id, provider: "Anthropic" }));

    const callArgs = (ChatAnthropic as unknown as jest.Mock).mock.calls[0][0];
    expect(callArgs.model).toBe(id);
    expect(callArgs.temperature).toBeUndefined();
    expect(callArgs.topP).toBeUndefined();
    expect(callArgs.topK).toBeUndefined();
    expect(callArgs.invocationKwargs).toBeUndefined();
  });

  it("gives Anthropic models room to think and still answer", async () => {
    // Thinking counts against the output limit. At the library's default limit a turn that
    // needs a lot of thinking used it all up and came back with no text.
    await createModelInstance(JSON.stringify({ id: "claude-haiku-5-5", provider: "Anthropic" }));
    const args = (ChatAnthropic as unknown as jest.Mock).mock.calls[0][0];
    expect(args.maxTokens).toBe(16000);
  });

  // Each thinking block these models return is signed against the system prompt it was made
  // under, and DAVAI's system prompt carries the current datasets and graphs, which change
  // between turns. Without drop_block the second turn of a conversation fails with a 400.
  it.each(["claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5", "claude-fable-5-2"])(
    "tells %s to drop thinking blocks that no longer match the conversation", async (id) => {
      await createModelInstance(JSON.stringify({ id, provider: "Anthropic" }));

      const args = (ChatAnthropic as unknown as jest.Mock).mock.calls[0][0];
      expect(args.thinking).toEqual({
        type: "adaptive",
        block_binding: { prefix_mismatch_behavior: "drop_block" },
      });
      expect(args.betas).toEqual(["thinking-binding-controls-2026-08-01"]);
    });

  it.each(["claude-haiku-4-5", "claude-sonnet-4-6", "claude-opus-4-8", "claude-3-5-sonnet-20241022"])(
    "leaves thinking alone for %s, which does not sign its thinking this way", async (id) => {
      await createModelInstance(JSON.stringify({ id, provider: "Anthropic" }));

      const args = (ChatAnthropic as unknown as jest.Mock).mock.calls[0][0];
      expect(args.thinking).toBeUndefined();
      expect(args.betas).toBeUndefined();
    });

  it("routes the gpt-5.6 family through the Responses API", async () => {
    await createModelInstance(JSON.stringify({ id: "gpt-5.6-sol", provider: "OpenAI" }), "max");

    const args = (ChatOpenAI as unknown as jest.Mock).mock.calls[0][0];
    expect(args.useResponsesApi).toBe(true);
    expect(args.temperature).toBeUndefined();
    expect(args.reasoning).toEqual({ effort: "max" });
  });

  it.each(["gpt-6.2-sol", "gpt-6.1-terra"])("routes %s through the Responses API", async (id) => {
    // GPT-6 tool calling requires the Responses API, and these models take no temperature.
    await createModelInstance(JSON.stringify({ id, provider: "OpenAI" }), "high");

    const args = (ChatOpenAI as unknown as jest.Mock).mock.calls[0][0];
    expect(args.useResponsesApi).toBe(true);
    expect(args.temperature).toBeUndefined();
    expect(args.reasoning).toEqual({ effort: "high" });
  });

  it.each(["claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5"])(
    "builds %s without temperature and with effort", async (id) => {
      // These reject non-default sampling parameters and all accept output_config.effort.
      await createModelInstance(JSON.stringify({ id, provider: "Anthropic" }), "medium");

      const args = (ChatAnthropic as unknown as jest.Mock).mock.calls[0][0];
      expect(args.model).toBe(id);
      expect(args.temperature).toBeUndefined();
      expect(args.outputConfig).toEqual({ effort: "medium" });
    });

  it("builds gemini-3.7-flash on the standard Google branch with temperature 0", async () => {
    await createModelInstance(JSON.stringify({ id: "gemini-3.7-flash", provider: "Google" }));

    const args = (ChatGoogleGenerativeAI as unknown as jest.Mock).mock.calls[0][0];
    expect(args.model).toBe("gemini-3.7-flash");
    expect(args.temperature).toBe(0);
  });

  it("applies Anthropic effort via outputConfig", async () => {
    await createModelInstance(JSON.stringify({ id: "claude-sonnet-5", provider: "Anthropic" }), "low");
    const args = (ChatAnthropic as unknown as jest.Mock).mock.calls[0][0];
    expect(args.outputConfig).toEqual({ effort: "low" });
  });

  it("does not set Anthropic effort for Haiku 4.5 (no support)", async () => {
    await createModelInstance(JSON.stringify({ id: "claude-haiku-4-5", provider: "Anthropic" }), "low");
    const args = (ChatAnthropic as unknown as jest.Mock).mock.calls[0][0];
    expect(args.outputConfig).toBeUndefined();
  });

  it("applies OpenAI effort via reasoning on the Responses API", async () => {
    // OpenAI rejects reasoning_effort + function tools on Chat Completions, so reasoning
    // models use the Responses API (useResponsesApi), where the constructor `reasoning`
    // field carries the effort.
    await createModelInstance(JSON.stringify({ id: "gpt-5.5", provider: "OpenAI" }), "high");
    const args = (ChatOpenAI as unknown as jest.Mock).mock.calls[0][0];
    expect(args.useResponsesApi).toBe(true);
    expect(args.reasoning).toEqual({ effort: "high" });
    expect(args.reasoningEffort).toBeUndefined();
  });

  it("uses the Responses API for OpenAI reasoning models even without an effort", async () => {
    // The API choice must not flip based on effort — an empty effort still routes through
    // Responses, just without a reasoning param (model reasons at its default level).
    await createModelInstance(JSON.stringify({ id: "gpt-5.5", provider: "OpenAI" }), "");
    const args = (ChatOpenAI as unknown as jest.Mock).mock.calls[0][0];
    expect(args.useResponsesApi).toBe(true);
    expect(args.reasoning).toBeUndefined();
  });

  it("does not set a thinking level for Google (Gemini effort disabled)", async () => {
    // The installed google-genai lacks Gemini 3.x levels (no "minimal"); forwarding them
    // would send invalid requests, so Google models get no thinkingConfig even with effort.
    await createModelInstance(JSON.stringify({ id: "gemini-3.5-flash", provider: "Google" }), "minimal");
    const args = (ChatGoogleGenerativeAI as unknown as jest.Mock).mock.calls[0][0];
    expect(args.thinkingConfig).toBeUndefined();
  });

  it("omits effort params when effort is empty/undefined", async () => {
    await createModelInstance(JSON.stringify({ id: "claude-sonnet-5", provider: "Anthropic" }), "");
    const args = (ChatAnthropic as unknown as jest.Mock).mock.calls[0][0];
    expect(args.outputConfig).toBeUndefined();
  });

  it("should throw an error for unsupported providers", async () => {
    const llmId = JSON.stringify({ id: "unknown", provider: "Unsupported" });

    await expect(() => createModelInstance(llmId)).rejects.toThrow("Unsupported LLM provider: Unsupported");
  });
});

describe("createModelInstance temperature handling", () => {
  // Reasoning models (gpt-5 family, o-series) only accept the default temperature, and the
  // Responses API can reject the parameter outright — so they are built with no temperature
  // at all (undefined is omitted from the request) and routed through the Responses API.
  it.each(["gpt-5.5", "gpt-5.4", "gpt-5.4-nano", "o3-mini", "o1"])(
    "builds reasoning OpenAI model %s with no temperature and the Responses API",
    async (id) => {
      await createModelInstance(JSON.stringify({ id, provider: "OpenAI" }));
      expect(ChatOpenAI).toHaveBeenCalledWith(
        expect.objectContaining({ model: id, useResponsesApi: true })
      );
      const args = (ChatOpenAI as unknown as jest.Mock).mock.calls[0][0];
      expect(args.temperature).toBeUndefined();
    }
  );

  it.each(["gpt-4o-mini", "gpt-4o", "gpt-4.1-mini"])(
    "builds non-reasoning OpenAI model %s with temperature 0 on Chat Completions",
    async (id) => {
      await createModelInstance(JSON.stringify({ id, provider: "OpenAI" }));
      expect(ChatOpenAI).toHaveBeenCalledWith(
        expect.objectContaining({ model: id, temperature: 0 })
      );
      const args = (ChatOpenAI as unknown as jest.Mock).mock.calls[0][0];
      expect(args.useResponsesApi).toBeUndefined();
    }
  );
});

describe("getOrCreateModelInstance", () => {
  it("should bind OpenAI models with parallel_tool_calls disabled", async () => {
    const llmId = JSON.stringify({ id: "gpt-4o", provider: "OpenAI" });
    await getOrCreateModelInstance(llmId);

    const mockInstance = (ChatOpenAI as unknown as jest.Mock).mock.results[0].value;
    expect(mockInstance.bindTools).toHaveBeenCalledWith(
      expect.any(Array),
      expect.objectContaining({ parallel_tool_calls: false })
    );
  });

  it("should bind Google models with parallel_tool_calls disabled", async () => {
    const llmId = JSON.stringify({ id: "gemini-2.0-flash", provider: "Google" });
    await getOrCreateModelInstance(llmId);

    const mockInstance = (ChatGoogleGenerativeAI as unknown as jest.Mock).mock.results[0].value;
    expect(mockInstance.bindTools).toHaveBeenCalledWith(
      expect.any(Array),
      expect.objectContaining({ parallel_tool_calls: false })
    );
  });

  it("should bind Anthropic models with disable_parallel_tool_use in tool_choice", async () => {
    const llmId = JSON.stringify({ id: "claude-sonnet-4-6", provider: "Anthropic" });
    await getOrCreateModelInstance(llmId);

    const mockInstance = (ChatAnthropic as unknown as jest.Mock).mock.results[0].value;
    expect(mockInstance.bindTools).toHaveBeenCalledWith(
      expect.any(Array),
      expect.objectContaining({
        tool_choice: { type: "auto", disable_parallel_tool_use: true }
      })
    );
    expect(mockInstance.bindTools).toHaveBeenCalledWith(
      expect.any(Array),
      expect.not.objectContaining({ parallel_tool_calls: expect.anything() })
    );
  });

  it("keeps a separate instance for each tool set, bound to that set's tools", async () => {
    const bindable = () => ({ bindTools: jest.fn((bound: unknown) => ({ bound })) }) as any;
    (ChatOpenAI as unknown as jest.Mock).mockImplementationOnce(bindable).mockImplementationOnce(bindable);
    const llmId = JSON.stringify({ id: "gpt-4.1", provider: "OpenAI" });

    const first = await getOrCreateModelInstance(llmId, "low", 1);
    const second = await getOrCreateModelInstance(llmId, "low", 2);

    expect(first.bound).toBe(toolsFor(1));
    expect(second.bound).toBe(toolsFor(2));
    expect(await getOrCreateModelInstance(llmId, "low", 1)).toBe(first);
    expect(await getOrCreateModelInstance(llmId, "low", 2)).toBe(second);
  });
});

describe("callModel and the API reference tool", () => {
  const kAlreadyText = "The API reference is already in this conversation.";
  const call = (name: string, id: string) => new AIMessage({ content: "", tool_calls: [{ id, name, args: {} }] });
  const reference = (id: string) => call(kApiReferenceToolName, id);
  const stateWith = (text: string) => ({ messages: [new HumanMessage(text)] });

  // Model instances are cached by llmId, so each fake model needs an id of its own.
  let models = 0;
  const clients: Record<string, unknown> = {
    OpenAI: ChatOpenAI, Google: ChatGoogleGenerativeAI, Anthropic: ChatAnthropic,
  };
  const useModel = (reply: (callNumber: number) => AIMessage, provider = "OpenAI") => {
    let calls = 0;
    const invoke = jest.fn(async (_input: any[]) => reply(calls++));
    (clients[provider] as jest.Mock).mockImplementationOnce(() => ({ bindTools: () => ({ invoke }) }));
    const llmId = JSON.stringify({ id: `gpt-4-reference-${++models}`, provider });
    const config = (toolset: number) => ({ configurable: { llmId, toolset } });
    return { invoke, config };
  };
  const script = (...replies: AIMessage[]) => useModel((n) => replies[n]);
  const toolTexts = (messages: any[]) => messages.filter((m) => m.getType() === "tool").map((m) => m.content);

  it("answers the reference tool itself and asks the model again", async () => {
    const { invoke, config } = script(reference("r1"), call("create_request", "c1"));
    const { messages } = await callModel(stateWith("delete the graph"), config(2));

    expect(messages.map((m: any) => m.getType())).toEqual(["ai", "tool", "ai"]);
    expect((messages[1] as any).tool_call_id).toBe("r1");
    expect(messages[1].content).toBe(codapApiDoc);
    expect((messages[2] as any).tool_calls[0].name).toBe("create_request");
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke.mock.calls[1][0].map((m: any) => m.getType())).toEqual(["system", "human", "ai", "tool"]);
  });

  it("hands out the reference once in a turn, however often it is asked for", async () => {
    const { config } = script(reference("r1"), reference("r2"), reference("r3"), new AIMessage("done"));
    const { messages } = await callModel(stateWith("x"), config(2));

    expect(toolTexts(messages)).toEqual([codapApiDoc, kAlreadyText, kAlreadyText]);
    expect(messages[messages.length - 1].content).toBe("done");
  });

  it("does not hand it out again in a later frame of the same conversation", async () => {
    const { config } = script(
      reference("r1"), call("create_request", "c1"), reference("r2"), call("create_request", "c2"));
    const first = await callModel(stateWith("delete the graph"), config(2));
    const history = [
      ...stateWith("delete the graph").messages, ...first.messages,
      new ToolMessage({ tool_call_id: "c1", content: "{}" }),
    ];
    const second = await callModel({ messages: history }, config(2));

    expect(toolTexts(second.messages)).toEqual([kAlreadyText]);
    expect(toolTexts([...history, ...second.messages]).filter((text) => text === codapApiDoc)).toHaveLength(1);
  });

  it("hands it out again once it has been trimmed out of the conversation", async () => {
    const { invoke, config } = script(reference("r2"), new AIMessage("done"));
    const { messages } = await callModel({ messages: [
      new HumanMessage("earlier"), reference("r1"),
      new ToolMessage({ name: kApiReferenceToolName, tool_call_id: "r1", content: codapApiDoc }),
      new AIMessage("ok"),
      // Leaves room for the question that follows, but not for the turn above.
      new HumanMessage("x".repeat(4 * (MAX_TOKENS - 1000))), new AIMessage("ok"),
      new HumanMessage("delete the graph"),
    ] }, config(2));

    expect(toolTexts(invoke.mock.calls[0][0])).toEqual([]);
    expect(toolTexts(messages)).toEqual([codapApiDoc]);
    expect(toolTexts(invoke.mock.calls[1][0])).toEqual([codapApiDoc]);
  });

  describe("prompt caching of the reference", () => {
    const cached = [{ type: "text", text: codapApiDoc, cache_control: { type: "ephemeral" } }];
    const fetchOnce = async (provider: string, toolset = 2) => {
      const replies = [reference("r1"), new AIMessage("done")];
      const { invoke, config } = useModel((n) => replies[n], provider);
      const { messages } = await callModel(stateWith("x"), config(toolset));
      return { sent: invoke.mock.calls.map(([input]) => input), messages };
    };

    it("marks the reference for caching when it is sent to Anthropic, and stores it as plain text", async () => {
      const { sent, messages } = await fetchOnce("Anthropic");

      const result = sent[1].find((m: any) => m.getType() === "tool");
      expect(result.content).toEqual(cached);
      expect(result.tool_call_id).toBe("r1");
      expect(toolTexts(messages)).toEqual([codapApiDoc]);
    });

    it("marks only the latest copy, so a request has two cache breakpoints at most", async () => {
      const { invoke, config } = useModel(() => new AIMessage("done"), "Anthropic");
      const copy = (id: string) => [
        new HumanMessage("x"), reference(id), new ToolMessage({ tool_call_id: id, content: codapApiDoc }),
      ];
      await callModel({ messages: [...copy("r1"), ...copy("r2")] }, config(2));

      const [sent] = invoke.mock.calls[0];
      expect(toolTexts(sent)).toEqual([codapApiDoc, cached]);
      expect(JSON.stringify(sent.map((m: any) => m.content)).match(/"cache_control"/g)).toHaveLength(2);
    });

    it.each(["OpenAI", "Google"])("sends %s the plain text", async (provider) => {
      const { sent } = await fetchOnce(provider);
      expect(toolTexts(sent[1])).toEqual([codapApiDoc]);
    });
  });

  it("gives up after four model calls when the model only ever asks for the reference", async () => {
    const { invoke, config } = useModel((n) => reference(`r${n}`));
    const { messages } = await callModel(stateWith("x"), config(2));

    expect(invoke).toHaveBeenCalledTimes(4);
    const last: any = messages[messages.length - 1];
    expect(last.getType()).toBe("ai");
    expect(last.tool_calls ?? []).toEqual([]);
    expect(last.content).toBe(kReferenceLoopReply);
    const asked = messages.filter((m: any) => m.getType() === "ai").flatMap((m: any) => m.tool_calls ?? []);
    const answered = messages.filter((m: any) => m.getType() === "tool").map((m: any) => m.tool_call_id);
    expect(answered).toEqual(asked.map((c: any) => c.id));
  });

  it("answers any other call that came with the reference call, so none is left open", async () => {
    const both = new AIMessage({
      content: "",
      tool_calls: [
        { id: "r1", name: kApiReferenceToolName, args: {} },
        { id: "c1", name: "create_request", args: {} },
      ],
    });
    const { config } = script(both, new AIMessage("done"));
    const { messages } = await callModel(stateWith("x"), config(2));

    expect(messages.map((m: any) => m.tool_call_id).filter(Boolean)).toEqual(["r1", "c1"]);
  });

  it("does not answer the reference tool under tool set 1", async () => {
    const { invoke, config } = script(reference("r1"));
    const { messages } = await callModel(stateWith("x"), config(1));

    expect(messages).toHaveLength(1);
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});
