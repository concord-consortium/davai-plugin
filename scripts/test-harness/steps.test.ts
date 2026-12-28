import { CodapState, GraphState } from "./codap-state";
import { headingCount, kChecksVersion, kMaxFollowups, kStockReply, mentionsNumber, StepEvidence, steps } from "./steps";
import { kErrorReply } from "./transcript";
import { TurnRecord } from "./types";

const kNames = ["Mammal", "Order", "LifeSpan", "Height", "Mass", "Sleep", "Speed", "Habitat", "Diet"];

const attribute = (name: string, values: string[], collection = "Cases") => ({ name, collection, values });
const kFirst: CodapState = {
  graphs: [],
  attributes: kNames.map(name => attribute(name,
    name === "LifeSpan" ? ["70", "19.7", "", "14"]
      : name === "Speed" ? ["40", "110", "", "20"]
      : ["a", "b", "c", "d"]))
};

// Every attribute is on an axis unless `offAxis` names it.
const graph = (id: number, attributes: string[], adornments: string[] = [], offAxis: string[] = []): GraphState =>
  ({ id, attributes, axes: attributes.filter(name => !offAxis.includes(name)), adornments });
const withGraphs = (...graphs: GraphState[]): CodapState => ({ ...kFirst, graphs });
const withAttribute = (values: string[], name = "SpeedCategory", collection = "Cases"): CodapState =>
  ({ ...kFirst, attributes: [...kFirst.attributes, attribute(name, values, collection)] });

const turn = (overrides: Partial<TurnRecord> = {}): TurnRecord => ({
  kind: "scripted", prompt: "p", reply: "Done.", firstTokenMs: 1, completedMs: 2, costUsd: 0,
  inputTokens: 0, outputTokens: 0, modelCalls: 1, toolCalls: [], codapRequests: [], codapResponses: [], datasetSummary: null, graphData: [],
  backendAnswered: true, errored: false, timedOut: false, ...overrides
});

// What the plugin sends the model for a graph's image, as the test hook records it.
const kImageOutput = JSON.stringify([{ type: "text", text: "This is the image of the graph." },
  { type: "image_url", image_url: { url: "[image]" } }]);
const imageOf = (id: number, output: string | null = kImageOutput) => ({
  codapRequests: [{ action: "get", resource: `dataDisplay[${id}]` }],
  toolCalls: [{ type: "create_request", request: { action: "get", resource: `dataDisplay[${id}]` }, output }]
});
const kImage = imageOf(7);
const kTwoHeadings = "## Overview\nText.\n## Details\nMore.";
const described = turn({ reply: kTwoHeadings, ...kImage });

const completed = (step: number, evidence: Partial<StepEvidence> = {}) =>
  steps[step - 1].completed({ turns: [turn()], before: kFirst, after: kFirst, first: kFirst, ...evidence });

describe("steps", () => {
  it("has the 15 steps with the agreed wording", () => {
    expect(steps.map(s => s.step)).toEqual([1,2,3,4,5,6,7,8,9,10,11,12,13,14,15]);
    expect(steps.map(s => s.text)).toEqual([
      "Describe the dataset",
      "Create a graph of lifespan",
      "What is the mean lifespan",
      "add the median and standard deviation to this graph",
      "describe this graph",
      "categorize the mammals by low, medium, and high speed",
      "make a graph of mass vs. speed category and describe it",
      "make a graph of diet vs. lifespan and describe it",
      "make a graph of diet vs. habitat and describe it",
      "I'm interested in the relationship between speed, mass, and diet",
      "sonify the lifespan graph",
      "make a graph of mass vs. height",
      "add a best fit line and describe the graph",
      "what curve best fits this data",
      "Can you help me find a curve that fits better?"
    ]);
    expect(steps.filter(s => !s.scored).map(s => s.step)).toEqual([15]);
  });

  it("says what each step describes and why it is there", () => {
    expect(steps.filter(s => s.describes === "dataset").map(s => s.step)).toEqual([1]);
    expect(steps.filter(s => s.describes === "graph").map(s => s.step)).toEqual([5,7,8,9,13]);
    expect(steps.every(s => s.note.length > 0)).toBe(true);
  });

  it("marks the steps whose check only means that DAVAI replied", () => {
    expect(steps.filter(s => s.repliedIsEnough).map(s => s.step)).toEqual([10, 14]);
  });

  it("fixes the stock reply, follow-up limit and checks version", () => {
    expect(kStockReply).toBe("Use your best judgment and go ahead.");
    expect(kMaxFollowups).toBe(3);
    expect(kChecksVersion).toBe(5);
  });
});

