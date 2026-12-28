jest.mock("../../codap-api-utils", () => ({ getAllCollectionCases: jest.fn() }));
import { getAllCollectionCases } from "../../codap-api-utils";
import { updateAttributeTool } from "./update-attribute";
import { ILocalToolContext } from "./registry";

const dc = {
  name: "Mammals",
  collections: [{ name: "Cases", attrs: [{ name: "Height" }, { name: "Speed" }, { name: "Mass" }] }],
};
const send = jest.fn();
const readCases = getAllCollectionCases as jest.Mock;
const casesWith = (name: string, values: unknown[]) =>
  values.map((value, id) => ({ case: { id, values: { [name]: value } } }));
const refreshDataContexts = jest.fn().mockResolvedValue(undefined);
const ctx = {
  dataContexts: () => ({ Mammals: dc }),
  sendCODAPRequest: send,
  refreshDataContexts,
} as unknown as ILocalToolContext;

beforeEach(() => {
  jest.clearAllMocks();
  readCases.mockResolvedValue([]);
  send.mockResolvedValue({ success: true });
});

describe("validate", () => {
  it("resolves dataContext and attribute (ladder rung 2 repair)", () => {
    const v = updateAttributeTool.validate({ dataContext: "mammals", attribute: "height", unit: "meters" }, ctx);
    expect(v.ok).toBe(true);
    expect((v as any).resolved.attributeName).toBe("Height");
    expect((v as any).resolved.dataContextName).toBe("Mammals");
  });

  it("rejects an unknown attribute before any request", () => {
    const v = updateAttributeTool.validate({ dataContext: "Mammals", attribute: "Weight", unit: "kg" }, ctx);
    expect(v.ok).toBe(false);
    expect((v as any).error).toContain("Height");
    expect(send).not.toHaveBeenCalled();
  });

  it("requires at least one change field, and the corrective lists all five", () => {
    const v = updateAttributeTool.validate({ dataContext: "Mammals", attribute: "Height" }, ctx);
    expect(v.ok).toBe(false);
    expect((v as any).error).toMatch(/newName/i);
    expect((v as any).error).toMatch(/formula/i);
    expect((v as any).error).toMatch(/description/i);
    expect((v as any).error).toMatch(/unit/i);
    expect((v as any).error).toMatch(/position/i);
  });

  it("canonicalizes backticked refs in formula (ladder rung 2 repair reaches CODAP)", () => {
    const v = updateAttributeTool.validate({ dataContext: "Mammals", attribute: "Height", formula: "`speed` * 2" }, ctx);
    expect(v.ok).toBe(true);
    expect((v as any).resolved.formula).toBe("`Speed` * 2");
  });

  it("rejects a formula referencing an unknown attribute", () => {
    const v = updateAttributeTool.validate({ dataContext: "Mammals", attribute: "Height", formula: "`Weight` * 2" }, ctx);
    expect(v.ok).toBe(false);
    expect((v as any).error).toContain("Speed");
  });

  it("accepts a position as a 0-based number", () => {
    const v = updateAttributeTool.validate({ dataContext: "Mammals", attribute: "Height", position: 0 }, ctx);
    expect(v.ok).toBe(true);
    expect((v as any).resolved.position).toBe(0);
  });

  it("rejects a negative position, including one that only becomes negative after flooring", () => {
    const whole = updateAttributeTool.validate(
      { dataContext: "Mammals", attribute: "Height", position: -1 }, ctx);
    expect(whole.ok).toBe(false);
    expect((whole as any).error).toMatch(/non-negative/i);

    // Math.floor(-0.1) === -1: a fractional value just above -1 must not slip past a naive
    // "position < 0" check performed before flooring.
    const fractional = updateAttributeTool.validate(
      { dataContext: "Mammals", attribute: "Height", position: -0.1 }, ctx);
    expect(fractional.ok).toBe(false);
    expect((fractional as any).error).toMatch(/non-negative/i);
  });

  it("accepts newName, description, and unit together with formula (multi-field)", () => {
    const v = updateAttributeTool.validate({
      dataContext: "Mammals", attribute: "Height", newName: "HeightM", description: "in meters", unit: "m", formula: "`Speed`",
    }, ctx);
    expect(v.ok).toBe(true);
    const r = (v as any).resolved;
    expect(r.newName).toBe("HeightM");
    expect(r.description).toBe("in meters");
    expect(r.unit).toBe("m");
    expect(r.formula).toBe("`Speed`");
  });
});

