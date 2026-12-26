import { InstructionSet } from "./instructions";
import { ModelClient } from "./judge";
import { runAll, RunDeps, runOnce } from "./run-loop";
import { kStockReply, steps } from "./steps";
import { kErrorReply } from "./transcript";
import { DavaiSession, SessionLostError, TimeoutError, TranscriptEntry } from "./types";

interface Canned { reply?: string; events?: [string, string][]; throws?: Error; }

const entry = (speaker: string, debugEvent: string, content: string): TranscriptEntry =>
  ({ timestamp: "t", speaker, debugEvent, content });

class FakeSession implements DavaiSession {
  sent: string[] = [];
  closed = false;
  graphOf: string | null = null;   // the attribute of the document's one graph
  graphAgainst: string | null = null;
  cases: Record<string, string>[] = [];
  private transcript: TranscriptEntry[] = [entry("DAVAI", "", "Hello")];

  constructor(private respond: (text: string) => Canned = () => ({}), private codapFails = false) {}

  async send(text: string) {
    this.sent.push(text);
    const { reply = "Done.", events = [], throws } = this.respond(text);
    this.transcript.push(entry("User", "", text));
    this.transcript.push(...events.map(([debugEvent, content]) => entry("Debug Log", debugEvent, content)));
    if (throws) throw throws;
    this.transcript.push(entry("DAVAI", "", reply));
  }

  async messages() { return [...this.transcript]; }

  async codapRequest(request: any) {
    if (this.codapFails) return { success: false };
    if (request.resource === "componentList") {
      return { success: true, values: this.graphOf ? [{ id: 1, type: "graph" }] : [] };
    }
    if (request.resource === "component[1]") return { success: true, values: { xAttributeName: this.graphOf, yAttributeName: this.graphAgainst } };
    if (request.resource === "component[1].adornmentList") return { success: true, values: [] };
    if (request.resource.endsWith("allCases")) {
      return { success: true, values: { cases: this.cases.map((values, id) => ({ case: { id, values } })) } };
    }
    const attrs = Object.keys(this.cases[0] ?? {}).map(name => ({ name }));
    return { success: true, values: { collections: attrs.length ? [{ name: "Cases", attrs }] : [] } };
  }

  async close() { this.closed = true; }
}

interface Script { asked?: (user: string) => boolean; followups?: (string | null)[]; }

const fakeClient = ({ asked = () => false, followups = [] }: Script = {}) => {
  const judged: string[] = [];
  const consulted: string[] = [];
  const students: string[] = [];
  const client: ModelClient = {
    async complete({ schema, user }) {
      const properties = (schema as any).properties;
      if (properties.asked) {
        consulted.push(user);
        return { ok: true, value: { asked: asked(user) } };
      }
      if (properties.done) {
        students.push(user);
        const message = followups.shift() ?? null;
        return { ok: true, value: { done: message === null, message: message ?? "" } };
      }
      judged.push(user);
      return {
        ok: true,
        value: { rightThing: 4, followedRules: 4, numbersSupported: 4, interpretation: 4, formatting: 4, reason: "Fine." }
      };
    }
  };
  return { client, judged, consulted, students };
};

const instructions: InstructionSet = {
  behavior: "BEHAVIOR",
  sharedRules: "SHARED",
  templates: {
    dataset: "DATASET-TEMPLATE", dotPlot: "DOT-TEMPLATE", splitDotPlot: "SPLIT-TEMPLATE",
    categorical: "CATEGORICAL-TEMPLATE", scatterPlot: "SCATTER-TEMPLATE"
  }
};

const setup = (sessions: FakeSession[], script?: Script) => {
  const model = fakeClient(script);
  const lines: string[] = [];
  let opened = 0;
  const deps: RunDeps = {
    openSession: async () => sessions[opened++],
    client: model.client,
    instructions,
    log: line => lines.push(line)
  };
  return { deps, lines, opened: () => opened, ...model };
};

// What the plugin writes when a turn dies.
const kFailedTurn: Canned = { events: [["Failed to handle message submit", "{}"]], reply: kErrorReply };

