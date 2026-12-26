import { spawn } from "child_process";
import path from "path";

export type Backend = "staging" | "production DEFAULT" | "production";
export interface DeployedImage { imageTag: string; commit: string; }

const kStatusScript = path.resolve(__dirname, "../../infra/status.sh");
const kStatusTimeoutMs = 30_000;
// The released page: release.yml copies a version's index-top.html here, so it has no /version/ in its path.
const kReleasedPagePath = /^\/davai-plugin(\/(index\.html)?)?$/;

/** Mirrors the choice of backend in src/utils/agentcore-config.ts. */
export function backendForPlugin(pluginUrl: string): Backend {
  const { pathname } = new URL(pluginUrl);
  if (pathname.includes("/version/") || kReleasedPagePath.test(pathname)) return "production";
  if (pathname.includes("/branch/main/")) return "production DEFAULT";
  return "staging";
}

/** Reads one endpoint's image from the output of infra/status.sh. */
export function parseStatusOutput(text: string, endpoint: string): DeployedImage | null {
  const match = new RegExp(`^\\s*${endpoint}\\s+v\\d+\\s+\\S+\\s+[^\\s:]+:(\\S+)`, "m").exec(text);
  if (!match) return null;
  const imageTag = match[1];
  return { imageTag, commit: imageTag.slice(imageTag.lastIndexOf("-") + 1) };
}

// Resolves with null rather than rejecting, so a missing AWS sign-in never stops a run.
const statusOutput = (environment: string) => new Promise<string | null>(resolve => {
  // A process group of its own, so that a timeout also stops the aws commands the script starts.
  const child = spawn(kStatusScript, [environment], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
  let output = "";
  const finish = (result: string | null) => {
    clearTimeout(timer);
    resolve(result);
  };
  const timer = setTimeout(() => {
    if (child.pid) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // already exited
      }
    }
    finish(null);
  }, kStatusTimeoutMs);
  child.stdout.on("data", chunk => output += chunk);
  child.on("error", () => finish(null));
  child.on("close", code => finish(code === 0 ? output : null));
});

export async function readImageTag(backend: string): Promise<DeployedImage | null> {
  const output = await statusOutput(backend === "staging" ? "staging" : "production");
  return output === null ? null : parseStatusOutput(output, backend === "production" ? "production" : "DEFAULT");
}
