// Prints a results file laid out for the results spreadsheet, as one JSON object. With --csv, writes
// that layout to summary.csv, runs.csv and transcripts.csv in a directory instead, and prints each
// file's path and SHA-256.
//   npx tsx scripts/test-harness/sheet-cli.ts <results.json> [--csv <dir>]
import { createHash } from "crypto";
import { mkdirSync, readFileSync, writeFileSync } from "fs";
import path from "path";
import {
  runRows, runsHeader, sheetTables, summaryHeader, summaryRow, toCsv, transcriptColumns,
  transcriptFirstColumn
} from "./sheet-rows";
import { ExecutionResult } from "./types";

const print = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);

function writeCsvFiles(result: ExecutionResult, folder: string) {
  mkdirSync(folder, { recursive: true });
  return Object.fromEntries(Object.entries(sheetTables(result)).map(([name, rows]) => {
    const target = path.resolve(folder, `${name}.csv`);
    const content = Buffer.from(toCsv(rows), "utf8");
    writeFileSync(target, content);
    return [name, { path: target, sha256: createHash("sha256").update(content).digest("hex") }];
  }));
}

const [file, option, dir, ...rest] = process.argv.slice(2);
if (file && (option === undefined || (option === "--csv" && dir && !rest.length))) {
  const result: ExecutionResult = JSON.parse(readFileSync(file, "utf8"));
  print(option ? writeCsvFiles(result, dir) : {
    summaryHeader, summaryRow: summaryRow(result),
    runsHeader, runRows: runRows(result),
    transcriptFirstColumn: transcriptFirstColumn(), transcriptColumns: transcriptColumns(result)
  });
} else {
  process.stderr.write("Usage: tsx scripts/test-harness/sheet-cli.ts <results.json> [--csv <dir>]\n");
  process.exitCode = 1;
}
