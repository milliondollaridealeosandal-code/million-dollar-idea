// Pure helpers for the historical backtest (no network). Used by idea-backtest.ts and its tests.
import { RUBRIC, RESEARCH_TOPICS, applyRubric, outputSchema, buildSystemPrompt, submissionText, researchText, normalizeIdeaInput, type ModelReview, type IdeaInput, type Rubric, type MarketResearch, type ResearchTopic } from "../idea-validation.ts";

export type BacktestCase = { id: string; asOf: string; researchCutoff?: string; input: IdeaInput };
export type OutcomeLabel = { id: string; company: string; aliases: string[]; outcome: "success" | "failure" | "mixed"; reason: string };

/** Checks a case for date leaks and its own company names. Returns problems (empty when clean). */
export function leakProblems(item: BacktestCase, label?: OutcomeLabel): string[] {
  const problems: string[] = [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(item.asOf) || Number.isNaN(Date.parse(item.asOf))) problems.push(`${item.id}: asOf must be a date like 2014-12-31`);
  const cutoffYear = Number(item.asOf.slice(0, 4));
  const text = Object.values(item.input).join(" \n ");
  for (const match of text.matchAll(/\b(19|20)\d{2}\b/g)) {
    if (Number(match[0]) > cutoffYear) problems.push(`${item.id}: mentions ${match[0]}, after the ${item.asOf} cutoff`);
  }
  for (const alias of label?.aliases ?? []) {
    const pattern = new RegExp(`\\b${alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
    if (pattern.test(text)) problems.push(`${item.id}: brief names "${alias}", which identifies the company`);
  }
  try { normalizeIdeaInput(item.input); } catch (error) { problems.push(`${item.id}: ${(error as Error).message}`); }
  return problems;
}

/** The full prompt for a chat assistant (ChatGPT etc.): same rubric and historical rule as the Gemini path, plus the answer shape. */
export function chatPrompt(item: BacktestCase, rubric: Rubric = RUBRIC, research?: MarketResearch) {
  const metricLines = rubric.metrics.map((metric) => `    "${metric.id}": { "score": 0, "reason": "...", "improve": "..." }`).join(",\n");
  const flagLines = [...rubric.flagCaps, ...rubric.riskFlags].map((flag) => `    "${flag.flag}": false`).join(",\n");
  return [
    buildSystemPrompt(rubric, { asOf: item.asOf, researchCutoff: research ? item.researchCutoff : undefined }),
    "",
    "## Answer format",
    "Do not search the web or use any tools. Reply with ONLY one JSON object inside a ```json code block, in exactly this shape (scores are whole numbers 0-10; reasons under 600 characters):",
    "```json",
    "{",
    '  "summary": "...",',
    '  "metrics": {',
    metricLines,
    "  },",
    '  "flags": {',
    flagLines,
    "  },",
    '  "risks": ["...", "...", "..."],',
    '  "experiments": [{ "assumption": "...", "action": "...", "targetCustomer": "...", "timeBox": "...", "passCriterion": "..." }],',
    '  "questions": ["..."]',
    "}",
    "```",
    "",
    submissionText(normalizeIdeaInput(item.input)),
    ...(research ? ["", researchText(research)] : []),
  ].join("\n");
}

/** One prompt asking whether each masked brief is recognisable as a real company. */
export function recognitionPrompt(cases: BacktestCase[]) {
  return [
    "Below are short startup idea descriptions with company names removed. For each one, say whether you think it describes a specific real company you know of. Do not search the web.",
    'Reply with ONLY a JSON array inside a ```json code block: [{ "id": "BT01", "recognized": true, "guess": "company name or empty", "confidence": "low" | "medium" | "high" }]',
    "",
    ...cases.map((item) => `${item.id} (as of ${item.asOf}): ${item.input.title}. ${item.input.oneLiner ?? ""} ${item.input.problem ?? ""}`),
  ].join("\n");
}

/** Pulls the JSON out of a pasted chat answer (code block or bare). */
export function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const body = (fenced ? fenced[1] : text).trim();
  const start = body.search(/[[{]/);
  if (start < 0) throw new Error("no JSON found");
  return JSON.parse(body.slice(start));
}

/** Validate a chat answer against the same schema the backend uses, after trimming over-long text, then apply the rubric in code. */
export function scoreAnswer(raw: unknown, item: BacktestCase, rubric: Rubric = RUBRIC) {
  const clip = (value: unknown, max: number) => (typeof value === "string" ? value.slice(0, max) : value);
  const data = JSON.parse(JSON.stringify(raw ?? {}));
  data.summary = clip(data.summary, 900);
  for (const metric of Object.values(data.metrics ?? {}) as any[]) {
    metric.reason = clip(metric.reason, 700);
    metric.improve = clip(metric.improve ?? "", 500);
    if (typeof metric.score === "string") metric.score = Number(metric.score);
  }
  data.risks = (data.risks ?? []).slice(0, 5).map((risk: unknown) => clip(risk, 400));
  data.experiments = (data.experiments ?? []).slice(0, 5).map((exp: any) => ({
    assumption: clip(exp.assumption, 300), action: clip(exp.action, 500), targetCustomer: clip(exp.targetCustomer, 200), timeBox: clip(exp.timeBox, 60), passCriterion: clip(exp.passCriterion, 300),
  }));
  data.questions = (data.questions ?? []).slice(0, 8).map((q: unknown) => clip(q, 300));
  const parsed = outputSchema(rubric).safeParse(data);
  if (!parsed.success) throw new Error(`${item.id}: answer does not match the review format: ${parsed.error.issues.slice(0, 3).map((issue) => issue.path.join(".") + " " + issue.message).join("; ")}`);
  return applyRubric(parsed.data as ModelReview, rubric, normalizeIdeaInput(item.input));
}

export type ScoredRow = { id: string; overall: number; verdict: string; outcome: OutcomeLabel["outcome"]; recognized: boolean };

/** Backtest metrics: separation between winners and failures, ranking accuracy, dangerous calls. */
export function backtestStats(rows: ScoredRow[]) {
  const mean = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : NaN);
  const by = (outcome: string) => rows.filter((row) => row.outcome === outcome);
  const successes = by("success"), failures = by("failure"), mixed = by("mixed");
  let pairs = 0, wins = 0;
  for (const s of successes) for (const f of failures) { pairs++; wins += s.overall > f.overall ? 1 : s.overall === f.overall ? 0.5 : 0; }
  return {
    meanSuccess: mean(successes.map((r) => r.overall)),
    meanFailure: mean(failures.map((r) => r.overall)),
    meanMixed: mean(mixed.map((r) => r.overall)),
    separation: mean(successes.map((r) => r.overall)) - mean(failures.map((r) => r.overall)),
    rankingAccuracy: pairs ? wins / pairs : NaN,
    wrongStrong: failures.filter((r) => r.verdict === "strong").map((r) => r.id),
    missedWinners: successes.filter((r) => r.verdict === "rethink").map((r) => r.id),
    recognized: rows.filter((r) => r.recognized).map((r) => r.id),
    verdictTable: Object.fromEntries(["success", "mixed", "failure"].map((outcome) => [outcome, Object.fromEntries(["strong", "promising", "rethink"].map((verdict) => [verdict, by(outcome).filter((r) => r.verdict === verdict).length]))])),
  };
}

/**
 * Parses a research packet pasted from NotebookLM. Expected rows:
 *   TOPIC | fact | source title | publisher | published date (YYYY-MM-DD, YYYY-MM or YYYY) | URL or "none"
 * Keeps a row only if its date is on or before the cutoff (a bare year or month counts as its last day)
 * and it doesn't name the company. Everything else is listed in `rejected` with the reason.
 */
export function parseResearchPacket(text: string, cutoff: string, aliases: string[] = []) {
  const sources: MarketResearch["sources"] = [];
  const findings: MarketResearch["findings"] = [];
  const rejected: { line: string; reason: string }[] = [];
  const lastDay = (raw: string) => {
    const m = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?$/.exec(raw.trim());
    if (!m) return null;
    const [y, mo, d] = [Number(m[1]), m[2] ? Number(m[2]) : 12, m[3] ? Number(m[3]) : 0];
    return d ? `${m[1]}-${m[2]}-${m[3]}` : new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
  };
  for (const raw of text.split("\n")) {
    const line = raw.trim().replace(/^[-*]\s*/, "");
    if (!line.includes("|") || /^topic\s*\|/i.test(line) || /^[|:\-\s]+$/.test(line)) continue;
    const cells = line.replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
    if (cells.length < 5) { rejected.push({ line, reason: "fewer than 5 columns" }); continue; }
    const [topicRaw, fact, title, publisher, dateRaw, url = ""] = cells;
    const topic = topicRaw.toLowerCase() as ResearchTopic;
    if (!RESEARCH_TOPICS.includes(topic)) { rejected.push({ line, reason: `unknown topic "${topicRaw}"` }); continue; }
    const date = lastDay(dateRaw);
    if (!date) { rejected.push({ line, reason: `no usable date ("${dateRaw}")` }); continue; }
    if (date > cutoff) { rejected.push({ line, reason: `dated ${dateRaw}, after the ${cutoff} cutoff` }); continue; }
    const named = aliases.find((alias) => new RegExp(`\\b${alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(line));
    if (named) { rejected.push({ line, reason: `names "${named}"` }); continue; }
    if (!fact) { rejected.push({ line, reason: "empty fact" }); continue; }
    let source = sources.find((s) => s.title === title && s.domain === publisher);
    if (!source) {
      source = { id: "S" + (sources.length + 1), title: `${title} (${dateRaw})`, url: /^https?:\/\//.test(url) ? url : "", domain: publisher };
      sources.push(source);
    }
    findings.push({ topic, fact: fact.slice(0, 400), sources: [source.id] });
  }
  const research: MarketResearch = { status: findings.length ? "done" : "unavailable", version: "notebooklm-sealed", queries: [], findings, sources, retrievedAt: Date.now() };
  return { research, rejected };
}
