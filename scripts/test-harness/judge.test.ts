import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import {
  askedInsteadOfActing, evidenceFromTurns, judgeStep, kRubricVersion, readApiKey, studentFollowup
} from "./judge";
import { steps } from "./steps";
import { JudgeAnswers, TurnKind, TurnRecord } from "./types";

const turn = (prompt: string, reply: string, kind: TurnKind = "scripted"): TurnRecord => ({
  kind, prompt, reply, firstTokenMs: 1, completedMs: 2, costUsd: 0, inputTokens: 0, outputTokens: 0,
  modelCalls: 1, toolCalls: [], codapRequests: [], codapResponses: [], datasetSummary: null, graphData: [], backendAnswered: true, errored: false, timedOut: false
});

const answers = (a: Partial<JudgeAnswers>) => ({ rightThing: 5, followedRules: 4, numbersSupported: null, interpretation: 3, formatting: null, ...a });
const fake = (...results: any[]) => { const calls: any[] = []; return { calls, complete: async (r: any) => { calls.push(r); return results.shift(); } }; };

describe("judge", () => {
  it("scores quality as the mean of the questions that apply", async () => {
    const client = fake({ ok: true, value: { ...answers({}), reason: "Followed the template." } });
    const verdict = await judgeStep(client, steps[4], [turn("describe this graph", "#### Overview")], "S\n\nT1");
    expect(verdict).toMatchObject({ quality: 4, failed: false, reason: "Followed the template." });
    expect(client.calls[0].model).toBe("claude-opus-5-6");
    expect(client.calls[0].user).toContain("S\n\nT1");
    expect(client.calls[0].user).toContain("#### Overview");
  });

  it("rounds quality to two places and leaves it empty when no question applies", async () => {
    const none = { rightThing: null, followedRules: null, numbersSupported: null, interpretation: null, formatting: null };
    const client = fake(
      { ok: true, value: { ...answers({ interpretation: 5 }), reason: "ok" } },
      { ok: true, value: { ...none, reason: "ok" } });
    expect((await judgeStep(client, steps[4], [turn("x", "y")], "S")).quality).toBe(4.67);
    expect(await judgeStep(client, steps[4], [turn("x", "y")], "S")).toMatchObject({ quality: null, failed: false });
  });

  it("shows the judge the step, its note and the data DAVAI was sent", async () => {
    const client = fake({ ok: true, value: { ...answers({}), reason: "ok" } });
    const sent = { ...turn("describe this graph", "Done."), datasetSummary: "27 cases", graphData: ["mean 13.2"] };
    await judgeStep(client, steps[4], [sent], "S");
    for (const text of [steps[4].text, steps[4].note, "27 cases", "mean 13.2"]) {
      expect(client.calls[0].user).toContain(text);
    }
    expect(client.calls[0].effort).toBe("high");
  });

  it("shows the judge what CODAP sent back and what was sent in earlier steps", async () => {
    const client = fake({ ok: true, value: { ...answers({}), reason: "ok" } }, { ok: true, value: { ...answers({}), reason: "ok" } });
    const sent = { ...turn("x", "y"), codapResponses: [{ success: true, values: { mean: 13.2 } }] };
    const sections = (user: string) => ({
      now: user.split("<data_davai_was_sent_in_this_step>")[1].split("</data_davai_was_sent_in_this_step>")[0],
      before: user.split("<data_davai_was_sent_earlier_in_this_conversation>")[1].split("</data_davai_was_sent_earlier")[0].trim()
    });

    await judgeStep(client, steps[4], [sent], "S", ["earlier summary"]);
    expect(sections(client.calls[0].user).now).toContain('{"success":true,"values":{"mean":13.2}}');
    expect(sections(client.calls[0].user).before).toBe("earlier summary");

    await judgeStep(client, steps[4], [sent], "S");
    expect(sections(client.calls[1].user).before).toBe("none");
  });

  describe("what DAVAI did", () => {
    const didSection = async (turns: TurnRecord[]) => {
      const client = fake({ ok: true, value: { ...answers({}), reason: "ok" } });
      await judgeStep(client, steps[10], turns, "S");
      const { user, system } = client.calls[0];
      return { did: user.split("<what_davai_did>\n")[1]?.split("\n</what_davai_did>")[0], system };
    };

    it("lists each turn's tool calls with their requests and outcomes", async () => {
      const ready = "The graph \"7\" is ready to be sonified.";
      const asked = { ...turn("sonify the lifespan graph", "Which one?"), toolCalls: [
        { type: "create_request", request: { action: "get", resource: "componentList" }, output: "{\"success\":true}" },
        { type: "get_dataset_summary", request: { dataContext: "Mammals" }, output: null }
      ] };
      const acted = { ...turn("Go ahead.", "It's ready.", "stock"), toolCalls: [
        { type: "sonify_graph", request: { graphID: 7 }, output: ready }
      ] };
      expect((await didSection([asked, acted, turn("x", "y", "stock")])).did).toBe([
        "Turn 1",
        "Tool call: create_request {\"action\":\"get\",\"resource\":\"componentList\"}",
        "Outcome: {\"success\":true}",
        "Tool call: get_dataset_summary {\"dataContext\":\"Mammals\"}",
        "Outcome: none, the turn ended first",
        "",
        "Turn 2",
        "Tool call: sonify_graph {\"graphID\":7}",
        `Outcome: ${ready}`,
        "",
        "Turn 3",
        "No tool calls"
      ].join("\n"));
    });

    it("cuts a long outcome like the other data", async () => {
      const long = { ...turn("x", "y"), toolCalls: [
        { type: "create_request", request: {}, output: "z".repeat(20001) }
      ] };
      expect((await didSection([long])).did).toContain(`Outcome: ${"z".repeat(20000)} …[cut]`);
    });

    it("is what the judge is told to go by", async () => {
      const { system } = await didSection([turn("x", "y")]);
      expect(system).toMatch(/rightThing from what_davai_did.*not from DAVAI's own account/);
      expect(kRubricVersion).toBe(3);
    });
  });

  it("tells the judge what the cut marker means", async () => {
    const client = fake({ ok: true, value: { ...answers({}), reason: "ok" } });
    await judgeStep(client, steps[4], [turn("x", "y")], "S");
    expect(client.calls[0].system).toContain(
      "Data ending in …[cut] was longer than shown; do not count a number as unsupported if it could come from the missing part.");
  });

  it("retries once, then records the step as unjudged rather than as a 1", async () => {
    const client = fake({ ok: false, reason: "refusal" }, { ok: false, reason: "refusal" });
    const verdict = await judgeStep(client, steps[4], [turn("x", "y")], "S");
    expect(verdict).toEqual({ answers: null, quality: null, failed: true, reason: "judge failed: refusal" });
    expect(client.calls).toHaveLength(2);
  });

  it("uses the second answer when the first call fails", async () => {
    const client = fake({ ok: false, reason: "schema_enforcement_failed" }, { ok: true, value: { ...answers({}), reason: "ok" } });
    expect((await judgeStep(client, steps[4], [turn("x", "y")], "S")).failed).toBe(false);
  });

  it("shows the judge both replies when a stock reply was used", async () => {
    const client = fake({ ok: true, value: { ...answers({}), reason: "ok" } });
    await judgeStep(client, steps[5], [turn("categorize…", "What cut-offs?"), turn("Use your best judgment and go ahead.", "Done.", "stock")], "B\n\nS");
    expect(client.calls[0].user).toContain("What cut-offs?");
    expect(client.calls[0].user).toContain("Done.");
  });

  it("tells the helper to ignore closing invitations, with an example of each answer", async () => {
    const client = fake({ ok: true, value: { asked: true } });
    expect(await askedInsteadOfActing(client, "step", "reply")).toBe(true);
    const { system } = client.calls[0];
    expect(system).toContain("did not carry out the request");
    expect(system).toMatch(/false .*Ideas to Explore.*What would you like to try\?/s);
    expect(system).toMatch(/Example of true:.*Example of false:/s);
    expect(system).toMatch(/interest .*offering ways to explore it carries out the request.*which one to start with/s);
  });

  it("carries on without a stock reply when the helper call fails", async () => {
    expect(await askedInsteadOfActing(fake({ ok: false, reason: "refusal" }), "step", "reply")).toBe(false);
  });

  it("passes on why a helper call failed, and nothing when it worked", async () => {
    const reasons: string[] = [];
    const onFailure = (reason: string) => reasons.push(reason);
    await askedInsteadOfActing(fake({ ok: true, value: { asked: false } }), "step", "reply", onFailure);
    await studentFollowup(fake({ ok: true, value: { done: true, message: "" } }), [], onFailure);
    expect(reasons).toEqual([]);
    await askedInsteadOfActing(fake({ ok: false, reason: "refusal" }), "step", "reply", onFailure);
    expect(await studentFollowup(fake({ ok: false, reason: "RateLimitError 429" }), [], onFailure)).toBeNull();
    expect(reasons).toEqual(["refusal", "RateLimitError 429"]);
  });

  it("stops the step 15 follow-ups when the student has nothing to pursue", async () => {
    expect(await studentFollowup(fake({ ok: true, value: { done: true, message: "" } }), [])).toBeNull();
    expect(await studentFollowup(fake({ ok: true, value: { done: false, message: "Yes, try that." } }), [])).toBe("Yes, try that.");
  });
});

describe("evidenceFromTurns", () => {
  it("lists each turn's summary, graph data and CODAP responses in order", () => {
    const first = { ...turn("a", "b"), datasetSummary: "summary", graphData: ["g1", "g2"], codapResponses: [{ n: 1 }] };
    const second = { ...turn("c", "d"), codapResponses: ["raw"] };
    expect(evidenceFromTurns([first, second])).toEqual(["summary", "g1", "g2", '{"n":1}', '"raw"']);
  });

  it("cuts a CODAP response longer than 20000 characters", () => {
    // Serialized with its two quotes: 20001 and 20000 characters.
    const long = { ...turn("a", "b"), codapResponses: ["x".repeat(19999), "y".repeat(19998)] };
    const [cut, whole] = evidenceFromTurns([long]);
    expect(cut).toBe(`"${"x".repeat(19999)} …[cut]`);
    expect(whole).toBe(`"${"y".repeat(19998)}"`);
  });
});

describe("readApiKey", () => {
  const roots: string[] = [];
  const rootWith = (env: string) => {
    const root = mkdtempSync(path.join(tmpdir(), "harness-key-"));
    roots.push(root);
    mkdirSync(path.join(root, "backend"));
    writeFileSync(path.join(root, "backend", ".env"), env);
    return root;
  };
  afterAll(() => roots.forEach(root => rmSync(root, { recursive: true, force: true })));

  it("says the key is missing without printing anything from the file", () => {
    expect(() => readApiKey("/nonexistent")).toThrow("ANTHROPIC_API_KEY is not set in backend/.env");
  });

  it("reads the value from its line, without quotes", () => {
    expect(readApiKey(rootWith("OTHER=1\r\nANTHROPIC_API_KEY=\"not-a-real-key\"\r\n"))).toBe("not-a-real-key");
  });

  it("treats an empty value as missing", () => {
    expect(() => readApiKey(rootWith("ANTHROPIC_API_KEY=\nOTHER=1\n")))
      .toThrow("ANTHROPIC_API_KEY is not set in backend/.env");
  });
});
