// Builds the data DAVAI describes a graph from: only the attributes plotted on that graph,
// and only the cases the graph shows. Pure functions; the caller fetches from CODAP.

import type { IAdornmentData } from "./codap-api-utils";
import { AttributeKind, isMissing, orderCategories, toNumber } from "./dataset-summary";

// At or below this many drawn points every point is sent; above it, counts by value range.
export const POINT_CEILING = 500;
export const NUMERIC_BIN_COUNT = 20;
export const SCATTER_GRID_SIZE = 10;
export const RANGE_RULE =
  "Each range includes its lower value and excludes its upper value, except the last range, which includes both.";

export const ADORNMENT_VALUES_UNAVAILABLE =
  "Each group has its own value for these annotations, and the values are not available. " +
  "Say which annotations are shown, and that you can't give their exact values.";

export const ADORNMENTS_UNREADABLE =
  "The annotations on this graph could not be read. Describe any you can see in the image, " +
  "and say that you can't give their exact values.";

export type GraphKind = "dotPlot" | "splitDotPlot" | "categorical" | "scatterPlot" | "other";

export interface IGraphAxisInput {
  attribute: string;
  type: AttributeKind;
  unit?: string;
  // The order categories appear along the axis, when known.
  categoryOrder?: string[];
}

export interface IGraphDataInput {
  // False for a histogram, bar chart, binned plot or line plot.
  isDefaultPlot: boolean;
  hasLegendOrSplit: boolean;
  x: IGraphAxisInput | null;
  y: IGraphAxisInput | null;
  caseWord: string;
  // Only the cases the graph shows, with only the plotted attributes' values.
  cases: Array<{ x?: unknown; y?: unknown }>;
  adornments: IAdornmentData[];
  // True when CODAP could not say which annotations the graph has.
  adornmentsUnreadable?: boolean;
}

export interface ICategoryCount { name: string; count: number }
export interface IRangeCount { from: number; to: number; count: number }

export interface IGraphAxis {
  attribute: string;
  type: AttributeKind;
  unit?: string;
  missing: number;
  // The lowest and highest plotted values, not the ends of the axis.
  dataMin?: number;
  dataMax?: number;
  categories?: ICategoryCount[];
}

type PointValue = number | string;
export interface IGraphPoint { x?: PointValue; y?: PointValue }

export interface IGraphData {
  graphType: GraphKind;
  // The data points drawn: shown cases with a usable value on every plotted axis.
  caseCount: number;
  caseWord: string;
  axes: { x: IGraphAxis | null; y: IGraphAxis | null };
  points?: IGraphPoint[];
  bins?: IRangeCount[];
  groupBins?: Array<{ category: string; bins: IRangeCount[] }>;
  // Two categorical axes: the cells that hold data points, in axis order. A graph can have
  // far more cells than points, so empty cells are counted, not listed.
  cells?: Array<{ x: string; y: string; count: number }>;
  cellCount?: number;
  emptyCellCount?: number;
  // Present when there are more occupied cells than can be listed; the ones listed are
  // those with the most data points.
  cellsNotListed?: number;
  gridBins?: Array<{ xFrom: number; xTo: number; yFrom: number; yTo: number; count: number }>;
  rangeRule?: string;
  adornments: IAdornmentData[];
  adornmentNote?: string;
}

export interface IGraphDataError { error: "graph data unavailable" }

type AxisKey = "x" | "y";
const kAxisKeys: AxisKey[] = ["x", "y"];

export const classifyGraph = (input: IGraphDataInput): GraphKind => {
  if (!input.isDefaultPlot || input.hasLegendOrSplit) return "other";
  const kinds = [input.x?.type, input.y?.type];
  const count = (kind: AttributeKind) => kinds.filter((k) => k === kind).length;
  const plotted = kinds.filter(Boolean).length;
  if (count("numerical") === 2) return "scatterPlot";
  if (count("categorical") === 2) return "categorical";
  if (count("numerical") === 1 && count("categorical") === 1) return "splitDotPlot";
  if (count("numerical") === 1 && plotted === 1) return "dotPlot";
  return "other";
};

// The value a case contributes on an axis, or undefined if it has none that can be drawn.
const usableValue = (axis: IGraphAxisInput, raw: unknown): PointValue | undefined => {
  if (axis.type === "numerical") return toNumber(raw);
  return isMissing(raw) ? undefined : String(raw);
};

