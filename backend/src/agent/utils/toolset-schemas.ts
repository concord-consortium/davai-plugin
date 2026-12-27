// This module must stay free of imports: the plugin's tests load it from outside the backend,
// where the backend's dependencies are not installed.

export interface ToolSpec {
  name: string;
  description: string;
  schema: object;
}

export const kApiReferenceToolName = "get_codap_api_reference";

const str = { type: "string" };
const int = { type: "integer" };
// Models give an ID in either form, so both are accepted and tool-utils.ts passes on the form the
// plugin handles.
const strOrInt = { anyOf: [str, int] };
const intOrStr = { anyOf: [int, str] };
// A list offers no string alternative: given one, models send the whole list as JSON text.
const strList = { type: "array", items: str, minItems: 1 };

// Models otherwise write formulas from other languages, which CODAP accepts but cannot evaluate.
const formulaNote = "In a formula, put attribute names in backticks. Function names are case-sensitive: " +
  "abs, round, sqrt, pow(x, y), log (base 10; there is no log10), ln (natural log), " +
  "if(condition, valueIfTrue, valueIfFalse), isMissing(x) (there is no isEmpty), count, sum, mean, median, min, " +
  "max, stdDev, percentile(attribute, p) with p from 0 to 1, concat. The result says so if CODAP could not " +
  "evaluate the formula.";

const objectSchema = (properties: Record<string, object>, required: string[] = []) =>
  ({ type: "object", properties, required, additionalProperties: false });

export const kToolset2Specs: ToolSpec[] = [
  {
    name: "create_graph",
    description: "Create a graph. xAttribute is required; omit yAttribute for a univariate dot plot. " +
      "legendAttribute colors the points by an attribute, usually a categorical one.",
    schema: objectSchema(
      { dataContext: str, xAttribute: str, yAttribute: str, legendAttribute: str, title: str },
      ["dataContext", "xAttribute"]),
  },
  {
    name: "update_graph",
    description: "Change an existing graph's x-axis, y-axis, legend, or title. \"graph\" is the graph's title, " +
      "name, or ID, and defaults to the selected graph. At least one of xAttribute, yAttribute, " +
      "legendAttribute, or title is required. An axis or legend cannot be removed with this tool.",
    schema: objectSchema({ graph: strOrInt, xAttribute: str, yAttribute: str, legendAttribute: str, title: str }),
  },
  {
    name: "create_adornment",
    description: "Add one or more statistic adornments to a graph and get the computed values. Each entry of " +
      "\"types\" is \"mean\", \"median\", or \"standard deviation\" (univariate numeric plots) or \"lsrl\", " +
      "the least-squares regression line (scatterplots), or \"count\" or \"percent\", the number or percentage " +
      "of cases in each part of the plot (any graph with an attribute on an axis). \"graph\" is the graph's " +
      "title, name, or ID, and defaults to the selected graph.",
    schema: objectSchema({ graph: strOrInt, types: strList }, ["types"]),
  },
  {
    name: "create_attribute",
    description: "Create a new attribute in a data context, optionally computed by a CODAP formula. " +
      "\"collection\" is needed when the data context has more than one collection. " + formulaNote,
    schema: objectSchema(
      { dataContext: str, name: str, formula: str, collection: str },
      ["dataContext", "name"]),
  },
  {
    name: "update_attribute",
    description: "Update an existing attribute: rename it, set its formula, description, or unit, or move " +
      "it to a new 0-based position within its collection. At least one of newName, formula, description, unit, " +
      "or position is required. " + formulaNote,
    schema: objectSchema(
      { dataContext: str, attribute: str, newName: str, formula: str, description: str, unit: str, position: int },
      ["dataContext", "attribute"]),
  },
  {
    name: "get_stats",
    description: "Compute the count, mean, median, standard deviation, minimum, and maximum of a numeric " +
      "attribute from its case values.",
    schema: objectSchema({ dataContext: str, attribute: str }, ["dataContext", "attribute"]),
  },
  {
    name: "find_cases",
    description: "Find the top or bottom cases by an attribute, or the cases matching a condition, for questions " +
      "like \"which mammal is the heaviest?\". \"where\" is a CODAP formula with attribute names in backticks " +
      "and the functions listed for create_attribute. \"orderBy\" ranks by an attribute; \"direction\" " +
      "is \"desc\" (highest first, the default) or \"asc\", and \"limit\" is how many ranked cases to report (default 5, at most 12). At least one of where or orderBy " +
      "is required. \"collection\" defaults to the most nested collection. Reports matching cases by name.",
    schema: objectSchema(
      { dataContext: str, where: str, orderBy: str, direction: str, limit: int, collection: str },
      ["dataContext"]),
  },
  {
    name: "get_case_values",
    description: "Get every case value of one attribute, or of a pair of attributes, from a data context.",
    schema: objectSchema({ dataContext: str, attribute: str, attribute2: str }, ["dataContext", "attribute"]),
  },
  {
    name: "group_by",
    description: "Group a dataset by an attribute, moving it into a new parent collection above the existing " +
      "cases (CODAP's hierarchy feature). Reports the resulting groups and their sizes.",
    schema: objectSchema({ dataContext: str, attribute: str }, ["dataContext", "attribute"]),
  },
  {
    name: "select_cases",
    description: "Select the cases matching a CODAP formula expression (attribute names in backticks, " +
      "with the functions listed for create_attribute; percentile takes a fraction from 0 to 1). " +
      "mode \"replace\" (the default) starts a new selection and \"extend\" adds to the current one.",
    schema: objectSchema(
      { dataContext: str, expression: str, mode: { type: "string", enum: ["replace", "extend"] } },
      ["dataContext", "expression"]),
  },
  {
    name: "get_graph",
    description: "Get a graph's details, an image of it, and the data it plots, for describing or answering " +
      "questions about it.",
    schema: objectSchema({ graphID: intOrStr }, ["graphID"]),
  },
  {
    name: kApiReferenceToolName,
    description: "Get the reference for the CODAP Data Interactive API: the actions, resources, and values " +
      "that create_request accepts.",
    schema: objectSchema({}),
  },
];
