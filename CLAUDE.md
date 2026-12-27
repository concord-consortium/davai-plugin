# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

DAVAI (Data Analysis through Voice and Artificial Intelligence) is a CODAP plugin that helps blind/low-vision users work with graphs and datasets through voice, chat, and audio (sonification). It consists of:
- A React client app in `/src` (the plugin that loads inside CODAP).
- A backend in `/backend` that brokers all LLM calls: a container that runs on AWS Bedrock AgentCore.

The client never talks to an LLM provider directly — it sends each turn to the backend, which routes to the configured provider (OpenAI, Google/Gemini, or Anthropic) via LangChain/LangGraph.

## Commands

### Client development
```bash
npm start                    # webpack-dev-server on port 8080 (HTTP); proxies CODAP from codap.concord.org
npm run start:secure         # Same, but HTTPS (uses certs in ~/.localhost-ssl/)
```

### Building
```bash
npm run build                # Production build (runs lint:build + webpack)
npm run build:webpack        # Direct webpack build (no lint)
npm run gen:config-docs      # Regenerate docs/configuration.md from app-config-model.ts
```

### Testing
```bash
npm test                     # Jest unit tests
npm test -- path/to/file.test.ts   # Run a single test file
npm test -- -t "test name"   # Run tests matching a name
npm run test:watch           # Jest in watch mode
npm run test:coverage        # Jest with coverage report
npm run test:cypress         # Cypress E2E tests
npm run test:cypress:open    # Open Cypress UI
npm run test:full            # Unit + E2E
```

### Linting
```bash
npm run lint                 # ESLint check (src + cypress)
npm run lint:fix             # Auto-fix lint issues
npm run lint:build           # Strict lint config used in CI (.eslintrc.build.js)
```

### Backend (`/backend`)
Has its own `package.json`/`node_modules` — run `npm install` inside `backend/` first.
```bash
npm test                     # Backend unit tests (run from backend/)
npm run typecheck            # tsc --noEmit
npm run build                # esbuild bundle -> dist/server.cjs
npm run test:ws              # WebSocket smoke test with a scripted agent (build first)
```
The backend is deployed manually with the scripts in `infra/` — CI never deploys it. See [infra/README.md](infra/README.md).

## Architecture

### Client ⇄ backend request lifecycle (the core flow)
Each chat thread holds one **WebSocket** to the backend. Driven from `assistant-model.ts`:
1. `ensureTransport()` creates a `WsTransport` (`src/utils/ws-transport.ts`). To connect, `src/utils/agentcore-auth.ts` gets anonymous Cognito credentials and presigns a URL for the AgentCore runtime chosen by `src/utils/agentcore-config.ts`. The thread ID is the AgentCore session ID, which pins the thread to one microVM.
2. The client sends a turn as one frame. The backend (`backend/src/ws.ts` → `backend/src/runner.ts`) runs the LangGraph agent and streams `{type:"token"}` frames, then a `{type:"result"}` frame. The result carries the frame's token `usage` and `modelCalls`, the number of model calls it adds up.
3. When the result is a tool call (`requires_action`), the client runs the CODAP operation and sends the result back on the same socket, and the turn continues. While the tool runs, the plugin shows and speaks a short status message (`announcementFor` in `src/utils/hosted-tools.ts`), unless the model wrote text of its own before the call. These messages are not part of the model's history.
4. Cancel is a frame on the socket; the client also marks the turn dead so a late result is discarded.
5. Conversation state lives in the microVM's memory. After a microVM idles out, the client replays its transcript on reconnect.

Tests mock `WsTransport` (see `assistant-model.test.ts`), so no test opens a socket.

### Tool sets
The backend has two tool sets for hosted models. The plugin asks for one with `toolset` on every turn frame (`kToolset` in `src/utils/hosted-tools.ts`, currently 2); a missing or unrecognized value means tool set 1. The tool set decides the tools (`backend/src/agent/utils/tool-utils.ts`), the stable system prompt (`llm-utils.ts`) and the instructions (`instructions` or `instructionsToolset2` in `backend/src/agent/text/instructions.ts`).

