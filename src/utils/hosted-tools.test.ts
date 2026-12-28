import { kToolset2Specs } from "../../backend/src/agent/utils/toolset-schemas";
import { announcementFor, isRegistryTool, kRegistryToolNames, kToolset } from "./hosted-tools";
import { initializeLocalTools } from "./local-llm/tools";
import { getRegisteredTools } from "./local-llm/tools/registry";

// The keys each tool's argsExample shows or lists as optional. The examples also quote sample
// values, so the keys cannot be picked out of the text reliably.
const kDocumentedArgs: Record<string, string[]> = {
  create_graph: ["dataContext", "xAttribute", "yAttribute", "title", "legendAttribute"],
  update_graph: ["graph", "yAttribute", "xAttribute", "legendAttribute", "title"],
  create_adornment: ["type", "graph"],
  create_attribute: ["dataContext", "name", "formula", "collection"],
  update_attribute: ["dataContext", "attribute", "unit", "newName", "formula", "description", "position"],
  get_stats: ["dataContext", "attribute"],
  find_cases: ["dataContext", "where", "orderBy", "limit", "collection"],
  get_case_values: ["dataContext", "attribute", "attribute2"],
  group_by: ["dataContext", "attribute"],
  select_cases: ["dataContext", "expression", "mode"],
};

beforeAll(() => initializeLocalTools());

it("asks for the focused tool set", () => {
  expect(kToolset).toBe(2);
});

it("routes exactly the registry tools the backend offers", () => {
  const offered = kToolset2Specs.map(s => s.name);
  expect(kRegistryToolNames.every(name => offered.includes(name))).toBe(true);
  expect(kRegistryToolNames.every(name => getRegisteredTools().some(t => t.name === name))).toBe(true);
  expect(offered.filter(name => !kRegistryToolNames.includes(name)).sort())
    .toEqual(["get_codap_api_reference", "get_graph"]);
});

it("offers every argument a registry tool documents", () => {
  const tools = getRegisteredTools().filter(t => isRegistryTool(t.name));
  expect(tools.map(t => t.name).sort()).toEqual(Object.keys(kDocumentedArgs).sort());
  for (const tool of tools) {
    const documented = kDocumentedArgs[tool.name];
    // Keeps the list above honest when an example changes.
    expect(documented.filter(key => !tool.argsExample.includes(`"${key}"`))).toEqual([]);
    const schema = kToolset2Specs.find(s => s.name === tool.name)!.schema as any;
    const offered = Object.keys(schema.properties);
    const missing = documented.filter(key => !offered.includes(key) && !(key === "type" && offered.includes("types")));
    expect({ tool: tool.name, missing }).toEqual({ tool: tool.name, missing: [] });
  }
});

it.each([
  ["create_graph", { xAttribute: "LifeSpan" }, "Creating a graph of LifeSpan."],
  ["create_graph", { xAttribute: "Mass", yAttribute: "Speed" }, "Creating a graph of Speed against Mass."],
  ["update_graph", { graph: "Height" }, "Changing the graph."],
  ["create_adornment", { types: ["median", "standard deviation"] }, "Adding the median and standard deviation."],
  ["create_adornment", { types: ["mean", "median", "lsrl"] }, "Adding the mean, median and least-squares line."],
  ["create_adornment", { types: "LSRL" }, "Adding the least-squares line."],
  ["create_adornment", { type: "mean" }, "Adding the mean."],
  ["create_adornment", { graph: "LifeSpan", types: ["[\"mean\"]"] }, "Adding the mean."],
  ["create_adornment", { graph: "LifeSpan", types: ["\"mean\""] }, "Adding the mean."],
  ["create_adornment", { graph: "LifeSpan", types: ["[\"median\", \"standard deviation\"]"] },
    "Adding the median and standard deviation."],
  ["create_adornment", { types: ["Count"] }, "Adding the count."],
  ["create_adornment", { types: ["count", "percent"] }, "Adding the count and percent."],
  ["create_attribute", { name: "BMI" }, "Adding the attribute BMI."],
  ["update_attribute", { attribute: "Mass" }, "Updating the attribute Mass."],
  ["get_stats", {}, "Looking at the data."],
  ["find_cases", {}, "Looking at the data."],
  ["get_case_values", {}, "Looking at the data."],
  ["group_by", { attribute: "Diet" }, "Grouping by Diet."],
  ["select_cases", {}, "Selecting cases."],
  ["get_graph", { graphID: 7 }, "Looking at the graph."],
  ["get_dataset_summary", { dataContext: "Mammals" }, "Looking at the dataset."],
  ["sonify_graph", { graphID: 7 }, "Getting the graph ready to sonify."],
  ["create_request", { action: "get", resource: "dataContextList" }, "Working in CODAP."],
])("announces %s %j", (type, request, text) => expect(announcementFor(type, request)).toBe(text));

it("announces nothing for an error payload or an unknown tool", () => {
  expect(announcementFor("create_adornment", { types: 5 })).toBeNull();
  expect(announcementFor("create_graph", { status: "error", error: "bad" })).toBeNull();
  expect(announcementFor("no_such_tool", {})).toBeNull();
});

it.each([undefined, null, "median"])("announces nothing, without throwing, when the request is %p", (request) => {
  expect(announcementFor("create_graph", request as any)).toBeNull();
});