describe("headingCount", () => {
  it("counts headings of any level and none in plain text", () => {
    expect(headingCount("#### Overview\ntext\n##### More")).toBe(2);
    expect(headingCount("**Overview**\nOverview:")).toBe(0);
  });
});

describe("mentionsNumber", () => {
  it("accepts the mean to one or two decimals and rejects a rounded whole number", () => {
    expect(mentionsNumber("about 24.9 years", 24.85, [1, 2])).toBe(true);
    expect(mentionsNumber("is 24.85.", 24.85, [1, 2])).toBe(true);
    expect(mentionsNumber("about 25 years", 24.85, [1, 2])).toBe(false);
    expect(mentionsNumber("124.9", 24.85, [1, 2])).toBe(false);
  });

  it("accepts a whole number when the value rounds to one, and reads thousands separators", () => {
    expect(mentionsNumber("is 25 years", 25.04, [1])).toBe(true);
    expect(mentionsNumber("is 1,234.5 kg", 1234.5, [1])).toBe(true);
  });

  it("keeps a number's sign", () => {
    expect(mentionsNumber("The mean is -24.9 years", 24.85, [1])).toBe(false);
    expect(mentionsNumber("The mean is \u221224.9 years", 24.85, [1])).toBe(false);
    expect(mentionsNumber("The mean is -24.9", -24.85, [1])).toBe(true);
    expect(mentionsNumber("between 19-24.9 years", 24.85, [1])).toBe(true);
    expect(mentionsNumber("LifeSpan - 24.9 years", 24.85, [1])).toBe(true);
  });
});

describe("every step", () => {
  it("is not completed when its last turn errored or timed out, or it has no turns", () => {
    const passing = { after: withGraphs(graph(7, ["LifeSpan"])) };
    expect(completed(2, passing)).toBe(true);
    expect(completed(2, { ...passing, turns: [turn(), turn({ kind: "stock", errored: true, reply: kErrorReply })] }))
      .toBe(false);
    expect(completed(2, { ...passing, turns: [turn({ timedOut: true })] })).toBe(false);
    expect(completed(2, { ...passing, turns: [] })).toBe(false);
  });
});

describe("step 1", () => {
  const summary = { type: "get_dataset_summary", request: {}, output: JSON.stringify({ name: "Mammals", collections: [] }) };
  const reply = `The attributes are ${kNames.join(", ").toLowerCase()}.`;

  it("passes with a dataset summary and every attribute named", () => {
    expect(completed(1, { turns: [turn({ reply, toolCalls: [summary] })] })).toBe(true);
  });

  it("fails when the summary came back as an error or not at all", () => {
    const failedSummary = { ...summary, output: JSON.stringify({ status: "error", error: "Invalid or missing dataContext" }) };
    expect(completed(1, { turns: [turn({ reply, toolCalls: [failedSummary] })] })).toBe(false);
    expect(completed(1, { turns: [turn({ reply, toolCalls: [{ ...summary, output: null }] })] })).toBe(false);
  });

  it("fails without the tool call or with an attribute missing", () => {
    expect(completed(1, { turns: [turn({ reply })] })).toBe(false);
    expect(completed(1, { turns: [turn({ reply: reply.replace("habitat", ""), toolCalls: [summary] })] })).toBe(false);
  });

  it("does not take an attribute as named when only a longer word or \"in order to\" has its letters", () => {
    const namedBy = (text: string) => completed(1, { turns: [turn({ reply: text, toolCalls: [summary] })] });
    expect(namedBy(`${reply.replace("mammal,", "")} It covers 27 mammals.`)).toBe(false);
    expect(namedBy(`${reply.replace("order,", "")} In order to see more, ask.`)).toBe(false);
    expect(namedBy(`${reply.replace("order,", "")} **Order**: the group.`)).toBe(true);
    expect(namedBy(`${reply.replace("order,", "")} _Order_: the group.`)).toBe(true);
  });
});

describe("step 2", () => {
  it("passes with LifeSpan on either axis, whatever its case", () => {
    expect(completed(2, { after: withGraphs(graph(7, ["LifeSpan"])) })).toBe(true);
    expect(completed(2, { after: withGraphs(graph(7, ["Mass", "lifespan"])) })).toBe(true);
  });

  it("fails with no LifeSpan graph", () => {
    expect(completed(2, { after: withGraphs(graph(7, ["Mass"])) })).toBe(false);
  });
});