describe("execute: single-field updates", () => {
  it("unit alone sends the attribute update with only unit in values", async () => {
    const v = updateAttributeTool.validate({ dataContext: "Mammals", attribute: "Height", unit: "meters" }, ctx);
    const out = await updateAttributeTool.execute((v as any).resolved, ctx);
    expect(send).toHaveBeenCalledWith({
      action: "update",
      resource: "dataContext[Mammals].collection[Cases].attribute[Height]",
      values: { unit: "meters" },
    });
    expect(out).toBe('Updated attribute "Height" in "Mammals": unit set to "meters".');
  });

  it("description alone", async () => {
    const v = updateAttributeTool.validate({ dataContext: "Mammals", attribute: "Height", description: "body height" }, ctx);
    const out = await updateAttributeTool.execute((v as any).resolved, ctx);
    expect(send).toHaveBeenCalledWith({
      action: "update",
      resource: "dataContext[Mammals].collection[Cases].attribute[Height]",
      values: { description: "body height" },
    });
    expect(out).toBe('Updated attribute "Height" in "Mammals": description set to "body height".');
  });

  it("formula alone, canonicalized, and refreshes data contexts", async () => {
    const v = updateAttributeTool.validate({ dataContext: "Mammals", attribute: "Height", formula: "`speed` * 2" }, ctx);
    const out = await updateAttributeTool.execute((v as any).resolved, ctx);
    expect(send).toHaveBeenCalledWith({
      action: "update",
      resource: "dataContext[Mammals].collection[Cases].attribute[Height]",
      values: { formula: "`Speed` * 2" },
    });
    expect(refreshDataContexts).toHaveBeenCalled();
    expect(out).toBe('Updated attribute "Height" in "Mammals": formula set to `Speed` * 2.');
  });

  it("rename alone sends `name` in values, refreshes data contexts, and names the NEW name " +
    "in the result sentence", async () => {
    const v = updateAttributeTool.validate({ dataContext: "Mammals", attribute: "Height", newName: "HeightM" }, ctx);
    const out = await updateAttributeTool.execute((v as any).resolved, ctx);
    expect(send).toHaveBeenCalledWith({
      action: "update",
      resource: "dataContext[Mammals].collection[Cases].attribute[Height]",
      values: { name: "HeightM" },
    });
    expect(refreshDataContexts).toHaveBeenCalled();
    expect(out).toBe('Updated attribute "HeightM" in "Mammals": renamed to "HeightM".');
  });

  it("position alone sends the documented attributeLocation update form, not the attribute update", async () => {
    const v = updateAttributeTool.validate({ dataContext: "Mammals", attribute: "Height", position: 2 }, ctx);
    const out = await updateAttributeTool.execute((v as any).resolved, ctx);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({
      action: "update",
      resource: "dataContext[Mammals].collection[Cases].attributeLocation[Height]",
      values: { collection: "Cases", position: 2 },
    });
    expect(out).toBe('Updated attribute "Height" in "Mammals": moved to position 2.');
  });
});

describe("execute: multi-field (attribute fields + position)", () => {
  it("sends the attribute update THEN the position update, in that order, and reports both outcomes", async () => {
    const v = updateAttributeTool.validate(
      { dataContext: "Mammals", attribute: "Height", unit: "meters", position: 1 }, ctx);
    const out = await updateAttributeTool.execute((v as any).resolved, ctx);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0][0]).toEqual({
      action: "update",
      resource: "dataContext[Mammals].collection[Cases].attribute[Height]",
      values: { unit: "meters" },
    });
    expect(send.mock.calls[1][0]).toEqual({
      action: "update",
      resource: "dataContext[Mammals].collection[Cases].attributeLocation[Height]",
      values: { collection: "Cases", position: 1 },
    });
    expect(out).toBe('Updated attribute "Height" in "Mammals": unit set to "meters"; moved to position 1.');
  });

  it("combines newName + unit + description into one attribute update and one sentence", async () => {
    const v = updateAttributeTool.validate(
      { dataContext: "Mammals", attribute: "Height", newName: "HeightM", unit: "m", description: "body height" }, ctx);
    const out = await updateAttributeTool.execute((v as any).resolved, ctx);
    expect(send).toHaveBeenCalledWith({
      action: "update",
      resource: "dataContext[Mammals].collection[Cases].attribute[Height]",
      values: { name: "HeightM", unit: "m", description: "body height" },
    });
    // Clause order follows a fixed field enumeration order (newName, formula, description, unit,
    // position), consistent across every result sentence.
    expect(out).toBe(
      'Updated attribute "HeightM" in "Mammals": renamed to "HeightM"; description set to "body height"; unit set to "m".'
    );
  });
});

