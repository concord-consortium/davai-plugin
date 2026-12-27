import { kToolset } from "./hosted-tools";
import { createTestHook, installTestHook } from "./test-hook";

describe("test hook", () => {
  it("send resolves only after the turn is over, including work queued behind it", async () => {
    let responding = false;
    const submit = jest.fn(async () => { responding = true; setTimeout(() => { responding = false; }, 30); });
    const hook = createTestHook({ submit, isResponding: () => responding, getMessages: () => [], sendCodapRequest: jest.fn(), pollMs: 5 });
    let done = false;
    const sent = hook.send("hi").then(() => { done = true; });
    await new Promise(r => setTimeout(r, 10));
    expect(done).toBe(false);
    await sent;
    expect(responding).toBe(false);
  });

  it("waits for an earlier turn to finish before submitting", async () => {
    let responding = true;
    const submit = jest.fn(async () => undefined);
    const hook = createTestHook({ submit, isResponding: () => responding, getMessages: () => [], sendCodapRequest: jest.fn(), pollMs: 5 });
    const sent = hook.send("next");
    await new Promise(r => setTimeout(r, 15));
    expect(submit).not.toHaveBeenCalled();
    responding = false;
    await sent;
    expect(submit).toHaveBeenCalledWith("next");
  });

  it("returns transcript entries without image data", () => {
    const hook = createTestHook({ submit: jest.fn(), isResponding: () => false, sendCodapRequest: jest.fn(), getMessages: () => [
      { id: "1", speaker: "User", timestamp: "t1", plainTextContent: "hello", messageContent: { content: "hello" } },
      { id: "2", speaker: "Debug Log", timestamp: "t2", plainTextContent: "", messageContent: { description: "Tool output generated", content: "x data:image/png;base64,AAAA y" } },
    ] as any });
    expect(hook.messages()).toEqual([
      { timestamp: "t1", speaker: "User", debugEvent: "", content: "hello" },
      { timestamp: "t2", speaker: "Debug Log", debugEvent: "Tool output generated", content: "x [image] y" },
    ]);
  });

  it("keeps the Markdown of a reply, so its headings can be seen", () => {
    const hook = createTestHook({ submit: jest.fn(), isResponding: () => false, sendCodapRequest: jest.fn(), getMessages: () => [
      { id: "1", speaker: "DAVAI", timestamp: "t1", plainTextContent: "Overview", messageContent: { content: "#### Overview" } },
    ] as any });
    expect(hook.messages()[0].content).toBe("#### Overview");
  });

  it("marks the entries that have a kind", () => {
    const hook = createTestHook({ submit: jest.fn(), isResponding: () => false, sendCodapRequest: jest.fn(), getMessages: () => [
      { id: "1", speaker: "DAVAI", timestamp: "t1", plainTextContent: "", messageContent: { content: "Looking at the graph.", kind: "announcement" } },
    ] as any });
    expect(hook.messages()[0]).toHaveProperty("kind", "announcement");
  });

  it("says which tool set the plugin asks for", () => {
    const hook = createTestHook({ submit: jest.fn(), isResponding: () => false, sendCodapRequest: jest.fn(), getMessages: () => [] });
    expect(hook.toolset).toBe(kToolset);
  });

  it("installs on the window and uninstalls", () => {
    const target = {} as any;
    const uninstall = installTestHook({ submit: jest.fn(), isResponding: () => false, getMessages: () => [], sendCodapRequest: jest.fn() }, target);
    expect(typeof target.davaiTest.send).toBe("function");
    uninstall();
    expect(target.davaiTest).toBeUndefined();
  });
});
