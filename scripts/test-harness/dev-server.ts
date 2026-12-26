import { spawn } from "child_process";
import path from "path";

export const kDevServerUrl = "http://localhost:8080/";
const kStartTimeoutMs = 120_000;

const answers = () => fetch(kDevServerUrl, { signal: AbortSignal.timeout(5000) }).then(() => true, () => false);

/** Starts the dev server unless one is running. The returned function stops only a server started here. */
export async function ensureDevServer(log: (line: string) => void): Promise<() => Promise<void>> {
  if (await answers()) {
    log(`Using the dev server already running at ${kDevServerUrl}`);
    return async () => undefined;
  }

  log("Starting the dev server");
  const server = spawn("npm", ["start"], {
    cwd: path.resolve(__dirname, "../.."),
    detached: true,   // a process group of its own, so that stopping it also stops webpack
    stdio: "ignore",
    // These can point a local build away from staging, which the results would not show. Set here,
    // they win over .env.
    env: { ...process.env, WS_SERVER_URL: "", DEPLOY_PATH: "" }
  });
  let exited = false;
  const gone = new Promise<void>(resolve => {
    const onGone = () => {
      exited = true;
      resolve();
    };
    server.once("exit", onGone);
    server.once("error", onGone);
  });

  const kill = () => {
    if (exited || !server.pid) return;
    try {
      process.kill(-server.pid, "SIGTERM");
    } catch {
      // already gone
    }
  };
  // Ctrl-C does not reach another process group, so the server is stopped on the way out.
  const interrupted = () => process.exit(130);
  process.once("exit", kill);
  process.once("SIGINT", interrupted);
  process.once("SIGTERM", interrupted);
  const stop = async () => {
    process.off("exit", kill);
    process.off("SIGINT", interrupted);
    process.off("SIGTERM", interrupted);
    kill();
    await gone;
  };

  const deadline = Date.now() + kStartTimeoutMs;
  while (!exited && Date.now() < deadline) {
    if (await answers()) return stop;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  const reason = exited ? "stopped before it was ready" : "did not answer in time";
  await stop();
  throw new Error(`The dev server ${reason}; run \`npm start\` to see why`);
}
