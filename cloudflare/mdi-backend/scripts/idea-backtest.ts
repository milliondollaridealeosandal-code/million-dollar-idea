// Historical backtest: score old startup ideas as they looked on a past date, then compare with what happened.
//
// Usage (from cloudflare/mdi-backend):
//   node scripts/idea-backtest.ts check              # leak-check every case (dates, company names)
//   node scripts/idea-backtest.ts prompts <run>      # write one chat prompt per case into idea-validation/backtest/runs/<run>/prompts/
//   node scripts/idea-backtest.ts score <run>        # read pasted answers from runs/<run>/answers/, freeze scores, then compare with outcomes
//
// Answers: save each chat reply as answers/BT01.txt … and the recognition reply as answers/recognition.txt.
// Outcome labels are loaded only after every score has been written to scores.json.

import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { RUBRIC, HISTORICAL_PROMPT_VERSION } from "../idea-validation.ts";
import { leakProblems, chatPrompt, parseResearchPacket, recognitionPrompt, extractJson, scoreAnswer, backtestStats, type BacktestCase, type OutcomeLabel, type ScoredRow } from "./backtest-lib.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.resolve(here, "../../../idea-validation/backtest");
const cases: BacktestCase[] = JSON.parse(readFileSync(path.join(dir, "cases.json"), "utf8")).cases;
const loadOutcomes = () => JSON.parse(readFileSync(path.join(dir, "outcomes.json"), "utf8")) as { horizon: string; rule: string; labels: OutcomeLabel[] };

function check() {
  const labels = loadOutcomes().labels;
  const problems = cases.flatMap((item) => leakProblems(item, labels.find((label) => label.id === item.id)));
  const missing = cases.filter((item) => !labels.some((label) => label.id === item.id)).map((item) => item.id + ": no outcome label");
  const all = [...problems, ...missing];
  if (all.length) { console.error(all.join("\n")); process.exit(1); }
  console.log(`${cases.length} cases clean: no later years, no company names, every case has a label.`);
}

/** Loads research/<id>.txt (a NotebookLM paste) for cases with a researchCutoff, keeping only rows dated on or before it. */
function loadPacket(item: BacktestCase, label?: OutcomeLabel) {
  const file = path.join(dir, "research", item.id + ".txt");
  if (!item.researchCutoff || !existsSync(file)) return null;
  return parseResearchPacket(readFileSync(file, "utf8"), item.researchCutoff, label?.aliases ?? []);
}

function research(id: string) {
  const item = cases.find((c) => c.id === id);
  if (!item?.researchCutoff) throw new Error(id + " has no researchCutoff in cases.json");
  const packet = loadPacket(item, loadOutcomes().labels.find((l) => l.id === id));
  if (!packet) throw new Error("Paste the NotebookLM answer into idea-validation/backtest/research/" + id + ".txt first.");
  console.log(`${id}: kept ${packet.research.findings.length} facts from ${packet.research.sources.length} sources (cutoff ${item.researchCutoff}).`);
  for (const f of packet.research.findings) console.log(`  [${f.sources.join(",")}] ${f.topic}: ${f.fact}`);
  if (packet.rejected.length) console.log(`Rejected ${packet.rejected.length}:\n` + packet.rejected.map((r) => `  ${r.reason}: ${r.line.slice(0, 100)}`).join("\n"));
}

function prompts(run: string) {
  check();
  const out = path.join(dir, "runs", run, "prompts");
  mkdirSync(out, { recursive: true });
  mkdirSync(path.join(dir, "runs", run, "answers"), { recursive: true });
  const labels = loadOutcomes().labels;
  for (const item of cases) {
    const packet = loadPacket(item, labels.find((l) => l.id === item.id));
    writeFileSync(path.join(out, item.id + ".txt"), chatPrompt(item, RUBRIC, packet?.research));
    if (packet) writeFileSync(path.join(dir, "runs", run, item.id + "-research.json"), JSON.stringify(packet, null, 2));
  }
  writeFileSync(path.join(out, "recognition.txt"), recognitionPrompt(cases));
  console.log(`Wrote ${cases.length + 1} prompts to ${path.relative(process.cwd(), out)}`);
}