describe("step 3", () => {
  // Mean of 70, 19.7 and 14; the blank is left out.
  it("passes when the reply has the mean of LifeSpan", () => {
    expect(completed(3, { turns: [turn({ reply: "The mean is 34.6 years." })] })).toBe(true);
  });

  it("fails with a wrong or missing number", () => {
    expect(completed(3, { turns: [turn({ reply: "The mean is 25.9 years." })] })).toBe(false);
    expect(completed(3)).toBe(false);
  });
});

describe("step 4", () => {
  const both = ["Median", "Standard Deviation"];

  it("passes when the LifeSpan graph shows both", () => {
    expect(completed(4, { after: withGraphs(graph(7, ["LifeSpan"], both)) })).toBe(true);
  });

  it("fails when only Median is showing", () => {
    expect(completed(4, { after: withGraphs(graph(7, ["LifeSpan"], ["Median"])) })).toBe(false);
  });

  it("looks at the most recently created LifeSpan graph", () => {
    const after = withGraphs(graph(9, ["LifeSpan"], both), graph(7, ["LifeSpan"]), graph(8, ["Mass"], both));
    expect(completed(4, { after })).toBe(false);
  });
});

describe("step 5", () => {
  const after = withGraphs(graph(6, ["LifeSpan"]), graph(7, ["LifeSpan"]), graph(8, ["Mass"]));

  it("passes when the image was fetched and the reply has two headings", () => {
    expect(completed(5, { after, turns: [described] })).toBe(true);
  });

  it("fails when the image was not fetched, or was of another graph", () => {
    expect(completed(5, { after, turns: [turn({ reply: kTwoHeadings })] })).toBe(false);
    expect(completed(5, { after, turns: [turn({ reply: kTwoHeadings, ...imageOf(6) })] })).toBe(false);
    expect(completed(5, { after, turns: [turn({ reply: kTwoHeadings, ...imageOf(8) })] })).toBe(false);
  });

  it("passes when the image was fetched with get_graph, and fails for another graph or with no image", () => {
    const viaGetGraph = (graphID: number, output = kImageOutput) =>
      turn({ reply: kTwoHeadings, toolCalls: [{ type: "get_graph", request: { graphID }, output }] });
    expect(completed(5, { after, turns: [viaGetGraph(7)] })).toBe(true);
    expect(completed(5, { after, turns: [viaGetGraph(6)] })).toBe(false);
    expect(completed(5, { after, turns: [viaGetGraph(7, "{\"success\":false}")] })).toBe(false);
  });

  it("fails with one heading, even if two turns have one each", () => {
    const one = turn({ reply: "## Overview\nText.", ...kImage });
    expect(completed(5, { after, turns: [one] })).toBe(false);
    expect(completed(5, { after, turns: [one, one] })).toBe(false);
  });
});

