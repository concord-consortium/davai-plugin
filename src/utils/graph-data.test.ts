import { AttributeKind } from "./dataset-summary";
import {
  ADORNMENT_VALUES_UNAVAILABLE, ADORNMENTS_UNREADABLE, buildGraphData, classifyGraph, IGraphDataInput, POINT_CEILING, RANGE_RULE
} from "./graph-data";

const axis = (attribute: string, type: AttributeKind, extra: Record<string, unknown> = {}) =>
  ({ attribute, type, ...extra });

const input = (overrides: Partial<IGraphDataInput>): IGraphDataInput => ({
  isDefaultPlot: true,
  hasLegendOrSplit: false,
  x: null,
  y: null,
  caseWord: "mammals",
  cases: [],
  adornments: [],
  ...overrides,
});

const num = axis("LifeSpan", "numerical", { unit: "years" });
const num2 = axis("Mass", "numerical");
const cat = axis("Diet", "categorical");
const cat2 = axis("Habitat", "categorical");

describe("classifyGraph", () => {
  it.each([
    ["dotPlot", { x: num }],
    ["dotPlot", { y: num }],
    ["splitDotPlot", { x: num, y: cat }],
    ["splitDotPlot", { x: cat, y: num }],
    ["categorical", { x: cat, y: cat2 }],
    ["scatterPlot", { x: num, y: num2 }],
  ])("classifies a %s", (kind, axes) => {
    expect(classifyGraph(input(axes))).toBe(kind);
  });

  it.each([
    ["a legend or split", { x: num, hasLegendOrSplit: true }],
    ["a non-default plot", { x: num, isDefaultPlot: false }],
    ["a date axis", { x: axis("Born", "date") }],
    ["a lone categorical axis", { x: cat }],
    ["no axes", {}],
  ])("classifies %s as other", (_name, overrides) => {
    expect(classifyGraph(input(overrides))).toBe("other");
  });
});

