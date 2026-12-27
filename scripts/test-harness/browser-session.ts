// Opens CODAP with the plugin in a real browser and talks to the plugin through window.davaiTest
// (src/utils/test-hook.ts). Error messages here are fixed text: a browser or WebSocket error can
// carry a signed URL, and these messages reach the terminal.
import { Browser, chromium, Frame, JSHandle, Page } from "playwright";
import { DavaiSession, SessionLostError, TimeoutError, TranscriptEntry } from "./types";

const kSharedDocument = "https://cfm-shared.concord.org/2XDhib0WK1TAELpjpb1b/file.json";
const kLoadTimeoutMs = 60_000;
const kIdleTimeoutMs = 15_000;
const kRequestTimeoutMs = 30_000;

export function sessionUrl(pluginUrl: string, model: string, effort: string | null): string {
  const plugin = new URL(pluginUrl);
  plugin.searchParams.set("mode", "development");
  plugin.searchParams.set("model", model);
  if (effort !== null) plugin.searchParams.set("effort", effort);
  const codap = plugin.host === "localhost:8080"
    ? `${plugin.origin}/app/`
    : "https://codap.concord.org/app/index.html";
  return `${codap}?di=${encodeURIComponent(plugin.href)}#shared=${encodeURIComponent(kSharedDocument)}`;
}

/** The local dev server serves CODAP and the plugin at one origin, so the path has to match too. */
export function isPluginFrame(frameUrl: string, pluginUrl: string): boolean {
  if (!URL.canParse(frameUrl)) return false;
  const frame = new URL(frameUrl);
  const plugin = new URL(pluginUrl);
  return frame.origin === plugin.origin && frame.pathname === plugin.pathname;
}

type HookMethod = "send" | "whenIdle" | "messages" | "codapRequest";

/** What a session needs from the page. `call` rejects with SessionLostError when the page is gone. */
export interface PluginLink {
  call(method: HookMethod, arg?: unknown): Promise<unknown>;
  /** The value selected in one of the development options' menus, or null if the menu cannot be read. */
  menuValue(id: "llm-select" | "effort-select"): Promise<string | null>;
  /** The backend of each WebSocket the page has opened, as backendOfSocket names it. */
  backends(): string[];
  cancel(): Promise<void>;
  close(): Promise<void>;
}

export interface SessionLimits { turnTimeoutMs: number; idleTimeoutMs: number; requestTimeoutMs: number; }

async function within<T>(ms: number, work: Promise<T>, onTimeout: () => Error): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(onTimeout()), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// The plugin fetches credentials from Cognito and STS (src/utils/agentcore-auth.ts) before it opens
// a WebSocket (src/utils/ws-transport.ts); a failure of either means the backend was not reached.
const kConnectionError = /^(Failed to fetch|Cognito |STS )|WebSocket|socket not open/;

const errorMessage = (content: string): string => {
  try {
    return String(JSON.parse(content).message);
  } catch {
    return content;
  }
};

const lostConnection = ({ debugEvent, content }: TranscriptEntry) =>
  debugEvent === "Failed to handle message submit" && kConnectionError.test(errorMessage(content));

const kRuntimeNames: Record<string, string> = {
  davai_agentcore_staging: "staging",
  davai_agentcore_production: "production"
};

/**
 * Which backend a WebSocket goes to, in the words of backendForPlugin, or "unknown". Null for the
 * dev server's own socket. Only the name is kept: the address is signed.
 */
export function backendOfSocket(socketUrl: string, pluginUrl: string): string | null {
  if (!URL.canParse(socketUrl)) return "unknown";
  const socket = new URL(socketUrl);
  if (socket.host === new URL(pluginUrl).host) return null;
  const runtime = /^bedrock-agentcore\.[a-z0-9-]+\.amazonaws\.com$/.test(socket.hostname)
    ? /runtime\/(davai_agentcore_[a-z]+)-/.exec(decodeURIComponent(socket.pathname))?.[1]
    : undefined;
  const stack = runtime && kRuntimeNames[runtime];
  if (!stack) return "unknown";
  if (stack === "staging") return "staging";
  return socket.searchParams.get("qualifier") === "production" ? "production" : "production DEFAULT";
}