describe("execute: failure handling", () => {
  it("summarizes a CODAP failure on the attribute-update leg using the documented top-level error shape", async () => {
    send.mockResolvedValue({ success: false, error: "duplicate name" });
    const v = updateAttributeTool.validate({ dataContext: "Mammals", attribute: "Height", newName: "Speed" }, ctx);
    const out = await updateAttributeTool.execute((v as any).resolved, ctx);
    expect(out).toMatch(/update failed/i);
    expect(out).toContain("duplicate name");
    expect(refreshDataContexts).not.toHaveBeenCalled();
  });

  it("falls back to values.error when the top-level error is absent (tolerance)", async () => {
    send.mockResolvedValue({ success: false, values: { error: "nested duplicate name" } });
    const v = updateAttributeTool.validate({ dataContext: "Mammals", attribute: "Height", unit: "m" }, ctx);
    const out = await updateAttributeTool.execute((v as any).resolved, ctx);
    expect(out).toMatch(/update failed/i);
    expect(out).toContain("nested duplicate name");
  });

  it("a failing position leg is reported without silently dropping the attribute leg's success", async () => {
    send.mockResolvedValueOnce({ success: true }).mockResolvedValueOnce({ success: false, error: "bad position" });
    const v = updateAttributeTool.validate({ dataContext: "Mammals", attribute: "Height", unit: "m", position: 9 }, ctx);
    const out = await updateAttributeTool.execute((v as any).resolved, ctx);
    expect(out).toContain("unit set to");
    expect(out).toMatch(/position.*failed|failed.*position/i);
    expect(out).toContain("bad position");
  });
});

describe("checking that CODAP could evaluate the formula", () => {
  const update = async (args: Record<string, unknown>) => {
    const v = updateAttributeTool.validate({ dataContext: "Mammals", attribute: "Height", ...args }, ctx);
    return updateAttributeTool.execute((v as any).resolved, ctx);
  };
  const formula = "log10(`Mass`)";
  const help = "Function names are case-sensitive (if, not If); log is base 10, ln is the natural log, and " +
    "isMissing tests for a missing value.";

  it("reports an unknown function and how to correct it", async () => {
    readCases.mockResolvedValue(casesWith("Height", ["❌ Undefined function log10"]));
    expect(await update({ formula })).toBe(
      'Updated attribute "Height" in "Mammals", but CODAP could not evaluate its formula log10(`Mass`): ' +
      `Undefined function log10. Correct the formula with update_attribute. ${help}`);
    expect(readCases).toHaveBeenCalledWith("Mammals", "Cases");
  });

  it("reads a renamed attribute by its new name and still reports the other changes", async () => {
    readCases.mockResolvedValue(casesWith("LogMass", ["❌ Undefined function log10"]));
    expect(await update({ formula, newName: "LogMass", unit: "kg" })).toBe(
      'Updated attribute "LogMass" in "Mammals", but CODAP could not evaluate its formula log10(`Mass`): ' +
      `Undefined function log10. Correct the formula with update_attribute. ${help} ` +
      'Other results: renamed to "LogMass"; unit set to "kg".');
  });

  it("does not call a failed move a change", async () => {
    send.mockResolvedValueOnce({ success: true }).mockResolvedValueOnce({ success: false, error: "bad position" });
    readCases.mockResolvedValue(casesWith("Height", ["❌ Undefined function log10"]));
    const out = await update({ formula, position: 9 });
    expect(out).toContain("could not evaluate its formula");
    expect(out).toMatch(/Other results: moving to position 9 failed: bad position\.$/);
    expect(out).not.toMatch(/changes/i);
  });

  it("reports success when the values are ordinary or cannot be read", async () => {
    const success = 'Updated attribute "Height" in "Mammals": formula set to log10(`Mass`).';
    readCases.mockResolvedValue(casesWith("Height", [1.2, "", null, "low"]));
    expect(await update({ formula })).toBe(success);
    readCases.mockRejectedValue(new Error("timeout"));
    expect(await update({ formula })).toBe(success);
  });

  it("reads no values when no formula was set", async () => {
    await update({ unit: "m" });
    expect(readCases).not.toHaveBeenCalled();
  });
});
