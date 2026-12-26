// Reads from CODAP what the steps' "completed" checks look at. The requests repeat the plugin's
// own (src/utils/codap-api-utils.ts), which is not imported: it would pull the plugin into Node.
import { DavaiSession } from "./types";

export interface GraphState { id: number; attributes: string[]; adornments: string[]; }   // attributes: every attribute on any axis or legend; adornments: visible adornment type names
export interface AttributeState { name: string; collection: string; values: string[]; }    // one value per case of the childmost collection
export interface CodapState { graphs: GraphState[]; attributes: AttributeState[]; }       // graphs: oldest first, as CODAP lists them

export async function readCodapState(
  session: Pick<DavaiSession, "codapRequest">, dataContext = "Mammals"
): Promise<CodapState> {
  // A failed request throws: read as "nothing there", it would mark a step as not completed.
  const get = async (resource: string) => {
    const response = await session.codapRequest({ action: "get", resource });
    if (!response?.success) throw new Error(`CODAP request failed: ${resource}`);
    return response.values;
  };

  const graphs: GraphState[] = [];
  const components: any[] = await get("componentList");
  for (const { id } of components.filter(component => component.type === "graph")) {
    const graph = await get(`component[${id}]`);
    const names: string[] = [
      graph.xAttributeName, graph.yAttributeName, ...(graph.yAttributeNames ?? []), graph.y2AttributeName,
      graph.legendAttributeName, graph.topSplitAttributeName, graph.rightSplitAttributeName
    ].filter(Boolean);
    const adornments: any[] = await get(`component[${id}].adornmentList`);
    graphs.push({
      id,
      attributes: Array.from(new Set(names)),
      adornments: adornments.filter(adornment => adornment.isVisible).map(adornment => adornment.type)
    });
  }

  // Walk down from the top collection, so each case can take its parent's values.
  const { collections } = await get(`dataContext[${dataContext}]`);
  let rows = new Map<number, Record<string, unknown>>();
  for (const collection of collections) {
    const { cases } = await get(`dataContext[${dataContext}].collection[${collection.name}].allCases`);
    rows = new Map(cases.map(({ case: c }: any) => [c.id, { ...rows.get(c.parent), ...c.values }]));
  }
  const childmost = Array.from(rows.values());

  const attributes: AttributeState[] = collections.flatMap((collection: any) =>
    collection.attrs.map(({ name }: any) => ({
      name,
      collection: collection.name,
      values: childmost.map(row => String(row[name] ?? ""))
    })));

  return { graphs, attributes };
}
