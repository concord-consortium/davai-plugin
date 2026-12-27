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
import { buildSystemMessage, createModelInstance, getOrCreateModelInstance } from "./llm-utils";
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
    expect(example).toMatch(/"Count" or "Percent" adornment to that graph with create_request/);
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
