// Agreement check: how closely does the AI reviewer match Leo's own scores?
//
// Reads the ideas and your scores from idea-validation/CALIBRATION.md, runs each
// scored idea through the same scorer the backend uses, and compares the results.
//
// Usage (from cloudflare/mdi-backend):
//   node scripts/idea-eval.ts --dry-run        # parse CALIBRATION.md only, no API calls
//   node scripts/idea-eval.ts                  # score every idea you've filled in
//   node scripts/idea-eval.ts --only C1,C3     # score specific ideas
//   node scripts/idea-eval.ts --list-models    # Gemini models your key can use
//
// Needs GEMINI_API_KEY in the environment. GEMINI_MODEL picks the model
// (default: DEFAULT_GEMINI_MODEL in idea-validation.ts). Each idea is one Gemini call.

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { GoogleGenAI } from "@google/genai";
import { DEFAULT_GEMINI_MODEL, evaluateIdea, overallScore, RUBRIC } from "../idea-validation.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const ideaDir = path.resolve(here, "../../../idea-validation");

// Column headers in CALIBRATION.md → rubric metric ids.
const COLUMN_TO_METRIC: Record<string, string> = {
  Pain: "problem", Evid: "evidence", Fit: "founder", Mkt: "market",
  Pay: "revenue", Diff: "differentiation", Cust: "customer", Feas: "feasibility",
};
// Bold labels in each idea's description → submission fields.
const LABEL_TO_FIELD: Record<string, string> = {
  Problem: "problem", Customer: "customer", Solution: "solution", Evidence: "evidence",
  Competition: "competition", Founder: "founderBackground", Revenue: "revenueModel", Note: "notes",
};

type CalibrationIdea = {
  id: string;
  title: string;
  input: Record<string, string>;
  yourScores: Record<string, number>;
  yourVerdict: string | null;
};

