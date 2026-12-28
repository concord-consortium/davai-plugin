// A hook on window that lets a browser script drive the chat. App installs it in
// development mode only.
import { ChatMessage } from "../types";
import { DEBUG_SPEAKER } from "../constants";
import { IMAGE_DATA_URI_RE } from "./transcript-utils";
import { kToolset } from "./hosted-tools";

export interface ITestTranscriptEntry {
  timestamp: string; speaker: string; debugEvent: string; content: string; kind?: string;
}

export interface IDavaiTestHook {
  /** The backend tool set this plugin asks for. */
  toolset: number;
  /** Submits a chat message and resolves when the turn it started is over. */
  send(text: string): Promise<void>;
  whenIdle(): Promise<void>;
  messages(): ITestTranscriptEntry[];
  codapRequest(request: unknown): Promise<unknown>;
}

export interface ITestHookDeps {
  submit(text: string): Promise<void>;
  isResponding(): boolean;
  getMessages(): ChatMessage[];
  sendCodapRequest(request: unknown): Promise<unknown>;
  pollMs?: number;
}

export function createTestHook(deps: ITestHookDeps): IDavaiTestHook {
  const { submit, isResponding, getMessages, sendCodapRequest, pollMs = 100 } = deps;

  // Two idle polls in a row are required, so a queued message that starts right
  // after one turn ends is not mistaken for idle.
  const whenIdle = async () => {
    let idlePolls = 0;
    while (idlePolls < 2) {
      await new Promise((resolve) => setTimeout(resolve, pollMs));
      idlePolls = isResponding() ? 0 : idlePolls + 1;
    }
  };

  return {
    toolset: kToolset,
    async send(text: string) {
      await whenIdle();
      await submit(text);
      await whenIdle();
    },
    whenIdle,
    messages: () => getMessages().map((message) => {
      const isDebug = message.speaker === DEBUG_SPEAKER;
      // The raw content, unlike the CSV capture: whether a reply has headings is part of what is tested.
      const content = message.messageContent.content ?? "";
      return {
        timestamp: message.timestamp,
        speaker: message.speaker,
        debugEvent: isDebug ? message.messageContent.description ?? "" : "",
        content: content.replace(IMAGE_DATA_URI_RE, "[image]"),
        ...(message.messageContent.kind && { kind: message.messageContent.kind }),
      };
    }),
    codapRequest: (request: unknown) => sendCodapRequest(request),
  };
}

/** Puts the hook on `target.davaiTest` and returns a function that removes it. */
export function installTestHook(deps: ITestHookDeps, target: Window = window): () => void {
  target.davaiTest = createTestHook(deps);
  return () => { delete target.davaiTest; };
}
