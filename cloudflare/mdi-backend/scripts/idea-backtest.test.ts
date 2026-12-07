import { test } from "node:test";
import assert from "node:assert/strict";
import { RUBRIC } from "../idea-validation.ts";
import { leakProblems, extractJson, scoreAnswer, backtestStats, chatPrompt, parseResearchPacket } from "./backtest-lib.ts";

const item = { id: "T1", asOf: "2014-12-31", input: { title: "Test idea", problem: "Shops lose hours every week doing manual billing work.", talkedToCustomers: "no" } };

test("leak check catches later years and company names", () => {
  assert.deepEqual(leakProblems(item), []);
  const leaky = { ...item, input: { ...item.input, problem: item.input.problem + " Like Acme did in 2016." } };
  const problems = leakProblems(leaky, { id: "T1", company: "Acme", aliases: ["Acme"], outcome: "failure", reason: "" });
  assert.equal(problems.length, 2);
});

test("chat prompt carries the cutoff date and no research rule", () => {
  const prompt = chatPrompt(item);
  assert.match(prompt, /Today's date for this review is 2014-12-31/);
  assert.doesNotMatch(prompt, /market_research/);
});

test("pasted answers are parsed, clipped and capped by the rubric", () => {
  const metrics = Object.fromEntries(RUBRIC.metrics.map((m) => [m.id, { score: 8, reason: "x".repeat(900), improve: "y" }]));
  const flags = Object.fromEntries([...RUBRIC.flagCaps, ...RUBRIC.riskFlags].map((f) => [f.flag, false]));
  const exp = { assumption: "a", action: "b", targetCustomer: "c", timeBox: "7 days", passCriterion: "3 of 10" };
  const text = "Here you go\n```json\n" + JSON.stringify({ summary: "s", metrics, flags, risks: ["1", "2", "3"], experiments: [exp, exp, exp], questions: [] }) + "\n```";
  const result = scoreAnswer(extractJson(text), item);
  assert.equal(result.metrics.find((m) => m.id === "evidence")!.score, 2); // no customer conversations cap
  assert.notEqual(result.verdict, "strong");
});

test("stats: separation, ranking accuracy and dangerous calls", () => {
  const stats = backtestStats([
    { id: "a", overall: 80, verdict: "strong", outcome: "success", recognized: false },
    { id: "b", overall: 40, verdict: "rethink", outcome: "success", recognized: false },
    { id: "c", overall: 76, verdict: "strong", outcome: "failure", recognized: true },
    { id: "d", overall: 30, verdict: "rethink", outcome: "failure", recognized: false },
  ]);
  assert.equal(stats.separation, 7);
  assert.equal(stats.rankingAccuracy, 0.75); // a>c, a>d, b>d; b<c
  assert.deepEqual(stats.wrongStrong, ["c"]);
  assert.deepEqual(stats.missedWinners, ["b"]);
  assert.deepEqual(stats.recognized, ["c"]);
});

test("historical prompt drops modern examples from the rubric", () => {
  const prompt = chatPrompt(item);
  for (const word of ["Brex", "Porter", "UPI", "ONDC"]) assert.doesNotMatch(prompt, new RegExp(word));
});

test("v2.2: discount-driven demand caps evidence at 5 and is reported", () => {
  const metrics = Object.fromEntries(RUBRIC.metrics.map((m) => [m.id, { score: 8, reason: "r", improve: "" }]));
  const flags = Object.fromEntries([...RUBRIC.flagCaps, ...RUBRIC.riskFlags].map((f) => [f.flag, f.flag === "demand_is_subsidised"]));
  const exp = { assumption: "a", action: "b", targetCustomer: "c", timeBox: "7 days", passCriterion: "3 of 10" };
  const talked = { ...item, input: { ...item.input, talkedToCustomers: "yes" } };
  const result = scoreAnswer({ summary: "s", metrics, flags, risks: ["1", "2", "3"], experiments: [exp, exp, exp], questions: [] }, talked);
  assert.equal(RUBRIC.version, "v2.2");
  assert.equal(result.metrics.find((m) => m.id === "evidence")!.score, 5);
  assert.ok(result.rulesApplied.some((r) => r.rule === "demand_is_subsidised"));
});

test("research packet keeps only dated rows on or before the cutoff, without the company name", () => {
  const text = [
    "TOPIC | fact | source title | publisher | date | URL",
    "market | Delhi has many restaurants | City report | Govt | 2007-03 | https://a.example",
    "customers | Internet use at work is rising | Survey | IAMAI | 2007 | none",
    "competitors | Acme lists menus | News | Paper | 2007-05-01 | none",
    "timing | Later fact | News | Paper | 2008-02-01 | none",
    "prices | Undated fact | Blog | Site | unknown | none",
  ].join("\n");
  const { research, rejected } = parseResearchPacket(text, "2007-12-31", ["Acme"]);
  assert.equal(research.findings.length, 2);
  assert.deepEqual(research.sources.map((s) => s.id), ["S1", "S2"]);
  assert.equal(rejected.length, 3);
  const prompt = chatPrompt({ ...item, researchCutoff: "2007-12-31" }, RUBRIC, research);
  assert.match(prompt, /published on or before 2007-12-31/);
  assert.match(prompt, /<market_research>[\s\S]*\[S1\]/);
});