// Boundaries are computed, not data, so floating-point noise (14.549999999999999) is
// trimmed from them: each keeps six more decimal places than the width of a range needs.
// Each value is then placed by comparing it with those same boundaries, which keeps the
// counts true to RANGE_RULE.
const kExtraBoundaryDecimals = 6;

const rangeBounds = (min: number, max: number, binCount: number) => {
  if (max === min) return [{ from: min, to: max }];
  const width = (max - min) / binCount;
  const decimals = Math.min(15, Math.max(0, kExtraBoundaryDecimals - Math.floor(Math.log10(width))));
  const edges = [min];
  for (let i = 1; i < binCount; i++) {
    const rounded = Number((min + i * width).toFixed(decimals));
    // Rounding must never reorder boundaries or push one outside the data's range.
    edges.push(Math.min(max, Math.max(edges[i - 1], rounded)));
  }
  edges.push(max);
  return Array.from({ length: binCount }, (_, i) => ({ from: edges[i], to: edges[i + 1] }));
};

const rangeIndex = (value: number, bounds: Array<{ from: number; to: number }>) => {
  const index = bounds.findIndex((b) => value < b.to);
  return index === -1 ? bounds.length - 1 : index;
};

const countByRange = (values: number[], min: number, max: number, binCount: number): IRangeCount[] => {
  const bins = rangeBounds(min, max, binCount).map((b) => ({ ...b, count: 0 }));
  for (const v of values) bins[rangeIndex(v, bins)].count++;
  return bins;
};

interface IPlottedAxis { key: AxisKey; input: IGraphAxisInput }

const numericRange = (values: PointValue[]) => {
  const numbers = values.filter((v): v is number => typeof v === "number");
  return numbers.length === 0 ? undefined : {
    values: numbers,
    min: numbers.reduce((a, b) => Math.min(a, b)),
    max: numbers.reduce((a, b) => Math.max(a, b)),
  };
};

