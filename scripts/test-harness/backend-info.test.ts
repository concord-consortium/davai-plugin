import { backendForPlugin, parseStatusOutput } from "./backend-info";

it("works out the backend from the plugin URL", () => {
  expect(backendForPlugin("http://localhost:8080/")).toBe("staging");
  expect(backendForPlugin("https://codap.concord.org/davai-plugin/branch/description-templates/index.html")).toBe("staging");
  expect(backendForPlugin("https://codap.concord.org/davai-plugin/branch/main/index.html")).toBe("production DEFAULT");
  expect(backendForPlugin("https://codap.concord.org/davai-plugin/version/v0.8.1/index.html")).toBe("production");
});

it("reads the image tag and commit for an endpoint", () => {
  const text = "davai-agentcore-staging\n  endpoints:\n    DEFAULT     v25   READY    davai-agentcore-backend:20261225-cc0f22e (version created 2026-12-25T19:33:13)\n";
  expect(parseStatusOutput(text, "DEFAULT")).toEqual({ imageTag: "20261225-cc0f22e", commit: "cc0f22e" });
  expect(parseStatusOutput(text, "production")).toBeNull();
  expect(parseStatusOutput("AccessDenied", "DEFAULT")).toBeNull();
});

it.each([
  ["20261225-cc0f22e", "cc0f22e"],
  ["20261225-cc0f22e-2", "cc0f22e"],
  ["20261225-1234567-2", "1234567"],
  ["cc0f22e", "cc0f22e"],
  ["20261225-local", null]
])("finds the commit in the image tag %s", (imageTag, commit) => {
  const line = `    DEFAULT     v25   READY    davai-agentcore-backend:${imageTag} (version created x)`;
  expect(parseStatusOutput(line, "DEFAULT")).toEqual({ imageTag, commit });
});

it("treats the released top-level page as production", () => {
  expect(backendForPlugin("https://codap.concord.org/davai-plugin/index.html")).toBe("production");
  expect(backendForPlugin("https://codap.concord.org/davai-plugin/")).toBe("production");
  expect(backendForPlugin("https://codap.concord.org/davai-plugin")).toBe("production");
  expect(backendForPlugin("https://codap.concord.org/davai-plugin/branch/x/index.html")).toBe("staging");
  expect(backendForPlugin("http://localhost:8080/index.html")).toBe("staging");
});
