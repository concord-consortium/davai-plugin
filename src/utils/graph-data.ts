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
}

export interface ICategoryCount { name: string; count: number }
export interface IRangeCount { from: number; to: number; count: number }

export interface IGraphAxis {
  attribute: string;
  type: AttributeKind;
  unit?: string;
  missing: number;
  min?: number;
  max?: number;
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
  cells?: Array<{ x: string; y: string; count: number }>;
  gridBins?: Array<{ xFrom: number; xTo: number; yFrom: number; yTo: number; count: number }>;
  rangeRule?: string;
  adornments: IAdornmentData[];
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

const rangeIndex = (value: number, min: number, max: number, binCount: number) =>
  max === min ? 0 : Math.min(binCount - 1, Math.floor(((value - min) / (max - min)) * binCount));

const rangeBounds = (min: number, max: number, binCount: number) => {
  if (max === min) return [{ from: min, to: max }];
  const width = (max - min) / binCount;
  return Array.from({ length: binCount }, (_, i) => ({
    from: min + i * width,
    to: i === binCount - 1 ? max : min + (i + 1) * width,
  }));
};

const countByRange = (values: number[], min: number, max: number, binCount: number): IRangeCount[] => {
  const bins = rangeBounds(min, max, binCount).map((b) => ({ ...b, count: 0 }));
  for (const v of values) bins[rangeIndex(v, min, max, binCount)].count++;
  return bins;
};

export const buildGraphData = (input: IGraphDataInput): IGraphData => {
  const graphType = classifyGraph(input);
  const plotted = kAxisKeys.filter((key) => input[key]);

  // Resolve each case to its usable values; a case is drawn only if every plotted axis has one.
  const resolved = input.cases.map((c) => {
    const point: IGraphPoint = {};
    for (const key of plotted) point[key] = usableValue(input[key]!, c[key]);
    return point;
  });
  const drawn = resolved.filter((p) => plotted.every((key) => p[key] !== undefined));

  const categoryNames: Partial<Record<AxisKey, string[]>> = {};
  const axes: IGraphData["axes"] = { x: null, y: null };
  for (const key of plotted) {
    const axisInput = input[key]!;
    const axis: IGraphAxis = {
      attribute: axisInput.attribute,
      type: axisInput.type,
      missing: resolved.filter((p) => p[key] === undefined).length,
    };
    if (axisInput.unit) axis.unit = axisInput.unit;
    const values = drawn.map((p) => p[key]!);
    if (axisInput.type === "numerical") {
      if (values.length > 0) {
        axis.min = (values as number[]).reduce((a, b) => Math.min(a, b));
        axis.max = (values as number[]).reduce((a, b) => Math.max(a, b));
      }
    } else if (axisInput.type === "categorical") {
      // Listed categories with no drawn points are kept, since the axis still shows them.
      const order = axisInput.categoryOrder ?? [];
      const names = Array.from(new Set([...order, ...orderCategories(values as string[], order)]));
      categoryNames[key] = names;
      axis.categories = names.map((name) => ({ name, count: values.filter((v) => v === name).length }));
    }
    axes[key] = axis;
  }

  const data: IGraphData = {
    graphType, caseCount: drawn.length, caseWord: input.caseWord, axes, adornments: input.adornments,
  };
  if (graphType === "other") return data;

  const numericKeys = plotted.filter((key) => input[key]!.type === "numerical");
  const categoryKey = plotted.find((key) => input[key]!.type === "categorical");
  const compare = (a: PointValue | undefined, b: PointValue | undefined, key: AxisKey) =>
    typeof a === "number" && typeof b === "number"
      ? a - b
      : categoryNames[key]!.indexOf(a as string) - categoryNames[key]!.indexOf(b as string);

  if (graphType === "categorical") {
    data.cells = categoryNames.x!.flatMap((x) => categoryNames.y!.map((y) => ({
      x, y, count: drawn.filter((p) => p.x === x && p.y === y).length,
    })));
    return data;
  }

  if (drawn.length <= POINT_CEILING) {
    // Groups first for a split dot plot, so each group's values read in order.
    const sortKeys: AxisKey[] = graphType === "splitDotPlot" ? [categoryKey!, numericKeys[0]] : plotted;
    data.points = [...drawn].sort((a, b) =>
      sortKeys.reduce((result, key) => result || compare(a[key], b[key], key), 0));
    return data;
  }

  data.rangeRule = RANGE_RULE;
  if (graphType === "dotPlot") {
    const axis = axes[numericKeys[0]]!;
    data.bins = countByRange(drawn.map((p) => p[numericKeys[0]] as number), axis.min!, axis.max!, NUMERIC_BIN_COUNT);
  } else if (graphType === "splitDotPlot") {
    const axis = axes[numericKeys[0]]!;
    data.groupBins = categoryNames[categoryKey!]!.map((category) => ({
      category,
      bins: countByRange(
        drawn.filter((p) => p[categoryKey!] === category).map((p) => p[numericKeys[0]] as number),
        axis.min!, axis.max!, NUMERIC_BIN_COUNT),
    }));
  } else {
    const xAxis = axes.x!, yAxis = axes.y!;
    const xRanges = rangeBounds(xAxis.min!, xAxis.max!, SCATTER_GRID_SIZE);
    const yRanges = rangeBounds(yAxis.min!, yAxis.max!, SCATTER_GRID_SIZE);
    const counts = new Map<string, number>();
    for (const p of drawn) {
      const xi = rangeIndex(p.x as number, xAxis.min!, xAxis.max!, SCATTER_GRID_SIZE);
      const yi = rangeIndex(p.y as number, yAxis.min!, yAxis.max!, SCATTER_GRID_SIZE);
      counts.set(`${xi},${yi}`, (counts.get(`${xi},${yi}`) ?? 0) + 1);
    }
    data.gridBins = xRanges.flatMap((xr, xi) => yRanges.flatMap((yr, yi) => {
      const count = counts.get(`${xi},${yi}`);
      return count ? [{ xFrom: xr.from, xTo: xr.to, yFrom: yr.from, yTo: yr.to, count }] : [];
    }));
  }
  return data;
};