/**
 * `expectedBackend` is the backend the plugin's address implies. A build can be pointed elsewhere
 * (WS_SERVER_URL or DEPLOY_PATH on a dev server that was already running), and the results would then
 * name the wrong image and be judged against the wrong instructions.
 */
export function createSession(link: PluginLink, limits: SessionLimits, expectedBackend: string): DavaiSession {
  const request = (method: HookMethod, arg?: unknown) => within(
    limits.requestTimeoutMs, link.call(method, arg), () => new SessionLostError(`The page did not answer (${method})`));
  const messages = async () => await request("messages") as TranscriptEntry[];

  return {
    messages,
    codapRequest: codapRequest => request("codapRequest", codapRequest),
    close: () => link.close(),

    async send(text) {
      const start = (await messages()).length;
      let timeout: TimeoutError | undefined;
      try {
        await within(limits.turnTimeoutMs, link.call("send", text),
          () => new TimeoutError("DAVAI did not finish its turn in time"));
      } catch (error) {
        if (!(error instanceof TimeoutError)) throw error;
        timeout = error;
        // Left running, this turn would answer into the next one.
        await link.cancel();
        await within(limits.idleTimeoutMs, link.call("whenIdle"),
          () => new SessionLostError("DAVAI was still busy after a turn was cancelled"));
      }
      if (link.backends().some(backend => backend !== expectedBackend)) {
        throw new Error(`The plugin is not talking to the ${expectedBackend} backend; ` +
          "results would carry the wrong image and instructions");
      }
      if ((await messages()).slice(start).some(lostConnection)) {
        throw new SessionLostError("The connection to the backend was lost");
      }
      if (timeout) throw timeout;
      // A turn that finished went over a socket; one that was not seen cannot be vouched for.
      if (!link.backends().length) throw new Error("Could not tell which backend the plugin is talking to");
    }
  };
}

