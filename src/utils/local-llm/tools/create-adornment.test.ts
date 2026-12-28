import { adornmentTypeNames, createAdornmentTool } from "./create-adornment";
import { ILocalToolContext } from "./registry";

const graphs = [{ id: 42, title: "Heights" }];
const send = jest.fn();
const ctx = {
  graphs: () => graphs,
  selectedGraphId: () => "42",
  sendCODAPRequest: send,
} as unknown as ILocalToolContext;

beforeEach(() => jest.clearAllMocks());

it("normalizes type aliases and sends the canonical adornment create", async () => {
  send.mockResolvedValue({ success: true, values: { type: "Standard Deviation", data: [{ min: 1, max: 9, mean: 5 }] } });
  const v = createAdornmentTool.validate({ type: "std dev" }, ctx);
  expect(v.ok).toBe(true);
  await createAdornmentTool.execute((v as any).resolved, ctx);
  expect(send).toHaveBeenCalledWith({
    action: "create",
    resource: "component[42].adornment",
    values: { type: "Standard Deviation" },
  });
});

it("reports the computed value from the create response (Mean)", async () => {
  send.mockResolvedValue({ success: true, values: { type: "Mean", data: [{ mean: 10.79 }] } });
  const v = createAdornmentTool.validate({ type: "mean" }, ctx);
  const out = await createAdornmentTool.execute((v as any).resolved, ctx);
  expect(out).toContain("10.79");
});

it("reports LSRL slope/intercept/rSquared", async () => {
  send.mockResolvedValue({ success: true, values: { type: "LSRL", data: [{ slope: -1.98, intercept: 46.08, rSquared: 0.29 }] } });
  const v = createAdornmentTool.validate({ type: "least squares line" }, ctx);
  const out = await createAdornmentTool.execute((v as any).resolved, ctx);
  expect(out).toContain("-1.98");
  expect(out).toContain("46.08");
});

it("rejects unknown types with the options list", () => {
  const v = createAdornmentTool.validate({ type: "mode" }, ctx);
  expect(v.ok).toBe(false);
  expect((v as any).error).toContain("mean");
});

it("summarizes CODAP rejection (wrong plot type) correctively using the documented top-level error shape", async () => {
  send.mockResolvedValue({ success: false, error: "not applicable" });
  const v = createAdornmentTool.validate({ type: "lsrl" }, ctx);
  const out = await createAdornmentTool.execute((v as any).resolved, ctx);
  expect(out).toMatch(/could not be added/i);
  expect(out).toContain("not applicable");
});

it("falls back to values.error when the top-level error is absent (tolerance)", async () => {
  send.mockResolvedValue({ success: false, values: { error: "nested not applicable" } });
  const v = createAdornmentTool.validate({ type: "lsrl" }, ctx);
  const out = await createAdornmentTool.execute((v as any).resolved, ctx);
  expect(out).toMatch(/could not be added/i);
  expect(out).toContain("nested not applicable");
});

