import { IAttributeInput, inferAttributeKind, isMissing, summarizeDataset, toNumber } from "./dataset-summary";

const summarizeOne = (attr: IAttributeInput, values: unknown[]) => {
  const summary = summarizeDataset({
    name: "D",
    collections: [{ name: "Cases", attrs: [attr], cases: values.map((v) => ({ [attr.name]: v })) }],
  });
  return summary.collections[0].attributes[0];
};

describe("isMissing and toNumber", () => {
  it("counts null, undefined, empty and whitespace as missing", () => {
    expect([null, undefined, "", "   "].map(isMissing)).toEqual([true, true, true, true]);
    expect([0, "0", false, "a"].map(isMissing)).toEqual([false, false, false, false]);
  });

  it("reads finite numbers and numeric strings only", () => {
    expect([3, "80", " 1.5 ", "-2"].map(toNumber)).toEqual([3, 80, 1.5, -2]);
    expect(["", "unknown", NaN, Infinity, null, true, "3 apples"].map(toNumber))
      .toEqual([undefined, undefined, undefined, undefined, undefined, undefined, undefined]);
  });
});

describe("inferAttributeKind", () => {
  it("maps CODAP's own type names", () => {
    expect(inferAttributeKind("numeric", ["a"])).toBe("numerical");
    expect(inferAttributeKind("categorical", [1, 2])).toBe("categorical");
    expect(inferAttributeKind("date", ["x"])).toBe("date");
  });

  it("infers from the values when CODAP gives no type", () => {
    expect(inferAttributeKind(null, [3, "80", ""])).toBe("numerical");
    expect(inferAttributeKind(undefined, ["2011-11-20", "1998-03-01"])).toBe("date");
    expect(inferAttributeKind(null, ["3/1/1998", "11/20/2011"])).toBe("date");
    expect(inferAttributeKind(null, ["meat", "plants"])).toBe("categorical");
    expect(inferAttributeKind(null, [1, "meat"])).toBe("categorical");
    expect(inferAttributeKind(null, ["", null])).toBe("categorical");
  });

  it("does not mistake text ending in a number for a date", () => {
    expect(inferAttributeKind(null, ["Group 1", "Group 2"])).toBe("categorical");
  });
});

describe("summarizeDataset", () => {
  it("summarizes a numerical attribute with unit, range and missing count", () => {
    expect(summarizeOne({ name: "LifeSpan", unit: "years" }, [3, "80", "", 12]))
      .toEqual({ name: "LifeSpan", type: "numerical", unit: "years", missing: 1, min: 3, max: 80 });
  });

  it("treats a column of numeric strings as numerical", () => {
    expect(summarizeOne({ name: "N", type: null }, ["12", "7"]))
      .toEqual({ name: "N", type: "numerical", missing: 0, min: 7, max: 12 });
  });

  it("lists every category when there are three or fewer", () => {
    expect(summarizeOne({ name: "Diet" }, ["meat", "plants", "meat", "both"]))
      .toEqual({ name: "Diet", type: "categorical", missing: 0, categoryCount: 3,
        categories: ["meat", "plants", "both"] });
  });

  it("gives a count and three examples when there are more than three", () => {
    expect(summarizeOne({ name: "Habitat" }, ["land", "water", "both", "air", "land"]))
      .toEqual({ name: "Habitat", type: "categorical", missing: 0, categoryCount: 4,
        examples: ["land", "water", "both"] });
  });

  it("lists categories in CODAP's order, not case order", () => {
    expect(summarizeOne({ name: "Diet", categoryOrder: ["both", "meat", "plants", "unused"] },
      ["plants", "meat", "both"]).categories).toEqual(["both", "meat", "plants"]);
  });

  it("puts categories CODAP's order does not list after the listed ones", () => {
    expect(summarizeOne({ name: "Diet", categoryOrder: ["meat"] }, ["plants", "meat", "both"]).categories)
      .toEqual(["meat", "plants", "both"]);
  });

  it("summarizes a date attribute", () => {
    expect(summarizeOne({ name: "Born", type: "date" }, ["2011-11-20", "1998-03-01", "not a date"]))
      .toEqual({ name: "Born", type: "date", missing: 1, earliest: "1998-03-01", latest: "2011-11-20" });
  });

  it("summarizes an attribute whose values are all missing", () => {
    expect(summarizeOne({ name: "Empty" }, ["", null]))
      .toEqual({ name: "Empty", type: "categorical", missing: 2, categoryCount: 0, categories: [] });
  });

  it("uses CODAP's type over inference", () => {
    expect(summarizeOne({ name: "Code", type: "categorical" }, [1, 2]))
      .toEqual({ name: "Code", type: "categorical", missing: 0, categoryCount: 2, categories: ["1", "2"] });
  });

  it("counts a non-numeric value in a numeric column as missing", () => {
    expect(summarizeOne({ name: "LifeSpan", type: "numeric" }, [3, "unknown", 80]))
      .toEqual({ name: "LifeSpan", type: "numerical", missing: 1, min: 3, max: 80 });
  });

  it("summarizes a typed numeric column whose values are all missing", () => {
    expect(summarizeOne({ name: "LifeSpan", type: "numeric" }, ["", null]))
      .toEqual({ name: "LifeSpan", type: "numerical", missing: 2 });
  });

  it("omits unit and description when CODAP has none, and keeps them when it does", () => {
    expect(summarizeOne({ name: "A", unit: "", description: null }, [1])).toEqual(
      { name: "A", type: "numerical", missing: 0, min: 1, max: 1 });
    expect(summarizeOne({ name: "A", unit: "kg", description: "Body mass" }, [1])).toEqual(
      { name: "A", type: "numerical", unit: "kg", description: "Body mass", missing: 0, min: 1, max: 1 });
  });

  it("handles a collection with no cases", () => {
    const summary = summarizeDataset({ name: "D", collections: [{ name: "Cases", attrs: [{ name: "A" }], cases: [] }] });
    expect(summary.collections[0]).toEqual({ name: "Cases", caseCount: 0,
      attributes: [{ name: "A", type: "categorical", missing: 0, categoryCount: 0, categories: [] }] });
  });

  it("leaves out hidden attributes", () => {
    const summary = summarizeDataset({ name: "D", collections: [{ name: "Cases",
      attrs: [{ name: "A" }, { name: "Secret", hidden: true }], cases: [{ A: 1, Secret: 2 }] }] });
    expect(summary.collections[0].attributes.map((a) => a.name)).toEqual(["A"]);
  });

  it("keeps collections in order with their own case counts, and falls back to the name for the title", () => {
    const summary = summarizeDataset({ name: "Mammals", collections: [
      { name: "Diets", attrs: [{ name: "Diet" }], cases: [{ Diet: "meat" }, { Diet: "plants" }] },
      { name: "Cases", attrs: [{ name: "Mass" }], cases: [1, 2, 3, 4, 5].map((Mass) => ({ Mass })) },
    ] });
    expect(summary.name).toBe("Mammals");
    expect(summary.title).toBe("Mammals");
    expect(summary.collections.map((c) => [c.name, c.caseCount])).toEqual([["Diets", 2], ["Cases", 5]]);
    expect(summary.collections[0].attributes[0].categoryCount).toBe(2);
    expect(summary.collections[1].attributes[0]).toMatchObject({ min: 1, max: 5 });
  });

  it("uses the dataset's title when it has one", () => {
    expect(summarizeDataset({ name: "m", title: "Mammals of the World", collections: [] }).title)
      .toBe("Mammals of the World");
  });
});