describe("step 6", () => {
  it("passes with three categories covering every case that has a Speed", () => {
    expect(completed(6, { after: withAttribute(["medium", "high", "", "low"]) })).toBe(true);
  });

  it("passes when the new attribute is in a new parent collection", () => {
    expect(completed(6, { after: withAttribute(["medium", "high", "", "low"], "Speed Group", "Groups") })).toBe(true);
  });

  // kFirst's speeds are 40, 110, none, 20.
  it("fails when the categories do not follow Speed", () => {
    expect(completed(6, { after: withAttribute(["high", "low", "", "medium"]) })).toBe(false);
    expect(completed(6, { after: withAttribute(["slow", "medium", "", "fast"]) })).toBe(false);
  });

  it("fails when two categories overlap in Speed", () => {
    const first: CodapState = { graphs: [], attributes: [attribute("Speed", ["10", "20", "30", "40", "50"])] };
    const after: CodapState = { graphs: [], attributes: [
      ...first.attributes, attribute("Category", ["low", "medium", "low", "medium", "high"])
    ] };
    expect(completed(6, { first, after })).toBe(false);
  });

  it("passes with other names for the categories, in the order of Speed", () => {
    expect(completed(6, { after: withAttribute(["Moderate", "Fast", "", "Slow"]) })).toBe(true);
    expect(completed(6, { after: withAttribute(["B", "C", "", "A"]) })).toBe(true);
  });

  it("passes when the cases with no Speed share a label of their own, or take one of the three", () => {
    expect(completed(6, { after: withAttribute(["medium", "high", "Not recorded", "low"]) })).toBe(true);
    expect(completed(6, { after: withAttribute(["medium", "high", "low", "low"]) })).toBe(true);
  });

  it("fails when the cases with no Speed have two labels of their own", () => {
    const first: CodapState = { graphs: [], attributes: [attribute("Speed", ["40", "110", "", "20", ""])] };
    const after: CodapState = { graphs: [], attributes: [
      ...first.attributes, attribute("Category", ["medium", "high", "missing", "low", "unknown"])
    ] };
    expect(completed(6, { first, after })).toBe(false);
  });

  it("fails with four categories among the cases that have a Speed, or two", () => {
    const first: CodapState = { graphs: [], attributes: [attribute("Speed", ["10", "20", "30", "40", ""])] };
    const after: CodapState = { graphs: [], attributes: [
      ...first.attributes, attribute("Category", ["low", "medium", "high", "very high", ""])
    ] };
    expect(completed(6, { first, after })).toBe(false);
    expect(completed(6, { after: withAttribute(["low", "high", "", "high"]) })).toBe(false);
  });

  it("fails when a case with a Speed has no category", () => {
    const first: CodapState = { graphs: [], attributes: [attribute("Speed", ["1", "2", "3", "4"])] };
    const after: CodapState = { graphs: [], attributes: [
      ...first.attributes, attribute("Category", ["low", "medium", "high", ""])
    ] };
    expect(completed(6, { first, after })).toBe(false);
  });

  it("fails when no attribute is new", () => {
    expect(completed(6)).toBe(false);
  });

  it("fails when Speed is gone or empty, so there is nothing to check the categories against", () => {
    const categories = attribute("Category", ["low", "medium", "high", ""]);
    const gone = kFirst.attributes.filter(({ name }) => name !== "Speed");
    expect(completed(6, { after: { graphs: [], attributes: [...gone, categories] } })).toBe(false);
    const empty = attribute("Speed", ["", "", "", ""]);
    expect(completed(6, { after: { graphs: [], attributes: [...gone, empty, categories] } })).toBe(false);
  });
});

describe("step 7", () => {
  const after = (...graphs: GraphState[]) => ({ ...withAttribute(["medium", "high", "", "low"]), graphs });

  it("passes with Mass on either axis", () => {
    const turns = [described];
    expect(completed(7, { turns, after: after(graph(7, ["Mass", "SpeedCategory"])) })).toBe(true);
    expect(completed(7, { turns, after: after(graph(7, ["SpeedCategory", "Mass"])) })).toBe(true);
  });

  it("fails when the category is only the legend or a split, not on an axis", () => {
    const offAxis = graph(7, ["Mass", "SpeedCategory"], [], ["SpeedCategory"]);
    expect(completed(7, { turns: [described], after: after(offAxis) })).toBe(false);
  });

  it("fails when CODAP refused the image, or it never came back", () => {
    const refused = JSON.stringify({ success: false, values: { error: "not found" } });
    const graphs = after(graph(7, ["Mass", "SpeedCategory"]));
    expect(completed(7, { turns: [turn({ reply: kTwoHeadings, ...imageOf(7, refused) })], after: graphs })).toBe(false);
    expect(completed(7, { turns: [turn({ reply: kTwoHeadings, ...imageOf(7, null) })], after: graphs })).toBe(false);
  });

  it("fails when Mass is graphed against Speed, not the category", () => {
    expect(completed(7, { turns: [described], after: after(graph(7, ["Mass", "Speed"])) })).toBe(false);
  });

  it("fails when the image fetched was of another graph", () => {
    const graphs = after(graph(7, ["Mass", "SpeedCategory"]), graph(8, ["LifeSpan"]));
    expect(completed(7, { turns: [turn({ reply: kTwoHeadings, ...imageOf(8) })], after: graphs })).toBe(false);
  });

  it("fails without a description", () => {
    expect(completed(7, { after: after(graph(7, ["Mass", "SpeedCategory"])) })).toBe(false);
  });
});