describe("corrective retry options on failure", () => {
  // A richer graph list than the top-level `graphs` fixture: one univariate (x only, no y),
  // one scatterplot (both axes), and one with neither axis set (should never be listed).
  const mixedGraphs = [
    { id: 42, title: "Heights", xAttributeName: "Height" }, // univariate
    { id: 43, title: "Height vs Mass", xAttributeName: "Height", yAttributeName: "Mass" }, // scatterplot
    { id: 44, title: "Empty" }, // neither axis — not compatible with anything
  ];
  const mixedCtx = { ...ctx, graphs: () => mixedGraphs } as unknown as ILocalToolContext;

  it("a Mean/Median/Standard-Deviation failure lists only univariate graphs (by title), " +
    "not scatterplots", async () => {
    send.mockResolvedValue({ success: false, error: "not applicable" });
    const v = createAdornmentTool.validate({ type: "mean", graph: "Heights" }, mixedCtx);
    const out = await createAdornmentTool.execute((v as any).resolved, mixedCtx);
    expect(out).toContain("Univariate graphs: Heights.");
    expect(out).not.toContain("Height vs Mass");
  });

  it("an LSRL failure lists only scatterplots (both axes set), not univariate graphs", async () => {
    send.mockResolvedValue({ success: false, error: "not applicable" });
    const v = createAdornmentTool.validate({ type: "lsrl", graph: "Heights" }, mixedCtx);
    const out = await createAdornmentTool.execute((v as any).resolved, mixedCtx);
    expect(out).toContain("Scatterplots: Height vs Mass.");
    expect(out).not.toContain("Univariate graphs");
  });

  it("says no compatible graph exists when none qualify", async () => {
    send.mockResolvedValue({ success: false, error: "not applicable" });
    const noneCompatibleCtx = {
      ...ctx, graphs: () => [{ id: 44, title: "Empty" }], selectedGraphId: () => "44",
    } as unknown as ILocalToolContext;
    const v = createAdornmentTool.validate({ type: "mean" }, noneCompatibleCtx);
    const out = await createAdornmentTool.execute((v as any).resolved, noneCompatibleCtx);
    expect(out).toContain("No compatible graph exists — create one with create_graph.");
  });

  it("falls back to a graph's name when it has no title", async () => {
    send.mockResolvedValue({ success: false, error: "not applicable" });
    const untitledCtx = {
      ...ctx, graphs: () => [{ id: 50, name: "graph50", xAttributeName: "Height" }], selectedGraphId: () => "50",
    } as unknown as ILocalToolContext;
    const v = createAdornmentTool.validate({ type: "mean" }, untitledCtx);
    const out = await createAdornmentTool.execute((v as any).resolved, untitledCtx);
    expect(out).toContain("Univariate graphs: graph50.");
  });

  // Uses the shared, RESOLVABLE graphLabel from resolve.ts, which never produces an empty string.
  it("treats an empty-string title as absent (not a blank list entry) and falls through to the " +
    "descriptive fallback when name is also absent", async () => {
    send.mockResolvedValue({ success: false, error: "not applicable" });
    const emptyTitleCtx = {
      ...ctx, graphs: () => [{ id: 51, title: "", xAttributeName: "Height" }], selectedGraphId: () => "51",
    } as unknown as ILocalToolContext;
    const v = createAdornmentTool.validate({ type: "mean" }, emptyTitleCtx);
    const out = await createAdornmentTool.execute((v as any).resolved, emptyTitleCtx);
    expect(out).toContain("Univariate graphs: the Height dot plot.");
    expect(out).not.toBe("Univariate graphs: .");
  });

  it("falls back to a descriptive phrase (not a raw id) when both title and name are absent", async () => {
    send.mockResolvedValue({ success: false, error: "not applicable" });
    const idOnlyCtx = {
      ...ctx, graphs: () => [{ id: 52, xAttributeName: "Height", yAttributeName: "Mass" }], selectedGraphId: () => "52",
    } as unknown as ILocalToolContext;
    const v = createAdornmentTool.validate({ type: "lsrl" }, idOnlyCtx);
    const out = await createAdornmentTool.execute((v as any).resolved, idOnlyCtx);
    expect(out).toContain("Scatterplots: the Height vs Mass scatterplot.");
  });

  // When exactly one compatible graph exists, name it directly as the retry argument (not just
  // listed) so the model has a copy-pasteable fix, not just information.
  it("names the single compatible graph as the retry argument when exactly one exists", async () => {
    send.mockResolvedValue({ success: false, error: "not applicable" });
    const v = createAdornmentTool.validate({ type: "mean", graph: "Heights" }, mixedCtx);
    const out = await createAdornmentTool.execute((v as any).resolved, mixedCtx);
    expect(out).toContain('Call create_adornment again now with "graph": "Heights".');
  });

  it("does not append a named-graph retry instruction when zero graphs are compatible", async () => {
    send.mockResolvedValue({ success: false, error: "not applicable" });
    const noneCompatibleCtx = {
      ...ctx, graphs: () => [{ id: 44, title: "Empty" }], selectedGraphId: () => "44",
    } as unknown as ILocalToolContext;
    const v = createAdornmentTool.validate({ type: "mean" }, noneCompatibleCtx);
    const out = await createAdornmentTool.execute((v as any).resolved, noneCompatibleCtx);
    expect(out).not.toContain("Call create_adornment again now with");
  });

  it("does not append a named-graph retry instruction when multiple graphs are compatible", async () => {
    send.mockResolvedValue({ success: false, error: "not applicable" });
    const twoUnivariateCtx = {
      ...ctx,
      graphs: () => [
        { id: 70, title: "Heights", xAttributeName: "Height" },
        { id: 71, title: "Weights", xAttributeName: "Weight" },
      ],
      selectedGraphId: () => "70",
    } as unknown as ILocalToolContext;
    const v = createAdornmentTool.validate({ type: "mean" }, twoUnivariateCtx);
    const out = await createAdornmentTool.execute((v as any).resolved, twoUnivariateCtx);
    expect(out).not.toContain("Call create_adornment again now with");
  });
});

