import { getAllCollectionCases } from "../../codap-api-utils";

// CODAP reports success for a formula it cannot evaluate and puts the error in the cells instead,
// so the only way to find out is to read them. Returns undefined when there is no error, or when
// the values cannot be read: a check that could not run must not make a finished change look failed.
const findFormulaError = async (
  dataContextName: string, collectionName: string, attributeName: string
): Promise<string | undefined> => {
  try {
    const cases = await getAllCollectionCases(dataContextName, collectionName);
    const error = cases
      .map((c: any) => c.case?.values?.[attributeName])
      .find((value: unknown) => typeof value === "string" && value.startsWith("❌"));
    return error?.replace(/^❌\s*/, "").trim();
  } catch {
    return undefined;
  }
};

const kFunctionHelp = " Function names are case-sensitive (if, not If); log is base 10, ln is the natural log, and " +
  "isMissing tests for a missing value.";

// The end of a tool's result sentence when CODAP could not evaluate the formula.
export const formulaErrorClause = async (
  dataContextName: string, collectionName: string, attributeName: string, formula: string
): Promise<string | undefined> => {
  const error = await findFormulaError(dataContextName, collectionName, attributeName);
  if (error === undefined) return undefined;
  const help = /undefined function/i.test(error) ? kFunctionHelp : "";
  return `, but CODAP could not evaluate its formula ${formula}: ${error.replace(/\.$/, "")}. ` +
    `Correct the formula with update_attribute.${help}`;
};