// Waits for the hook, and returns the frame it is in.
async function findPlugin(page: Page, pluginUrl: string, lost: () => string | null): Promise<Frame> {
  const deadline = Date.now() + kLoadTimeoutMs;
  let frame: Frame | undefined;
  while (Date.now() < deadline) {
    const reason = lost();
    if (reason) throw new SessionLostError(reason);
    frame = page.frames().find(candidate => isPluginFrame(candidate.url(), pluginUrl));
    // A frame that is still loading can go away under the question; it is asked again.
    if (frame && await frame.evaluate(() => !!(window as any).davaiTest).catch(() => false)) return frame;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  if (!frame) throw new SessionLostError("CODAP did not load the plugin");
  throw new Error("The plugin build has no test hook: it predates window.davaiTest or is not in development mode");
}

/** The tool set the plugin asks the backend for. A build whose hook does not say asks for none, which is 1. */
export async function readToolset(hook: Pick<JSHandle, "evaluate">): Promise<1 | 2> {
  return await hook.evaluate((davaiTest: any) => davaiTest.toolset) === 2 ? 2 : 1;
}

const kLocalProvider = "Local";
const modelOf = (selected: string | null): { id: string; provider?: string } | null => {
  try {
    const model = JSON.parse(selected ?? "");
    return typeof model?.id === "string" ? model : null;
  } catch {
    return null;
  }
};

/**
 * The plugin ignores a model or thinking level that it does not know, and the results would carry the
 * wrong name, so either stops the harness before a message is sent. Returns the thinking level DAVAI is
 * running at, or null if none was asked for and it cannot be read.
 */
export async function checkSettings(link: PluginLink, model: string, effort: string | null): Promise<string | null> {
  const modelInUse = modelOf(await link.menuValue("llm-select"));
  if (!modelInUse) throw new Error("The plugin's model menu could not be read");
  // A model in the browser gets other instructions than the backend's and writes other transcript entries.
  if (modelInUse.provider === kLocalProvider) throw new Error("The harness cannot test a model that runs in the browser");
  if (modelInUse.id !== model) {
    throw new Error("The plugin is not running the model that was asked for; it may not offer it");
  }

  const effortInUse = await link.menuValue("effort-select");
  if (effort !== null && effortInUse === null) throw new Error("The plugin's thinking level menu could not be read");
  if (effort !== null && effortInUse !== effort) {
    throw new Error("The plugin is not using the thinking level that was asked for; the model may not offer it");
  }
  return effortInUse || null;
}

function pluginLink(
  browser: Browser, frame: Frame, hook: JSHandle, lost: () => string | null, backends: () => string[]
): PluginLink {
  return {
    async call(method, arg) {
      let outcome: { ok: boolean; value?: unknown; name?: string };
      try {
        // The handle is tied to this load of the plugin, so a reload is noticed too.
        outcome = await hook.evaluate(async (davaiTest: any, [name, argument]) => {
          try {
            return { ok: true, value: await davaiTest[name](argument) };
          } catch (error: any) {
            return { ok: false, name: String(error?.name ?? "Error") };
          }
        }, [method, arg] as [HookMethod, any]);
      } catch {
        throw new SessionLostError(lost() ?? "The plugin's page went away");
      }
      if (!outcome.ok) throw new Error(`The plugin's ${method} failed (${outcome.name})`);
      return outcome.value;
    },
    async menuValue(id) {
      try {
        return await frame.locator(`#${id}`).inputValue({ timeout: 5000 });
      } catch {
        // With the page gone the run can be tried again; a menu that is not there will not come back.
        const reason = lost();
        if (reason) throw new SessionLostError(reason);
        return null;
      }
    },
    backends,
    // The button is there only while DAVAI is busy, so not finding it is fine.
    cancel: () => frame.getByLabel("Cancel processing").click({ timeout: 2000 }).catch(() => undefined),
    close: () => browser.close()
  };
}

export interface BrowserSession extends DavaiSession {
  effort: string | null;   // the thinking level DAVAI is running at, or null if it cannot be read
  toolset: 1 | 2;
}

export async function openBrowserSession(options: {
  pluginUrl: string; model: string; effort: string | null; headed: boolean; turnTimeoutMs: number;
  backend: string;   // the backend the plugin's address implies
}): Promise<BrowserSession> {
  const { pluginUrl, model, effort, headed, turnTimeoutMs, backend } = options;
  const browser = await chromium.launch({ headless: !headed }).catch(() => {
    throw new Error("Could not start Chromium; `npx playwright install chromium` may be needed");
  });

  let lostReason: string | null = null;
  const lost = () => lostReason;
  // Playwright's own errors quote the page's URL and mean that the page did not load.
  const orLost = <T>(work: Promise<T>) => work.catch((): never => {
    throw new SessionLostError(lost() ?? "The page did not load");
  });
  try {
    const page = await orLost(browser.newPage({ viewport: { width: 1440, height: 900 } }));
    page.on("crash", () => lostReason ??= "The page crashed");
    page.on("close", () => lostReason ??= "The page was closed");
    const backends: string[] = [];
    page.on("websocket", socket => {
      const name = backendOfSocket(socket.url(), pluginUrl);
      if (name !== null) backends.push(name);
    });

    const url = sessionUrl(pluginUrl, model, effort);
    await orLost(page.goto(url, { waitUntil: "commit", timeout: kLoadTimeoutMs }));
    const frame = await findPlugin(page, pluginUrl, lost);
    const hook = await orLost(frame.evaluateHandle(() => (window as any).davaiTest));
    const link = pluginLink(browser, frame, hook, lost, () => backends);
    await within(kLoadTimeoutMs, link.call("whenIdle"), () => new SessionLostError("DAVAI did not become idle"));
    const effortInUse = await checkSettings(link, model, effort);
    const toolset = await orLost(readToolset(hook));

    const limits = { turnTimeoutMs, idleTimeoutMs: kIdleTimeoutMs, requestTimeoutMs: kRequestTimeoutMs };
    return { ...createSession(link, limits, backend), effort: effortInUse, toolset };
  } catch (error) {
    await browser.close().catch(() => undefined);
    throw error;
  }
}
