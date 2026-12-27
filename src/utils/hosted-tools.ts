import { IToolRequestError } from "../types";
import { adornmentTypeNames } from "./local-llm/tools/create-adornment";

// The backend's focused tool set; a turn that does not ask for it gets the general API tools.
export const kToolset = 2;

// Focused tools the plugin runs through the local-model tool registry. The backend's get_graph and
// sonify_graph are handled by the assistant model itself.
export const kRegistryToolNames: string[] = [
  "create_graph", "update_graph", "create_adornment", "create_attribute", "update_attribute",
  "get_stats", "find_cases", "get_case_values", "group_by", "select_cases",
];

export const isRegistryTool = (name: string) => kRegistryToolNames.includes(name);

const adornmentName = (type: string) => {
  const name = type.toLowerCase();
  return name === "lsrl" ? "least-squares line" : name;
};

const joinNames = (names: string[]) =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

// A tool call the server could not prepare comes back as an error payload rather than a
// normal CODAP request.
export const isToolRequestError = (request: unknown): request is IToolRequestError =>
  typeof request === "object" && request !== null && (request as IToolRequestError).status === "error";

// What to say while a tool call runs, so the wait is not silent. Null means say nothing.
export const announcementFor = (type: string, request: Record<string, unknown>): string | null => {
  // Nothing is said for a call that will only be answered with an error, and this must not
  // throw: the call would go unanswered.
  if (typeof request !== "object" || request === null || isToolRequestError(request)) return null;
  switch (type) {
    case "create_graph":
      return request.yAttribute
        ? `Creating a graph of ${request.yAttribute} against ${request.xAttribute}.`
        : `Creating a graph of ${request.xAttribute}.`;
    case "update_graph": return "Changing the graph.";
    case "create_adornment": {
      const names = adornmentTypeNames(request.types ?? request.type);
      return names?.length ? `Adding the ${joinNames(names.map(adornmentName))}.` : null;
    }
    case "create_attribute": return `Adding the attribute ${request.name}.`;
    case "update_attribute": return `Updating the attribute ${request.attribute}.`;
    case "get_stats":
    case "find_cases":
    case "get_case_values": return "Looking at the data.";
    case "group_by": return `Grouping by ${request.attribute}.`;
    case "select_cases": return "Selecting cases.";
    case "get_graph": return "Looking at the graph.";
    case "get_dataset_summary": return "Looking at the dataset.";
    case "sonify_graph": return "Getting the graph ready to sonify.";
    case "create_request": return "Working in CODAP.";
    default: return null;
  }
};