describe("buildGraphData: dot plot", () => {
  it("sends every point sorted, with range and missing count", () => {
    const data = buildGraphData(input({ x: num, cases: [{ x: 25 }, { x: "3" }, { x: "" }, { x: 80 }] }));
    expect(data).toEqual({
      graphType: "dotPlot",
      caseCount: 3,
      caseWord: "mammals",
      axes: { x: { attribute: "LifeSpan", type: "numerical", unit: "years", missing: 1, dataMin: 3, dataMax: 80 }, y: null },
      points: [{ x: 3 }, { x: 25 }, { x: 80 }],
      adornments: [],
    });
  });

  it("keeps a dot plot on the y axis under y", () => {
    const data = buildGraphData(input({ y: num, cases: [{ y: 5 }, { y: 2 }] }));
    expect(data.graphType).toBe("dotPlot");
    expect(data.axes.x).toBeNull();
    expect(data.points).toEqual([{ y: 2 }, { y: 5 }]);
  });

  it("does not draw a case with text on a numerical axis, and counts it as missing", () => {
    const data = buildGraphData(input({ x: num, cases: [{ x: 3 }, { x: "unknown" }, { x: null }] }));
    expect(data.caseCount).toBe(1);
    expect(data.axes.x?.missing).toBe(2);
    expect(data.points).toEqual([{ x: 3 }]);
  });

  it("sends points at exactly the ceiling and bins above it", () => {
    const cases = (n: number) => Array.from({ length: n }, (_, i) => ({ x: i }));
    const at = buildGraphData(input({ x: num, cases: cases(POINT_CEILING) }));
    expect(at.points).toHaveLength(500);
    expect(at.bins).toBeUndefined();
    expect(at.rangeRule).toBeUndefined();

    const above = buildGraphData(input({ x: num, cases: cases(POINT_CEILING + 1) }));
    expect(above.points).toBeUndefined();
    expect(above.bins).toHaveLength(20);
    expect(above.bins!.reduce((sum, b) => sum + b.count, 0)).toBe(501);
    expect(above.rangeRule).toBe(RANGE_RULE);
    expect(above.caseCount).toBe(501);
  });

  it("puts a boundary value in the range that starts there, and the maximum in the last range", () => {
    // 600 values 0..100: ranges are 5 wide. 5 belongs to [5, 10), 100 to the last range.
    const cases = [{ x: 0 }, { x: 5 }, { x: 100 }, ...Array.from({ length: 597 }, () => ({ x: 52 }))];
    const { bins } = buildGraphData(input({ x: num, cases }));
    expect(bins![0]).toEqual({ from: 0, to: 5, count: 1 });
    expect(bins![1]).toEqual({ from: 5, to: 10, count: 1 });
    expect(bins![10]).toEqual({ from: 50, to: 55, count: 597 });
    expect(bins![19]).toEqual({ from: 95, to: 100, count: 1 });
  });

  it("counts a value on a range boundary in the range that starts there, whatever the arithmetic", () => {
    // 3..80 in 20 ranges: the boundaries are not exact in floating point (6.85, 10.7, ...).
    const edges = Array.from({ length: 19 }, (_, i) => Number((3 + (i + 1) * 3.85).toPrecision(10)));
    const cases = [{ x: 3 }, { x: 80 }, ...edges.map((x) => ({ x })), ...Array.from({ length: 500 }, () => ({ x: 4 }))];
    const { bins } = buildGraphData(input({ x: num, cases }));
    expect(bins).toHaveLength(20);
    expect(bins![0].count).toBe(501);                       // 3 and the 500 fours; 6.85 is not here
    for (let i = 1; i < 19; i++) expect(bins![i].count).toBe(1);
    expect(bins![19].count).toBe(2);                        // its own boundary value and 80
    for (let i = 0; i < 19; i++) expect(bins![i].to).toBe(bins![i + 1].from);
  });

  it("keeps range boundaries in order for large values that are close together", () => {
    const cases = Array.from({ length: 501 }, (_, i) => ({ x: 10000000006 + i / 500 }));
    const { bins } = buildGraphData(input({ x: num, cases }));
    expect(bins).toHaveLength(20);
    expect(bins![0].from).toBe(10000000006);
    expect(bins![19].to).toBe(10000000007);
    for (let i = 0; i < 20; i++) expect(bins![i].from).toBeLessThan(bins![i].to);
    for (let i = 0; i < 19; i++) expect(bins![i].to).toBe(bins![i + 1].from);
    expect(bins!.reduce((sum, bin) => sum + bin.count, 0)).toBe(501);
    expect(bins!.every((bin) => bin.count > 0)).toBe(true);
  });

  it("gives range boundaries without floating-point noise", () => {
    const cases = [{ x: 3 }, { x: 80 }, ...Array.from({ length: 500 }, () => ({ x: 4 }))];
    const { bins } = buildGraphData(input({ x: num, cases }));
    expect(bins!.map((b) => b.to).slice(0, 4)).toEqual([6.85, 10.7, 14.55, 18.4]);
    expect(bins![19]).toMatchObject({ from: 76.15, to: 80 });
  });

  it("says so when the graph's annotations could not be read", () => {
    const data = buildGraphData(input({ x: num, cases: [{ x: 1 }], adornmentsUnreadable: true }));
    expect(data.adornments).toEqual([]);
    expect(data.adornmentNote).toBe(ADORNMENTS_UNREADABLE);
  });

  it("uses one range when every value is the same", () => {
    const { bins } = buildGraphData(input({ x: num, cases: Array.from({ length: 600 }, () => ({ x: 7 })) }));
    expect(bins).toEqual([{ from: 7, to: 7, count: 600 }]);
  });

  it("handles a graph with no drawn points", () => {
    const data = buildGraphData(input({ x: num, cases: [{ x: "" }] }));
    expect(data.caseCount).toBe(0);
    expect(data.points).toEqual([]);
    expect(data.axes.x).toEqual({ attribute: "LifeSpan", type: "numerical", unit: "years", missing: 1 });
  });
});

