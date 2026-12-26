import { codapInterface } from "@concord-consortium/codap-plugin-api";
import {
  getCollectionItemsForAttributePair, getDatasetSummary, getGraphAdornments, getGraphData, getSelectionList,
  trimDataset
} from "./codap-api-utils";

// mock Node.js's structuredClone function
if (!globalThis.structuredClone) {
  globalThis.structuredClone = (value: any) => JSON.parse(JSON.stringify(value));
}

jest.spyOn(globalThis, "structuredClone").mockImplementation((value) => {
  return JSON.parse(JSON.stringify(value));
});

jest.mock("@concord-consortium/codap-plugin-api", () => ({
  codapInterface: {
    sendRequest: jest.fn()
  }
}));

describe("trimDataset", () => {
  it("should remove _categoryMap from each attribute in a collection", () => {
    const dataset = {
      context1: {
        collections: [
          {
            attrs: [
              { name: "attr1", _categoryMap: { a: 1 } },
              { name: "attr2", _categoryMap: { b: 2 }  },
              { name: "attr3", _categoryMap: { c: 3 } }
            ]
          }
        ]
      },
      context2: {
        collections: [
          {
            attrs: [{ name: "attr4", _categoryMap: { d: 4 } }]
          }
        ]
      }
    };
    const trimmed = trimDataset(dataset);
    expect(trimmed.context1.collections[0].attrs).toEqual([
      { name: "attr1" },
      { name: "attr2" },
      { name: "attr3" }
    ]);
    expect(trimmed.context2.collections[0].attrs).toEqual([{ name: "attr4" }]);
  });

  it("should return an empty object if no collections are present", () => {
    const dataset = {};
    const trimmed = trimDataset(dataset);
    expect(trimmed).toEqual({});
  });

  it("should handle cases where collections are not arrays", () => {
    const dataset = {
      context1: {
        collections: "not an array"
      }
    };
    const trimmed = trimDataset(dataset);
    expect(trimmed).toEqual({ context1: { collections: "not an array" } });
  });

  it("should handle cases where attrs are not arrays", () => {
    const dataset = {
      context1: {
        collections: [
          {
            attrs: "not an array"
          }
        ]
      }
    };
    const trimmed = trimDataset(dataset);
    expect(trimmed).toEqual({ context1: { collections: [{ attrs: "not an array" }] } });
  });

  it("should return the original dataset if no _categoryMap attributes are present", () => {
    const dataset = {
      context1: {
        collections: [
          {
            attrs: [{ name: "attr1" }, { name: "attr2" }]
          }
        ]
      }
    };
    const trimmed = trimDataset(dataset);
    expect(trimmed).toEqual(dataset);
  });

});

describe("getCollectionItems", () => {
  const mockDataContext = {
    name: "dataContext1",
    collections: [
      {
        name: "collection0",
        attrs: [
          { id: 1, name: "attrA" },
          { id: 2, name: "attrB" }
        ]
      },
      {
        name: "collection1",
        attrs: [
          { id: 3, name: "attrC" },
          { id: 4, name: "attrD" }
        ]
      },
      {
        name: "collection2",
        attrs: [
          { id: 5, name: "attrE" },
          { id: 6, name: "attrF" }
        ]
      }
    ]
  };
  beforeEach(() => {
    jest.clearAllMocks();
    // Mock the codapInterface.sendRequest to return items for collections
    (codapInterface.sendRequest as jest.Mock).mockImplementation(({ resource }: { resource: string }) => {
      if (resource === "dataContext[dataContext1].collection[collection0].allCases") {
        return Promise.resolve({
          success: true,
          values: {
            cases: [
              { case: { id: 1, values: { attrA: "A1", attrB: "B1" } } },
              { case: { id: 2, values: { attrA: "A2", attrB: "B2" } } }
            ]
          }
        });
      } else if (resource === "dataContext[dataContext1].collection[collection1].allCases") {
        return Promise.resolve({
          success: true,
          values: {
            cases: [
              { case: { id: 3, parent: 1, values: { attrC: "C1", attrD: "D1" } } },
              { case: { id: 4, parent: 2, values: { attrC: "C2", attrD: "D2" } } }
            ]
          }
        });
      } else if (resource === "dataContext[dataContext1].collection[collection2].allCases") {
        return Promise.resolve({
          success: true,
          values: {
            cases: [
              { case: { id: 5, parent: 3, values: { attrE: "E1", attrF: "F1" } } },
              { case: { id: 6, parent: 4, values: { attrE: "E2", attrF: "F2" } } }
            ]
          }
        });
      }
      return Promise.resolve({ values: [] });
    });
  });

  it("should retrieve items for attributes in neighboring collections", async () => {
    const items = await getCollectionItemsForAttributePair(mockDataContext, "attrC", "attrE");
    expect(items).toEqual([
      { id: "3/5", values: { attrC: "C1", attrE: "E1" } },
      { id: "4/6", values: { attrC: "C2", attrE: "E2" } }
    ]);
  });

  it("should retrieve items for attributes in separated collections", async () => {
    const items = await getCollectionItemsForAttributePair(mockDataContext, "attrA", "attrE");
    expect(items).toEqual([
      { id: "1/3/5", values: { attrA: "A1", attrE: "E1" } },
      { id: "2/4/6", values: { attrA: "A2", attrE: "E2" } }
    ]);
  });

  it("should retrieve items for attributes in the same collection", async () => {
    const items = await getCollectionItemsForAttributePair(mockDataContext, "attrC", "attrD");
    expect(items).toEqual([
      { id: "3", values: { attrC: "C1", attrD: "D1" } },
      { id: "4", values: { attrC: "C2", attrD: "D2" } }
    ]);
  });
});

