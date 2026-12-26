// Prints a results file laid out for the results spreadsheet, as one JSON object.
//   npx tsx scripts/test-harness/sheet-cli.ts <results.json>
import { readFileSync } from "fs";
import {
  runRows, runsHeader, summaryHeader, summaryRow, transcriptColumns, transcriptFirstColumn
} from "./sheet-rows";
import { ExecutionResult } from "./types";

const [file] = process.argv.slice(2);
if (file) {
  const result: ExecutionResult = JSON.parse(readFileSync(file, "utf8"));
  process.stdout.write(`${JSON.stringify({
    summaryHeader, summaryRow: summaryRow(result),
    runsHeader, runRows: runRows(result),
    transcriptFirstColumn: transcriptFirstColumn(), transcriptColumns: transcriptColumns(result)
  })}\n`);
} else {
  process.stderr.write("Usage: tsx scripts/test-harness/sheet-cli.ts <results.json>\n");
  process.exitCode = 1;
}
