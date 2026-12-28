import {
  backendOfSocket, checkSettings, createSession, isPluginFrame, PluginLink, readToolset
} from "./browser-session";
import { SessionLostError, TimeoutError, TranscriptEntry } from "./types";

const entry = (debugEvent: string, content: string): TranscriptEntry =>
  ({ timestamp: "t", speaker: debugEvent ? "Debug Log" : "DAVAI", debugEvent, content });
const never = () => new Promise<never>(() => undefined);

type Handlers = Partial<Record<"send" | "whenIdle" | "messages" | "codapRequest", (arg?: unknown) => unknown>>;

const setup = (handlers: Handlers = {}, backends: string[] = ["staging"], expected = "staging") => {
  const transcript: TranscriptEntry[] = [entry("", "Hello")];
  const cancel = jest.fn(async () => undefined);
  const link: PluginLink = {
    call: async (method, arg) => {
      const handler = handlers[method];
      return handler ? handler(arg) : method === "messages" ? [...transcript] : undefined;
    },
    menuValue: async () => null,
    backends: () => backends,
    cancel,
    close: async () => undefined
  };
  const limits = { turnTimeoutMs: 20, idleTimeoutMs: 20, requestTimeoutMs: 20 };
  return { session: createSession(link, limits, expected), transcript, cancel };
};

const kStagingSocket = "wss://bedrock-agentcore.us-east-1.amazonaws.com/runtimes/" +
  "arn%3Aaws%3Abedrock-agentcore%3Aus-east-1%3A1%3Aruntime%2Fdavai_agentcore_staging-abc/ws?X-Amz-Date=1";
const kProductionSocket = kStagingSocket.replace("davai_agentcore_staging", "davai_agentcore_production");

describe("backendOfSocket", () => {
  const plugin = "http://localhost:8080/";

  it("names the backend a socket goes to", () => {
    expect(backendOfSocket(kStagingSocket, plugin)).toBe("staging");
    expect(backendOfSocket(kProductionSocket, plugin)).toBe("production DEFAULT");
    expect(backendOfSocket(`${kProductionSocket}&qualifier=production`, plugin)).toBe("production");
  });

  it("calls any other backend unknown", () => {
    expect(backendOfSocket("ws://localhost:8000/ws", plugin)).toBe("unknown");
    expect(backendOfSocket("wss://example.com/davai_agentcore_staging", plugin)).toBe("unknown");
  });

  it("leaves out the dev server's own socket", () => {
    expect(backendOfSocket("ws://localhost:8080/ws", plugin)).toBeNull();
  });
});

describe("a session whose plugin reaches another backend than its address implies", () => {
  it("stops after the first message, for good", async () => {
    const { session } = setup({}, ["unknown"]);
    const failure = await session.send("hi").catch(error => error);
    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(SessionLostError);
    expect(failure.message).toBe("The plugin is not talking to the staging backend; results would carry the wrong image and instructions");
  });

  it("goes on when every socket went to the expected backend", async () => {
    await expect(setup({}, ["staging", "staging"]).session.send("hi")).resolves.toBeUndefined();
  });

  it("stops when a turn finished and no socket to a backend was seen", async () => {
    const failure = await setup({}, []).session.send("hi").catch(error => error);
    expect(failure).not.toBeInstanceOf(SessionLostError);
    expect(failure.message).toBe("Could not tell which backend the plugin is talking to");
  });
});

describe("readToolset", () => {
  const hookOn = (davaiTest: object) => ({ evaluate: async (read: any) => read(davaiTest) }) as any;

  it("is the tool set the plugin asks for", async () => {
    expect(await readToolset(hookOn({ toolset: 2 }))).toBe(2);
  });

  it("is 1 for a plugin whose hook does not say, or says something unknown", async () => {
    expect(await readToolset(hookOn({}))).toBe(1);
    expect(await readToolset(hookOn({ toolset: 9 }))).toBe(1);
  });
});

describe("isPluginFrame", () => {
  it("tells the plugin from CODAP served at the same origin", () => {
    const plugin = "http://localhost:8080/";
    expect(isPluginFrame("http://localhost:8080/?mode=development&model=m&lang=en-US", plugin)).toBe(true);
    expect(isPluginFrame("http://localhost:8080/app/?di=http%3A%2F%2Flocalhost%3A8080%2F", plugin)).toBe(false);
    expect(isPluginFrame("about:blank", plugin)).toBe(false);
    expect(isPluginFrame("", plugin)).toBe(false);
  });
});