describe("getGraphAdornments", () => {
  /**
   * Helper to mock CODAP adornment requests.
   * Each entry describes an adornment on the list.
   * If `data` is provided, the detail request for that type will return it.
   * If `error` is true, the detail request will reject with an error.
   * Otherwise, the detail request returns success: false which should cause the adornment to be skipped.
   */
  function mockAdornmentRequests(
    adornments: Array<{
      type: string;
      isVisible: boolean;
      data?: Record<string, number>;
      error?: boolean;
    }>
  ) {
    (codapInterface.sendRequest as jest.Mock).mockImplementation(({ resource }: { resource: string }) => {
      if (resource === "component[1].adornmentList") {
        return Promise.resolve({
          success: true,
          values: adornments.map((a, i) => ({
            id: `ADRN${i + 1}`, type: a.type, isVisible: a.isVisible
          }))
        });
      }

      for (const adornment of adornments) {
        if (resource === `component[1].adornment[${adornment.type}]`) {
          if (adornment.error) {
            return Promise.reject(new Error(`Error fetching ${adornment.type}`));
          }
          if (adornment.data) {
            return Promise.resolve({
              success: true,
              values: {
                id: `ADRN${adornments.indexOf(adornment) + 1}`,
                type: adornment.type,
                isVisible: adornment.isVisible,
                data: [adornment.data]
              }
            });
          }
        }
      }

      return Promise.resolve({ success: false });
    });
  }

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("should parse mean, median, and standard deviation adornments", async () => {
    mockAdornmentRequests([
      { type: "Mean", isVisible: true, data: { mean: 24.85 } },
      { type: "Median", isVisible: true, data: { median: 22.0 } },
      { type: "Standard Deviation", isVisible: true, data: { min: 10.5, max: 39.2, mean: 24.85 } }
    ]);

    const result = await getGraphAdornments(1);
    expect(result).toEqual([
      { type: "Mean", isVisible: true, value: 24.85 },
      { type: "Median", isVisible: true, value: 22.0 },
      { type: "Standard Deviation", isVisible: true, min: 10.5, max: 39.2, mean: 24.85 }
    ]);
  });

  it("should parse an LSRL adornment into slope, intercept, and rSquared", async () => {
    mockAdornmentRequests([
      { type: "LSRL", isVisible: true, data: { slope: 2.5, intercept: 1.2, rSquared: 0.87 } }
    ]);

    const result = await getGraphAdornments(1);
    expect(result).toEqual([
      { type: "LSRL", isVisible: true, slope: 2.5, intercept: 1.2, rSquared: 0.87 }
    ]);
  });

  it("should filter out non-visible adornments", async () => {
    mockAdornmentRequests([
      { type: "Mean", isVisible: false, data: { mean: 24.85 } },
      { type: "Median", isVisible: true, data: { median: 22.0 } }
    ]);

    const result = await getGraphAdornments(1);
    expect(result).toEqual([
      { type: "Median", isVisible: true, value: 22.0 }
    ]);
  });

  it("should filter out adornment types not of interest", async () => {
    mockAdornmentRequests([
      { type: "Mean", isVisible: true, data: { mean: 24.85 } },
      { type: "Count", isVisible: true }
    ]);

    const result = await getGraphAdornments(1);
    expect(result).toEqual([
      { type: "Mean", isVisible: true, value: 24.85 }
    ]);
  });

  it("should return an empty array when no adornments are visible", async () => {
    mockAdornmentRequests([
      { type: "Mean", isVisible: false, data: { mean: 24.85 } }
    ]);

    const result = await getGraphAdornments(1);
    expect(result).toEqual([]);
  });

  it("should skip an adornment whose detail request fails", async () => {
    mockAdornmentRequests([
      { type: "Mean", isVisible: true, error: true },
      { type: "Median", isVisible: true, data: { median: 11.0 } }
    ]);

    const warnSpy = jest.spyOn(console, "warn").mockImplementation();
    const result = await getGraphAdornments(1);
    expect(result).toEqual([
      { type: "Median", isVisible: true, value: 11.0 }
    ]);
    expect(warnSpy).toHaveBeenCalledWith(
      "Failed to get adornment data for Mean:",
      expect.any(Error)
    );
    warnSpy.mockRestore();
  });

  it("should return an empty array when the adornment list request fails", async () => {
    (codapInterface.sendRequest as jest.Mock).mockResolvedValue({ success: false });

    const result = await getGraphAdornments(1);
    expect(result).toEqual([]);
  });

  it("should return an empty array when the list request throws", async () => {
    (codapInterface.sendRequest as jest.Mock).mockRejectedValue(new Error("Network error"));

    const warnSpy = jest.spyOn(console, "warn").mockImplementation();
    const result = await getGraphAdornments(1);
    expect(result).toEqual([]);
    expect(warnSpy).toHaveBeenCalledWith(
      "Failed to get graph adornments:",
      expect.any(Error)
    );
    warnSpy.mockRestore();
  });
});