function parseCalibration(markdown: string): CalibrationIdea[] {
  const sections = markdown.split(/^### /m).slice(1);
  return sections.map((section) => {
    const [heading, ...rest] = section.split("\n");
    const match = /^(C\d+)\s+—\s+(.+)$/.exec(heading.trim());
    if (!match) throw new Error("Unexpected heading in CALIBRATION.md: " + heading);
    const body = rest.join("\n");

    const input: Record<string, string> = { title: match[2].trim() };
    const labelPattern = /\*\*([A-Za-z ]+):\*\*\s*([\s\S]*?)(?=\s*\*\*[A-Za-z ]+:\*\*|\n\n|$)/g;
    for (const [, label, value] of body.matchAll(labelPattern)) {
      const field = LABEL_TO_FIELD[label.trim()];
      if (field) input[field] = (input[field] ? input[field] + " " : "") + value.trim();
    }

    const tableLines = body.split("\n").filter((line) => line.trim().startsWith("|"));
    if (tableLines.length < 3) throw new Error(match[1] + ": score table not found.");
    const headers = tableLines[0].split("|").slice(1, -1).map((cell) => cell.trim());
    const cells = tableLines[2].split("|").slice(1, -1).map((cell) => cell.trim());
    const yourScores: Record<string, number> = {};
    let yourVerdict: string | null = null;
    headers.forEach((header, index) => {
      const cell = cells[index] ?? "";
      if (COLUMN_TO_METRIC[header]) {
        if (cell === "") return;
        const score = Number(cell);
        if (!Number.isInteger(score) || score < 0 || score > 10) throw new Error(`${match[1]}: "${header}" must be a whole number 0–10, got "${cell}".`);
        yourScores[COLUMN_TO_METRIC[header]] = score;
      } else if (/verdict/i.test(header) && cell) {
        yourVerdict = normalizeVerdict(cell);
        if (!yourVerdict) throw new Error(`${match[1]}: verdict must be Strong, Promising or Rethink, got "${cell}".`);
      }
    });
    return { id: match[1], title: match[2].trim(), input, yourScores, yourVerdict };
  });
}

function normalizeVerdict(text: string) {
  const lower = text.toLowerCase();
  return RUBRIC.verdicts.find((verdict) => lower.startsWith(verdict.id) || lower.startsWith(verdict.label.toLowerCase()))?.id ?? null;
}

function verdictFromScores(scores: Record<string, number>) {
  const overall = overallScore(scores);
  return [...RUBRIC.verdicts].sort((a, b) => b.min - a.min).find((verdict) => overall >= verdict.min)!.id;
}

function isComplete(idea: CalibrationIdea) {
  return RUBRIC.metrics.every((metric) => typeof idea.yourScores[metric.id] === "number");
}

const pad = (value: unknown, width: number) => String(value).padEnd(width);

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const apiKey = process.env.GEMINI_API_KEY;
  const model = process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;

  if (args.includes("--list-models")) {
    if (!apiKey) throw new Error("Set GEMINI_API_KEY first.");
    const pager = await new GoogleGenAI({ apiKey }).models.list();
    for await (const item of pager) {
      if (!item.supportedActions?.includes("generateContent")) continue;
      const name = String(item.name).replace("models/", "");
      console.log(name + (item.displayName ? "  (" + item.displayName + ")" : ""));
    }
    return;
  }
  const onlyArg = args.find((arg, index) => args[index - 1] === "--only");
  const only = onlyArg ? new Set(onlyArg.split(",").map((id) => id.trim().toUpperCase())) : null;

  const ideas = parseCalibration(readFileSync(path.join(ideaDir, "CALIBRATION.md"), "utf8"))
    .filter((idea) => !only || only.has(idea.id));
  const ready = ideas.filter(isComplete);
  const incomplete = ideas.filter((idea) => !isComplete(idea));

  console.log(`Rubric ${RUBRIC.version}: ${ideas.length} ideas found, ${ready.length} fully scored by you.`);
  if (incomplete.length) console.log("Skipping (scores not filled in yet): " + incomplete.map((idea) => idea.id).join(", "));

  if (dryRun) {
    for (const idea of ideas) {
      console.log(`\n${idea.id} — ${idea.title}`);
      console.log("  fields: " + Object.keys(idea.input).join(", "));
      console.log("  your scores: " + (Object.keys(idea.yourScores).length ? JSON.stringify(idea.yourScores) : "(none)") + (idea.yourVerdict ? "  verdict: " + idea.yourVerdict : ""));
    }
    return;
  }
  if (!ready.length) {
    console.log("\nNothing to compare yet. Fill in your scores in idea-validation/CALIBRATION.md first.");
    return;
  }

  if (!apiKey) throw new Error("Set GEMINI_API_KEY first (see idea-validation/README.md).");
  const ai = new GoogleGenAI({ apiKey });
  console.log("Model: " + model);
  type Row = {
    id: string; title: string; diffs: Record<string, number>; meanAbsDiff: number;
    yourOverall: number; aiOverall: number; yourVerdict: string; aiVerdict: string; verdictMatch: boolean;
    [detail: string]: unknown;
  };
  const rows: Row[] = [];
  const tokens = { input: 0, output: 0 };
  for (const idea of ready) {
    process.stdout.write(`Scoring ${idea.id}… `);
    const { result, usage, model: servedBy } = await evaluateIdea(ai, idea.input, { model });
    tokens.input += usage.inputTokens;
    tokens.output += usage.outputTokens;
    const diffs = Object.fromEntries(result.metrics.map((metric) => [metric.id, metric.score - idea.yourScores[metric.id]]));
    const yourVerdict = idea.yourVerdict ?? verdictFromScores(idea.yourScores);
    rows.push({
      id: idea.id,
      title: idea.title,
      yourScores: idea.yourScores,
      aiScores: Object.fromEntries(result.metrics.map((metric) => [metric.id, metric.score])),
      diffs,
      meanAbsDiff: Object.values(diffs).reduce((sum, diff) => sum + Math.abs(diff), 0) / RUBRIC.metrics.length,
      yourOverall: overallScore(idea.yourScores),
      aiOverall: result.overall,
      yourVerdict,
      aiVerdict: result.verdict,
      verdictMatch: yourVerdict === result.verdict,
      servedBy,
      result,
    });
    console.log("done");
  }

  // Per-idea table: AI score minus your score for each metric.
  const metricIds = RUBRIC.metrics.map((metric) => metric.id);
  const short = Object.fromEntries(Object.entries(COLUMN_TO_METRIC).map(([column, id]) => [id, column]));
  console.log("\nAI minus your score (positive = AI more generous)\n");
  console.log(pad("Idea", 6) + metricIds.map((id) => pad(short[id], 6)).join("") + pad("Mean", 7) + pad("Overall you/AI", 16) + "Verdict you/AI");
  for (const row of rows) {
    console.log(
      pad(row.id, 6) +
      metricIds.map((id) => pad((row.diffs[id] > 0 ? "+" : "") + row.diffs[id], 6)).join("") +
      pad(row.meanAbsDiff.toFixed(1), 7) +
      pad(`${row.yourOverall}/${row.aiOverall}`, 16) +
      `${row.yourVerdict}/${row.aiVerdict}${row.verdictMatch ? "" : "  ✗"}`,
    );
  }

  const perMetric = metricIds.map((id) => ({
    id,
    meanAbsDiff: rows.reduce((sum, row) => sum + Math.abs(row.diffs[id]), 0) / rows.length,
    bias: rows.reduce((sum, row) => sum + row.diffs[id], 0) / rows.length,
  }));
  const overallMean = rows.reduce((sum, row) => sum + row.meanAbsDiff, 0) / rows.length;
  const matches = rows.filter((row) => row.verdictMatch).length;

  console.log("\nPer metric (mean gap, and bias: + means the AI scores higher than you)");
  for (const metric of perMetric) {
    console.log(`  ${pad(short[metric.id], 6)} gap ${metric.meanAbsDiff.toFixed(1)}  bias ${(metric.bias >= 0 ? "+" : "") + metric.bias.toFixed(1)}`);
  }
  const targetMet = overallMean <= 1.0 && matches / rows.length >= 7 / 8;
  console.log(`\nAverage gap per metric: ${overallMean.toFixed(2)} (target ≤ 1.0)`);
  console.log(`Verdicts matching: ${matches}/${rows.length} (target ≥ 7 of 8)`);
  console.log(targetMet ? "Target met: the reviewer agrees with you closely enough." : "Target not met yet: tune the rubric wording for the metrics with the biggest gaps.");
  console.log(`Tokens used: ${tokens.input.toLocaleString()} input, ${tokens.output.toLocaleString()} output (see Google AI Studio for the cost)`);

  const outDir = path.join(ideaDir, "eval-results");
  mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, new Date().toISOString().replace(/[:.]/g, "-") + ".json");
  writeFileSync(outFile, JSON.stringify({ rubricVersion: RUBRIC.version, model, runAt: new Date().toISOString(), overallMean, matches, total: rows.length, perMetric, rows, tokens }, null, 2));
  console.log("Full results saved to " + path.relative(process.cwd(), outFile));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
