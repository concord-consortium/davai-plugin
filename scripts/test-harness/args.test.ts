import { sessionUrl } from "./browser-session";
import { parseArgs } from "./run";

describe("harness arguments", () => {
  it("uses the agreed defaults", () => {
    expect(parseArgs([])).toEqual({
      model: "claude-haiku-5-5", effort: null, plugin: "http://localhost:8080/", runs: 3, headed: true
    });
  });

  it("reads the flags", () => {
    expect(parseArgs(["--model", "claude-opus-5-6", "--effort", "high", "--runs", "1", "--headless"]))
      .toMatchObject({ model: "claude-opus-5-6", effort: "high", runs: 1, headed: false });
  });

  it("rejects a run count outside 1 to 5 and unknown flags", () => {
    expect(() => parseArgs(["--runs", "0"])).toThrow();
    expect(() => parseArgs(["--runs", "9"])).toThrow();
    expect(() => parseArgs(["--runs", "two"])).toThrow();
    expect(() => parseArgs(["--modle", "x"])).toThrow();
  });

  it("rejects a plugin address that is not a URL, before anything is started", () => {
    expect(() => parseArgs(["--plugin", "branch/x"])).toThrow("--plugin");
  });

  it("builds the local and the deployed session URL", () => {
    /* eslint-disable max-len */
    expect(sessionUrl("http://localhost:8080/", "claude-haiku-5-5", null)).toBe(
      "http://localhost:8080/app/?di=http%3A%2F%2Flocalhost%3A8080%2F%3Fmode%3Ddevelopment%26model%3Dclaude-haiku-5-5#shared=https%3A%2F%2Fcfm-shared.concord.org%2F2XDhib0WK1TAELpjpb1b%2Ffile.json");
    expect(sessionUrl("https://codap.concord.org/davai-plugin/branch/x/index.html", "m", "high")).toBe(
      "https://codap.concord.org/app/index.html?di=https%3A%2F%2Fcodap.concord.org%2Fdavai-plugin%2Fbranch%2Fx%2Findex.html%3Fmode%3Ddevelopment%26model%3Dm%26effort%3Dhigh#shared=https%3A%2F%2Fcfm-shared.concord.org%2F2XDhib0WK1TAELpjpb1b%2Ffile.json");
    /* eslint-enable max-len */
  });
});
