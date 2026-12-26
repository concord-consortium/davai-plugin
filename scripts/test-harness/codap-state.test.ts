import { readCodapState } from "./codap-state";

const kContext = {
  name: "Mammals",
  collections: [
    { name: "Diets", attrs: [{ name: "Diet" }] },
    { name: "Cases", attrs: [{ name: "Mammal" }, { name: "Speed" }] }
  ]
};

const kCases: Record<string, any> = {
  Diets: [
    { case: { id: 1, parent: null, values: { Diet: "plants" } } },
    { case: { id: 2, parent: null, values: { Diet: "meat" } } }
  ],
  Cases: [
    { case: { id: 11, parent: 1, values: { Mammal: "Elephant", Speed: 40 } } },
    { case: { id: 12, parent: 1, values: { Mammal: "Horse", Speed: "" } } },
    { case: { id: 13, parent: 2, values: { Mammal: "Lion" } } }
  ]
};

const kResponses: Record<string, any> = {
  "componentList": [{ id: 5, type: "caseTable" }, { id: 7, type: "graph" }, { id: 3, type: "graph" }],
  "component[7]": { id: 7, type: "graph", xAttributeName: "Speed", yAttributeName: null, legendAttributeName: "Diet" },
  "component[3]": { id: 3, type: "graph", xAttributeName: "Mass", yAttributeName: "LifeSpan",
    yAttributeNames: ["LifeSpan", "Height"], y2AttributeName: "Sleep", topSplitAttributeName: "Habitat" },
  "component[7].adornmentList": [{ type: "Median", isVisible: true }, { type: "Mean", isVisible: false }],
  "component[3].adornmentList": [],
  "dataContext[Mammals]": kContext,
  "dataContext[Mammals].collection[Diets].allCases": { cases: kCases.Diets },
  "dataContext[Mammals].collection[Cases].allCases": { cases: kCases.Cases }
};

const fakeSession = (responses: Record<string, any>) => ({
  codapRequest: async (request: any) => request.action === "get" && request.resource in responses
    ? { success: true, values: responses[request.resource] }
    : { success: false, values: { error: "not found" } }
});

describe("readCodapState", () => {
  it("reads each graph's attributes and visible adornments, in CODAP's order", async () => {
    const state = await readCodapState(fakeSession(kResponses));
    expect(state.graphs).toEqual([
      { id: 7, attributes: ["Speed", "Diet"], axes: ["Speed"], adornments: ["Median"] },
      { id: 3, attributes: ["Mass", "LifeSpan", "Height", "Sleep", "Habitat"],
        axes: ["Mass", "LifeSpan", "Height", "Sleep"], adornments: [] }
    ]);
  });

  it("gives one value per childmost case, including attributes in a parent collection", async () => {
    const state = await readCodapState(fakeSession(kResponses));
    expect(state.attributes).toEqual([
      { name: "Diet", collection: "Diets", values: ["plants", "plants", "meat"] },
      { name: "Mammal", collection: "Cases", values: ["Elephant", "Horse", "Lion"] },
      { name: "Speed", collection: "Cases", values: ["40", "", ""] }
    ]);
  });

  it("rejects rather than reporting an empty document when CODAP fails a request", async () => {
    const missing = { ...kResponses };
    delete missing["component[7].adornmentList"];
    await expect(readCodapState(fakeSession(missing)))
      .rejects.toThrow("CODAP request failed: component[7].adornmentList");
    await expect(readCodapState(fakeSession(kResponses), "Nope"))
      .rejects.toThrow("CODAP request failed: dataContext[Nope]");
  });
});
