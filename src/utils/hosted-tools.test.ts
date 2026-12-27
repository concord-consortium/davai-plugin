import { kToolset2Specs } from "../../backend/src/agent/utils/toolset-schemas";
import { isRegistryTool, kRegistryToolNames, kToolset } from "./hosted-tools";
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
