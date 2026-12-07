// Unit tests for the rubric math. No API calls.
// Run from cloudflare/mdi-backend:  node --test scripts/idea-validation.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { applyRubric, buildSystemPrompt, normalizeIdeaInput, overallScore, RUBRIC, type ModelReview } from "../idea-validation.ts";

const allFlagsOff = Object.fromEntries([...RUBRIC.flagCaps, ...RUBRIC.riskFlags].map((flag) => [flag.flag, false]));

function review(scores: Record<string, number>, flags: Record<string, boolean> = {}): ModelReview {
  return {
    summary: "s",
    metrics: Object.fromEntries(RUBRIC.metrics.map((metric) => [metric.id, { score: scores[metric.id] ?? 5, reason: "r", improve: "i" }])),
    flags: { ...allFlagsOff, ...flags },
    risks: ["a", "b", "c", "d"],
    experiments: [1, 2, 3].map((n) => ({ assumption: "a" + n, action: "x", targetCustomer: "c", timeBox: "7 days", passCriterion: "5 of 10" })),
    questions: [],
  };
}

const uniform = (score: number) => Object.fromEntries(RUBRIC.metrics.map((metric) => [metric.id, score]));

test("weights add up to 100%", () => {
  const total = RUBRIC.metrics.reduce((sum, metric) => sum + metric.weight, 0);
  assert.ok(Math.abs(total - 1) < 1e-9, "weights sum to " + total);
});

test("overall score is the weighted average × 10", () => {
  assert.equal(overallScore(uniform(10)), 100);
  assert.equal(overallScore(uniform(0)), 0);
  assert.equal(overallScore(uniform(6)), 60);
  // Problem 10 (20%) and everything else 0 → 20.
  assert.equal(overallScore({ ...uniform(0), problem: 10 }), 20);
});

test("verdict thresholds: 75 Strong, 55 Promising, below Rethink", () => {
  assert.equal(applyRubric(review(uniform(8))).verdict, "strong");
  assert.equal(applyRubric(review(uniform(6))).verdict, "promising");
  assert.equal(applyRubric(review(uniform(5))).verdict, "rethink");
});

test("weak evidence blocks a Strong verdict", () => {
  const result = applyRubric(review({ ...uniform(9), evidence: 2 }));
  assert.ok(result.overall >= 75, "overall " + result.overall + " would otherwise be Strong");
  assert.equal(result.verdict, "promising");
  assert.ok(result.rulesApplied.some((rule) => rule.rule === "weak_evidence"));
});

test("flags cap the matching metric", () => {
  const result = applyRubric(review(uniform(8), { evidence_is_talk_only: true, tar_pit: true, solution_looking_for_problem: true }));
  const score = (id: string) => result.metrics.find((metric) => metric.id === id)!.score;
  assert.equal(score("evidence"), 4);
  assert.equal(score("differentiation"), 4);
  assert.equal(score("problem"), 3);
  assert.equal(score("market"), 8, "unflagged metrics are untouched");
  assert.equal(result.metrics.find((metric) => metric.id === "evidence")!.modelScore, 8, "the raw model score is kept for transparency");
  assert.equal(result.rulesApplied.length, 3);
});

test("a cap never raises a score", () => {
  const result = applyRubric(review({ ...uniform(5), evidence: 2 }, { evidence_is_talk_only: true }));
  assert.equal(result.metrics.find((metric) => metric.id === "evidence")!.score, 2);
});

test("premature scaling becomes a warning", () => {
  assert.deepEqual(applyRubric(review(uniform(6), { premature_scaling: true })).warnings, ["Plans to scale spending before demand is proven."]);
});

test("lists are trimmed to the promised sizes", () => {
  assert.equal(applyRubric(review(uniform(6))).risks.length, 3);
});

test("missing metric score is an error, not a silent zero", () => {
  const broken = review(uniform(6));
  delete broken.metrics.market;
  assert.throws(() => applyRubric(broken), /Market size/);
});

test("input requires a name and a real problem statement", () => {
  assert.throws(() => normalizeIdeaInput({ problem: "A long enough problem statement here." }), /name/);
  assert.throws(() => normalizeIdeaInput({ title: "X", problem: "short" }), /problem/);
  const input = normalizeIdeaInput({ title: "  Tiffins  ", problem: "Students eat poor mess food every day.", hacker: "drop me" });
  assert.deepEqual(input, { title: "Tiffins", problem: "Students eat poor mess food every day." });
});

