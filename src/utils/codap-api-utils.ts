import { codapInterface, IResult, getListOfDataContexts, getDataContext } from "@concord-consortium/codap-plugin-api";
import { CodapItem, CodapItemValues, ICODAPComponentListItem } from "../types";
import { ICODAPGraphModel } from "../models/codap-graph-model";
import { AttributeKind, IDatasetSummary, inferAttributeKind, summarizeDataset } from "./dataset-summary";
import { buildGraphData, IGraphAxisInput, IGraphData, IGraphDataError } from "./graph-data";

export const adornmentTypesOfInterest = ["Mean", "Median", "Standard Deviation", "LSRL"] as const;
export type AdornmentType = typeof adornmentTypesOfInterest[number];

export interface IAdornmentData {
  intercept?: number;
  isVisible: boolean;
  max?: number;
  mean?: number;
  min?: number;
  rSquared?: number;
  slope?: number;
  type: AdornmentType;
  value?: number;
}

export interface ISelectionListItem {
  caseID: number;
  collectionID: number;
  collectionName: string;
}

export const getGraphComponents = async () => {
  const response = await codapInterface.sendRequest({ action: "get", resource: "componentList" }) as IResult;
  return response.values.filter((c: any) => c.type === "graph");
};

export const getGraphDetails = async () => {
  const graphs = await getGraphComponents();
  return Promise.all(graphs.map((g: ICODAPComponentListItem) => getGraphByID(`${g.id}`)));
};

export const getGraphByID = async (id: string) => {
  const response = await codapInterface.sendRequest({ action: "get", resource: `component[${id}]` }) as IResult;
  return response.values;
};

export const getTrimmedGraphDetails = async () => {
  const graphs = await getGraphDetails();
  return graphs.map((graph: ICODAPGraphModel) => {
    return trimGraphDetails(graph);
  });
};

// we use this to remove properties that the LLM doesn't need to know about
// in order to reduce the size of the prompt
export const trimGraphDetails = (graph: ICODAPGraphModel) => {
  const {
    backgroundColor,
    dimensions,
    enableNumberToggle,
    numberToggleLastMode,
    pointColor,
    pointSize,
    position,
    showConnectingLines,
    showMeasuresForSelection,
    strokeColor,
    strokeSameAsFill,
    transparent,
    ...trimmedGraph
  } = graph;

  return trimmedGraph;
};

export const trimDataset = (dataset: any): any => {
  const newDataset = structuredClone(dataset);
  const removeCategoryMap = (collection: Record<string, any>) => {
    for (const attr of collection.attrs) {
      if (attr._categoryMap) {
        delete attr._categoryMap;
      }
    }
  };

  // Handle case where `collections` is on the root object
  if (Array.isArray(newDataset.collections)) {
    for (const collection of newDataset.collections) {
      if (!Array.isArray(collection.attrs)) continue;

      removeCategoryMap(collection);
    }
  }

  // Handle case where `collections` is nested under context keys
  for (const contextKey of Object.keys(newDataset)) {
    const context = newDataset[contextKey];
    const collections = context?.collections;
    if (!Array.isArray(collections)) continue;

    for (const collection of collections) {
      if (!Array.isArray(collection.attrs)) continue;

      removeCategoryMap(collection);
    }
  }

  return newDataset;
};

export const findAttributeCollectionInfo = (dataContext: any, attributeName: string) => {
  if (!dataContext.collections || !Array.isArray(dataContext.collections)) {
    return null;
  }

  let collectionIndex = -1;
  let collection: any = null;
  for (let index = 0; index < dataContext.collections.length; index++) {
    const _collection = dataContext.collections[index];
    for (const attr of _collection.attrs) {
      if (attr.name === attributeName) {
        collection = _collection;
        collectionIndex = index;
        break;
      }
    }
    if (collection) {
      break;
    }
  }

  if (collectionIndex === -1) {
    return null;
  }

  return { attributeName, collectionName: collection.name, collectionIndex, collection };
};

export const getAllCollectionCases = async (dataContextName: string, collectionName: string) => {
  const collectionResource = `dataContext[${dataContextName}].collection[${collectionName}]`;
  const allCasesResult = await codapInterface.sendRequest({
    action: "get",
    resource: `${collectionResource}.allCases`
  }) as IResult;
  if (!allCasesResult.success) {
    console.warn("Failed to get all cases for collection:", collectionResource);
    return [];
  }

  return allCasesResult.values.cases;
};

export const getCollectionItemsForAttribute = async (
  dataContext: any,
  attributeName: string
) => {
  const collectionInfo = findAttributeCollectionInfo(dataContext, attributeName);

  if (!collectionInfo) {
    return [];
  }

  const cases = await getAllCollectionCases(dataContext.name, collectionInfo.collectionName);
  const items: CodapItem[] = [];
  for (const caseItem of cases) {
    const c = caseItem.case;
    items.push({ id: String(c.id),
      values: {
        [attributeName]: c.values[attributeName]
      }
    });
  }

  return items;
};

