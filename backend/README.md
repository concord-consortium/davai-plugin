# backend/ — DAVAI on AgentCore

The DAVAI server as an AWS Bedrock AgentCore bring-your-own container. It runs a LangGraph-JS agent
(providers, prompt, tools, history trimming, tool-repair) and keeps each conversation's state in memory,
with no database or queue.

```
CODAP ──di=──▶ DAVAI client ──WebSocket──▶ AgentCore microVM (one per threadId)
                                             • LangGraph-JS agent
                                             • in-VM checkpointer (MemorySaver)
                                             • streams tokens; pauses for client-run CODAP tools
                                             • calls the LLM providers directly
```

## Prerequisites

1. Install Node.js dependencies: `npm install` (from inside ./backend)
2. Copy `env.example` to `.env` and set the provider keys you need. Each key may be a literal key or a
   Secrets Manager ARN.

## Quick Start

```bash
npm run typecheck        # tsc --noEmit
npm run build            # esbuild bundle -> dist/server.cjs
PORT=8763 npm start      # or: npm run dev  (tsx watch)
curl localhost:8763/ping # {"status":"Healthy"}
```

As the actual container (AgentCore requires ARM64):

```bash
docker build --platform linux/arm64 -t davai-backend .
docker run --rm -p 8763:8080 --env-file .env davai-backend
```

### Tests

```bash
npm test               # jest unit tests for the agent (src/agent/utils/*.test.ts)
npm run test:ws        # WebSocket transport smoke test (no provider key needed; run `npm run build` first)
npm run test:ws:live   # the same checks against a real OpenAI model (needs OPENAI_API_KEY)
```

`test:ws` runs the server with `DAVAI_FAKE_AGENT=1` (see `src/fake-agent.ts`), a scripted agent that
exercises the streaming and tool round-trip protocol without an API key. CI runs the typecheck, the unit
tests and `test:ws`.

## Service contract

AgentCore requires `GET /ping` and `POST /invocations` on port 8080; the container also mounts a `/ws`
WebSocket endpoint.

- **`GET /ping`** — health check.
- **`POST /invocations`** — run one turn. Returns the output as JSON, or streams SSE when the caller sends
  `Accept: text/event-stream`.
- **`/ws`** — one turn per inbound frame, streaming `{type:"token"}` frames and ending with
  `{type:"result", output}`.

A turn input is `{llmId, threadId, message, dataContexts?, graphs?, effort?, toolset?}`, or
`{kind:"tool", llmId, threadId, message:{content, tool_call_id}, dataContexts?, graphs?, effort?, toolset?}`.
`toolset` selects the [tool set](#tool-functions). On a tool turn, `dataContexts` and `graphs` are the state
after the tool ran. Tool set 2 puts them in the prompt, or keeps the thread's previous values when they are
missing; tool set 1 ignores them and shows the model empty state. `threadId` doubles as the
AgentCore `runtimeSessionId`, so it must be at least 33 characters. The output is what the client already
understands: `{response}`, or a `requires_action` tool-call payload. Both also carry `usage`, the tokens of
every model call the turn input took, when the provider reports it, and `modelCalls`, the number of those calls.

The WebSocket is the one that matters for latency: when a turn returns a `requires_action` tool call, the
client runs the CODAP operation and sends the result back over the **same socket**, with no second queued
job and no new poll cycle.

## Architecture

- **`src/server.ts`** — the AgentCore service contract (`/ping`, `/invocations`, SSE).
- **`src/ws.ts`** — the WebSocket transport, including frame chunking and re-seeding a thread after its
  microVM idles out.
- **`src/runner.ts`** — one-turn orchestration: tool-repair self-heal, streaming accumulation and the
  response shape.
- **`src/validate.ts`** — turn-input validation shared by both transports.
- **`src/agent/`** — the agent. `src/agent/utils/llm-utils.ts` builds the model and the LangGraph app,
  with an in-VM `MemorySaver` as the checkpointer.

**This rests on session affinity.** AgentCore pins every request carrying the same `runtimeSessionId` to
the same microVM, so a thread's turns reach the process holding its conversation state. That state is
not durable: a microVM ends after 15 minutes idle or 8 hours total. When that happens the client replays
its transcript over `/ws` and the server writes it into the new microVM's checkpointer with no model call.

LLM calls go straight to the providers, not through Bedrock, so the runtime's execution role does not need
`bedrock:InvokeModel`. See [docs/agentcore.md](../docs/agentcore.md) for AgentCore's limits, pricing and
IAM model.

## Auth

`src/server.ts` and `src/ws.ts` check an optional shared bearer token in `DAVAI_API_SECRET`; when it is
unset, the endpoints are open. Calls that reach the container through AgentCore have already been
authorized by AgentCore itself (SigV4 or OAuth inbound auth), so this token is a second, optional layer.

## LLM Instructions

The instructions text for the LLM prompt is in ./src/agent/text/instructions.ts: `instructions` for tool set 1
and `instructionsToolset2` for tool set 2. The system prompt is built in ./src/agent/utils/llm-utils.ts. For
tool set 1 it includes the CODAP API documentation in ./src/agent/text/codap-api-documentation.ts; for tool
set 2 the model fetches that documentation with a tool.

## LLM Providers

The code currently supports three LLM providers: Anthropic, Google and OpenAI. To add another provider,
update the `createModelInstance` function in ./src/agent/utils/llm-utils.ts, following the pattern used
for Google and OpenAI. Add an environment variable for the provider's API key, add the provider to
`ALLOWED_PROVIDERS` in ./src/validate.ts, and update the `llmList` in the client app's app-config.json.

## Tool Functions

A turn's `toolset` picks what the model is offered. A missing or unrecognized value means tool set 1.

- **Tool set 1:** `create_request` (CODAP API requests), `sonify_graph` and `get_dataset_summary`. Released
  plugins use it, so while they do, its tools, instructions and system prompt must not change.
- **Tool set 2:** the focused tools in ./src/agent/utils/toolset-schemas.ts, plus `get_dataset_summary`,
  `sonify_graph` and `create_request` as the fallback.

The tools are assembled in ./src/agent/utils/tool-utils.ts. The client carries them out, except
`get_codap_api_reference`, which ./src/agent/utils/llm-utils.ts answers itself. A reference already in the
conversation is not sent again. The limits apply to each frame the backend handles, that is, between one
client tool result and the next: at most two copies of the reference and four model calls.

To add a focused tool, add its schema to toolset-schemas.ts (a file that must stay free of imports, since
the client's tests load it), a tool to the client's registry in `src/utils/local-llm/tools/`, its name to
`kRegistryToolNames` and a line to `announcementFor` in the client's `src/utils/hosted-tools.ts`.
