import { applyModelEffortFromUrl } from "./app-config-context";

const makeConfig = () => ({
  llmList: [
    { id: "claude-sonnet-5", provider: "Anthropic", effortLevels: ["low","medium","high","xhigh","max"], defaultEffort: "high" },
    { id: "claude-haiku-4-5", provider: "Anthropic", effortLevels: [] },
  ],
  llmId: JSON.stringify({ id: "claude-haiku-4-5", provider: "Anthropic" }),
  effort: "max", // stale value invalid for haiku
  setLlmId(v: string) { this.llmId = v; },
  setEffort(v: string) { this.effort = v; },
});

it("?model resolves to the matching llmId and effort snaps to a valid value", () => {
  const c = makeConfig();
  applyModelEffortFromUrl(c as any, "?model=claude-sonnet-5&effort=low");
  expect(JSON.parse(c.llmId).id).toBe("claude-sonnet-5");
  expect(c.effort).toBe("low");
});

it("invalid ?effort for the URL model falls back to that model's default", () => {
  const c = makeConfig();
  applyModelEffortFromUrl(c as any, "?model=claude-sonnet-5&effort=none");
  expect(c.effort).toBe("high");
});

it("unknown ?model is ignored; effort validated against the existing model", () => {
  const c = makeConfig();
  applyModelEffortFromUrl(c as any, "?model=does-not-exist");
  expect(JSON.parse(c.llmId).id).toBe("claude-haiku-4-5"); // unchanged
  expect(c.effort).toBe(""); // haiku has no effort → stale "max" cleared
});

it("no url params still validates restored effort against restored model", () => {
  const c = makeConfig();
  c.llmId = JSON.stringify({ id: "claude-sonnet-5", provider: "Anthropic" });
  c.effort = "max"; // valid for sonnet-5
  applyModelEffortFromUrl(c as any, "");
  expect(c.effort).toBe("max");
});

describe("a restored model that is no longer in the list", () => {
  const defaultLlmId = JSON.stringify({ id: "claude-sonnet-5", provider: "Anthropic" });
  const withRemovedModel = () => {
    const c = makeConfig();
    c.llmId = JSON.stringify({ id: "claude-opus-4-8", provider: "Anthropic" });
    c.effort = "max"; // valid for the default model, but chosen for the removed one
    return c;
  };

  it("is replaced by the default model, with that model's default effort", () => {
    const c = withRemovedModel();
    applyModelEffortFromUrl(c as any, "", defaultLlmId);
    expect(c.llmId).toBe(defaultLlmId);
    expect(c.effort).toBe("high");
  });

  it("gives way to a valid ?model", () => {
    const c = withRemovedModel();
    applyModelEffortFromUrl(c as any, "?model=claude-haiku-4-5", defaultLlmId);
    expect(JSON.parse(c.llmId).id).toBe("claude-haiku-4-5");
    expect(c.effort).toBe("");
  });

  it("is replaced by the default when ?model is unknown too", () => {
    const c = withRemovedModel();
    applyModelEffortFromUrl(c as any, "?model=does-not-exist", defaultLlmId);
    expect(c.llmId).toBe(defaultLlmId);
  });

  it("is left alone when the default is not in the list either", () => {
    const c = withRemovedModel();
    const removed = c.llmId;
    applyModelEffortFromUrl(c as any, "", JSON.stringify({ id: "nope", provider: "Anthropic" }));
    expect(c.llmId).toBe(removed);
  });
});

it("the shipped default model is in the shipped model list", () => {
  // The fallback above relies on this.
  const appConfig = jest.requireActual("../app-config.json");
  const { id } = JSON.parse(appConfig.llmId);
  expect(appConfig.llmList.some((m: { id: string }) => m.id === id)).toBe(true);
});