/**
 * Fetch items for two attributes that may be in different collections within a data context.
 * It will return items for each case in the most nested collection with only the two
 * specified attributes.
 * Note the item ids will not be the real CODAP item ids, instead they are paths formed from
 * the case ids in each collection separated by slashes.
 *
 * @param dataContext
 * @param attribute1Name
 * @param attribute2Name
 * @returns
 */
export const getCollectionItemsForAttributePair = async (
  dataContext: any,
  attribute1Name: string,
  attribute2Name: string
) => {
  if (!dataContext.collections || !Array.isArray(dataContext.collections)) {
    return [];
  }

  // Find collections for the attributes
  let collectionInfo1 = findAttributeCollectionInfo(dataContext, attribute1Name);
  let collectionInfo2 = findAttributeCollectionInfo(dataContext, attribute2Name);

  if (!collectionInfo1 || !collectionInfo2) {
    return [];
  }
  const leastNested = collectionInfo1.collectionIndex < collectionInfo2.collectionIndex ? collectionInfo1 : collectionInfo2;
  const numCollectionsToTraverse = Math.abs(collectionInfo1.collectionIndex - collectionInfo2.collectionIndex) + 1;

  // Get all cases from the least nested down to the most nested collection.
  // And combine the attribute values from the 2 attributes we are interested in.
  let lastCollectionItems: Record<number, CodapItem> | null = null;
  for (let i = 0; i < numCollectionsToTraverse; i++) {
    const index = leastNested.collectionIndex + i;

    const cases = await getAllCollectionCases(dataContext.name, dataContext.collections[index].name);

    const currentCollection: Record<number, CodapItem> = {};
    for (const caseItem of cases) {
      const c = caseItem.case;
      const caseValues: CodapItemValues = {};
      let itemParentID = "";
      if (lastCollectionItems) {
        // Copy parent attribute values into this item
        Object.assign(caseValues, lastCollectionItems[c.parent].values);
        // Make a path out of the case ids to form the item id
        itemParentID = String(lastCollectionItems[c.parent].id) + "/";
      }
      if (collectionInfo1.collectionIndex === index) {
        caseValues[collectionInfo1.attributeName] = c.values[collectionInfo1.attributeName];
      }
      if (collectionInfo2.collectionIndex === index) {
        caseValues[collectionInfo2.attributeName] = c.values[collectionInfo2.attributeName];
      }
      currentCollection[c.id] = { id: itemParentID + String(c.id), values: caseValues };
    }
    lastCollectionItems = currentCollection;
  }

  // At this point lastCollection should have all of the attribute values and cases that we need
  // We convert it to an array so it matches the value of `getAllItems.values()`
  return lastCollectionItems ? Object.values(lastCollectionItems) : [];
};

export const getDataContexts = async () => {
  const contexts = await getListOfDataContexts();
  const contextsDetails: Record<string, any> = {};
  for (const ctx of contexts.values) {
    const { name } = ctx;
    const ctxDetails = await getDataContext(name);
    const trimmedCtxDetails = trimDataset(ctxDetails.values);
    contextsDetails[name] = trimmedCtxDetails;
  }
  return contextsDetails;
};

export const sendCODAPRequest = async (request: any) => {
  const response = await codapInterface.sendRequest(request);
  return response;
};

export const getSelectionList = async (dataContextName: string): Promise<ISelectionListItem[]> => {
  const response = await codapInterface.sendRequest({
    action: "get",
    resource: `dataContext[${dataContextName}].selectionList`
  }) as IResult;

  if (!response.success || !Array.isArray(response.values)) {
    return [];
  }

  return response.values;
};

