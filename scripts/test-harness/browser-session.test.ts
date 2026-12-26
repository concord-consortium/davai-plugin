import { createSession, isPluginFrame, PluginLink } from "./browser-session";
import { SessionLostError, TimeoutError, TranscriptEntry } from "./types";

const entry = (debugEvent: string, content: string): TranscriptEntry =>
  ({ timestamp: "t", speaker: debugEvent ? "Debug Log" : "DAVAI", debugEvent, content });
const never = () => new Promise<never>(() => undefined);

type Handlers = Partial<Record<"send" | "whenIdle" | "messages" | "codapRequest", (arg?: unknown) => unknown>>;

const setup = (handlers: Handlers = {}) => {
  const transcript: TranscriptEntry[] = [entry("", "Hello")];
  const cancel = jest.fn(async () => undefined);
  const link: PluginLink = {
    call: async (method, arg) => {
      const handler = handlers[method];
      return handler ? handler(arg) : method === "messages" ? [...transcript] : undefined;
    },
    cancel,
    close: async () => undefined
  };
  const limits = { turnTimeoutMs: 20, idleTimeoutMs: 20, requestTimeoutMs: 20 };
  return { session: createSession(link, limits), transcript, cancel };
};

describe("isPluginFrame", () => {
  it("tells the plugin from CODAP served at the same origin", () => {
    const plugin = "http://localhost:8080/";
    expect(isPluginFrame("http://localhost:8080/?mode=development&model=m&lang=en-US", plugin)).toBe(true);
    expect(isPluginFrame("http://localhost:8080/app/?di=http%3A%2F%2Flocalhost%3A8080%2F", plugin)).toBe(false);
    expect(isPluginFrame("about:blank", plugin)).toBe(false);
    expect(isPluginFrame("", plugin)).toBe(false);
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