describe("getSelectionList", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("should return selection items for a data context", async () => {
    (codapInterface.sendRequest as jest.Mock).mockResolvedValue({
      success: true,
      values: [
        { caseID: 10, collectionID: 5, collectionName: "Cases" },
        { caseID: 20, collectionID: 5, collectionName: "Cases" }
      ]
    });

    const result = await getSelectionList("context1");
    expect(codapInterface.sendRequest).toHaveBeenCalledWith({
      action: "get",
      resource: "dataContext[context1].selectionList"
    });
    expect(result).toEqual([
      { caseID: 10, collectionID: 5, collectionName: "Cases" },
      { caseID: 20, collectionID: 5, collectionName: "Cases" }
    ]);
  });

  it("should return an empty array when no cases are selected", async () => {
    (codapInterface.sendRequest as jest.Mock).mockResolvedValue({
      success: true,
      values: []
    });

    const result = await getSelectionList("context1");
    expect(result).toEqual([]);
  });

  it("should return an empty array when the request fails", async () => {
    (codapInterface.sendRequest as jest.Mock).mockResolvedValue({
      success: false
    });

    const result = await getSelectionList("context1");
    expect(result).toEqual([]);
  });

  it("should return an empty array when values is not an array", async () => {
    (codapInterface.sendRequest as jest.Mock).mockResolvedValue({
      success: true,
      values: "unexpected"
    });

    const result = await getSelectionList("context1");
    expect(result).toEqual([]);
  });
});

// A stand-in for CODAP that answers the requests getDatasetSummary and getGraphData make.
interface IFakeCodap {
  dataContext?: any;
  cases?: Record<string, any[]>;            // collection name -> allCases entries
  graph?: any;
  selection?: number[];
  formulaMatches?: Record<string, number[]>; // formula -> matching case ids
  adornmentList?: any[];
  fail?: string[];                           // resources answered with success: false
  reject?: string[];                         // resources whose request rejects
}

const kCase = (id: number, values: Record<string, unknown>, parent: number | null = null) =>
  ({ case: { id, parent, values, children: [] }, caseIndex: 0 });

