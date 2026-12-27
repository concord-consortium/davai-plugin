// WebSocket transport (AgentCore mounts a container /ws endpoint).
//
// Replaces the client's 0.5-1s polling. Each inbound frame is one turn (a user
// message or a tool result); the server streams { type: "token" } frames as text
// accumulates and ends with { type: "result", output }. The KEY win: when a turn
// returns a requires_action tool call, the client runs the CODAP op and sends the
// tool result back over the SAME socket — no second queued job, no new poll cycle.
//
// Server -> client frames:
//   { type: "token",  text }            incremental accumulated user-facing text
//   { type: "result", output }          terminal; output is { response } or a
//                                        { status: "requires_action", ... } payload
//   { type: "error",  error }
//   A turn's frames also carry its turnId, when the turn was sent with one.
// Client -> server frames:
//   a TurnInput ({ llmId, threadId, message, ... } or { kind: "tool", ... }),
//     optionally with a numeric turnId and with toolset, the tool set the client can
//     carry out (missing or unrecognized means 1)
//   { type: "cancel" }                  abort the in-flight turn on this socket

import { WebSocketServer } from "ws";
import type { Server } from "node:http";
import type { IncomingMessage } from "node:http";
import { HumanMessage, AIMessage } from "@langchain/core/messages";
import { runTurn } from "./runner.js";
import { getLangApp } from "./agent/utils/llm-utils.js";
import { validateTurn } from "./validate.js";
import type { TurnInput } from "./types.js";

const AUTH_SECRET = process.env.DAVAI_API_SECRET;

// AgentCore's data plane caps WebSocket frames (32 KB per the service docs' stricter
// figure). Both directions split oversized frames into { type:"chunk", data, last? }
// envelopes; 8000 UTF-16 chars encode to at most ~24 KB UTF-8. Mirrors the client's
// chunkFrameJson in src/utils/ws-transport.ts.
const CHUNK_CHARS = 8000;
// Ceiling for a reassembled inbound message (matches the HTTP body cap's intent).
const MAX_REASSEMBLED_CHARS = 2 * 1024 * 1024;

function* chunkFrameJson(json: string): Generator<string> {
  if (json.length <= CHUNK_CHARS) {
    yield json;
    return;
  }
  for (let i = 0; i < json.length; i += CHUNK_CHARS) {
    const piece = json.slice(i, i + CHUNK_CHARS);
    const last = i + CHUNK_CHARS >= json.length;
    yield JSON.stringify(last ? { type: "chunk", data: piece, last: true } : { type: "chunk", data: piece });
  }
}

// Idle re-seed: after a microVM idles out, the client replays its transcript so the
// agent's context is rebuilt. We inject the messages into the thread's checkpointer
// via updateState — no model call, so this restores context cheaply (and works
// without a provider key). Reducer concatenates them onto the (empty) thread state.
async function seedThread(frame: any): Promise<number> {
  const raw = Array.isArray(frame?.messages) ? frame.messages : [];
  const messages = raw
    .filter((m: any) => m && typeof m.content === "string")
    .map((m: any) =>
      m.role === "assistant" ? new AIMessage({ content: m.content }) : new HumanMessage({ content: m.content })
    );
  if (!messages.length) return 0;
  const app = await getLangApp();
  await app.updateState(
    { configurable: { thread_id: frame.threadId, llmId: frame.llmId } },
    { messages }
  );
  return messages.length;
}

function authorizeSocket(req: IncomingMessage): boolean {
  if (!AUTH_SECRET) return true;
  const header = req.headers["authorization"];
  const token = header ?? new URL(req.url ?? "", "http://localhost").searchParams.get("token") ?? undefined;
  return token === AUTH_SECRET || token === `Bearer ${AUTH_SECRET}`;
}

export function attachWebSocket(server: Server): WebSocketServer {
  const wss = new WebSocketServer({ server, path: "/ws" });

  wss.on("connection", (ws, req) => {
    if (!authorizeSocket(req)) {
      ws.close(4401, "unauthorized");
      return;
    }

    const send = (obj: unknown) => {
      if (ws.readyState !== ws.OPEN) return;
      for (const wire of chunkFrameJson(JSON.stringify(obj))) ws.send(wire);
    };

    // One in-flight turn per socket; a new turn or a cancel frame aborts the prior.
    let current: AbortController | null = null;
    // Chunk reassembly (turns are serial per socket, so one accumulator suffices).
    let chunkBuffer = "";

    ws.on("message", async (raw) => {
      let frame: any;
      try {
        frame = JSON.parse(raw.toString());
      } catch {
        return send({ type: "error", error: "invalid JSON frame" });
      }

      if (frame?.type === "chunk") {
        chunkBuffer += typeof frame.data === "string" ? frame.data : "";
        // The runtime is invocable anonymously: bound reassembly so a stream of
        // nonterminal chunks can't exhaust memory. 1009 = "message too big".
        if (chunkBuffer.length > MAX_REASSEMBLED_CHARS) {
          chunkBuffer = "";
          ws.close(1009, "chunked message too large");
          return;
        }
        if (!frame.last) return;
        const joined = chunkBuffer;
        chunkBuffer = "";
        try {
          frame = JSON.parse(joined);
        } catch {
          return send({ type: "error", error: "invalid chunked frame" });
        }
      }

      if (frame?.type === "cancel") {
        current?.abort();
        return;
      }

      if (frame?.type === "seed") {
        if (typeof frame.threadId !== "string" || typeof frame.llmId !== "string") {
          return send({ type: "error", error: "seed requires threadId and llmId" });
        }
        try {
          const count = await seedThread(frame);
          return send({ type: "seeded", count });
        } catch (e) {
          return send({ type: "error", error: e instanceof Error ? e.message : String(e) });
        }
      }

      // Echoed on every frame of this turn. An aborted turn can end after the turn
      // that superseded it, so the client needs to tell their frames apart.
      const turnTag = typeof frame.turnId === "number" ? { turnId: frame.turnId } : {};

      const invalid = validateTurn(frame);
      if (invalid) return send({ type: "error", error: invalid, ...turnTag });

      current?.abort(); // supersede any prior in-flight turn on this socket
      const controller = new AbortController();
      current = controller;

      try {
        const output = await runTurn(frame as TurnInput, {
          signal: controller.signal,
          onToken: (text) => send({ type: "token", text, ...turnTag }),
        });
        // A cancel that landed after the stream finished (runTurn only observes the
        // signal between chunks) still means cancelled: never ship the real output.
        send({
          type: "result",
          output: controller.signal.aborted ? { status: "cancelled" } : output,
          ...turnTag,
        });
      } catch (e) {
        send({ type: "error", error: e instanceof Error ? e.message : String(e), ...turnTag });
      } finally {
        if (current === controller) current = null;
      }
    });

    ws.on("close", () => current?.abort());
  });

  return wss;
}