// resolved.graphTitle (used in BOTH the success and failure result sentences) uses the shared
// graphLabel, which is empty-string-safe.
describe("resolved graphTitle uses the shared graphLabel", () => {
  it("an empty-string title does not surface as \"undefined\" or a blank quoted label in the " +
    "success message", async () => {
    send.mockResolvedValue({ success: true, values: { type: "Mean", data: [{ mean: 10.79 }] } });
    const emptyTitleCtx = {
      ...ctx, graphs: () => [{ id: 60, title: "", xAttributeName: "Height" }], selectedGraphId: () => "60",
    } as unknown as ILocalToolContext;
    const v = createAdornmentTool.validate({ type: "mean" }, emptyTitleCtx);
    const out = await createAdornmentTool.execute((v as any).resolved, emptyTitleCtx);
    expect(out).toContain('Added Mean adornment to "the Height dot plot"');
    expect(out).not.toContain("undefined");
    expect(out).not.toContain('to ""');
  });

  it("a title-less, name-less graph gets a descriptive label (not \"undefined\") in the failure message", async () => {
    send.mockResolvedValue({ success: false, error: "not applicable" });
    const idOnlyCtx = {
      ...ctx, graphs: () => [{ id: 61, xAttributeName: "Height" }], selectedGraphId: () => "61",
    } as unknown as ILocalToolContext;
    const v = createAdornmentTool.validate({ type: "mean" }, idOnlyCtx);
    const out = await createAdornmentTool.execute((v as any).resolved, idOnlyCtx);
    expect(out).toContain('could not be added to "the Height dot plot"');
    expect(out).not.toContain("undefined");
  });
});

describe("several adornments in one call", () => {
  const mixedCtx = {
    ...ctx,
    graphs: () => [
      { id: 42, title: "Heights", xAttributeName: "Height" },
      { id: 43, title: "Height vs Mass", xAttributeName: "Height", yAttributeName: "Mass" },
    ],
  } as unknown as ILocalToolContext;

  it("adds several adornments in one call and reports each", async () => {
    send.mockResolvedValueOnce({ success: true, values: { data: [{ median: 12 }] } })
        .mockResolvedValueOnce({ success: true, values: { data: [{ mean: 13.3, min: 2, max: 24 }] } });
    const v = createAdornmentTool.validate({ types: ["median", "std dev", "Median"] }, ctx);
    expect(v).toMatchObject({ ok: true, resolved: { types: ["Median", "Standard Deviation"] } });
    const out = await createAdornmentTool.execute((v as any).resolved, ctx);
    expect(send).toHaveBeenCalledTimes(2);
    expect(out).toBe(
      'Added Median adornment to "Heights": median 12. ' +
      'Added Standard Deviation adornment to "Heights": mean 13.3, range 2 to 24.',
    );
  });

  it("keeps going when one of several adornments is refused", async () => {
    send.mockResolvedValueOnce({ success: false, error: "not a scatterplot" })
        .mockResolvedValueOnce({ success: true, values: { data: [{ mean: 13.3 }] } });
    const v = createAdornmentTool.validate({ types: ["lsrl", "mean"] }, mixedCtx);
    const out = await createAdornmentTool.execute((v as any).resolved, mixedCtx);
    expect(out).toContain("The LSRL adornment could not be added");
    expect(out).toContain('Call create_adornment again now with only "types": ["LSRL"] and "graph": "Height vs Mass".');
    expect(out).toContain("Added Mean adornment");
  });

  it("a refused single type keeps the plain retry hint", async () => {
    send.mockResolvedValueOnce({ success: false, error: "not a scatterplot" });
    const v = createAdornmentTool.validate({ type: "lsrl" }, mixedCtx);
    const out = await createAdornmentTool.execute((v as any).resolved, mixedCtx);
    expect(out).toContain('Call create_adornment again now with "graph": "Height vs Mass".');
    expect(out).not.toContain("with only");
  });

  it("accepts a single string as a one-item types list", () => {
    expect(createAdornmentTool.validate({ types: "median" }, ctx))
      .toMatchObject({ ok: true, resolved: { types: ["Median"] } });
  });

  // Models send the list as JSON text, on its own or as the only entry of a list.
  it.each([
    [["[\"mean\"]"], ["Mean"]],
    [["\"mean\""], ["Mean"]],
    [["[\"median\", \"standard deviation\"]"], ["Median", "Standard Deviation"]],
  ])("reads the names out of types %j", (types, resolved) => {
    expect(createAdornmentTool.validate({ graph: "Heights", types }, ctx))
      .toMatchObject({ ok: true, resolved: { types: resolved } });
  });

  it("asks for a type when the JSON text is an empty list", () => {
    expect((createAdornmentTool.validate({ types: ["[]"] }, ctx) as any).error)
      .toContain("Give at least one adornment type.");
  });

  it("rejects a types value that is neither a list nor a string", () => {
    expect(createAdornmentTool.validate({ types: 5 }, ctx)).toEqual({
      ok: false,
      error: '"types" must be a list of adornment types, for example ["mean", "median"]. ' +
        "Available: mean, median, standard deviation, lsrl, count, percent.",
    });
  });

  it("lets types win over type when both are given", () => {
    expect(createAdornmentTool.validate({ type: "mean", types: ["median"] }, ctx))
      .toMatchObject({ ok: true, resolved: { types: ["Median"] } });
    expect(createAdornmentTool.validate({ type: "mean", types: "median" }, ctx))
      .toMatchObject({ ok: true, resolved: { types: ["Median"] } });
  });

  it("rejects an unknown name in a list and an empty list", () => {
    expect(createAdornmentTool.validate({ types: ["mean", "mode"] }, ctx)).toMatchObject({ ok: false });
    expect((createAdornmentTool.validate({ types: ["mean", "mode"] }, ctx) as any).error).toContain("\"mode\"");
    expect((createAdornmentTool.validate({ types: [] }, ctx) as any).error)
      .toBe("Give at least one adornment type. Available: mean, median, standard deviation, lsrl, count, percent.");
  });
});