const stepTexts = steps.map(step => step.text);
const judgedFor = (judged: string[], number: number) =>
  judged.find(user => user.startsWith(`<step>\n${stepTexts[number - 1]}\n</step>`)) ?? "";

describe("run loop", () => {
  it("sends the 15 step texts in order and returns 15 step results", async () => {
    const session = new FakeSession();
    const { deps, lines, judged } = setup([session]);
    const result = await runOnce(2, deps);

    expect(session.sent).toEqual(stepTexts);
    expect(result.run).toBe(2);
    expect(result.steps.map(step => step.step)).toEqual(steps.map(step => step.step));
    expect(result.steps[0]).toMatchObject({ quality: 4, judgeReason: "Fine.", judgeFailed: false, completed: false });
    expect(result.steps[0].turns).toMatchObject([{ kind: "scripted", prompt: stepTexts[0], reply: "Done." }]);
    expect(result.steps.filter(step => !step.scored).map(step => step.step)).toEqual([15]);
    expect(result.steps[14]).toMatchObject({ completed: null, quality: null, judge: null, judgeFailed: false });
    expect(judged).toHaveLength(14);
    expect(result.transcript).toEqual(await session.messages());
    expect(lines).toHaveLength(15);
    expect(lines.join("\n")).not.toContain("Done.");
    expect(session.closed).toBe(true);
  });

  it("sends the stock reply once when DAVAI asks instead of acting, and never for step 15", async () => {
    const session = new FakeSession();
    // Says "asked" for steps 2 and 15, every time it is consulted about them.
    const { deps } = setup([session], {
      asked: user => user.includes(stepTexts[1]) || user.includes(stepTexts[14])
    });
    const result = await runOnce(1, deps);

    expect(session.sent).toEqual([...stepTexts.slice(0, 2), kStockReply, ...stepTexts.slice(2)]);
    expect(result.steps[1].stockReplyUsed).toBe(true);
    expect(result.steps[1].turns.map(turn => turn.kind)).toEqual(["scripted", "stock"]);
    expect(result.steps[14].stockReplyUsed).toBe(false);
    expect(result.stockReplies).toBe(1);
  });

  const consultedAbout = (consulted: string[], number: number) =>
    consulted.some(user => user.includes(`<request>\n${stepTexts[number - 1]}\n</request>`));

  it("does not answer the question a completed step's reply ends with, or ask the helper about it", async () => {
    const session = new FakeSession(() => ({ reply: "I've made the graph. What would you like to try?" }));
    session.graphOf = "LifeSpan";
    const { deps, consulted } = setup([session], { asked: () => true });
    const result = await runOnce(1, deps);

    expect(result.steps[1]).toMatchObject({ completed: true, stockReplyUsed: false });
    expect(result.steps[1].turns).toHaveLength(1);
    expect(consultedAbout(consulted, 2)).toBe(false);
    expect(result.steps[11]).toMatchObject({ completed: false, stockReplyUsed: true });
  });

  it("asks the helper about a step that any reply completes, and answers only a real question", async () => {
    const replies: Record<string, string> = {
      [stepTexts[9]]: "We could graph Mass against Speed. Which would you like to start with?",
      [stepTexts[13]]: "Which graph do you mean?"
    };
    const session = new FakeSession(text => ({ reply: replies[text] }));
    const { deps, consulted } = setup([session], { asked: user => user.includes("Which graph do you mean?") });
    const result = await runOnce(1, deps);

    expect(consultedAbout(consulted, 10)).toBe(true);
    expect(result.steps[9]).toMatchObject({ completed: true, stockReplyUsed: false });
    expect(result.steps[13]).toMatchObject({ completed: true, stockReplyUsed: true });
    expect(result.steps[13].turns.map(turn => turn.kind)).toEqual(["scripted", "stock"]);
    expect(result.stockReplies).toBe(1);
  });

  it("logs a failed helper call by step, without the reply", async () => {
    const { deps, lines } = setup([new FakeSession(text => ({ reply: `SECRET ${text}` }))]);
    const { complete } = deps.client;
    deps.client = {
      complete: async request => (request.schema as any).properties.reason
        ? complete(request) : { ok: false, reason: "RateLimitError 429" }
    };
    await runOnce(1, deps);

    expect(lines).toContain("Run 1 step 2: could not tell whether DAVAI asked a question (RateLimitError 429)");
    expect(lines).toContain("Run 1 step 15: could not write the student's follow-up (RateLimitError 429)");
    expect(lines.join("\n")).not.toContain("SECRET");
  });

  it("checks each step against CODAP's state after its send and at the start", async () => {
    const session: FakeSession = new FakeSession(text => {
      if (text === stepTexts[1]) session.graphOf = "LifeSpan";
      if (text === stepTexts[5]) {
        session.cases = session.cases.map((values, i) => ({ ...values, Pace: ["low", "medium", "high"][i] }));
      }
      if (text !== stepTexts[6]) return {};
      // The category is new since the start, though not since the step before.
      [session.graphOf, session.graphAgainst] = ["Mass", "Pace"];
      return {
        reply: "## Overview\nText.\n## Details\nMore.",
        events: [
          ["Response from server", JSON.stringify({ status: "requires_action", type: "create_request",
            request: { action: "get", resource: "dataDisplay[1]" } })],
          ["Tool output generated", JSON.stringify([{ type: "image_url", image_url: { url: "[image]" } }])]
        ]
      };
    });
    session.cases = ["10", "50", "110"].map(Speed => ({ Mass: "1", Speed }));
    const { deps, consulted } = setup([session]);
    const result = await runOnce(1, deps);

    for (const number of [2, 6, 7]) {
      expect(result.steps[number - 1].completed).toBe(true);
      expect(consultedAbout(consulted, number)).toBe(false);
    }
  });

  it("reads CODAP's state again only after a stock reply", async () => {
    const states = async (asked: boolean) => {
      const session = new FakeSession();
      const requests = jest.spyOn(session, "codapRequest");
      const { deps } = setup([session], { asked: user => asked && user.includes(stepTexts[1]) });
      await runOnce(1, deps);
      return requests.mock.calls.filter(([request]) => request.resource === "componentList").length;
    };
    expect(await states(false)).toBe(30);
    expect(await states(true)).toBe(31);
  });

  it("sends up to three follow-ups for step 15", async () => {
    const session = new FakeSession();
    const { deps, students } = setup([session], { followups: ["one", "two", "three", "four"] });
    const result = await runOnce(1, deps);

    expect(session.sent.slice(15)).toEqual(["one", "two", "three"]);
    expect(result.steps[14].turns.map(turn => turn.kind)).toEqual(["scripted", "followup", "followup", "followup"]);
    expect(students).toHaveLength(3);
    expect(students[1]).toContain("Student: one\nDAVAI: Done.");
  });

  it("stops the follow-ups early when the student has nothing more to say", async () => {
    const session = new FakeSession();
    const { deps, students } = setup([session], { followups: ["one", null, "three"] });
    await runOnce(1, deps);

    expect(session.sent.slice(15)).toEqual(["one"]);
    expect(students).toHaveLength(2);
  });

  it("marks a timed-out step not completed with quality 1 and carries on", async () => {
    const session = new FakeSession(text => text === stepTexts[9] ? { throws: new TimeoutError() } : {});
    const { deps, judged } = setup([session]);
    const result = await runOnce(1, deps);

    expect(result.steps[9]).toMatchObject({
      completed: false, quality: 1, judge: null, judgeFailed: false, judgeReason: "DAVAI did not reply in time"
    });
    expect(result.steps[9].turns[0]).toMatchObject({ timedOut: true, reply: "" });
    expect(session.sent).toContain(stepTexts[10]);
    expect(judgedFor(judged, 10)).toBe("");
  });

  it("does not send an errored step to the judge", async () => {
    const session = new FakeSession(text => text === stepTexts[2] ? kFailedTurn : {});
    const { deps, judged } = setup([session]);
    const result = await runOnce(1, deps);

    expect(result.steps[2]).toMatchObject({ completed: false, quality: 1, judgeReason: "DAVAI returned an error" });
    expect(judged).toHaveLength(13);
    expect(judgedFor(judged, 3)).toBe("");
  });

  const kUsage: [string, string] = ["Token usage", JSON.stringify({ input_tokens: 5, output_tokens: 1 })];

  // Failed turns the backend never answered.
  const unansweredAt = (...numbers: number[]) => (text: string): Canned =>
    numbers.includes(stepTexts.indexOf(text) + 1) ? kFailedTurn : {};

  const failingAt = (...numbers: number[]) => (text: string): Canned => {
    const number = stepTexts.indexOf(text) + 1;
    if (!numbers.includes(number)) return {};
    return number % 2 ? { throws: new TimeoutError() } : kFailedTurn;
  };

  it("carries on after two failed steps in a row, however often that happens", async () => {
    const { deps } = setup([new FakeSession(failingAt(2, 3, 5, 6, 8))]);
    const result = await runOnce(1, deps);
    expect(result.steps).toHaveLength(15);
    expect(result.steps.filter(step => step.quality === 1).map(step => step.step)).toEqual([2, 3, 5, 6, 8]);
  });

  const kOutage = "three steps in a row failed with no answer from the backend";

  it("is lost when three steps in a row fail unanswered, and retries", async () => {
    const outage = new FakeSession(unansweredAt(4, 5, 6));
    const { deps, lines } = setup([outage, new FakeSession()]);
    const { runs, discarded } = await runAll(1, deps);

    expect(outage.sent).toEqual(stepTexts.slice(0, 6));
    expect(outage.closed).toBe(true);
    expect(runs).toHaveLength(1);
    expect(runs[0].flags).toEqual([]);
    expect(discarded).toEqual([{ run: 1, reason: kOutage }]);
    expect(lines).toContain(`Run 1: session lost, retrying (${kOutage})`);
  });

  const failedAfter = (event: [string, string]): Canned =>
    ({ ...kFailedTurn, events: [event, ...(kFailedTurn.events ?? [])] });

  it.each<[string, Canned]>([
    ["after the model answered", failedAfter(kUsage)],
    ["after its first words", failedAfter(["Begin response time", "1.00 s"])],
    ["by running out of time", { throws: new TimeoutError() }]
  ])("scores steps that fail %s, however many in a row", async (_, failure) => {
    const session = new FakeSession(text => stepTexts.indexOf(text) + 1 >= 4 ? failure : {});
    const { deps, opened } = setup([session]);
    const { runs, discarded } = await runAll(1, deps);

    expect(opened()).toBe(1);
    expect(runs[0].steps).toHaveLength(15);
    expect(runs[0].steps.slice(3, 14).every(step => step.quality === 1 && step.completed === false)).toBe(true);
    expect(discarded).toEqual([]);
  });

  it("scores a step whose stock reply went unanswered when its first turn was answered", async () => {
    const session = new FakeSession(text => text === kStockReply ? kFailedTurn : { events: [kUsage] });
    const { deps, opened } = setup([session], { asked: () => true });
    const { runs } = await runAll(1, deps);
    expect(opened()).toBe(1);
    expect(runs[0].steps.filter(step => step.quality === 1)).toHaveLength(14);
  });

  it("keeps the retry when it fails the same way, scored to the end and flagged", async () => {
    const retry = new FakeSession(unansweredAt(4, 5, 6));
    const { deps, lines, opened } = setup([new FakeSession(unansweredAt(4, 5, 6)), retry]);
    const { runs, discarded } = await runAll(1, deps);

    expect(opened()).toBe(2);
    expect(retry.sent).toEqual(stepTexts);
    expect(runs).toHaveLength(1);
    expect(runs[0].steps.filter(step => step.quality === 1).map(step => step.step)).toEqual([4, 5, 6]);
    expect(runs[0].steps[4]).toMatchObject({ completed: false, judgeReason: "DAVAI returned an error" });
    expect(runs[0].flags).toEqual([`kept after a retry, although ${kOutage}`]);
    expect(discarded).toEqual([{ run: 1, reason: kOutage }]);
    expect(lines).toContain(`Run 1: keeping the retry, although ${kOutage}`);
  });

  it("drops a retry whose page is lost, whatever happened before", async () => {
    const crash = new FakeSession(text => text === stepTexts[8]
      ? { throws: new SessionLostError("The page crashed") } : unansweredAt(4, 5, 6)(text));
    const { deps } = setup([new FakeSession(unansweredAt(4, 5, 6)), crash]);
    expect(await runAll(1, deps)).toEqual({
      runs: [], discarded: [{ run: 1, reason: kOutage }, { run: 1, reason: "The page crashed" }]
    });
  });

  it("shows the judge the data sent in earlier steps and the template for the graph described", async () => {
    const session = new FakeSession(text => {
      if (text === stepTexts[0]) return { events: [["Dataset summary generated", "SUMMARY-MARKER"]] };
      if (text === stepTexts[4]) return { events: [["Graph data generated", "{\"graphType\":\"scatterPlot\"}"]] };
      return {};
    });
    const { deps, judged } = setup([session]);
    await runOnce(1, deps);

    const earlier = /<data_davai_was_sent_earlier_in_this_conversation>\n([\s\S]*?)\n<\/data_davai/;
    expect(earlier.exec(judgedFor(judged, 1))?.[1]).toBe("none");
    expect(earlier.exec(judgedFor(judged, 2))?.[1]).toBe("SUMMARY-MARKER");
    expect(earlier.exec(judgedFor(judged, 6))?.[1]).toContain("scatterPlot");
    expect(judgedFor(judged, 5)).toContain("SCATTER-TEMPLATE");
  });

  it("retries a lost session once", async () => {
    const lost = new FakeSession(() => ({ throws: new SessionLostError("The page crashed") }));
    const good = new FakeSession();
    const { deps, opened } = setup([lost, good]);
    const { runs, discarded } = await runAll(1, deps);

    expect(opened()).toBe(2);
    expect(runs.map(result => result.run)).toEqual([1]);
    expect(discarded).toEqual([{ run: 1, reason: "The page crashed" }]);
    expect([lost.closed, good.closed]).toEqual([true, true]);
  });

  it("drops a run after a second loss and goes on to the next", async () => {
    const lose = () => new FakeSession(() => ({ throws: new SessionLostError("The page crashed") }));
    const sessions = [lose(), lose(), new FakeSession()];
    const { deps, opened } = setup(sessions);
    const { runs, discarded } = await runAll(2, deps);

    expect(opened()).toBe(3);
    expect(runs.map(result => result.run)).toEqual([2]);
    expect(discarded).toEqual([{ run: 1, reason: "The page crashed" }, { run: 1, reason: "The page crashed" }]);
    expect(sessions.every(session => session.closed)).toBe(true);
  });

  it("treats a CODAP state that cannot be read as a lost session and keeps the cause", async () => {
    const session = new FakeSession(undefined, true);
    const { deps } = setup([session]);

    const error = await runOnce(1, deps).catch(caught => caught);
    expect(error).toBeInstanceOf(SessionLostError);
    expect(error.message).toBe("Could not read CODAP's state: CODAP request failed: componentList");
    expect(session.closed).toBe(true);
  });

  it("logs why a run was lost", async () => {
    const { deps, lines } = setup([new FakeSession(undefined, true), new FakeSession(undefined, true)]);
    await runAll(1, deps);

    const cause = "Could not read CODAP's state: CODAP request failed: componentList";
    expect(lines).toEqual([
      `Run 1: session lost, retrying (${cause})`,
      `Run 1: session lost, dropping the run (${cause})`
    ]);
  });

  it("keeps the finished runs and starts no more after another kind of error", async () => {
    const broken = new FakeSession(() => ({ throws: new Error("unexpected") }));
    const { deps, lines, opened } = setup([new FakeSession(), broken, new FakeSession()]);
    const { runs, discarded } = await runAll(3, deps);

    expect(runs.map(result => result.run)).toEqual([1]);
    expect(discarded).toEqual([{ run: 2, reason: "unexpected" }]);
    expect(opened()).toBe(2);
    expect(broken.closed).toBe(true);
    expect(lines[lines.length - 1]).toBe("Run 2: failed, stopping (unexpected)");
  });
});
