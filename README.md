# Data Analysis through Voice and Artificial Intelligence

The Data Analysis through Voice and Artificial Intelligence (DAVAI) CODAP plugin is an interface between CODAP, the user, and an external LLM that helps the user understand and work with datasets in a CODAP document. Currently, its main focus in on helping blind or low-vision users work with graphs.

## Development

The code consists of a React-based client app (in `/src`) and a backend (in `/backend`) that brokers all LLM calls. The backend is a container that runs on AWS Bedrock AgentCore. During development you run the **client** locally, and by default it talks to the deployed staging backend. See [Environments and the LLM backend](#environments-and-the-llm-backend) below.

### Initial steps

1. Clone this repo and `cd` into it
2. Run `npm install` to pull dependencies
3. Run `npm start` to run `webpack-dev-server` in development mode with hot module replacement
4. Load the plugin into CODAP (see [Testing the plugin in CODAP](#testing-the-plugin-in-codap) below)

To work on the client without any server or API keys, enable development mode (append `?mode=development` to the plugin URL, or set `davai:mode | development` in local storage) and choose **Mock LLM** from the model picker in the Developer Options panel. In mock mode the client returns canned assistant replies and never calls the server — ideal for UI, sonification, voice input, and CODAP-integration work. A local build talks to the staging backend by default, so picking a real model exercises a real LLM (see [Environments and the LLM backend](#environments-and-the-llm-backend)).

## Testing the plugin in CODAP

CODAP forces `https`, which normally makes it awkward to load a plugin from a local `http` dev server. The dev server solves this with a proxy: `npm start` serves the plugin on **http://localhost:8080** and forwards anything it doesn't serve to `codap.concord.org` (production CODAP, served at `/app/`; see `devServer.proxy` in `webpack.config.js`). That puts CODAP and the local plugin on the **same origin**, so there is no mixed-content problem:

- CODAP (proxied from codap.concord.org): `http://localhost:8080/app/`
- The plugin (served by webpack): `http://localhost:8080/`

### Recommended: load via the `di` URL param

Start the dev server (`npm start`) and open CODAP with the plugin embedded via the `di` (data-interactive) parameter — all on `localhost:8080`:

```
http://localhost:8080/app/?di=http%3A%2F%2Flocalhost%3A8080%2F%3Fmode%3Ddevelopment
```

The `di` value above is `http://localhost:8080/?mode=development`, URL-encoded so the nested query string (`?mode=development`, which enables the Developer Options panel and Mock LLM) survives. If CODAP doesn't auto-add the plugin, open `http://localhost:8080/app/` and add the plugin URL `http://localhost:8080/?mode=development` from CODAP's plugin menu.

Run `npm run start:secure` instead if you need the dev server over HTTPS (it uses the certs in `~/.localhost-ssl/`).

### Fallback: Chrome with web security disabled

If you need to point CODAP at a plugin URL that isn't covered by the proxy, you can bypass browser security:

1. Start the DAVAI plugin with `npm start`.
2. Open a Chrome window with web security disabled:
   ```
   open -na "Google Chrome" --args --disable-web-security --user-data-dir=/tmp
   ```
3. In that window, open CODAP (e.g. `http://localhost:8080/app/`) and a sample document.
4. In CODAP, go to **Options** > **Load web page** and enter `http://localhost:8080/?mode=development`.

## Environments and the LLM backend

All LLM calls go through the backend in [`/backend`](backend), a container running on AWS Bedrock AgentCore; the client never calls an LLM provider directly. The client connects to it over a WebSocket, as an anonymous user of a Cognito identity pool that may only invoke that backend. There are two manually deployed stacks, **staging** (QA account) and **production** (main account). See [infra/README.md](infra/README.md) for how they are deployed.

The plugin names the tool set it can carry out on every turn, and the backend offers the model the matching tools and instructions; a plugin that names none gets the original set. See [backend/README.md](backend/README.md#tool-functions).

### How the client picks a backend

The backend a build talks to is fixed when it is built, from where the build will be deployed (`DEPLOY_PATH`; see [`src/utils/agentcore-config.ts`](src/utils/agentcore-config.ts)):

| Build | Backend |
|---|---|
| A released version (a version **tag**, `version/vX.Y.Z/`) | production stack, `production` endpoint |
| `main` (`branch/main/`) | production stack, `DEFAULT` endpoint (the newest backend version, where release candidates are tested) |
| Other branches, and local builds (`npm start` / `npm run build`) | staging stack |

The stacks' coordinates are public values in that file, so a local build needs no credentials and no `.env` file to reach staging.

To use a different backend locally, set `WS_SERVER_URL` in a `.env` file (gitignored; see `.env.example`) and restart the dev server. It can point at the backend container running on your machine (see [backend/README.md](backend/README.md)) or at the bridge in [`scripts/agentcore-bridge.mjs`](scripts/agentcore-bridge.mjs), which reaches a deployed backend with your own AWS credentials. If that backend checks `DAVAI_API_SECRET`, set `AUTH_TOKEN` to the same value.

### Two independent choices when developing

1. **Mock vs. real LLM.** The `Mock` provider (selectable in Developer Options) makes the client return canned replies and never contact the backend: fully client-side, no keys. Use it for UI, sonification, voice, and CODAP-integration work.
2. **Which backend a real-LLM build talks to.** Staging by default; a local container or the bridge when `WS_SERVER_URL` is set.

Pushing a branch produces a shareable preview at `…/davai-plugin/branch/<branch>/index.html` that talks to staging, so reviewers can try your changes end-to-end. The staging stack is shared: deploying a branch's backend there replaces what everyone else is testing against.

### Cutting a production release

The **frontend** and the **backend** deploy through independent paths, and a released frontend uses the production stack's `production` endpoint, so **promote the backend before tagging**:

1. **Backend**: if the release depends on backend changes, deploy the new image to the production stack and test it on the `DEFAULT` endpoint (the `branch/main/` preview uses it). Then promote that version to the `production` endpoint. See [infra/README.md](infra/README.md).
2. **Tag & release the frontend**: push a version tag, wait for its CI build, then run the **Release** workflow (Actions → Release → Run workflow) to promote that tagged build to the production `index.html`.

If you tag before promoting, the released frontend talks to an older backend. See [docs/deploy.md](docs/deploy.md) for the details.

## Test harness

The harness in [`scripts/test-harness`](scripts/test-harness) measures how DAVAI behaves, so that models and versions of its instructions can be compared. It sends a fixed 15-step conversation to DAVAI in CODAP, several times over, and records cost, time to first token, steps completed and a quality score from a judge model. The last step is exploratory: it is recorded, but counts toward none of these. Time to first token runs from sending the question to the first word of DAVAI's final answer, after any CODAP work.

```bash
npm run test:harness -- [--model <id>] [--effort <level>] [--plugin <url>] [--runs 1-5] [--headless]
```

| Option | Meaning | Default |
|---|---|---|
| `--model` | A model id from `llmList` in [`src/app-config.json`](src/app-config.json), other than the Mock and Local ones | `claude-haiku-5-5` |
| `--effort` | Thinking level; the harness stops if the model does not offer it | the model's default |
| `--plugin` | URL of the plugin build to test, which also decides the backend (below) | the local checkout |
| `--runs` | How many times to run the conversation | 3 |
| `--headless` | Hide the browser window, which can distort timing | off |

By default it runs the plugin from your local checkout (starting `npm start` if nothing is on port 8080) against the deployed **staging** backend; it deploys nothing. With `--plugin`, the URL decides which backend is tested:

| `--plugin` URL | Backend | AWS profile |
|---|---|---|
| A `version/…` build, or the released page (`…/davai-plugin/`) | production stack, `production` endpoint | `default` |
| A `branch/main/` build | production stack, `DEFAULT` endpoint | `default` |
| Any other URL, including the local checkout | staging stack | `agentcore` |

The harness stops after the first message if the plugin turns out to be talking to another backend than this table says, as a dev server that was already running with `WS_SERVER_URL` set would.

It needs `ANTHROPIC_API_KEY` in `backend/.env`, and a current AWS sign-in for that profile to record which backend version it tested. Without the sign-in, the judge grades against the instructions in your working tree. Either way it uses the instructions for the tool set the plugin build asks for.

Results go to `test-harness-results/` (gitignored). The local `davai-test-harness` Claude Code skill can add them to the shared results sheet.

## Configuration Settings

Configuration settings control various aspects of the application's behavior and appearance. Access to the configuration settings is provided by `AppConfigContext` via the `useAppConfigContext` hook.

[Documentation for all settings](docs/configuration.md)

Default configuration setting values are defined in the `app-config.json` file, as well as some are defined in `app-config-model.ts` itself.

All settings can be overridden by URL parameter (e.g. `?mode=development`) or local storage with a prefix of `davai:` (e.g. `davai:mode | development`)

Some settings have UI to change them, these changes will be stored in local storage. When the UI saves settings only the top level keys are saved with nested objects in JSON format. So if you set the `keyboardShortcuts.focusChatInput` in the UI it will be saved as `davai:keyboardShortcuts | {"focusChatInput": "value"}`. If you are manually creating local storage values you can use dot notation for this instead: `davai:keyboardShortcuts.focusChatInput | value`. It is undefined what happens if you have both defined with conflicting values.

When the UI saves the settings it will only save values that you have change or that already exist in local storage. So if you change a setting back to its default, it will remain in local storage.

## Learn More

To learn React, check out the [React documentation](https://reactjs.org/).
