// Computes what DAVAI needs to describe a dataset, so the dataset's cases are never sent
// to the model. Pure functions: the caller fetches the structure and cases from CODAP.

export type AttributeKind = "numerical" | "categorical" | "date";

export interface IAttributeInput {
  name: string;
  type?: string | null;
  unit?: string | null;
  description?: string | null;
  hidden?: boolean;
  // CODAP's listed order for a categorical attribute, when known.
  categoryOrder?: string[];
}

export interface ICollectionInput {
  name: string;
  attrs: IAttributeInput[];
  // One values object per case. Set-aside cases must already be removed.
  cases: Array<Record<string, unknown>>;
}

export interface IDatasetInput {
  name: string;
  title?: string | null;
  collections: ICollectionInput[];
}

export interface IAttributeSummary {
  name: string;
  type: AttributeKind;
  unit?: string;
  description?: string;
  missing: number;
  min?: number;
  max?: number;
  categoryCount?: number;
  categories?: string[];
  examples?: string[];
  earliest?: string;
  latest?: string;
}

export interface ICollectionSummary {
  name: string;
  caseCount: number;
  attributes: IAttributeSummary[];
}

export interface IDatasetSummary {
  name: string;
  title: string;
  collections: ICollectionSummary[];
}

const kMaxCategoriesListed = 3;

export const isMissing = (v: unknown): boolean =>
  v === null || v === undefined || (typeof v === "string" && v.trim() === "");

export const toNumber = (v: unknown): number | undefined => {
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v !== "string" || v.trim() === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};

// Date.parse accepts far too much ("Group 1" is a date in V8), so untyped values only
// count as dates when they look like one.
const kDateLike = /^\s*(\d{4}-\d{1,2}(-\d{1,2})?([T ].*)?|\d{1,2}\/\d{1,2}\/\d{2,4}.*)$/;
const looksLikeDate = (v: unknown) =>
  typeof v === "string" && kDateLike.test(v) && !Number.isNaN(Date.parse(v));

const toTime = (v: unknown): number | undefined => {
  if (typeof v !== "string" && typeof v !== "number") return undefined;
  const t = typeof v === "number" ? v : Date.parse(v);
  return Number.isNaN(t) ? undefined : t;
};

const kCodapTypes: Record<string, AttributeKind> = {
  numeric: "numerical",
  categorical: "categorical",
  date: "date",
};

export const inferAttributeKind = (codapType: string | null | undefined, values: unknown[]): AttributeKind => {
  const known = codapType ? kCodapTypes[codapType] : undefined;
  if (known) return known;

  const present = values.filter((v) => !isMissing(v));
  if (present.length === 0) return "categorical";
  if (present.every((v) => toNumber(v) !== undefined)) return "numerical";
  if (present.every(looksLikeDate)) return "date";
  return "categorical";
};

// Distinct values in CODAP's order where it gives one; values it doesn't list follow in the
// order they first appear. Listed categories that no case has are dropped.
export const orderCategories = (present: string[], categoryOrder?: string[]): string[] => {
  const distinct = Array.from(new Set(present));
  if (!categoryOrder?.length) return distinct;
  const has = new Set(distinct);
  const listed = categoryOrder.filter((c) => has.has(c));
  const listedSet = new Set(listed);
  return [...listed, ...distinct.filter((c) => !listedSet.has(c))];
};

const summarizeAttribute = (attr: IAttributeInput, values: unknown[]): IAttributeSummary => {
  const type = inferAttributeKind(attr.type, values);
  const summary: IAttributeSummary = { name: attr.name, type, missing: 0 };
  if (attr.unit) summary.unit = attr.unit;
  if (attr.description) summary.description = attr.description;

  if (type === "numerical") {
    const numbers = values.map(toNumber).filter((n): n is number => n !== undefined);
    summary.missing = values.length - numbers.length;
    if (numbers.length > 0) {
      summary.min = numbers.reduce((a, b) => Math.min(a, b));
      summary.max = numbers.reduce((a, b) => Math.max(a, b));
    }
  } else if (type === "date") {
    const dated = values
      .map((v) => ({ v, t: isMissing(v) ? undefined : toTime(v) }))
      .filter((d): d is { v: unknown; t: number } => d.t !== undefined);
    summary.missing = values.length - dated.length;
    if (dated.length > 0) {
      summary.earliest = String(dated.reduce((a, b) => (b.t < a.t ? b : a)).v);
      summary.latest = String(dated.reduce((a, b) => (b.t > a.t ? b : a)).v);
    }
  } else {
    const present = values.filter((v) => !isMissing(v)).map(String);
    summary.missing = values.length - present.length;
    const categories = orderCategories(present, attr.categoryOrder);
    summary.categoryCount = categories.length;
    if (categories.length <= kMaxCategoriesListed) {
      summary.categories = categories;
    } else {
      summary.examples = categories.slice(0, kMaxCategoriesListed);
    }
  }
  return summary;
};

export const summarizeDataset = (input: IDatasetInput): IDatasetSummary => ({
  name: input.name,
  title: input.title || input.name,
  collections: input.collections.map((collection) => ({
    name: collection.name,
    caseCount: collection.cases.length,
    attributes: collection.attrs
      .filter((attr) => !attr.hidden)
      .map((attr) => summarizeAttribute(attr, collection.cases.map((c) => c[attr.name]))),
  })),
});
