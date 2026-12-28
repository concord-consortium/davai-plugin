import { formatElapsedTime } from "../../src/utils/utils";
import { headingCount } from "./steps";
import { kErrorReply, parseElapsed, turnFromEntries } from "./transcript";

const e = (speaker: string, debugEvent: string, content: string) => ({ timestamp: "t", speaker, debugEvent, content });

it("parses what formatElapsedTime writes", () => {
  for (const ms of [0, 90, 5090, 61230]) expect(parseElapsed(formatElapsedTime(ms))).toBe(Math.round(ms / 10) * 10);
  expect(parseElapsed("soon")).toBeNull();
});

it("builds a turn from a tool-using exchange", () => {
  const turn = turnFromEntries("scripted", "describe this graph", [
    e("Debug Log", "Token usage", JSON.stringify({ input_tokens: 100, output_tokens: 10, estCost: 0.001 })),
    e("Debug Log", "Response from server", JSON.stringify({ status: "requires_action", type: "create_request", request: { action: "get", resource: "dataDisplay[7]" } })),
    e("Debug Log", "Request sent to CODAP", JSON.stringify({ action: "get", resource: "dataDisplay[7]" })),
    e("Debug Log", "Graph data generated", "{\"graphType\":\"dotPlot\"}"),
    e("Debug Log", "Begin response time", "5.09 s"),
    e("DAVAI", "", "#### Overview\n\nThis is a dot plot."),
    e("Debug Log", "Token usage", JSON.stringify({ input_tokens: 200, output_tokens: 50, estCost: 0.002 })),
    e("Debug Log", "Completed response time", "7.50 s"),
  ], false);
  expect(turn).toMatchObject({ reply: "#### Overview\n\nThis is a dot plot.", firstTokenMs: 5090, completedMs: 7500,
    inputTokens: 300, outputTokens: 60, errored: false, timedOut: false, graphData: ["{\"graphType\":\"dotPlot\"}"] });
  expect(turn.costUsd).toBeCloseTo(0.003);
  expect(turn.toolCalls).toEqual(
    [{ type: "create_request", request: { action: "get", resource: "dataDisplay[7]" }, output: null }]);
});

it("adds up the model calls behind the turn's usage", () => {
  const usage = (extra: object) => e("Debug Log", "Token usage", JSON.stringify({ input_tokens: 1, output_tokens: 1, ...extra }));
  const modelCalls = (...entries: ReturnType<typeof e>[]) => turnFromEntries("scripted", "x", entries, false).modelCalls;
  // An entry from a backend that does not report the number stands for one call.
  expect(modelCalls(usage({ modelCalls: 3 }), usage({}), usage({ modelCalls: 1 }))).toBe(5);
  expect(modelCalls()).toBe(0);
});

it("marks a failed turn and leaves its timing empty", () => {
  const turn = turnFromEntries("scripted", "x", [
    e("Debug Log", "Failed to handle message submit", "{}"), e("DAVAI", "", kErrorReply)], false);
  expect(turn).toMatchObject({ errored: true, firstTokenMs: null, completedMs: null });
});

it("reports cost as unknown when a call has no price", () => {
  const turn = turnFromEntries("scripted", "x", [
    e("Debug Log", "Token usage", JSON.stringify({ input_tokens: 5, output_tokens: 1 })), e("DAVAI", "", "ok")], false);
  expect(turn.costUsd).toBeNull();
  expect(turn.inputTokens).toBe(5);
});

it("reads tool calls made after a tool output, CODAP requests, the dataset summary and tool failures", () => {
  const request = { action: "get", resource: "dataContextList" };
  const turn = turnFromEntries("followup", "x", [
    e("Debug Log", "Response to tool output from server", JSON.stringify({ status: "requires_action", type: "get_dataset_summary", request: { dataContext: "Mammals" } })),
    e("Debug Log", "Request sent to CODAP", JSON.stringify(request)),
    e("Debug Log", "Dataset summary generated", "{\"cases\":27}"),
    e("Debug Log", "Failed to handle tool call", "{}"),
    e("DAVAI", "", "Recovered.")], true);
  expect(turn).toMatchObject({ kind: "followup", prompt: "x", reply: "Recovered.", errored: false, timedOut: true,
    datasetSummary: "{\"cases\":27}", codapRequests: [request],
    toolCalls: [{ type: "get_dataset_summary", request: { dataContext: "Mammals" }, output: null }] });
});