describe("checkSettings", () => {
  const kHaiku = JSON.stringify({ id: "claude-haiku-5-5", provider: "Anthropic" });
  const check = (menus: { llm: string | null; effort?: string | null }, effort: string | null = null) => {
    const link: PluginLink = {
      call: never,
      menuValue: async id => id === "llm-select" ? menus.llm : menus.effort ?? null,
      backends: () => [],
      cancel: async () => undefined,
      close: async () => undefined
    };
    return checkSettings(link, "claude-haiku-5-5", effort);
  };

  it("gives the thinking level in use", async () => {
    expect(await check({ llm: kHaiku, effort: "medium" })).toBe("medium");
    expect(await check({ llm: kHaiku, effort: "high" }, "high")).toBe("high");
  });

  it("does without a thinking level when none was asked for", async () => {
    expect(await check({ llm: kHaiku, effort: null })).toBeNull();
    expect(await check({ llm: kHaiku, effort: "" })).toBeNull();
  });

  it("stops for a model that runs in the browser, which the harness cannot read or judge", async () => {
    const local = JSON.stringify({ id: "claude-haiku-5-5", provider: "Local" });
    await expect(check({ llm: local })).rejects.toThrow(/^The harness cannot test a model that runs in the browser$/);
  });

  it.each([null, "", "not json", "null"])("stops when the model menu reads %j", async llm => {
    await expect(check({ llm })).rejects.toThrow(/^The plugin's model menu could not be read$/);
  });

  it("stops when the plugin runs another model", async () => {
    const llm = JSON.stringify({ id: "gpt-5", provider: "OpenAI" });
    await expect(check({ llm })).rejects.toThrow(/^The plugin is not running the model that was asked for/);
  });

  it("stops when a thinking level was asked for and cannot be read", async () => {
    await expect(check({ llm: kHaiku, effort: null }, "high"))
      .rejects.toThrow(/^The plugin's thinking level menu could not be read$/);
  });

  // The menu is empty for a model that has no thinking levels.
  it.each(["medium", ""])("stops when high was asked for and the menu shows %j", async effort => {
    await expect(check({ llm: kHaiku, effort }, "high"))
      .rejects.toThrow(/^The plugin is not using the thinking level that was asked for/);
  });
});

describe("browser session", () => {
  it("sends a message without cancelling a turn that finishes", async () => {
    const send = jest.fn();
    const { session, cancel } = setup({ send });
    await session.send("hi");
    expect(send).toHaveBeenCalledWith("hi");
    expect(cancel).not.toHaveBeenCalled();
  });

  it("cancels a turn that takes too long, waits for idle, and reports a timeout", async () => {
    const whenIdle = jest.fn();
    const { session, cancel } = setup({ send: never, whenIdle });
    await expect(session.send("hi")).rejects.toBeInstanceOf(TimeoutError);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(whenIdle).toHaveBeenCalledTimes(1);
  });

  it("is lost when DAVAI stays busy after the cancel", async () => {
    const { session } = setup({ send: never, whenIdle: never });
    await expect(session.send("hi")).rejects.toBeInstanceOf(SessionLostError);
  });

  it("is lost when the turn failed on the WebSocket, without repeating the error's text", async () => {
    const { session, transcript } = setup({
      send: () => transcript.push(entry("Failed to handle message submit",
        `{"message":"WebSocket connection to wss://host/?X-Amz-Signature=abc failed"}`))
    });
    const error = await session.send("hi").catch(e => e);
    expect(error).toBeInstanceOf(SessionLostError);
    expect(error.message).not.toMatch(/wss|Amz/);
  });

  // The wording of src/utils/agentcore-auth.ts, ws-transport.ts and the browser's fetch.
  it.each([
    ["TypeError", "Failed to fetch"],
    ["TypeError", "Failed to fetch (sts.us-east-1.amazonaws.com)"],
    ["Error", "Cognito GetId failed: 503 unavailable"],
    ["Error", "Cognito GetOpenIdToken failed: 400 {}"],
    ["Error", "STS AssumeRoleWithWebIdentity failed: 403 <ErrorResponse>"],
    ["Error", "STS response missing credentials"],
    ["Error", "WebSocket connect timed out"],
    ["Error", "WebSocket connection failed"],
    ["Error", "WebSocket closed before opening"],
    ["Error", "WebSocket closed mid-turn"],
    ["Error", "socket not open"]
  ])("is lost when the connection fails with %s: %s", async (name, message) => {
    const { session, transcript } = setup({
      send: () => transcript.push(entry("Failed to handle message submit", JSON.stringify({ name, message }, null, 2)))
    });
    const error = await session.send("hi").catch(e => e);
    expect(error).toBeInstanceOf(SessionLostError);
    expect(error.message).toBe("The connection to the backend was lost");
  });

  it("is not lost when an error only mentions one of those services further in", async () => {
    const { session, transcript } = setup({
      send: () => transcript.push(entry("Failed to handle message submit",
        JSON.stringify({ name: "Error", message: "model error: Failed to fetch the STS page" })))
    });
    await expect(session.send("hi")).resolves.toBeUndefined();
  });

  it("is not lost by other errors, or by a connection error from an earlier turn", async () => {
    const { session, transcript } = setup({
      send: () => transcript.push(entry("Failed to handle message submit", `{"message":"server error"}`))
    });
    transcript.push(entry("Failed to handle message submit", `{"message":"WebSocket error"}`));
    await expect(session.send("hi")).resolves.toBeUndefined();
  });

  it("passes on a lost page from every method", async () => {
    const lose = () => { throw new SessionLostError("The page crashed"); };
    const { session } = setup({ send: lose, messages: lose, codapRequest: lose });
    await expect(session.send("hi")).rejects.toBeInstanceOf(SessionLostError);
    await expect(session.messages()).rejects.toBeInstanceOf(SessionLostError);
    await expect(session.codapRequest({})).rejects.toBeInstanceOf(SessionLostError);
  });

  it("is lost when CODAP or the page stops answering", async () => {
    const { session } = setup({ messages: never, codapRequest: never });
    await expect(session.codapRequest({})).rejects.toBeInstanceOf(SessionLostError);
    await expect(session.messages()).rejects.toBeInstanceOf(SessionLostError);
  });
});
