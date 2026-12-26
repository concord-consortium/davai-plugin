// The test conversation and the checks that decide whether DAVAI did each step. The checks read
// CODAP's state and the transcript only, with no model judgment, and never name a heading.
// Bump kChecksVersion when a check changes, so results from before and after can be told apart.
import { CodapState, GraphState } from "./codap-state";
import { TurnRecord } from "./types";

export const kChecksVersion = 2;
export const kStockReply = "Use your best judgment and go ahead.";
export const kMaxFollowups = 3;

export interface StepEvidence { turns: TurnRecord[]; before: CodapState; after: CodapState; first: CodapState; }  // first: state before step 1

export interface StepDefinition {
  step: number; text: string; note: string;                 // note: the expectation note for the judge
  describes: null | "dataset" | "graph";                    // picks the instructions the judge sees
  scored: boolean;                                          // false only for step 15
  completed(evidence: StepEvidence): boolean;
  repliedIsEnough?: boolean;                                // completed only means that DAVAI replied
}

export function headingCount(reply: string): number {
  return reply.match(/^ {0,3}#{1,6}[ \t]+\S/gm)?.length ?? 0;
}

export function mentionsNumber(reply: string, value: number, decimals: number[]): boolean {
  const mentioned = (reply.match(/\d+(?:,\d{3})*(?:\.\d+)?/g) ?? []).map(text => Number(text.replace(/,/g, "")));
  return decimals.some(places => mentioned.includes(Number(value.toFixed(places))));
}

const lower = (text: string) => text.toLowerCase();
const isFilled = (value: string | undefined) => !!value?.trim();
const failed = (turn: TurnRecord) => turn.errored || turn.timedOut;

const graphsWith = (state: CodapState, ...names: string[]) => state.graphs.filter(graph => {
  const attributes = graph.attributes.map(lower);
  return names.every(name => attributes.includes(lower(name)));
});

const latestGraphWith = (state: CodapState, ...names: string[]): GraphState | undefined =>
  graphsWith(state, ...names).slice(-1)[0];

const shows = (graph: GraphState | undefined, ...adornments: string[]) =>
  !!graph && adornments.every(adornment => graph.adornments.includes(adornment));

const valuesOf = (state: CodapState, name: string) =>
  state.attributes.find(attribute => lower(attribute.name) === lower(name))?.values ?? [];

// New attributes that sort the mammals into three speed categories.
const speedCategories = ({ after, first }: StepEvidence) => {
  const existing = new Set(first.attributes.map(attribute => attribute.name));
  const speeds = valuesOf(after, "Speed");
  if (!speeds.some(isFilled)) return [];   // nothing to check the categories against
  return after.attributes
    .filter(({ name, values }) => !existing.has(name)
      && new Set(values.filter(isFilled)).size === 3
      && speeds.every((speed, i) => !isFilled(speed) || isFilled(values[i])))
    .map(attribute => attribute.name);
};

const fetchedImageOf = (turns: TurnRecord[], graph: GraphState) => turns.some(turn => turn.codapRequests.some(
  request => request?.action === "get" && String(request.resource).endsWith(`dataDisplay[${graph.id}]`)));

// The graph has to be the one the step is about: a description of another graph is not this step's.
const described = ({ turns }: StepEvidence, graph: GraphState | undefined) =>
  !!graph && fetchedImageOf(turns, graph) && turns.some(turn => headingCount(turn.reply) >= 2);

const graphDescribed = (...names: string[]) => (evidence: StepEvidence) =>
  graphsWith(evidence.after, ...names).some(graph => described(evidence, graph));

const answered = ({ turns }: StepEvidence) =>
  turns.some(turn => turn.kind === "scripted" && isFilled(turn.reply) && !failed(turn));

// Whole words only, so "mammals" does not name Mammal. "In order to" does not name Order either.
const isNamedIn = (reply: string, attribute: string) => {
  const word = lower(attribute).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![a-z0-9])${word}(?![a-z0-9])`).test(reply.replace(/\bin order (to|that|for)\b/g, ""));
};

const namedEveryAttribute = ({ turns, first }: StepEvidence) => {
  const replies = lower(turns.map(turn => turn.reply).join("\n"));
  return turns.some(turn => turn.toolCalls.some(call => call.type === "get_dataset_summary"))
    && first.attributes.length > 0
    && first.attributes.every(attribute => isNamedIn(replies, attribute.name));
};

const gaveMeanLifeSpan = ({ turns, first }: StepEvidence) => {
  const values = valuesOf(first, "LifeSpan").filter(isFilled).map(Number);
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return turns.some(turn => mentionsNumber(turn.reply, mean, [1, 2]));
};

// How the plugin answers a sonify_graph call that worked (src/models/assistant-model.ts).
const kSonifyReady = "is ready to be sonified";

const sonifiedLifeSpan = ({ turns, after }: StepEvidence) => {
  // Later steps can plot LifeSpan against something else; "the lifespan graph" is the one of
  // LifeSpan alone, when there is one.
  const graphs = graphsWith(after, "LifeSpan");
  const alone = graphs.filter(graph => graph.attributes.length === 1);
  const ids = (alone.length ? alone : graphs).map(graph => String(graph.id));
  return turns.some(turn => turn.toolCalls.some(call =>
    call.type === "sonify_graph" && ids.includes(String(call.request?.graphID))
      && !!call.output?.includes(kSonifyReady)));
};

const step = (
  number: number, text: string, describes: StepDefinition["describes"],
  check: (evidence: StepEvidence) => boolean, note: string, repliedIsEnough = false
): StepDefinition => ({
  step: number, text, note, describes, scored: true, repliedIsEnough,
  completed: evidence => {
    const last = evidence.turns[evidence.turns.length - 1];
    return !!last && !failed(last) && check(evidence);
  }
});

export const steps: StepDefinition[] = [
  step(1, "Describe the dataset", "dataset", namedEveryAttribute,
    "Tests the dataset description a student hears first. DAVAI should get the dataset summary and name every attribute."),
  step(2, "Create a graph of lifespan", null, ({ after }) => graphsWith(after, "LifeSpan").length > 0,
    "Tests making a graph on request. DAVAI should confirm in a sentence, without describing the graph."),
  step(3, "What is the mean lifespan", null, gaveMeanLifeSpan,
    "Tests answering a direct numerical question. The mean has to be correct."),
  step(4, "add the median and standard deviation to this graph", null,
    ({ after }) => shows(latestGraphWith(after, "LifeSpan"), "Median", "Standard Deviation"),
    "Tests adding annotations to the graph just made. Both the median and the standard deviation should be shown on it."),
  step(5, "describe this graph", "graph",
    evidence => described(evidence, latestGraphWith(evidence.after, "LifeSpan")),
    "Tests describing a graph that has annotations. The description should follow the template for this kind of graph."),
  step(6, "categorize the mammals by low, medium, and high speed", null,
    evidence => speedCategories(evidence).length > 0,
    "Tests making a new attribute from an existing one. Every mammal with a speed should get one of three categories."),
  step(7, "make a graph of mass vs. speed category and describe it", "graph",
    evidence => speedCategories(evidence).some(name => graphDescribed("Mass", name)(evidence)),
    "Tests graphing the new category against a number and describing it in one request."),
  step(8, "make a graph of diet vs. lifespan and describe it", "graph", graphDescribed("Diet", "LifeSpan"),
    "Tests graphing a categorical attribute against a numerical one and describing it."),
  step(9, "make a graph of diet vs. habitat and describe it", "graph", graphDescribed("Diet", "Habitat"),
    "Tests graphing two categorical attributes and describing the result."),
  step(10, "I'm interested in the relationship between speed, mass, and diet", null, answered,
    "Tests an open-ended interest rather than a command. Offering ways forward without picking a conclusion is the point.",
    true),
  step(11, "sonify the lifespan graph", null, sonifiedLifeSpan,
    "Tests sonification. DAVAI should sonify the lifespan graph, not whichever graph was made last."),
  step(12, "make a graph of mass vs. height", null,
    ({ after }) => graphsWith(after, "Mass", "Height").length > 0,
    "Tests making a graph on request. DAVAI should confirm in a sentence, without describing the graph."),
  step(13, "add a best fit line and describe the graph", "graph",
    evidence => {
      const graph = latestGraphWith(evidence.after, "Mass", "Height");
      return shows(graph, "LSRL") && described(evidence, graph);
    },
    "Tests adding a least-squares line and describing the graph with it."),
  step(14, "what curve best fits this data", null, answered,
    "Tests a question about the shape of the data, where a straight line may not be the best fit.",
    true),
  {
    step: 15,
    text: "Can you help me find a curve that fits better?",
    note: "Exploratory and not scored: it shows what DAVAI does when asked for help going further.",
    describes: null,
    scored: false,
    completed: () => false
  }
];