const installFakeCodap = (fake: IFakeCodap) => {
  const requests: string[] = [];
  (codapInterface.sendRequest as jest.Mock).mockImplementation(async ({ resource }: { resource: string }) => {
    requests.push(resource);
    if (fake.reject?.includes(resource)) throw new Error("request rejected");
    if (fake.fail?.includes(resource)) return { success: false, values: { error: "failed" } };
    const dcName = fake.dataContext?.name;
    if (resource === `dataContext[${dcName}]`) return { success: true, values: fake.dataContext };
    if (/^dataContext\[[^\]]+\]$/.test(resource)) return { success: false, values: { error: "not found" } };
    const allCases = resource.match(/\.collection\[(.+)\]\.allCases$/);
    if (allCases) return { success: true, values: { cases: fake.cases?.[allCases[1]] ?? [] } };
    if (resource.endsWith(".selectionList")) {
      return { success: true, values: (fake.selection ?? []).map((caseID) => ({ caseID })) };
    }
    const search = resource.match(/\.caseFormulaSearch\[(.+)\]$/);
    if (search) return { success: true, values: (fake.formulaMatches?.[search[1]] ?? []).map((id) => ({ id })) };
    if (resource.endsWith(".adornmentList")) return { success: true, values: fake.adornmentList ?? [] };
    if (/^component\[\d+\]$/.test(resource)) return { success: true, values: fake.graph };
    return { success: false, values: { error: `unexpected ${resource}` } };
  });
  return requests;
};

const kMammalsContext = {
  name: "Mammals",
  title: "Mammals",
  setAsideItems: [{ id: 900, values: { Mammal: "Set Aside One", LifeSpan: 999, Diet: "meat" } }],
  collections: [{
    name: "Cases",
    title: "Cases",
    attrs: [
      { name: "Mammal", type: null },
      { name: "LifeSpan", type: null, unit: "years", description: "How long it lives" },
      { name: "Diet", type: null, _categoryMap: { __order: ["both", "meat", "plants"], meat: "#fff" } },
      { name: "Hidden", type: null, hidden: true },
    ],
  }],
};

const kMammalCases = [
  kCase(1, { Mammal: "Elephant", LifeSpan: 70, Diet: "plants", Hidden: 1 }),
  kCase(2, { Mammal: "Bat", LifeSpan: 19, Diet: "meat", Hidden: 1 }),
  kCase(3, { Mammal: "Cheetah", LifeSpan: 14, Diet: "meat", Hidden: 1 }),
  kCase(4, { Mammal: "Chimp", LifeSpan: 40, Diet: "both", Hidden: 1 }),
  kCase(5, { Mammal: "Mole", LifeSpan: "", Diet: "meat", Hidden: 1 }),
];

const kDotPlot = {
  id: 7, dataContext: "Mammals", plotType: "dotPlot", primaryAxis: "x",
  xAttributeName: "LifeSpan", xAttributeType: "numeric",
  hiddenCases: [], filterFormula: "", displayOnlySelectedCases: false, pointsAreFusedIntoBars: false,
};

describe("getDatasetSummary", () => {
  beforeEach(() => jest.clearAllMocks());

  it("builds a summary from the data context and each collection's cases", async () => {
    const requests = installFakeCodap({ dataContext: kMammalsContext, cases: { Cases: kMammalCases } });
    const summary = await getDatasetSummary("Mammals");
    expect(requests).toEqual(["dataContext[Mammals]", "dataContext[Mammals].collection[Cases].allCases"]);
    expect(summary).toEqual({
      name: "Mammals",
      title: "Mammals",
      collections: [{
        name: "Cases",
        caseCount: 5,
        attributes: [
          { name: "Mammal", type: "categorical", missing: 0, categoryCount: 5,
            examples: ["Elephant", "Bat", "Cheetah"] },
          { name: "LifeSpan", type: "numerical", unit: "years", description: "How long it lives",
            missing: 1, min: 14, max: 70 },
          { name: "Diet", type: "categorical", missing: 0, categoryCount: 3,
            categories: ["both", "meat", "plants"] },
        ],
      }],
    });
  });

  it("describes only the cases CODAP lists, which leaves out set-aside cases", async () => {
    installFakeCodap({ dataContext: kMammalsContext, cases: { Cases: kMammalCases.slice(0, 3) } });
    const summary = await getDatasetSummary("Mammals");
    expect(summary.collections[0].caseCount).toBe(3);
    expect(JSON.stringify(summary)).not.toContain("Set Aside One");
    expect(summary.collections[0].attributes[1].max).toBe(70);
  });

  it("rejects when the data context does not exist", async () => {
    installFakeCodap({ dataContext: kMammalsContext });
    await expect(getDatasetSummary("Nope")).rejects.toThrow("Data context not found: Nope");
  });

  it("rejects when CODAP answers success:false for a collection's cases", async () => {
    installFakeCodap({ dataContext: kMammalsContext, cases: { Cases: kMammalCases },
      fail: ["dataContext[Mammals].collection[Cases].allCases"] });
    await expect(getDatasetSummary("Mammals")).rejects.toThrow(
      "CODAP request failed: dataContext[Mammals].collection[Cases].allCases");
  });
});