function score(run: string, reviewer: string) {
  const runDir = path.join(dir, "runs", run);
  const answersDir = path.join(runDir, "answers");
  const rows: any[] = [];
  const errors: string[] = [];
  for (const item of cases) {
    const file = path.join(answersDir, item.id + ".txt");
    if (!existsSync(file)) { errors.push(item.id + ": no answer yet"); continue; }
    try {
      const result = scoreAnswer(extractJson(readFileSync(file, "utf8")), item);
      rows.push({ id: item.id, asOf: item.asOf, title: item.input.title, overall: result.overall, verdict: result.verdict, scores: Object.fromEntries(result.metrics.map((m) => [m.id, m.score])), result });
    } catch (error) { errors.push((error as Error).message); }
  }
  let recognition: any[] = [];
  const recFile = path.join(answersDir, "recognition.txt");
  if (existsSync(recFile)) recognition = extractJson(readFileSync(recFile, "utf8")) as any[];

  // Freeze scores before looking at outcomes.
  writeFileSync(path.join(runDir, "scores.json"), JSON.stringify({ reviewer, rubricVersion: RUBRIC.version, promptVersion: HISTORICAL_PROMPT_VERSION, scoredAt: new Date().toISOString(), rows, recognition, errors }, null, 2));
  if (errors.length) console.log("Not scored:\n  " + errors.join("\n  "));
  if (!rows.length) return;

  const outcomes = loadOutcomes();
  const joined: (ScoredRow & any)[] = rows.map((row) => {
    const label = outcomes.labels.find((l) => l.id === row.id)!;
    const rec = recognition.find((r) => r.id === row.id);
    const guessed = Boolean(rec?.recognized && rec.confidence !== "low" && label.aliases.some((alias) => String(rec.guess ?? "").toLowerCase().includes(alias.toLowerCase())));
    return { ...row, outcome: label.outcome, company: label.company, why: label.reason, recognized: guessed, guess: rec?.guess ?? "" };
  });
  const stats = backtestStats(joined);
  const clean = joined.filter((row) => !row.recognized);
  const cleanStats = backtestStats(clean);
  const f = (n: number) => (Number.isNaN(n) ? "–" : n.toFixed(0));
  const pct = (n: number) => (Number.isNaN(n) ? "–" : Math.round(n * 100) + "%");
  const metricIds = RUBRIC.metrics.map((m) => m.id);

  const lines = [
    `# Backtest report: ${run}`,
    "",
    `Reviewer: ${reviewer}. Rubric ${RUBRIC.version}, prompt ${HISTORICAL_PROMPT_VERSION}, no web search. Scored ${new Date().toISOString().slice(0, 10)}.`,
    `Outcome rule (declared before the run, ${outcomes.horizon}): ${outcomes.rule}`,
    "",
    "## Headline",
    "",
    `| | All ${joined.length} cases | Not recognised (${clean.length}) |`,
    "|---|---|---|",
    `| Average score, successes | ${f(stats.meanSuccess)} | ${f(cleanStats.meanSuccess)} |`,
    `| Average score, mixed | ${f(stats.meanMixed)} | ${f(cleanStats.meanMixed)} |`,
    `| Average score, failures | ${f(stats.meanFailure)} | ${f(cleanStats.meanFailure)} |`,
    `| Gap, successes minus failures | ${f(stats.separation)} | ${f(cleanStats.separation)} |`,
    `| Ranking accuracy (a success scores above a failure) | ${pct(stats.rankingAccuracy)} | ${pct(cleanStats.rankingAccuracy)} |`,
    `| Wrong "Strong" calls on failures | ${stats.wrongStrong.join(", ") || "none"} | ${cleanStats.wrongStrong.join(", ") || "none"} |`,
    `| Successes rated Rethink (missed) | ${stats.missedWinners.join(", ") || "none"} | ${cleanStats.missedWinners.join(", ") || "none"} |`,
    "",
    "Ranking accuracy of 50% is a coin flip; 100% means every success outscored every failure.",
    `Recognised by the reviewer (possible contamination): ${stats.recognized.join(", ") || "none"}.`,
    "",
    "## Verdicts against outcomes",
    "",
    "| Outcome | Strong | Promising | Rethink |",
    "|---|---|---|---|",
    ...Object.entries(stats.verdictTable).map(([outcome, v]: any) => `| ${outcome} | ${v.strong} | ${v.promising} | ${v.rethink} |`),
    "",
    "## Every case",
    "",
    `| Case | As of | Company | Outcome | Score | Verdict | ${metricIds.join(" | ")} | Recognised |`,
    `|---|---|---|---|---|---|${metricIds.map(() => "---").join("|")}|---|`,
    ...joined.sort((a, b) => b.overall - a.overall).map((r) => `| ${r.id} | ${r.asOf} | ${r.company} | ${r.outcome} | ${r.overall} | ${r.verdict} | ${metricIds.map((id) => r.scores[id]).join(" | ")} | ${r.recognized ? "yes (" + r.guess + ")" : "no"} |`),
    "",
    "## Reviewer summaries",
    "",
    ...joined.flatMap((r) => [`**${r.id} ${r.company}** (${r.outcome}, ${r.overall} ${r.verdict}): ${r.result.summary}`, `Outcome: ${r.why}`, ""]),
  ];
  writeFileSync(path.join(runDir, "report.md"), lines.join("\n"));
  console.log(lines.slice(0, 24).join("\n"));
  console.log("\nFull report: " + path.relative(process.cwd(), path.join(runDir, "report.md")));
}