describe("reply", () => {
  // Shortened from a real step 15, where DAVAI wrote messages between its tool calls.
  const messages = [
    "I'll try a log transform of Mass, which often straightens curved patterns.",
    "CODAP doesn't recognize `log10` in this formula. I'll switch to the natural log, which CODAP supports.",
    "#### What the Log Transform Shows\n\n- I added a Log Mass attribute.\n\n#### Ideas to Explore\n\n- A power curve."
  ];
  const exchange = messages.flatMap(message => [
    e("DAVAI", "", message),
    e("Debug Log", "Begin response time", "2.71 s"),
    e("Debug Log", "Completed response time", "3.16 s")
  ]);

  it("is every message of the turn, in order, with a blank line between", () => {
    const { reply } = turnFromEntries("scripted", "x", exchange, false);
    expect(reply).toBe(messages.join("\n\n"));
    expect(headingCount(reply)).toBe(2);
  });

  it("leaves out empty messages, and is empty when there are none", () => {
    expect(turnFromEntries("scripted", "x", [e("DAVAI", "", ""), ...exchange.slice(0, 1)], false).reply).toBe(messages[0]);
    expect(turnFromEntries("scripted", "x", [], false).reply).toBe("");
  });

  it("keeps what came before the error message", () => {
    const turn = turnFromEntries("scripted", "x", [exchange[0], e("DAVAI", "", kErrorReply)], false);
    expect(turn).toMatchObject({ reply: `${messages[0]}\n\n${kErrorReply}`, errored: true });
  });
});

describe("errored", () => {
  const erroredWith = (...entries: ReturnType<typeof e>[]) => turnFromEntries("scripted", "x", entries, false).errored;

  it("is not set by a failure that DAVAI answered after", () => {
    expect(erroredWith(e("Debug Log", "Failed to handle tool call", "{}"), e("DAVAI", "", "Recovered."))).toBe(false);
    expect(erroredWith(e("Debug Log", "Failed to update graphs", "{}"), e("DAVAI", "", "Done."))).toBe(false);
    expect(erroredWith(e("DAVAI", "", kErrorReply), e("DAVAI", "", "Recovered."))).toBe(false);
  });

  it("is set when the turn ended in the error message or its submit failed", () => {
    expect(erroredWith(e("DAVAI", "", "I'll make the graph."), e("DAVAI", "", kErrorReply))).toBe(true);
    // A lost tool output is thrown on, so the plugin logs both of these.
    expect(erroredWith(
      e("Debug Log", "Failed to send tool output", "{}"),
      e("Debug Log", "Failed to handle message submit", "{}"))).toBe(true);
  });
});

describe("time to first token", () => {
  const debug = (event: string, content = "{}") => e("Debug Log", event, content);
  const firstToken = (entries: ReturnType<typeof e>[], timedOut = false) =>
    turnFromEntries("scripted", "x", entries, timedOut).firstTokenMs;
  // The plugin's order for a streamed message, with the times of a real step 15.
  const narration = [
    e("DAVAI", "", "I'll try a log transform."), debug("Begin response time", "2.71 s"),
    debug("Response from server"), debug("Completed response time", "3.16 s"), debug("Tool output generated")
  ];
  const answer = [
    e("DAVAI", "", "It still curves."), debug("Begin response time", "26.82 s"),
    debug("Response to tool output from server"), debug("Completed response time", "28.60 s")
  ];

  it("is the final answer's, not that of what DAVAI wrote before a tool call", () => {
    expect(firstToken([...narration, ...answer])).toBe(26820);
  });

  it("is the only reply's when there is one, streamed or not", () => {
    expect(firstToken(answer)).toBe(26820);
    expect(firstToken([
      debug("Tool output generated"), debug("Begin response time", "5.00 s"),
      debug("Completed response time", "5.00 s"), e("DAVAI", "", "Done.")
    ])).toBe(5000);
  });

  it("is unknown when no final answer came", () => {
    const failure = [debug("Failed to handle message submit"), e("DAVAI", "", kErrorReply)];
    expect(firstToken([...narration, ...failure])).toBeNull();
    expect(firstToken([...narration, ...answer.slice(0, 2), ...failure])).toBeNull();
    expect(firstToken(narration)).toBeNull();
    // What was streaming when time ran out may have been another message before a tool call.
    expect(firstToken([...answer.slice(0, 2), e("DAVAI", "", "I've cancelled processing your message.")], true)).toBeNull();
  });
});