test("system prompt is deterministic (needed for prompt caching)", () => {
  assert.equal(buildSystemPrompt(), buildSystemPrompt());
  for (const metric of RUBRIC.metrics) assert.ok(buildSystemPrompt().includes("id: " + metric.id));
});

test("result keeps the model's raw score, capped score, points and calculation", () => {
  const capFlag = RUBRIC.flagCaps[0];
  const result = applyRubric(review({ ...uniform(8), [capFlag.metric]: 9 }, { [capFlag.flag]: true }));
  const metric = result.metrics.find((item) => item.id === capFlag.metric)!;
  assert.equal(metric.modelScore, 9);
  assert.equal(metric.score, capFlag.max);
  assert.ok(result.calculation.endsWith("→ " + result.overall + "/100"));
  const points = result.metrics.reduce((sum, item) => sum + item.points, 0);
  assert.equal(Math.round(points), result.overall);
  assert.equal(result.experiments.length, 3);
  assert.ok(result.experiments.every((item) => item.passCriterion && item.timeBox));
});

test("no customer conversations caps demand at 2, blocks Strong and shows the possible gain", () => {
  const result = applyRubric(review(uniform(9)), RUBRIC, { talkedToCustomers: "no" });
  const demand = result.metrics.find((item) => item.id === "evidence")!;
  assert.equal(demand.score, 2);
  assert.notEqual(result.verdict, "strong");
  assert.ok(result.rulesApplied.some((rule) => rule.rule === "no_customer_conversations"));
  assert.equal(result.boosts[0].metric, demand.name);
  assert.equal(result.boosts[0].points, 4); // 2 → 4 on a 20% metric
});

test("answering yes leaves demand to the model, and boosts list the weakest heavy metrics", () => {
  const result = applyRubric(review({ ...uniform(8), problem: 3 }), RUBRIC, { talkedToCustomers: "yes" });
  assert.equal(result.metrics.find((item) => item.id === "evidence")!.score, 8);
  assert.equal(result.boosts[0].metric, RUBRIC.metrics.find((item) => item.id === "problem")!.name);
  assert.equal(result.boosts[0].points, 4);
});

test("talkedToCustomers only accepts yes or no, and interview counts must be numbers", () => {
  const input = normalizeIdeaInput({ title: "x", problem: "a long enough problem statement", talkedToCustomers: "YES", interviewCount: "12.7" });
  assert.equal(input.talkedToCustomers, "yes");
  assert.equal(input.interviewCount, "12");
  const odd = normalizeIdeaInput({ title: "x", problem: "a long enough problem statement", talkedToCustomers: "maybe", interviewCount: "lots" });
  assert.equal(odd.talkedToCustomers, undefined);
  assert.equal(odd.interviewCount, undefined);
});

test("market research keeps only findings that Google grounding links to a source", async () => {
  const { parseFindings } = await import("../idea-validation.ts");
  const text = "market | India has about 12 million kirana stores (2023).\nprices | CAs charge ₹1,000–2,000 per GST return.\ntiming | Made-up claim with no source.\nnot a finding line";
  const metadata = {
    groundingChunks: [{ web: { uri: "https://example.org/a", title: "example.org", domain: "example.org" } }, { web: { uri: "https://example.net/b", title: "example.net" } }],
    groundingSupports: [
      { segment: { text: "India has about 12 million kirana stores (2023)." }, groundingChunkIndices: [0] },
      { segment: { text: "CAs charge ₹1,000–2,000 per GST return." }, groundingChunkIndices: [1, 0] },
    ],
  };
  const { findings, sources } = parseFindings(text, metadata);
  assert.equal(findings.length, 2);
  assert.deepEqual(findings[0], { topic: "market", fact: "India has about 12 million kirana stores (2023).", sources: ["S1"] });
  assert.deepEqual(findings[1].sources, ["S2", "S1"]);
  assert.equal(sources.length, 2);
  assert.ok(!findings.some((finding) => finding.topic === "timing"));
});