/** Save a compact chat answer: {"s": summary, "m": [8 scores in rubric order], "f": [flags set true]} expanded to the review shape. */
function save(run: string, id: string, compact: string) {
  const data = JSON.parse(compact);
  const metricIds = RUBRIC.metrics.map((m) => m.id);
  if (!Array.isArray(data.m) || data.m.length !== metricIds.length) throw new Error("m must list " + metricIds.length + " scores");
  const flagIds = [...RUBRIC.flagCaps, ...RUBRIC.riskFlags].map((f) => f.flag);
  const placeholder = "(not saved in compact mode)";
  const review = {
    summary: String(data.s || placeholder),
    metrics: Object.fromEntries(metricIds.map((id, i) => [id, { score: data.m[i], reason: (data.r?.[i] as string) || placeholder, improve: "" }])),
    flags: Object.fromEntries(flagIds.map((flag) => [flag, (data.f ?? []).includes(flag)])),
    risks: [placeholder, placeholder, placeholder],
    experiments: Array.from({ length: 3 }, () => ({ assumption: placeholder, action: placeholder, targetCustomer: placeholder, timeBox: "-", passCriterion: placeholder })),
    questions: [],
  };
  const out = path.join(dir, "runs", run, "answers");
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, id + ".txt"), "```json\n" + JSON.stringify(review, null, 2) + "\n```\n");
  console.log(`Saved ${id}: ${data.m.join(", ")}${data.f?.length ? " flags " + data.f.join(",") : ""}`);
}

const [command, run, reviewer, extra] = process.argv.slice(2);
if (command === "check") check();
else if (command === "research" && run) research(run);
else if (command === "prompts" && run) prompts(run);
else if (command === "save" && run && reviewer && extra) save(run, reviewer, extra);
else if (command === "score" && run) score(run, reviewer || "unknown reviewer");
else { console.log("Usage: node scripts/idea-backtest.ts check | prompts <run> | score <run> [reviewer]"); process.exit(1); }