// `complete` is false when CODAP could not list the graph's adornments or return one of
// them, so a caller can tell "none" from "unknown".
export const readGraphAdornments = async (
  graphId: number
): Promise<{ adornments: IAdornmentData[]; complete: boolean }> => {
  try {
    const listResponse = await codapInterface.sendRequest({
      action: "get",
      resource: `component[${graphId}].adornmentList`
    }) as IResult;

    if (!listResponse.success || !Array.isArray(listResponse.values)) {
      return { adornments: [], complete: false };
    }

    const visibleAdornments = listResponse.values.filter(
      (a: any) => a.isVisible && adornmentTypesOfInterest.includes(a.type)
    );

    const results: IAdornmentData[] = [];
    // A visible adornment of a kind that isn't read (a movable value, say) is on the graph
    // all the same, so the result is not the whole picture.
    let complete = !listResponse.values.some(
      (a: any) => a.isVisible && !adornmentTypesOfInterest.includes(a.type)
    );
    for (const adornment of visibleAdornments) {
      try {
        const detailResponse = await codapInterface.sendRequest({
          action: "get",
          resource: `component[${graphId}].adornment[${adornment.type}]`
        }) as IResult;

        if (!detailResponse.success || !detailResponse.values?.data?.[0]) {
          complete = false;
          continue;
        }

        const data = detailResponse.values.data[0];

        switch (adornment.type) {
          case "Mean":
            results.push({
              type: "Mean",
              isVisible: true,
              value: data.mean
            });
            break;
          case "Median":
            results.push({
              type: "Median",
              isVisible: true,
              value: data.median
            });
            break;
          case "Standard Deviation":
            results.push({
              type: "Standard Deviation",
              isVisible: true,
              min: data.min,
              max: data.max,
              mean: data.mean
            });
            break;
          case "LSRL":
            results.push({
              type: "LSRL",
              isVisible: true,
              slope: data.slope,
              intercept: data.intercept,
              rSquared: data.rSquared
            });
            break;
        }
      } catch (err) {
        console.warn(`Failed to get adornment data for ${adornment.type}:`, err);
        complete = false;
      }
    }

    return { adornments: results, complete };
  } catch (err) {
    console.warn("Failed to get graph adornments:", err);
    return { adornments: [], complete: false };
  }
};

export const getGraphAdornments = async (graphId: number): Promise<IAdornmentData[]> =>
  (await readGraphAdornments(graphId)).adornments;

// CODAP plot types that have a description template. A histogram, bar chart, binned plot or
// line plot on the same attributes is described without one.
export const TEMPLATED_PLOT_TYPES = ["dotPlot", "dotChart", "scatterPlot"];

const getOrThrow = async (resource: string) => {
  const response = await codapInterface.sendRequest({ action: "get", resource }) as IResult;
  if (!response?.success) throw new Error(`CODAP request failed: ${resource}`);
  return response.values;
};

// Unlike getAllCollectionCases, a failed request throws: describing a dataset or graph from
// an empty list would report a confident count of zero. CODAP leaves set-aside cases out.
export const getCollectionCasesStrict = async (dataContextName: string, collectionName: string) => {
  const resource = `dataContext[${dataContextName}].collection[${collectionName}].allCases`;
  const values = await getOrThrow(resource);
  if (!Array.isArray(values?.cases)) throw new Error(`CODAP request failed: ${resource}`);
  return values.cases as any[];
};

const getDataContextStrict = async (dataContextName: string) => {
  const response = await codapInterface.sendRequest({
    action: "get", resource: `dataContext[${dataContextName}]`
  }) as IResult;
  if (!response?.success || !Array.isArray(response.values?.collections)) {
    throw new Error(`Data context not found: ${dataContextName}`);
  }
  return response.values;
};

export const getDatasetSummary = async (dataContextName: string): Promise<IDatasetSummary> => {
  const dataContext = await getDataContextStrict(dataContextName);
  const collections = [];
  for (const collection of dataContext.collections) {
    const cases = await getCollectionCasesStrict(dataContext.name, collection.name);
    collections.push({
      name: collection.name,
      attrs: (collection.attrs ?? []).map((attr: any) => ({
        name: attr.name,
        type: attr.type,
        unit: attr.unit,
        description: attr.description,
        hidden: attr.hidden,
        categoryOrder: attr._categoryMap?.__order,
      })),
      cases: cases.map((c: any) => c.case?.values ?? {}),
    });
  }
  return summarizeDataset({ name: dataContext.name, title: dataContext.title, collections });
};

interface IPlottedCase { ids: number[]; values: Record<string, unknown> }