it("says whether the backend answered", () => {
  const answered = (...entries: ReturnType<typeof e>[]) =>
    turnFromEntries("scripted", "x", [...entries, e("DAVAI", "", kErrorReply)], false).backendAnswered;
  expect(answered(e("Debug Log", "Failed to handle message submit", "{}"))).toBe(false);
  expect(answered(e("Debug Log", "Token usage", "{}"))).toBe(true);
  expect(answered(e("Debug Log", "Begin response time", "1.00 s"))).toBe(true);
});

it("gives each tool call the output that answered it", () => {
  const call = (event: string, type: string, request: object) =>
    e("Debug Log", event, JSON.stringify({ status: "requires_action", type, request }));
  const image = [{ type: "image_url", image_url: { url: "[image]" } }];
  const turn = turnFromEntries("scripted", "x", [
    call("Response from server", "sonify_graph", { graphID: 7 }),
    e("Debug Log", "Tool output generated", JSON.stringify("The graph \"7\" is ready to be sonified.")),
    call("Response to tool output from server", "create_request", { action: "get", resource: "dataDisplay[7]" }),
    e("Debug Log", "Tool output generated", JSON.stringify(image, null, 2)),
    call("Response to tool output from server", "get_dataset_summary", { dataContext: "Mammals" })
  ], true);
  expect(turn.toolCalls.map(({ type, output }) => [type, output])).toEqual([
    ["sonify_graph", "The graph \"7\" is ready to be sonified."],
    ["create_request", JSON.stringify(image)],
    ["get_dataset_summary", null]
  ]);
});

it("keeps what CODAP sent back, parsed when it can be", () => {
  const turn = turnFromEntries("scripted", "x", [
    e("Debug Log", "Response from CODAP", JSON.stringify({ success: true, values: { mean: 13.2 } }, null, 2)),
    e("Debug Log", "Response from CODAP", "not json"),
    e("DAVAI", "", "ok")], false);
  expect(turn.codapResponses).toEqual([{ success: true, values: { mean: 13.2 } }, "not json"]);
});

describe("a turn with no usage recorded", () => {
  it("has unknown cost when DAVAI wrote a reply", () => {
    const turn = turnFromEntries("scripted", "x", [
      e("Debug Log", "Begin response time", "2.00 s"), e("DAVAI", "", "Here is the answer.")], true);
    expect(turn.costUsd).toBeNull();
  });

  it("has unknown cost when DAVAI called a tool", () => {
    const turn = turnFromEntries("scripted", "x", [
      e("Debug Log", "Response from server", JSON.stringify({ status: "requires_action", type: "create_request", request: { action: "get", resource: "dataContext" } })),
      e("Debug Log", "Failed to handle message submit", "{}"), e("DAVAI", "", kErrorReply)], false);
    expect(turn.costUsd).toBeNull();
  });

  it("costs nothing when the backend never responded", () => {
    const turn = turnFromEntries("scripted", "x", [
      e("Debug Log", "Failed to handle message submit", "{}"), e("DAVAI", "", kErrorReply)], false);
    expect(turn.costUsd).toBe(0);
    expect(turnFromEntries("scripted", "x", [], true).costUsd).toBe(0);
  });
});

describe("status announcements", () => {
  const announcement = { ...e("DAVAI", "", "Looking at the graph."), kind: "announcement" };
  const call = e("Debug Log", "Response from server",
    JSON.stringify({ status: "requires_action", type: "get_graph", request: { graphID: 7 } }));

  it("are not part of the reply", () => {
    const turn = turnFromEntries("scripted", "x", [
      e("User", "", "describe this graph"), announcement, call,
      e("Debug Log", "Tool output generated", "{}"), e("DAVAI", "", "## Overview\nText.")], false);
    expect(turn.reply).toBe("## Overview\nText.");
  });

  it("do not show that a model ran", () => {
    const turn = turnFromEntries("scripted", "x", [e("User", "", "hi"), announcement], false);
    expect(turn).toMatchObject({ reply: "", costUsd: 0 });
  });

  it("do not hide that the turn ended in the error message", () => {
    const turn = turnFromEntries("scripted", "x", [e("DAVAI", "", kErrorReply), announcement], false);
    expect(turn.errored).toBe(true);
  });

  it("leave a failed turn errored when the plugin marks its error message as one", () => {
    const turn = turnFromEntries("scripted", "x", [
      e("Debug Log", "Failed to handle message submit", "{}"),
      { ...e("DAVAI", "", kErrorReply), kind: "announcement" }], false);
    expect(turn).toMatchObject({ errored: true, reply: "" });
  });
});
