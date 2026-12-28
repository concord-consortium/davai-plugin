import { ILocalTool, ILocalToolContext } from "./registry";
import { graphLabel, resolveGraph } from "./resolve";

// Canonical adornment type strings verified against the CODAP API documentation.
const ADORNMENT_TYPES: { canonical: string; aliases: string[] }[] = [
  { canonical: "Mean", aliases: ["mean"] },
  { canonical: "Median", aliases: ["median"] },
  { canonical: "Standard Deviation", aliases: ["standard deviation", "std dev", "stddev", "standard-deviation"] },
  { canonical: "LSRL", aliases: ["lsrl", "least squares line", "least-squares line", "regression line"] },
  { canonical: "Count", aliases: ["count"] },
  { canonical: "Percent", aliases: ["percent", "percentage"] },
];
const AVAILABLE_TYPES = "mean, median, standard deviation, lsrl, count, percent";

const normalizeType = (raw: string): string | null => {
  const wanted = raw.toLowerCase().trim().replace(/[\s_-]+/g, " ");
  const hit = ADORNMENT_TYPES.find((t) => t.canonical.toLowerCase() === wanted || t.aliases.includes(wanted));
  return hit ? hit.canonical : null;
};

const unwrapNames = (raw: unknown): string[] => {
  if (Array.isArray(raw)) return raw.flatMap(unwrapNames);
  const text = String(raw).trim();
  if (/^["[]/.test(text)) {
    try {
      return unwrapNames(JSON.parse(text));
    } catch {
      // Not JSON after all, so it is read as a plain name.
    }
  }
  return [text.replace(/^(["'])(.*)\1$/, "$2").trim()];
};

// Models sometimes send a list of adornment types as JSON text, on its own or inside a list.
// Null means the value is neither a list nor text.
export const adornmentTypeNames = (value: unknown): string[] | null =>
  typeof value === "string" || Array.isArray(value) ? unwrapNames(value) : null;

const isTally = (type: string): boolean => type === "Count" || type === "Percent";

// Count and percent have a value for every part of the plot, each naming the categories that
// define it; a plot that is not divided has one value and no categories.
const formatTallies = (field: "count" | "percent", data: any[]): string => {
  const parts = data
    .filter((d) => d?.[field] !== undefined)
    .map((d) => {
      const cell = Object.entries(d.categories ?? {}).map(([name, value]) => `${name} ${value}`).join(", ");
      return cell ? `${d[field]} (${cell})` : `${d[field]}`;
    });
  return parts.length ? `${field} ${parts.join(", ")}` : "value not reported";
};

const formatData = (type: string, data: any[] | undefined): string => {
  if (isTally(type)) return formatTallies(type === "Count" ? "count" : "percent", data ?? []);
  const d = data?.[0];
  if (!d) return "value not reported";
  if (type === "Mean") return `mean ${d.mean}`;
  if (type === "Median") return `median ${d.median}`;
  if (type === "Standard Deviation") return `mean ${d.mean}, range ${d.min} to ${d.max}`;
  return `slope ${d.slope}, intercept ${d.intercept}, R² ${d.rSquared}`;
};

// On a wrong-plot-type rejection, list the retry options the model can actually pick from — the
// "rung-3 corrective-with-options" pattern the models demonstrably follow elsewhere (resolve.ts's
// own corrective errors). Reads the same xAttributeName/yAttributeName fields
// codap-graph-model.ts stores (and get-graph-info.ts already reads), not invented ones.
const hasAxis = (g: any): boolean => typeof g?.xAttributeName === "string" || typeof g?.yAttributeName === "string";
const hasBothAxes = (g: any): boolean => typeof g?.xAttributeName === "string" && typeof g?.yAttributeName === "string";
const isUnivariate = (g: any): boolean => hasAxis(g) && !hasBothAxes(g);

// Uses the shared, RESOLVABLE graphLabel from resolve.ts, which never produces an empty string.
// In a multi-type call the retry hint also names the type, so a model does not resend the whole list.
const compatibleGraphsMessage = (type: string, graphs: any[], multi: boolean): string => {
  const wantScatterplot = type === "LSRL";
  const candidates = graphs.filter(wantScatterplot ? hasBothAxes : isTally(type) ? hasAxis : isUnivariate);
  if (candidates.length === 0) return "No compatible graph exists — create one with create_graph.";
  const titles = candidates.map(graphLabel).join(", ");
  const kind = wantScatterplot ? "Scatterplots" : isTally(type) ? "Graphs with an attribute" : "Univariate graphs";
  const listing = `${kind}: ${titles}.`;
  // When exactly one graph qualifies, name it directly as a copy-pasteable retry argument — not
  // just listed information. Omitted when zero (nothing to name) or multiple (naming one would
  // be a guess) compatible graphs exist.
  if (candidates.length === 1) {
    const args = multi
      ? `with only "types": ["${type}"] and "graph": "${graphLabel(candidates[0])}"`
      : `with "graph": "${graphLabel(candidates[0])}"`;
    return `${listing} Call create_adornment again now ${args}.`;
  }
  return listing;
};

export const createAdornmentTool: ILocalTool = {
  name: "create_adornment",
  description: "Add a statistic adornment to a graph: mean, median, or standard deviation (univariate numeric plots) or lsrl (scatterplots). Reports the computed value.",
  argsExample: '{"tool": "create_adornment", "type": "mean"} (optional: "graph")',
  validate(args, ctx) {
    const graph = resolveGraph(args.graph as string | undefined, ctx.graphs(), ctx.selectedGraphId());
    if (!graph.ok) return { ok: false, error: graph.error };
    // `types` wins over `type` when both are given; a lone string counts as a one-item list.
    const hasTypes = args.types !== undefined && args.types !== null;
    const requested = adornmentTypeNames(hasTypes ? args.types : args.type);
    if (!requested) {
      return {
        ok: false,
        error: hasTypes
          ? `"types" must be a list of adornment types, for example ["mean", "median"]. Available: ${AVAILABLE_TYPES}.`
          : `Unknown adornment type "${args.type}". Available: ${AVAILABLE_TYPES}.`,
      };
    }
    if (requested.length === 0) {
      return { ok: false, error: `Give at least one adornment type. Available: ${AVAILABLE_TYPES}.` };
    }
    const types: string[] = [];
    for (const raw of requested) {
      const type = normalizeType(raw);
      if (!type) {
        return { ok: false, error: `Unknown adornment type "${raw}". Available: ${AVAILABLE_TYPES}.` };
      }
      if (!types.includes(type)) types.push(type);
    }
    // graphLabel is empty-string-safe and prefers a descriptive, resolvable phrase over a raw id.
    return { ok: true, resolved: { graphId: graph.value.id, graphTitle: graphLabel(graph.value), types } };
  },
  // Requests go one after another: each create changes the graph the next one reads.
  async execute(resolved, ctx) {
    const types = resolved.types as string[];
    const sentences: string[] = [];
    for (const type of types) {
      sentences.push(await addAdornment(type, resolved.graphId, resolved.graphTitle as string, ctx, types.length > 1));
    }
    return sentences.join(" ");
  },
};

const addAdornment = async (
  type: string,
  graphId: unknown,
  graphTitle: string,
  ctx: ILocalToolContext,
  multi: boolean,
): Promise<string> => {
  const res = await ctx.sendCODAPRequest({
    action: "create",
    resource: `component[${graphId}].adornment`,
    values: { type },
  });
  if (res?.success === false) {
    // Documented shape is a top-level `error` (backend/src/agent/text/codap-api-documentation.ts);
    // fall back to values.error for tolerance against older/nested response shapes.
    const reason = res?.error ?? res?.values?.error ?? "it may not apply to this plot type";
    const options = compatibleGraphsMessage(type, ctx.graphs(), multi);
    const needs = isTally(type)
      ? "Count and percent need a graph with an attribute on an axis."
      : "Mean/median/standard deviation need a univariate numeric plot; LSRL needs a scatterplot.";
    return `The ${type} adornment could not be added to "${graphTitle}": ${reason}. ${needs} ${options}`;
  }
  return `Added ${type} adornment to "${graphTitle}": ${formatData(type, res?.values?.data)}.`;
};