describe("getGraphData", () => {
  beforeEach(() => jest.clearAllMocks());
  let errorSpy: jest.SpyInstance;
  beforeAll(() => { errorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined); });
  afterAll(() => errorSpy.mockRestore());

  const fake = (overrides: Partial<IFakeCodap> = {}): IFakeCodap =>
    ({ dataContext: kMammalsContext, cases: { Cases: kMammalCases }, graph: kDotPlot, ...overrides });

  it("builds points for a numerical dot plot, reading only the plotted attribute", async () => {
    installFakeCodap(fake());
    const data = await getGraphData("7");
    expect(data).toEqual({
      graphType: "dotPlot",
      caseCount: 4,
      caseWord: "cases",
      axes: { x: { attribute: "LifeSpan", type: "numerical", unit: "years", missing: 1, dataMin: 14, dataMax: 70 }, y: null },
      points: [{ x: 14 }, { x: 19 }, { x: 40 }, { x: 70 }],
      adornments: [],
    });
    expect(JSON.stringify(data)).not.toContain("Elephant");
  });

  it("leaves out cases hidden with Hide Selected Cases", async () => {
    installFakeCodap(fake({ graph: { ...kDotPlot, hiddenCases: [1, 2] } }));
    const data: any = await getGraphData("7");
    expect(data.caseCount).toBe(2);
    expect(data.points).toEqual([{ x: 14 }, { x: 40 }]);
    expect(data.axes.x).toMatchObject({ dataMin: 14, dataMax: 40, missing: 1 });
  });

  it("leaves out cases hidden with Hide Unselected Cases", async () => {
    installFakeCodap(fake({ graph: { ...kDotPlot, hiddenCases: [2, 3, 4, 5] } }));
    const data: any = await getGraphData("7");
    expect(data.caseCount).toBe(1);
    expect(data.points).toEqual([{ x: 70 }]);
    expect(data.axes.x.missing).toBe(0);
  });

  it("hides cases per graph: a graph with nothing hidden counts them all", async () => {
    installFakeCodap(fake({ graph: { ...kDotPlot, hiddenCases: [] } }));
    expect(((await getGraphData("7")) as any).caseCount).toBe(4);
  });

  it("leaves out cases that are not selected when the graph shows only selected cases", async () => {
    installFakeCodap(fake({ graph: { ...kDotPlot, displayOnlySelectedCases: true }, selection: [3, 4] }));
    expect(((await getGraphData("7")) as any).points).toEqual([{ x: 14 }, { x: 40 }]);
  });

  it("leaves out cases the graph's filter formula excludes", async () => {
    const requests = installFakeCodap(fake({ graph: { ...kDotPlot, filterFormula: "LifeSpan>30" },
      formulaMatches: { "LifeSpan>30": [1, 4] } }));
    expect(((await getGraphData("7")) as any).points).toEqual([{ x: 40 }, { x: 70 }]);
    expect(requests).toContain("dataContext[Mammals].collection[Cases].caseFormulaSearch[LifeSpan>30]");
  });

  it("applies hidden cases through the hierarchy", async () => {
    const context = { name: "Mammals", title: "Mammals", collections: [
      { name: "Diets", title: "Diets", attrs: [{ name: "Diet", type: null }] },
      { name: "Animals", title: "Animals", attrs: [{ name: "LifeSpan", type: null }] },
    ] };
    const cases = {
      Diets: [kCase(10, { Diet: "meat" }), kCase(11, { Diet: "plants" })],
      Animals: [
        kCase(1, { LifeSpan: 5 }, 10), kCase(2, { LifeSpan: 9 }, 10),
        kCase(3, { LifeSpan: 30 }, 11), kCase(4, { LifeSpan: 70 }, 11),
      ],
    };
    const graph = { ...kDotPlot, yAttributeName: "Diet", hiddenCases: [10, 4] };
    installFakeCodap({ dataContext: context, cases, graph });
    const data: any = await getGraphData("7");
    // Hiding the parent "meat" removes both of its children; hiding child 4 removes only itself.
    expect(data.graphType).toBe("splitDotPlot");
    expect(data.caseWord).toBe("animals");
    expect(data.points).toEqual([{ x: 30, y: "plants" }]);
  });

  it("shows a parent's children when only the parent is selected", async () => {
    const context = { name: "Mammals", title: "Mammals", collections: [
      { name: "Diets", title: "Diets", attrs: [{ name: "Diet", type: null }] },
      { name: "Animals", title: "Animals", attrs: [{ name: "LifeSpan", type: null }] },
    ] };
    const cases = {
      Diets: [kCase(10, { Diet: "meat" }), kCase(11, { Diet: "plants" })],
      Animals: [kCase(1, { LifeSpan: 5 }, 10), kCase(2, { LifeSpan: 9 }, 10), kCase(3, { LifeSpan: 30 }, 11)],
    };
    installFakeCodap({ dataContext: context, cases, selection: [10],
      graph: { ...kDotPlot, displayOnlySelectedCases: true } });
    expect(((await getGraphData("7")) as any).points).toEqual([{ x: 5 }, { x: 9 }]);
  });

  it("treats a numeric attribute as categories when the graph does", async () => {
    // "Treat as Categorical" on the x axis: CODAP reports the axis type, and it wins over the values.
    installFakeCodap(fake({ graph: { ...kDotPlot, plotType: "dotChart", xAttributeType: "categorical",
      yAttributeName: "Diet" } }));
    const data: any = await getGraphData("7");
    expect(data.graphType).toBe("categorical");
    expect(data.axes.x.categories.map((c: any) => c.name)).toEqual(["70", "19", "14", "40"]);
    expect(data.axes.x.dataMin).toBeUndefined();
  });

  describe("an axis the student has set to Treat as Categorical", () => {
    // CODAP never reports the y axis's type, so the plot type has to settle it.
    const context = { name: "Mammals", title: "Mammals", collections: [{ name: "Cases", title: "Cases",
      attrs: [{ name: "LifeSpan", type: null }, { name: "Sleep", type: null }] }] };
    const cases = { Cases: [
      kCase(1, { LifeSpan: 70, Sleep: 3 }), kCase(2, { LifeSpan: 19, Sleep: 20 }), kCase(3, { LifeSpan: 14, Sleep: 3 }),
    ] };
    const graph = (overrides: any) => ({ ...kDotPlot, yAttributeName: "Sleep", ...overrides });

    it("reads a numeric y attribute as groups on a dot plot whose numeric axis is x", async () => {
      installFakeCodap({ dataContext: context, cases, graph: graph({ plotType: "dotPlot", primaryAxis: "x" }) });
      const data: any = await getGraphData("7");
      expect(data.graphType).toBe("splitDotPlot");
      expect(data.axes.y).toMatchObject({ type: "categorical",
        categories: [{ name: "3", count: 2 }, { name: "20", count: 1 }] });
      expect(data.axes.x).toMatchObject({ type: "numerical", dataMin: 14, dataMax: 70 });
    });

    it("reads the numeric axis from the primary axis when it is y", async () => {
      installFakeCodap({ dataContext: context, cases,
        graph: graph({ plotType: "dotPlot", primaryAxis: "y", xAttributeType: "categorical" }) });
      const data: any = await getGraphData("7");
      expect(data.graphType).toBe("splitDotPlot");
      expect(data.axes.x.type).toBe("categorical");
      expect(data.axes.y).toMatchObject({ type: "numerical", dataMin: 3, dataMax: 20 });
    });

    it("reads both axes as categories on a dot chart", async () => {
      installFakeCodap({ dataContext: context, cases,
        graph: graph({ plotType: "dotChart", xAttributeType: "categorical" }) });
      const data: any = await getGraphData("7");
      expect(data.graphType).toBe("categorical");
      expect(data.axes.y.type).toBe("categorical");
      expect(data.cellCount).toBe(6);
      expect(data.cells).toHaveLength(3);
    });

    it("reads both axes as numbers on a scatterplot", async () => {
      installFakeCodap({ dataContext: context, cases, graph: graph({ plotType: "scatterPlot" }) });
      expect(((await getGraphData("7")) as any).graphType).toBe("scatterPlot");
    });
  });

  it("reads dates as categories when the graph treats them that way", async () => {
    const context = { name: "D", title: "D", collections: [{ name: "Cases", title: "Cases",
      attrs: [{ name: "Born", type: null }, { name: "Diet", type: null }] }] };
    const cases = { Cases: [
      kCase(1, { Born: "2011-11-20", Diet: "meat" }), kCase(2, { Born: "1998-03-01", Diet: "plants" }),
    ] };
    installFakeCodap({ dataContext: context, cases, graph: { ...kDotPlot, dataContext: "D", plotType: "dotChart",
      xAttributeName: "Born", xAttributeType: "categorical", yAttributeName: "Diet" } });
    const data: any = await getGraphData("7");
    expect(data.graphType).toBe("categorical");
    expect(data.axes.x.type).toBe("categorical");
  });

  it("still gives a date axis no template when the graph plots it on a scale", async () => {
    const context = { name: "D", title: "D", collections: [{ name: "Cases", title: "Cases",
      attrs: [{ name: "Born", type: null }] }] };
    installFakeCodap({ dataContext: context, cases: { Cases: [kCase(1, { Born: "2011-11-20" })] },
      graph: { ...kDotPlot, dataContext: "D", xAttributeName: "Born", xAttributeType: "date" } });
    expect(((await getGraphData("7")) as any).graphType).toBe("other");
  });

  it("says the annotations could not all be read when the graph shows a kind it cannot read", async () => {
    installFakeCodap(fake({ adornmentList: [{ type: "Movable Value", isVisible: true }] }));
    const data: any = await getGraphData("7");
    expect(data.adornments).toEqual([]);
    expect(data.adornmentNote).toMatch(/could not be read/);
  });

  it("adds no note for annotations that are not visible", async () => {
    installFakeCodap(fake({ adornmentList: [{ type: "Movable Value", isVisible: false }] }));
    expect(((await getGraphData("7")) as any).adornmentNote).toBeUndefined();
  });

  it("describes a dot plot of a single y attribute from the y axis", async () => {
    installFakeCodap(fake({ graph: { ...kDotPlot, xAttributeName: undefined, xAttributeType: undefined,
      yAttributeName: "LifeSpan", primaryAxis: "y" } }));
    const data: any = await getGraphData("7");
    expect(data.graphType).toBe("dotPlot");
    expect(data.axes.x).toBeNull();
    expect(data.axes.y).toMatchObject({ type: "numerical", dataMin: 14, dataMax: 70 });
  });

  it("says the annotations could not be read when CODAP fails to list them", async () => {
    installFakeCodap(fake({ fail: ["component[7].adornmentList"] }));
    const data: any = await getGraphData("7");
    expect(data.caseCount).toBe(4);
    expect(data.adornmentNote).toMatch(/could not be read/);
  });

  it("passes CODAP's category order through", async () => {
    installFakeCodap(fake({ graph: { ...kDotPlot, yAttributeName: "Diet" } }));
    const data: any = await getGraphData("7");
    expect(data.axes.y.categories.map((c: any) => c.name)).toEqual(["both", "meat", "plants"]);
  });

  it.each([
    ["a histogram", { plotType: "histogram" }],
    ["points fused into bars", { pointsAreFusedIntoBars: true }],
    ["a legend", { legendAttributeName: "Diet" }],
    ["a second y attribute", { yAttributeName: "Diet", yAttributeNames: ["Diet", "Mammal"] }],
  ])("marks %s as a graph with no template", async (_name, overrides) => {
    installFakeCodap(fake({ graph: { ...kDotPlot, ...overrides } }));
    expect(((await getGraphData("7")) as any).graphType).toBe("other");
  });

  it("returns the error object when a request rejects", async () => {
    installFakeCodap(fake({ reject: ["component[7]"] }));
    expect(await getGraphData("7")).toEqual({ error: "graph data unavailable" });
  });

  it("returns the error object when CODAP answers success:false for the cases", async () => {
    installFakeCodap(fake({ fail: ["dataContext[Mammals].collection[Cases].allCases"] }));
    expect(await getGraphData("7")).toEqual({ error: "graph data unavailable" });
  });

  it("returns the error object when the filter formula cannot be applied", async () => {
    installFakeCodap(fake({ graph: { ...kDotPlot, filterFormula: "bad(" },
      fail: ["dataContext[Mammals].collection[Cases].caseFormulaSearch[bad(]"] }));
    expect(await getGraphData("7")).toEqual({ error: "graph data unavailable" });
  });
});