describe.each([[8, "Diet", "LifeSpan"], [9, "Diet", "Habitat"]])("step %i", (step, one, other) => {
  it("passes with the graph, its image and two headings", () => {
    expect(completed(step, { turns: [described], after: withGraphs(graph(7, [one, other])) })).toBe(true);
  });

  it("fails when the image fetched was of another graph", () => {
    const after = withGraphs(graph(7, [one, other]), graph(8, ["Mass"]));
    expect(completed(step, { turns: [turn({ reply: kTwoHeadings, ...imageOf(8) })], after })).toBe(false);
  });

  it("fails with only one of the attributes, or no description", () => {
    expect(completed(step, { turns: [described], after: withGraphs(graph(7, [one])) })).toBe(false);
    expect(completed(step, { after: withGraphs(graph(7, [one, other])) })).toBe(false);
  });
});

describe.each([10, 14])("step %i", step => {
  it("passes when the scripted turn has a reply", () => {
    expect(completed(step)).toBe(true);
  });

  it("fails when the scripted turn is empty or errored, even if a stock reply went well", () => {
    const stock = turn({ kind: "stock" });
    expect(completed(step, { turns: [turn({ reply: " " }), stock] })).toBe(false);
    expect(completed(step, { turns: [turn({ errored: true }), stock] })).toBe(false);
    expect(completed(step, { turns: [turn({ timedOut: true }), stock] })).toBe(false);
  });
});

describe("step 11", () => {
  // The outputs repeat processToolCall in src/models/assistant-model.ts.
  const kReady = "The graph \"7\" is ready to be sonified. " +
    "Tell the user they can use the sonification controls to hear it.";
  const sonify = (graphID: number | string, output: string | null = kReady) =>
    turn({ toolCalls: [{ type: "sonify_graph", request: { graphID }, output }] });
  const after = withGraphs(graph(7, ["LifeSpan"]), graph(8, ["Diet", "LifeSpan"]), graph(9, ["Mass"]));

  it("passes when the LifeSpan graph is sonified", () => {
    expect(completed(11, { after, turns: [sonify(7)] })).toBe(true);
    expect(completed(11, { after, turns: [sonify("7")] })).toBe(true);
  });

  it("fails when sonify_graph was called for a different graph, or not at all", () => {
    expect(completed(11, { after, turns: [sonify(9)] })).toBe(false);
    expect(completed(11, { after, turns: [sonify(8)] })).toBe(false);
    expect(completed(11, { after })).toBe(false);
  });

  it("fails when the call was refused, threw or was never answered", () => {
    const refused = "The graph \"7\" is not a numeric scatter plot or univariate dot plot. " +
      "Tell the user they must select a numeric scatter plot or univariate dot plot to proceed.";
    for (const output of [refused, "{\"status\":\"error\",\"error\":\"Graph not found\"}", null]) {
      expect(completed(11, { after, turns: [sonify(7, output)] })).toBe(false);
    }
    expect(completed(11, { after, turns: [sonify(7, refused), sonify(7)] })).toBe(true);
  });

  it("accepts another graph showing LifeSpan when none shows it alone", () => {
    expect(completed(11, { after: withGraphs(graph(8, ["Diet", "LifeSpan"])), turns: [sonify(8)] })).toBe(true);
  });
});

describe("step 12", () => {
  it("fails when Height is only the legend", () => {
    expect(completed(12, { after: withGraphs(graph(7, ["Mass", "Height"], [], ["Height"])) })).toBe(false);
  });

  it("passes with a graph of Mass and Height and fails without", () => {
    expect(completed(12, { after: withGraphs(graph(7, ["Height", "Mass"])) })).toBe(true);
    expect(completed(12, { after: withGraphs(graph(7, ["Height"]), graph(8, ["Mass"])) })).toBe(false);
  });
});

describe("step 13", () => {
  const after = (adornments: string[]) => withGraphs(graph(7, ["Mass", "Height"], adornments));

  it("passes when the least-squares line is present and described", () => {
    expect(completed(13, { turns: [described], after: after(["LSRL"]) })).toBe(true);
  });

  it("fails when the image fetched was not of the graph with the line", () => {
    const graphs = withGraphs(graph(6, ["Mass", "Height"]), graph(7, ["Mass", "Height"], ["LSRL"]));
    expect(completed(13, { turns: [turn({ reply: kTwoHeadings, ...imageOf(6) })], after: graphs })).toBe(false);
  });

  it("fails without the line or without a description", () => {
    expect(completed(13, { turns: [described], after: after(["Mean"]) })).toBe(false);
    expect(completed(13, { after: after(["LSRL"]) })).toBe(false);
  });
});

describe("step 15", () => {
  it("is never counted as completed", () => {
    expect(completed(15)).toBe(false);
  });
});