describe("buildGraphData: dot plot split by category", () => {
  const cases = [
    { x: 30, y: "plants" }, { x: 10, y: "meat" }, { x: 20, y: "meat" }, { x: 5, y: "both" }, { x: 9, y: "" },
  ];

  it("counts per category in axis order, with points sorted by category then value", () => {
    const data = buildGraphData(input({ x: num, y: { ...cat, categoryOrder: ["both", "meat", "plants", "none"] }, cases }));
    expect(data.graphType).toBe("splitDotPlot");
    expect(data.caseCount).toBe(4);
    expect(data.axes.y).toEqual({ attribute: "Diet", type: "categorical", missing: 1, categories: [
      { name: "both", count: 1 }, { name: "meat", count: 2 }, { name: "plants", count: 1 },
    ] });
    expect(data.axes.x).toMatchObject({ dataMin: 5, dataMax: 30, missing: 0 });
    expect(data.points).toEqual([
      { x: 5, y: "both" }, { x: 10, y: "meat" }, { x: 20, y: "meat" }, { x: 30, y: "plants" },
    ]);
  });

  it("leaves out a category when none of the shown cases have it", () => {
    // CODAP lists every category in the dataset; a graph with those cases hidden has no such group.
    const data = buildGraphData(input({ x: num, y: { ...cat, categoryOrder: ["both", "meat", "plants"] },
      cases: [{ x: 10, y: "meat" }, { x: 30, y: "plants" }] }));
    expect(data.axes.y?.categories).toEqual([{ name: "meat", count: 1 }, { name: "plants", count: 1 }]);
  });

  it("keeps a category whose only cases have no value on the other axis, with a count of 0", () => {
    const data = buildGraphData(input({ x: num, y: cat, cases: [{ x: 10, y: "meat" }, { x: "", y: "both" }] }));
    expect(data.axes.y?.categories).toEqual([{ name: "meat", count: 1 }, { name: "both", count: 0 }]);
  });

  it("does not pass a single annotation value off as every group's", () => {
    const adornments = [
      { type: "Mean" as const, isVisible: true, value: 23.4 },
      { type: "LSRL" as const, isVisible: true, slope: 2, intercept: 1, rSquared: 0.5 },
    ];
    const data = buildGraphData(input({ x: num, y: cat, cases: [{ x: 10, y: "meat" }], adornments }));
    expect(data.adornments).toEqual([{ type: "Mean", isVisible: true }, { type: "LSRL", isVisible: true }]);
    expect(data.adornmentNote).toBe(ADORNMENT_VALUES_UNAVAILABLE);
  });

  it("uses first-appearance order when CODAP gives none", () => {
    const data = buildGraphData(input({ x: num, y: cat, cases }));
    expect(data.axes.y?.categories?.map((c) => c.name)).toEqual(["plants", "meat", "both"]);
  });

  it("sends 20 ranges per category on the shared range above the ceiling", () => {
    const many = Array.from({ length: 600 }, (_, i) => ({ x: i % 100, y: i % 2 ? "meat" : "plants" }));
    const data = buildGraphData(input({ x: num, y: cat, cases: many }));
    expect(data.points).toBeUndefined();
    expect(data.groupBins!.map((g) => g.category)).toEqual(["plants", "meat"]);
    for (const group of data.groupBins!) {
      expect(group.bins).toHaveLength(20);
      expect(group.bins[0].from).toBe(0);
      expect(group.bins[19].to).toBe(99);
      expect(group.bins.reduce((sum, b) => sum + b.count, 0)).toBe(300);
    }
    expect(data.rangeRule).toBe(RANGE_RULE);
  });
});

describe("buildGraphData: two categorical axes", () => {
  it("lists only the cells that have data points, with totals for the grid", () => {
    const data = buildGraphData(input({ x: { ...cat2, categoryOrder: ["air", "land", "water"] }, y: cat, cases: [
      { x: "land", y: "meat" }, { x: "land", y: "meat" }, { x: "water", y: "plants" }, { x: "land", y: null },
    ] }));
    expect(data.graphType).toBe("categorical");
    expect(data.caseCount).toBe(3);
    expect(data.points).toBeUndefined();
    expect(data.cells).toEqual([{ x: "land", y: "meat", count: 2 }, { x: "water", y: "plants", count: 1 }]);
    expect(data.cellCount).toBe(4);
    expect(data.emptyCellCount).toBe(2);
    expect(data.cellsNotListed).toBeUndefined();
    expect(data.axes.x?.categories).toEqual([{ name: "land", count: 2 }, { name: "water", count: 1 }]);
    expect(data.axes.y?.missing).toBe(1);
  });
});