// The data DAVAI describes a graph from. Never rejects: when anything about the graph or
// the cases it shows can't be determined, it says so instead of giving numbers.
export const getGraphData = async (graphID: string): Promise<IGraphData | IGraphDataError> => {
  try {
    const graph = await getOrThrow(`component[${graphID}]`);
    const dataContext = await getDataContextStrict(graph.dataContext);

    const axisNames = { x: graph.xAttributeName as string | undefined, y: graph.yAttributeName as string | undefined };
    const plottedNames = [axisNames.x, axisNames.y].filter((n): n is string => !!n);
    const infos = plottedNames.map((name) => {
      const info = findAttributeCollectionInfo(dataContext, name);
      if (!info) throw new Error(`Attribute not found: ${name}`);
      return info;
    });
    const deepest = infos.reduce((max, info) => Math.max(max, info.collectionIndex), 0);

    // Walk from the top collection down to the deepest one holding a plotted attribute. Each
    // case carries its ancestors' ids, so hiding or selecting a parent applies to its children.
    let level = new Map<number, IPlottedCase>();
    for (let index = 0; index <= deepest; index++) {
      const collection = dataContext.collections[index];
      const cases = await getCollectionCasesStrict(dataContext.name, collection.name);
      const next = new Map<number, IPlottedCase>();
      for (const { case: c } of cases) {
        const parent = c.parent != null ? level.get(c.parent) : undefined;
        const values: Record<string, unknown> = { ...parent?.values };
        for (const info of infos) {
          if (info.collectionIndex === index) values[info.attributeName] = c.values?.[info.attributeName];
        }
        next.set(c.id, { ids: [...(parent?.ids ?? []), c.id], values });
      }
      level = next;
    }
    let shown = Array.from(level.values());

    const hidden = new Set<number>(graph.hiddenCases ?? []);
    if (hidden.size > 0) shown = shown.filter((c) => !c.ids.some((id) => hidden.has(id)));

    if (graph.displayOnlySelectedCases) {
      const selection = await getOrThrow(`dataContext[${dataContext.name}].selectionList`);
      const selected = new Set<number>((selection as ISelectionListItem[]).map((item) => item.caseID));
      shown = shown.filter((c) => c.ids.some((id) => selected.has(id)));
    }

    const filterFormula = typeof graph.filterFormula === "string" ? graph.filterFormula.trim() : "";
    if (filterFormula) {
      const collectionName = dataContext.collections[deepest].name;
      const matches = await getOrThrow(
        `dataContext[${dataContext.name}].collection[${collectionName}].caseFormulaSearch[${filterFormula}]`);
      const matching = new Set<number>((matches as any[]).map((c) => c.id));
      shown = shown.filter((c) => matching.has(c.ids[c.ids.length - 1]));
    }

    // CODAP reports the x axis's type but never the y axis's, and attribute types are usually
    // null, so values alone can't tell a numeric attribute from one the student has set to
    // "Treat as Categorical". The plot type settles it: a scatterplot has two numerical axes,
    // a dot chart only categorical ones, and a dot plot is numerical on its primary axis.
    const kindFromPlot = (axisKey: "x" | "y"): AttributeKind | undefined => {
      if (graph.plotType === "scatterPlot") return "numerical";
      if (graph.plotType === "dotChart") return "categorical";
      if (graph.plotType === "dotPlot" && (graph.primaryAxis === "x" || graph.primaryAxis === "y")) {
        return graph.primaryAxis === axisKey ? "numerical" : "categorical";
      }
      return undefined;
    };

    const axisInput = (axisKey: "x" | "y", graphType: unknown): IGraphAxisInput | null => {
      const name = axisNames[axisKey];
      if (!name) return null;
      const attr = infos.find((info) => info.attributeName === name)
        ?.collection.attrs.find((a: any) => a.name === name);
      const values = shown.map((c) => c.values[name]);
      const fromValues = inferAttributeKind(attr?.type, values);
      // What the graph says comes first. The one exception: dates plotted on a scale have
      // no template, so the plot type mustn't relabel them as numbers.
      const fromPlot = graphType === "categorical" ? "categorical" : kindFromPlot(axisKey);
      const type = fromPlot === "categorical" ? fromPlot
        : fromValues === "date" ? fromValues
        : fromPlot ?? inferAttributeKind(typeof graphType === "string" ? graphType : attr?.type, values);
      const axis: IGraphAxisInput = { attribute: name, type };
      if (attr?.unit) axis.unit = attr.unit;
      if (attr?._categoryMap?.__order) axis.categoryOrder = attr._categoryMap.__order;
      return axis;
    };

    const adornmentResult = await readGraphAdornments(Number(graphID));
    const extraY = (graph.yAttributeNames?.length ?? 0) > 1 || !!graph.y2AttributeName;
    const deepestCollection = dataContext.collections[deepest];
    return buildGraphData({
      isDefaultPlot: TEMPLATED_PLOT_TYPES.includes(graph.plotType) && graph.pointsAreFusedIntoBars !== true && !extraY,
      hasLegendOrSplit: !!(graph.legendAttributeName || graph.topSplitAttributeName || graph.rightSplitAttributeName),
      x: axisInput("x", graph.xAttributeType),
      y: axisInput("y", graph.yAttributeType),
      caseWord: String(deepestCollection.title || deepestCollection.name).toLowerCase(),
      cases: shown.map((c) => ({
        ...(axisNames.x ? { x: c.values[axisNames.x] } : {}),
        ...(axisNames.y ? { y: c.values[axisNames.y] } : {}),
      })),
      adornments: adornmentResult.adornments,
      adornmentsUnreadable: !adornmentResult.complete,
    });
  } catch (err) {
    console.error("Failed to get graph data:", err);
    return { error: "graph data unavailable" };
  }
};
