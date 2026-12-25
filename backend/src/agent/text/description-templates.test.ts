import {
  categoricalGraphTemplate, datasetTemplate, descriptionGuidance, dotPlotTemplate, scatterplotTemplate,
  sharedDescriptionRules, splitDotPlotTemplate
} from "./description-templates";
import { instructions } from "./instructions";
import { codapApiDoc } from "./codap-api-documentation";

const graphTemplates = [dotPlotTemplate, splitDotPlotTemplate, categoricalGraphTemplate, scatterplotTemplate];

describe("description templates", () => {
  it("joins the shared rules and five templates in order", () => {
    const parts = [sharedDescriptionRules, datasetTemplate, ...graphTemplates];
    let from = 0;
    for (const part of parts) {
      const at = descriptionGuidance.indexOf(part, from);
      expect(at).toBeGreaterThanOrEqual(from);
      from = at + part.length;
    }
  });

  it.each([
    'Say "data points," not "dots."',
    "Never list more than three values in a row.",
    "Don't put quotation marks around attribute or category names.",
    "Don't praise the student",
    "Don't give the axis minimum, maximum, or tick increments.",
    '"Here are some things we could do together:"',
    "Don't describe the color or shape of the data points.",
    "Don't name individual [cases] unless the student asks.",
    "Describe position by the data, not the page",
  ])("states the shared rule %s exactly once", (rule) => {
    expect(descriptionGuidance.split(rule).length - 1).toBe(1);
  });

  it.each([
    ["dot plot", dotPlotTemplate,
      ["Distribution of the Data", "Graph Annotations", "tallest stack", 'not "in columns."']],
    ["split dot plot", splitDotPlotTemplate,
      ["Distribution of Each Group", "Comparison Across Groups", "Don't compare groups yet", "the both diet group"]],
    ["categorical graph", categoricalGraphTemplate,
      ["Where the Data Points Are", "the cell with the most data points", "the both habitat column"]],
    ["scatterplot", scatterplotTemplate,
      ["Pattern of the Data Points", "Lines and Values on the Graph", 'never "stacked."', "fan-shaped"]],
    ["dataset", datasetTemplate,
      ["Attributes (Columns)", "If there are more than 12 attributes", "What are you curious about? We could:",
        "If the student asks again"]],
  ])("keeps the %s template's own content", (_name, template, phrases) => {
    for (const phrase of phrases) expect(template).toContain(phrase);
  });

  it("tells DAVAI where the numbers come from", () => {
    expect(sharedDescriptionRules).toContain("call get_dataset_summary");
    expect(sharedDescriptionRules).toContain("say that you can't give exact numbers");
  });

  it("tells DAVAI to fetch a graph again each time it describes it", () => {
    // A graph changes between turns (hidden cases, new data), so numbers from an earlier
    // turn can be wrong.
    expect(sharedDescriptionRules).toContain(
      "A graph can change between turns. Fetch its image again every time you describe it, " +
      "even if you described it earlier in the conversation.");
  });

  it("uses a template only when the student asks for a description", () => {
    expect(sharedDescriptionRules).toContain("When the student asks you to describe a graph, use the template");
    expect(sharedDescriptionRules).not.toContain("asks you to make a graph, or to describe a graph");
    expect(sharedDescriptionRules).toContain(
      "When you make a graph without being asked to describe it, say in one sentence what you made");
  });

  it("answers when the student asks what a term means or whether the data has a shape", () => {
    expect(sharedDescriptionRules).toContain("#### When the student asks a question");
    expect(sharedDescriptionRules).toContain("They don't limit how you answer a question the student asks.");
    expect(sharedDescriptionRules).toContain("explain it");
    expect(sharedDescriptionRules).toContain("help them decide for themselves");
    expect(sharedDescriptionRules).toContain("Don't answer only with values and \"it's up to you.\"");
  });

  it("asks for level 4 headings so replies nest under the speaker heading", () => {
    expect(sharedDescriptionRules).toContain('level 4 Markdown headings ("#### ")');
    expect(instructions).toContain("#### Formatting for Screen Readers");
    expect(instructions).toContain('Write headings at level 4 ("#### ").');
    expect(instructions).toContain("Put parallel items in a list");
    expect(instructions).toContain("Write a short response as plain sentences, with no heading and no list.");
    expect(instructions).toContain("Never put a single heading at the top of a response as a title.");
  });

  it("shows example requests with single braces, as the model should write them", () => {
    // The prompt is a plain string, so braces need no escaping. Doubled braces reach the model as written.
    expect(instructions).not.toMatch(/\{\{|\}\}/);
    expect(instructions).toContain('`{"action": "get", "resource": "dataDisplay[graphId]"}`');
    expect(instructions).toContain('values: { "expression": "`Weight` > mean(`Weight`)" }');
  });

  it("keeps the quotes escaped inside the API reference's JSON string values", () => {
    // A cell key is a JSON string that itself holds JSON, so its inner quotes need backslashes.
    expect(codapApiDoc).not.toContain('"{"');
    expect(codapApiDoc).toContain('["{\\"Diet\\":\\"both\\"}", 5]');
    expect(codapApiDoc).toContain('"primary": "{\\"extent\\":10,\\"position\\":0}"');
    const blocks = codapApiDoc.split("```json").slice(1).map(b => b.split("```")[0]);
    const cellKeyBlocks = blocks.filter(b => b.includes('"{'));
    expect(cellKeyBlocks.length).toBe(6);
    for (const block of cellKeyBlocks) expect(() => JSON.parse(block)).not.toThrow();
  });

  it("limits the no-explaining rules to descriptions", () => {
    expect(scatterplotTemplate).not.toContain("Saying what it means for the data is not.");
    expect(scatterplotTemplate).toContain("If the student asks what it means, explain it.");
    expect(scatterplotTemplate).toContain(
      "In a description, don't judge how well the line fits or whether a straight line is the right model.");
  });

  it("chooses the template from the graph data's graphType", () => {
    // A histogram or a graph with a legend has the same axes as a dot plot but no template.
    for (const type of ["dotPlot", "splitDotPlot", "categorical", "scatterPlot"]) {
      expect(sharedDescriptionRules).toContain(`graphType ${type}`);
    }
    expect(sharedDescriptionRules).toContain(
      "If graphType is other, or the graph data is unavailable, there is no template.");
  });

  it("covers a dot plot whose attribute is on the vertical axis", () => {
    expect(dotPlotTemplate).toContain(
      "If the attribute is on the vertical (y) axis instead, name that axis and say there is no horizontal (x) axis.");
  });

  it("states the line-colour rule once", () => {
    expect(scatterplotTemplate.split("more than one line").length - 1).toBe(1);
    expect(scatterplotTemplate).toContain("an equation keeps the units the graph shows");
  });

  it("offers both openings in every graph template", () => {
    for (const template of graphTemplates) {
      expect(template).toContain("I've made a");
      expect(template).toContain("This is a");
    }
  });

  it("gives every template options for Ideas to Explore", () => {
    for (const template of [datasetTemplate, ...graphTemplates]) {
      expect(template).toContain("Ideas to Explore");
      expect(template).toContain("ptions might include:");
    }
  });

  it("has no mammal-specific rule and no margin notes", () => {
    expect(descriptionGuidance).not.toContain('Say "these mammals"');
    expect(descriptionGuidance).not.toMatch(/\[call \d+\]|\[Dan\]/);
  });
});