describe("buildGraphData: a large categorical graph", () => {
  it("does not build every category pair", () => {
    // 501 distinct categories on each axis is 251,001 cells, almost all empty.
    const cases = Array.from({ length: 501 }, (_, i) => ({ x: `h${i}`, y: `d${i}` }));
    const started = Date.now();
    const data = buildGraphData(input({ x: cat2, y: cat, cases }));
    expect(Date.now() - started).toBeLessThan(1000);
    expect(data.cellCount).toBe(251001);
    expect(data.emptyCellCount).toBe(250500);
    expect(data.cells).toHaveLength(POINT_CEILING);
    expect(data.cellsNotListed).toBe(1);
  });

  it("lists the cells with the most data points when there are too many to list", () => {
    const cases = [
      ...Array.from({ length: 501 }, (_, i) => ({ x: `h${i}`, y: "d" })),
      { x: "h500", y: "d" }, { x: "h500", y: "d" },
    ];
    const data = buildGraphData(input({ x: cat2, y: cat, cases }));
    expect(data.cells).toContainEqual({ x: "h500", y: "d", count: 3 });
    expect(data.cellsNotListed).toBe(1);
  });
});

describe("buildGraphData: scatterplot", () => {
  it("pairs points sorted by x then y, dropping cases missing either value", () => {
    const data = buildGraphData(input({ x: num, y: num2, cases: [
      { x: 2, y: 50 }, { x: 1, y: 9 }, { x: 2, y: 7 }, { x: "", y: 4 }, { x: 3, y: null },
    ] }));
    expect(data.graphType).toBe("scatterPlot");
    expect(data.caseCount).toBe(3);
    expect(data.points).toEqual([{ x: 1, y: 9 }, { x: 2, y: 7 }, { x: 2, y: 50 }]);
    expect(data.axes.x).toMatchObject({ dataMin: 1, dataMax: 2, missing: 1 });
    expect(data.axes.y).toMatchObject({ dataMin: 7, dataMax: 50, missing: 1 });
  });

  it("sends only non-empty grid cells above the ceiling", () => {
    const cases = Array.from({ length: 1000 }, (_, i) => ({ x: i % 100, y: i % 100 }));
    const data = buildGraphData(input({ x: num, y: num2, cases }));
    expect(data.points).toBeUndefined();
    expect(data.gridBins).toHaveLength(10);
    expect(data.gridBins!.every((b) => b.count === 100)).toBe(true);
    expect(data.gridBins![0]).toEqual({ xFrom: 0, xTo: 9.9, yFrom: 0, yTo: 9.9, count: 100 });
    expect(data.rangeRule).toBe(RANGE_RULE);
  });

  it("uses one x range when x never varies", () => {
    const cases = Array.from({ length: 600 }, (_, i) => ({ x: 4, y: i }));
    const { gridBins } = buildGraphData(input({ x: num, y: num2, cases }));
    expect(gridBins).toHaveLength(10);
    expect(gridBins!.every((b) => b.xFrom === 4 && b.xTo === 4 && b.count === 60)).toBe(true);
  });
});

describe("buildGraphData: other graphs and adornments", () => {
  it("sends axes and count only for a graph with no template", () => {
    const data = buildGraphData(input({ x: num, hasLegendOrSplit: true, cases: [{ x: 1 }, { x: 2 }] }));
    expect(data).toEqual({
      graphType: "other",
      caseCount: 2,
      caseWord: "mammals",
      axes: { x: { attribute: "LifeSpan", type: "numerical", unit: "years", missing: 0, dataMin: 1, dataMax: 2 }, y: null },
      adornments: [],
    });
  });

  it("does not pass one panel's annotation values off as the whole graph's when the graph is split", () => {
    const adornments = [{ type: "Mean" as const, isVisible: true, value: 23.4 }];
    const data = buildGraphData(input({ x: num, hasLegendOrSplit: true, cases: [{ x: 1 }], adornments }));
    expect(data.graphType).toBe("other");
    expect(data.adornments).toEqual([{ type: "Mean", isVisible: true }]);
    expect(data.adornmentNote).toBe(ADORNMENT_VALUES_UNAVAILABLE);
  });

  it("passes adornments through unchanged", () => {
    const adornments = [{ type: "Mean" as const, isVisible: true, value: 23.4 }];
    expect(buildGraphData(input({ x: num, cases: [{ x: 1 }], adornments })).adornments).toBe(adornments);
  });
});