describe("count and percent", () => {
  const habitatGraphs = [
    { id: 42, title: "Habitats", xAttributeName: "Habitat" },
    { id: 44, title: "Empty" },
  ];
  const habitatCtx = {
    ...ctx, graphs: () => habitatGraphs, selectedGraphId: () => "42",
  } as unknown as ILocalToolContext;
  const run = async (args: Record<string, unknown>, context = habitatCtx) => {
    const v = createAdornmentTool.validate(args, context);
    return createAdornmentTool.execute((v as any).resolved, context);
  };

  it("sends the CODAP type and reports a single count", async () => {
    send.mockResolvedValue({ success: true, values: { type: "Count", data: [{ count: 27 }] } });
    expect(await run({ type: "count" })).toBe('Added Count adornment to "Habitats": count 27.');
    expect(send).toHaveBeenCalledWith({
      action: "create", resource: "component[42].adornment", values: { type: "Count" },
    });
  });

  it("reports the percent of each part of the plot with its category", async () => {
    send.mockResolvedValue({ success: true, values: { type: "Percent", data: [
      { percent: "88.89%", categories: { Habitat: "land" } },
      { percent: "11.11%", categories: { Habitat: "water" } },
    ] } });
    expect(await run({ type: "percentage" })).toBe(
      'Added Percent adornment to "Habitats": percent 88.89% (Habitat land), 11.11% (Habitat water).');
    expect(send).toHaveBeenCalledWith({
      action: "create", resource: "component[42].adornment", values: { type: "Percent" },
    });
  });

  it("names every category that defines a part, and keeps a count of zero", async () => {
    send.mockResolvedValue({ success: true, values: { data: [
      { count: 0, categories: { Habitat: "land", Diet: "meat" } },
      { count: 3, categories: {} },
    ] } });
    expect(await run({ type: "Count" })).toBe(
      'Added Count adornment to "Habitats": count 0 (Habitat land, Diet meat), 3.');
  });

  it("says the value was not reported when the response holds none", async () => {
    send.mockResolvedValue({ success: true, values: { data: [] } });
    expect(await run({ type: "count" })).toBe('Added Count adornment to "Habitats": value not reported.');
  });

  it("adds both in one call", async () => {
    send.mockResolvedValueOnce({ success: true, values: { data: [{ count: 27 }] } })
        .mockResolvedValueOnce({ success: true, values: { data: [{ percent: "100%" }] } });
    expect(await run({ types: ["count", "percent"] })).toBe(
      'Added Count adornment to "Habitats": count 27. Added Percent adornment to "Habitats": percent 100%.');
  });

  it("offers any graph with an axis when CODAP refuses one", async () => {
    send.mockResolvedValue({ success: false, error: "not applicable" });
    expect(await run({ type: "count", graph: "Empty" })).toBe(
      'The Count adornment could not be added to "Empty": not applicable. Count and percent need a graph ' +
      "with an attribute on an axis. Graphs with an attribute: Habitats. " +
      'Call create_adornment again now with "graph": "Habitats".');
  });
});

describe("adornmentTypeNames", () => {
  it.each([
    [["[\"mean\"]"], ["mean"]],
    [["\"mean\""], ["mean"]],
    [["[\"median\", \"standard deviation\"]"], ["median", "standard deviation"]],
    ["[\"mean\", \"median\"]", ["mean", "median"]],
    ["mean", ["mean"]],
    [["mean", "median"], ["mean", "median"]],
    [["  mean ", "'median'"], ["mean", "median"]],
    [["[mean"], ["[mean"]],
  ])("turns %j into %j", (value, names) => {
    expect(adornmentTypeNames(value)).toEqual(names);
  });

  it.each([5, null, undefined, { mean: true }])("has no names for %j", (value) => {
    expect(adornmentTypeNames(value)).toBeNull();
  });
});