export const buildGraphData = (input: IGraphDataInput): IGraphData => {
  const graphType = classifyGraph(input);
  const plotted: IPlottedAxis[] = [];
  for (const key of kAxisKeys) {
    const axisInput = input[key];
    if (axisInput) plotted.push({ key, input: axisInput });
  }

  // Resolve each case to its usable values; a case is drawn only if every plotted axis has one.
  const resolved = input.cases.map((c) => {
    const point: IGraphPoint = {};
    for (const axis of plotted) point[axis.key] = usableValue(axis.input, c[axis.key]);
    return point;
  });
  const drawn = resolved.filter((p) => plotted.every((axis) => p[axis.key] !== undefined));
  const drawnValues = (key: AxisKey) => drawn.map((p) => p[key]).filter((v): v is PointValue => v !== undefined);

  const categoryNames: Record<AxisKey, string[]> = { x: [], y: [] };
  const axes: IGraphData["axes"] = { x: null, y: null };
  for (const { key, input: axisInput } of plotted) {
    const axis: IGraphAxis = {
      attribute: axisInput.attribute,
      type: axisInput.type,
      missing: resolved.filter((p) => p[key] === undefined).length,
    };
    if (axisInput.unit) axis.unit = axisInput.unit;
    const values = drawnValues(key);
    if (axisInput.type === "numerical") {
      const axisRange = numericRange(values);
      if (axisRange) {
        axis.dataMin = axisRange.min;
        axis.dataMax = axisRange.max;
      }
    } else if (axisInput.type === "categorical") {
      // A group is on the graph when some shown case has that category, even if none of
      // those cases can be drawn. CODAP's list covers the whole dataset, so categories whose
      // cases are all hidden on this graph are left out.
      const shownCategories = resolved.map((p) => p[key]).filter((v): v is string => typeof v === "string");
      const names = orderCategories(shownCategories, axisInput.categoryOrder);
      categoryNames[key] = names;
      const counts = new Map<string, number>();
      for (const v of values) counts.set(String(v), (counts.get(String(v)) ?? 0) + 1);
      axis.categories = names.map((name) => ({ name, count: counts.get(name) ?? 0 }));
    }
    axes[key] = axis;
  }

  const data: IGraphData = {
    graphType, caseCount: drawn.length, caseWord: input.caseWord, axes, adornments: input.adornments,
  };
  if ((graphType === "splitDotPlot" || input.hasLegendOrSplit) && input.adornments.length > 0) {
    // CODAP computes an annotation per group or panel, but only one value is read, and it
    // isn't labelled with its group. Naming the annotations without values is safer than
    // letting one group's mean stand for all of them.
    data.adornments = input.adornments.map(({ type, isVisible }) => ({ type, isVisible }));
    data.adornmentNote = ADORNMENT_VALUES_UNAVAILABLE;
  }
  if (input.adornmentsUnreadable) data.adornmentNote = ADORNMENTS_UNREADABLE;
  if (graphType === "other") return data;

  if (graphType === "categorical") {
    const xIndex = new Map(categoryNames.x.map((name, i) => [name, i]));
    const yIndex = new Map(categoryNames.y.map((name, i) => [name, i]));
    const occupied = new Map<string, { x: string; y: string; count: number }>();
    for (const p of drawn) {
      const key = `${xIndex.get(String(p.x))},${yIndex.get(String(p.y))}`;
      const cell = occupied.get(key);
      if (cell) cell.count++;
      else occupied.set(key, { x: String(p.x), y: String(p.y), count: 1 });
    }
    const inAxisOrder = (a: { x: string; y: string }, b: { x: string; y: string }) =>
      (xIndex.get(a.x) ?? 0) - (xIndex.get(b.x) ?? 0) || (yIndex.get(a.y) ?? 0) - (yIndex.get(b.y) ?? 0);
    let cells = Array.from(occupied.values());
    data.cellCount = categoryNames.x.length * categoryNames.y.length;
    data.emptyCellCount = data.cellCount - cells.length;
    if (cells.length > POINT_CEILING) {
      data.cellsNotListed = cells.length - POINT_CEILING;
      cells = cells.sort((a, b) => b.count - a.count || inAxisOrder(a, b)).slice(0, POINT_CEILING);
    }
    data.cells = cells.sort(inAxisOrder);
    return data;
  }

  const numericKeys = plotted.filter((axis) => axis.input.type === "numerical").map((axis) => axis.key);
  const categoryKey = plotted.find((axis) => axis.input.type === "categorical")?.key;

  if (drawn.length <= POINT_CEILING) {
    const compare = (a: PointValue | undefined, b: PointValue | undefined, key: AxisKey) =>
      typeof a === "number" && typeof b === "number"
        ? a - b
        : categoryNames[key].indexOf(String(a)) - categoryNames[key].indexOf(String(b));
    // Groups first for a split dot plot, so each group's values read in order.
    const sortKeys = categoryKey ? [categoryKey, ...numericKeys] : plotted.map((axis) => axis.key);
    data.points = [...drawn].sort((a, b) =>
      sortKeys.reduce((result, key) => result || compare(a[key], b[key], key), 0));
    return data;
  }

  data.rangeRule = RANGE_RULE;
  if (graphType === "scatterPlot") {
    const xRange = numericRange(drawnValues("x"));
    const yRange = numericRange(drawnValues("y"));
    if (!xRange || !yRange) return data;
    const xRanges = rangeBounds(xRange.min, xRange.max, SCATTER_GRID_SIZE);
    const yRanges = rangeBounds(yRange.min, yRange.max, SCATTER_GRID_SIZE);
    const counts = new Map<string, number>();
    for (const p of drawn) {
      if (typeof p.x !== "number" || typeof p.y !== "number") continue;
      const cell = `${rangeIndex(p.x, xRanges)},${rangeIndex(p.y, yRanges)}`;
      counts.set(cell, (counts.get(cell) ?? 0) + 1);
    }
    data.gridBins = xRanges.flatMap((xr, xi) => yRanges.flatMap((yr, yi) => {
      const count = counts.get(`${xi},${yi}`);
      return count ? [{ xFrom: xr.from, xTo: xr.to, yFrom: yr.from, yTo: yr.to, count }] : [];
    }));
    return data;
  }

  const numericKey = numericKeys[0];
  const range = numericRange(drawnValues(numericKey));
  if (!range) return data;
  if (graphType === "dotPlot") {
    data.bins = countByRange(range.values, range.min, range.max, NUMERIC_BIN_COUNT);
  } else if (categoryKey) {
    data.groupBins = categoryNames[categoryKey].map((category) => ({
      category,
      bins: countByRange(
        drawn.filter((p) => p[categoryKey] === category)
          .map((p) => p[numericKey]).filter((v): v is number => typeof v === "number"),
        range.min, range.max, NUMERIC_BIN_COUNT),
    }));
  }
  return data;
};
