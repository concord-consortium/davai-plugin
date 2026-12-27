// The backend's focused tool set; a turn that does not ask for it gets the general API tools.
export const kToolset = 2;

// Focused tools the plugin runs through the local-model tool registry. The backend's get_graph and
// sonify_graph are handled by the assistant model itself.
export const kRegistryToolNames: string[] = [
  "create_graph", "update_graph", "create_adornment", "create_attribute", "update_attribute",
  "get_stats", "find_cases", "get_case_values", "group_by", "select_cases",
];

export const isRegistryTool = (name: string) => kRegistryToolNames.includes(name);