- **Tool set 1:** `create_request`, `sonify_graph` and `get_dataset_summary`, with the CODAP API documentation in the system prompt. Released plugins use it, so while they do it must stay byte for byte unchanged (tests in `llm-utils.test.ts` and `tool-utils.test.ts` pin hashes of its instructions, prompt and tool definitions).
- **Tool set 2:** focused tools, which the plugin runs through the registry in `src/utils/local-llm/tools/` (shared with the local model), plus `get_graph` (a graph's image and data), `get_dataset_summary`, `sonify_graph` and `create_request` as the fallback. The API documentation is not in the prompt: the model fetches it with `get_codap_api_reference`, which the backend answers itself. A reference already in the conversation is not sent again. For each frame the backend handles (a user message or a tool result), it gives out the reference at most twice and calls the model at most four times. A tool-result frame also carries the current `dataContexts` and `graphs`, so the model sees what its tool changed; for tool set 1 the backend ignores them.

Adding a focused tool takes a schema in `backend/src/agent/utils/toolset-schemas.ts`, a registry tool (registering it in `tools/index.ts` also adds it to the local model's prompt), its name in `kRegistryToolNames` and a line in `announcementFor`. `src/utils/hosted-tools.test.ts` checks that the tool names on the two sides match, and that the backend offers each argument listed in the test (`kDocumentedArgs`), so add the new tool's arguments there. It does not compare argument types or descriptions.

The **LLM provider abstraction lives in the backend**, in `backend/src/agent/utils/llm-utils.ts`: `createModelInstance()` switches on `provider` to build a `ChatOpenAI` / `ChatGoogleGenerativeAI` / Anthropic model, and `getLangApp()` wraps it in a LangGraph app.

### LLM selection (`llmId`)
`llmId` is a JSON **string**, e.g. `{"id":"gpt-4o-mini","provider":"OpenAI"}`. The list of selectable models is `llmList` in `app-config.json` (providers: `OpenAI`, `Google`, `Anthropic`, `Mock`). A `provider`/`id` of `Mock`/`mock` short-circuits everything: `assistant-model.ts` (`isAssistantMocked`) replies locally without contacting the backend — useful for offline/dev work.

### State management (MobX State Tree)
- **RootStore** (`src/models/root-store.ts`)
  - `assistantStore` (`AssistantModel`) — LLM threading, message submission, chat transcript, mock handling.
  - `sonificationStore` (`GraphSonificationModel`) — describes how a CODAP graph maps to audio.
  - `transportManager` (volatile, `transport-manager.ts`) — the Tone.js audio **playback transport** (panning, scheduling, play/pause). Volatile = not persisted. *(This is audio, not networking.)*

Other notable models: `chat-transcript-model.ts` (message history), `app-config-model.ts` (config with runtime validation), `bin-model.ts` / `codap-graph-model.ts` (graph data), `graph-sonification-scheduler.ts` (schedules sonification events on the transport).

### Components, contexts, services
- Components in `src/components/` — functional, wrapped in `observer()` for MobX reactivity. Entry is `App.tsx` (CODAP integration); `chat-input.tsx`, `chat-transcript.tsx`, `graph-sonification.tsx`, `user-options.tsx`, `developer-options.tsx` (dev-mode debug tools).
- Contexts: `AppConfigContext` (`useAppConfigContext()`), `AriaLiveContext` (screen-reader announcements — important for the a11y mission), `RootStoreContext`.
- `src/services/speech-service.ts` — text-to-speech via the Web Speech API (`speechSynthesis`).
- CODAP integration helpers: `src/utils/codap-api-utils.ts`; sonification logic: `src/utils/graph-sonification-utils.ts`.

## Configuration

Settings are defined in `app-config.json`, validated by the schema in `app-config-model.ts`, and accessed via `useAppConfigContext()`. Generated docs live in `docs/configuration.md` (regenerate with `npm run gen:config-docs`).

Override any setting via:
- URL parameter: `?mode=development`
- localStorage with a `davai:` prefix: `davai:mode` = `development`

Nested settings: the UI saves only top-level keys, with nested values as JSON — `davai:keyboardShortcuts` = `{"focusChatInput": "value"}`. Manually you can instead use dot notation: `davai:keyboardShortcuts.focusChatInput` = `value`.

## Local development & environments

See [README.md](README.md#environments-and-the-llm-backend), [infra/README.md](infra/README.md) and [docs/deploy.md](docs/deploy.md) for the full picture. Load-bearing points:

- **Mock mode** runs the whole client with no backend and no API keys: dev mode (`?mode=development`) → pick **Mock LLM**. It returns canned replies and never contacts the backend.
- Which backend a build uses is **fixed at build time** from `DEPLOY_PATH` (`src/utils/agentcore-config.ts`): released versions (`version/…`) use the production stack's `production` endpoint, `main` uses the production stack's `DEFAULT` endpoint, and other branches and local builds use the staging stack. Setting `WS_SERVER_URL` in gitignored `.env` points a local build at a local backend container or `scripts/agentcore-bridge.mjs` instead.
- **CI deploys only the frontend.** The backend is deployed **manually** with `infra/deploy.sh` and released with `infra/promote.sh`. Staging is in the QA account (AWS profile `agentcore`), production in the main account (default profile).

## Testing the plugin in CODAP

`npm start` serves the plugin on **http://localhost:8080** and proxies everything it doesn't serve to `codap.concord.org` (production CODAP, served at `/app/`; see `devServer.proxy` in `webpack.config.js`). That makes CODAP and the local plugin **same-origin**, sidestepping CODAP's https/mixed-content restriction:
- CODAP (proxied): `http://localhost:8080/app/`
- The plugin (served by webpack): `http://localhost:8080/`

Load the plugin into CODAP with the `di` (data-interactive) URL param, all on the same origin:

```
http://localhost:8080/app/?di=http%3A%2F%2Flocalhost%3A8080%2F%3Fmode%3Ddevelopment
```

(That `di` value is `http://localhost:8080/?mode=development`, URL-encoded so the nested query string survives.) Use `npm run start:secure` if you need the dev server over HTTPS instead.

## AI assistant settings (`/ai-assistant-settings`)
Version-controlled copies of OpenAI-platform assistant instructions/functions. Sync the latest from platform.openai.com with `npm run sync:assistant-settings` before editing, then commit.

## Key patterns
- Functional components with hooks, wrapped in `observer()`.
- Test files co-located with source (`.test.ts`/`.test.tsx`).
- Volatile MST properties for non-persisted state (e.g. `transportManager`).
- Tone.js is mocked in tests (`src/test-utils/`, `__mocks__/`).
