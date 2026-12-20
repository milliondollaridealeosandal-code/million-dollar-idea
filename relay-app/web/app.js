"use strict";
/* Relay desktop UI. Talks to the native app through window.relay (see Bridge.swift).
   Outside Relay.app there is no backend: the page says so and nothing is simulated. */

const md = window.RelayMarkdown;
const esc = md.escape;

// ───────────────────────── Built-in content ─────────────────────────

const AGENT_ORDER = ["claude", "codex", "gemini", "ollama", "apple", "handoff:chatgpt", "handoff:claude", "handoff:manus", "handoff:cardboard", "handoff:freebuff"];
const AGENT_MARKS = { "local-build": "⌘", claude: "✳", codex: "◉", gemini: "✦", ollama: "◐", apple: "◆", "handoff:chatgpt": "◎", "handoff:claude": "✳", "handoff:manus": "M", "handoff:cardboard": "▣", "handoff:freebuff": "F" };
const DEFAULT_ROLES = { claude: "Senior builder", codex: "Builder", gemini: "Research analyst", ollama: "Drafting assistant", apple: "Quick writer", "handoff:chatgpt": "Second opinion", "handoff:claude": "Second opinion", "handoff:manus": "Research agent", "handoff:cardboard": "Video editor", "handoff:freebuff": "Implementation partner" };

const MODES = {
  research: { label: "Research", noun: "research brief", placeholder: "What do you need to learn? Add the audience, region or time frame if they matter…",
    fallback: [
      { agent: "auto", role: "Researcher", instruction: "Research the brief using current, reliable sources. Collect the key facts, numbers and examples, each with its source link, and note what you couldn't confirm." },
      { agent: "auto-2", role: "Writer", instruction: "Turn the research into a clear brief: a short summary, key findings with sources, a comparison table if useful, risks, and recommended next steps." }] },
  code: { label: "Coding", noun: "code change", placeholder: "Describe the change, the files or behaviour involved, and how to check it works…",
    fallback: [
      { agent: "auto", role: "Builder", instruction: "Make the requested change in the project with small, focused edits. Explain what you changed and how to check it." },
      { agent: "auto-2", role: "Reviewer", instruction: "Review the builder's change for bugs, missed cases and risks. List concrete problems with file and line, or confirm it looks right." }] },
  mvp: { label: "MVP", noun: "MVP plan", placeholder: "Describe the problem or idea. Relay will shape the first testable version…",
    fallback: [
      { agent: "auto", role: "Product planner", instruction: "Define who the MVP is for, the one problem it solves, what's in and out of the first version, and how to tell if it works." },
      { agent: "auto-2", role: "Tech planner", instruction: "Map the core user flow step by step, then break the build into ordered tickets with a rough size for each." }] },
  launch: { label: "Launch", noun: "launch plan", placeholder: "What are you launching, for whom, and by when?…",
    fallback: [
      { agent: "auto", role: "Launch strategist", instruction: "Define the audience, positioning and key message, the launch channels, and the goal for the launch." },
      { agent: "auto-2", role: "Launch planner", instruction: "Write the launch assets outline and a day-by-day schedule with owners and checkpoints." }] },
  marketing: { label: "Marketing", noun: "marketing asset", placeholder: "Describe the audience, message, channel and the action you want people to take…",
    fallback: [
      { agent: "auto", role: "Marketer", instruction: "Draft the requested marketing assets for the audience and channel, with 2-3 variations of the key lines." },
      { agent: "auto-2", role: "Editor", instruction: "Tighten the drafts: make them clearer and shorter, check they match the audience, and give the final versions." }] },
};

const BUILTIN_SKILLS = [
  { id: "research-analyst", mark: "R", name: "Research analyst", category: "Research", desc: "Sourced answers with claims, evidence, gaps and next questions.",
    instructions: "When researching, separate facts from opinions. Give every important claim a source link and a date if available. Prefer primary sources. End with what you couldn't confirm and the open questions." },
  { id: "brief-architect", mark: "B", name: "Brief architect", category: "Documents", desc: "Turn findings into a structured, readable brief.",
    instructions: "Structure documents as: one-paragraph summary, key points, details with headings, a table where it helps comparison, and next steps. Keep sentences short. If you can write files, also save the document as a Markdown file in the working folder." },
  { id: "code-review", mark: "C", name: "Code review", category: "Engineering", desc: "Inspect a change for defects, missing cases and risks.",
    instructions: "When reviewing code, look for correctness bugs first, then missing edge cases, security issues and maintainability. Point to the exact file and line, explain the impact, and suggest the fix. Don't pad the review with style nits." },
  { id: "mvp-planner", mark: "M", name: "MVP planner", category: "Product", desc: "Reduce a broad idea to a testable first version.",
    instructions: "When planning a product, cut scope hard: one user, one problem, one core flow. List what's explicitly out of the first version. Define a success measure that can be checked within two weeks." },
  { id: "launch-planner", mark: "L", name: "Launch planner", category: "Go to market", desc: "Positioning, campaign assets and a realistic schedule.",
    instructions: "When planning a launch, start from the audience and the one message. Pick at most three channels. Give a dated schedule with an owner and a checkpoint for each day, and say what to measure." },
];

const BUILTIN_WORKFLOWS = [
  { id: "research-brief", title: "Research → brief", desc: "Research with sources, cross-check, and write a clean brief.", mode: "research", steps: [
    { agent: "auto", role: "Researcher", instruction: "Research the brief using current web sources. Collect key facts, numbers and examples with source links, and note gaps." },
    { agent: "auto-2", role: "Fact checker", instruction: "Check the researcher's claims and sources. Flag anything weak or unsupported and add missing evidence." },
    { agent: "auto", role: "Writer", instruction: "Write the final brief in Markdown: summary, key findings with sources, comparison table if relevant, risks and next steps. If you can write files, save it as brief.md." }] },
  { id: "idea-mvp", title: "Idea → MVP plan", desc: "Shape an idea into a focused scope and build tickets.", mode: "mvp", steps: [
    { agent: "auto", role: "Product planner", instruction: "Extract the user, the problem and the smallest version that tests the idea. List what's in and out." },
    { agent: "auto-2", role: "Flow designer", instruction: "Map the core user flow screen by screen, with what the user sees and does at each step." },
    { agent: "auto", role: "Tech planner", instruction: "Break the build into ordered tickets with acceptance criteria and a rough size for each." }] },
  { id: "launch-week", title: "Launch week", desc: "Positioning, launch assets and a release calendar.", mode: "launch", steps: [
    { agent: "auto", role: "Strategist", instruction: "Confirm the audience, the positioning and the single key message." },
    { agent: "auto-2", role: "Copywriter", instruction: "Draft the launch assets: landing page headline and sections, 3 social posts and a launch email." },
    { agent: "auto", role: "Launch planner", instruction: "Create a 7-day release calendar with tasks, owners and what to measure each day." }] },
  { id: "code-change", title: "Build → review", desc: "One agent makes the change, a second reviews it.", mode: "code", steps: [
    { agent: "auto", role: "Builder", instruction: "Implement the requested change with small, focused edits, and explain how to check it." },
    { agent: "auto-2", role: "Reviewer", instruction: "Review the change for bugs and missed cases, and list concrete fixes with file and line." }] },
];

const STATUS_TEXT = { pending: "Waiting", running: "Working", waiting: "Waiting for you", done: "Done", failed: "Failed", skipped: "Skipped", cancelled: "Stopped", interrupted: "Interrupted", blocked: "Blocked", needs_attention: "Needs attention",
  planning: "Planning", awaiting_approval: "Review the plan", };
const PERMISSIONS = { read: { label: "Read only", desc: "Agents can read files and search the web, but not change files." }, edit: { label: "Edit files", desc: "Agents can create and edit files in the folder. What each agent can also do is listed below." }, full: { label: "Run commands", desc: "Agents can edit files and run commands. Some agents' commands aren't limited to the folder — see below." } };
const AUTH_TEXT = { connected: "CONNECTED", signed_out: "SIGNED OUT", unknown: "UNKNOWN", needs_attention: "NEEDS ATTENTION", not_installed: "NOT INSTALLED" };
const ENFORCEMENT_TEXT = { enforced: "Enforced by the agent", partial: "Partly enforced", none: "Not enforced" };

// ───────────────────────── Bridge ─────────────────────────

const isNative = !!(window.relay && window.relay.native);
if (!isNative) installUnavailableBridge();
const relay = window.relay;

// ───────────────────────── State ─────────────────────────

const baseState = () => ({ name: "", onboardingDone: false, selectedAgents: null, profiles: {}, skills: {}, skillOverrides: {}, customSkills: [], workflowOverrides: {}, customWorkflows: [], activeWorkflow: "", projectPath: "", permission: "read", settings: { optimizer: { id: "relay" }, tokenSaver: true, planner: "auto", reviewPlan: false, stepTimeoutMin: 30, allowDelegation: true, claudeModel: "claude-opus-5-5" }, accountsPrompted: false });
let state = baseState();
let agents = [];
let agentCheckFinished = false;
let threadList = [];
let currentThread = null;
let mode = "research";
let page = "work";
const live = {};               // stepId → streamed text
let saveTimer, toastTimer;
const agentTests = {};          // agentId → { running } | { ok, seconds, model?, error? }
let appInfo = {}, metrics = null, metricsFailed = false, metricsPending = false;

function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => relay.call("saveState", { state }).catch(err => toast(`Couldn't save settings: ${err.message || err}`)), 250);
}

// ───────────────────────── Helpers ─────────────────────────

const $ = id => document.getElementById(id);
function icon(name) {
  const paths = { check: '<path d="m4 10 4 4 8-8"/>', close: '<path d="m5 5 10 10M15 5 5 15"/>', arrow: '<path d="M3 10h12m-5-5 5 5-5 5"/>', shield: '<path d="M10 2.7 16 5v4.5c0 3.4-2.6 6-6 7.7-3.4-1.7-6-4.3-6-7.7V5l6-2.3Z"/>', folder: '<path d="M3 6.5A1.5 1.5 0 0 1 4.5 5H8l1.5 1.5h6A1.5 1.5 0 0 1 17 8v6.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 3 14.5Z"/>', copy: '<rect x="7" y="7" width="9" height="9" rx="1.5"/><path d="M4 13V5.5A1.5 1.5 0 0 1 5.5 4H13"/>', stop: '<rect x="5" y="5" width="10" height="10" rx="1.5"/>', retry: '<path d="M15.5 8A6 6 0 1 0 16 11.5M16 4v4h-4"/>', skip: '<path d="m5 5 6 5-6 5zM14 5v10"/>', tool: '<path d="M12.5 3.5a3.5 3.5 0 0 0-3.3 4.6L4 13.3 6.7 16l5.2-5.2a3.5 3.5 0 0 0 4.6-3.3l-2 2-2-.5-.5-2z"/>', plus: '<path d="M10 4v12M4 10h12"/>', trash: '<path d="M5 6h10M8 6V4h4v2m-5 0 .6 10h4.8L13 6"/>' };
  return `<svg viewBox="0 0 20 20" aria-hidden="true">${paths[name] || paths.arrow}</svg>`;
}
function toast(message) { const t = $("toast"); t.textContent = message; t.classList.add("show"); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove("show"), 3200); }
function timeAgo(ms) { const s = Math.max(0, (Date.now() - ms) / 1000); if (s < 60) return "just now"; if (s < 3600) return `${Math.floor(s / 60)}m ago`; if (s < 86400) return `${Math.floor(s / 3600)}h ago`; return new Date(ms).toLocaleDateString(); }
function duration(a, b) { if (!a) return ""; const s = Math.round(((b || Date.now()) - a) / 1000); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`; }
function shortPath(p) { if (!p) return ""; const home = p.match(/^\/Users\/[^/]+/); return home ? p.replace(home[0], "~") : p; }
function folderName(p) { return p ? p.split("/").filter(Boolean).pop() : ""; }
function agentName(id) { return agents.find(a => a.id === id)?.name || (id.startsWith("custom:") ? id.slice(7) : "") || ({ "local-build": "Local Build", claude: "Claude Code", codex: "Codex", gemini: "Gemini CLI", ollama: "Ollama", apple: "Apple on-device" }[id]) || id.replace("handoff:", ""); }
function agentMark(id) { return AGENT_MARKS[id] ?? "•"; }
function sortAgents(list) {
  const rank = x => { const i = AGENT_ORDER.indexOf(x.id ?? x); return i < 0 ? AGENT_ORDER.length : i; };
  return [...list].sort((a, b) => rank(a) - rank(b) || agentName(a.id ?? a).localeCompare(agentName(b.id ?? b)));
}

const readyAgents = () => sortAgents(agents.filter(a => a.ready));
const readyRunnable = () => readyAgents().filter(a => a.canRun);
function routeAgents() {
  const ready = readyAgents();
  const ids = state.selectedAgents === null ? ready.filter(a => a.canRun).map(a => a.id) : state.selectedAgents.filter(id => ready.some(a => a.id === id));
  return sortAgents(ids);
}
function resolveAgent(spec, route) {
  const runnable = route.filter(id => !id.startsWith("handoff:"));
  if (spec === "auto") return runnable[0] || route[0];
  if (spec === "auto-2") return runnable[1] || runnable[0] || route[0];
  return spec;
}
function resolveSteps(steps, route) { return steps.map(s => ({ agent: resolveAgent(s.agent, route), role: s.role, instruction: s.instruction })).filter(s => s.agent); }
function roleFor(id) { return state.profiles[id]?.role || DEFAULT_ROLES[id] || "Agent"; }

function allSkills() { return [...BUILTIN_SKILLS.map(s => ({ ...s, ...(state.skillOverrides[s.id] || {}) })), ...state.customSkills]; }
function allWorkflows() { return [...BUILTIN_WORKFLOWS.map(w => ({ ...w, ...(state.workflowOverrides[w.id] || {}) })), ...state.customWorkflows]; }
function skillsPrompt() { return allSkills().filter(s => state.skills[s.id] !== false).map(s => `### ${s.name}\n${s.instructions || s.desc}`).join("\n\n"); }

// ───────────────────────── Navigation ─────────────────────────

function setPage(next) {
  if (!$(`view-${next}`)) return;
  page = next;
  document.querySelectorAll(".view").forEach(v => v.classList.toggle("active", v.id === `view-${next}`));
  const sectionPage = next === "connections" || next === "skills" ? "settings" : next;
  document.querySelectorAll(".nav-item").forEach(n => {
    n.classList.toggle("active", n.dataset.page === sectionPage);
    if (n.dataset.page === next) n.setAttribute("aria-current", "page");
    else n.removeAttribute("aria-current");
  });
  $("toggle-task-setup").hidden = next !== "work";
  if (setupViewport.matches) setInspectorOpen(false, false);
  $("topbar-page").textContent = { work: "Home", build: "Local Build", workflows: "Workflows", skills: "Skills", connections: "Agents", settings: "Settings" }[next];
  if (next === "settings") renderSettings(document.querySelector("[data-settings-tab].active")?.dataset.settingsTab || "profile");
  if (next === "connections") renderAgentsPage();
  if (next === "build") { refreshBuildOptions(); refreshBuildSessions(); }
}

let buildFolder = "", buildVersion = 0, buildStarting = false, buildOptionsLoading = false;
let buildProposers = [], buildTests = [], buildDetectedTest = "", buildPreferredTest = "", buildPreferredProposer = "";
const buildProposer = $("build-proposer"), buildTest = $("build-test"), buildRequest = $("build-request");
const buildRequestSegmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;

const buildTransports = {
  "paste-chatgpt": "Free ChatGPT · copy & paste",
  "paste-claude": "Free Claude · copy & paste",
  claude: "Claude Code · automatic",
  codex: "Codex · automatic"
};
const pasteBuildDetail = "You copy Relay's message into the chat and paste its reply back. Relay runs the actions in your folder.";

function populateBuildTransports(accounts) {
  buildProposer.replaceChildren();
  buildProposers = Object.entries(buildTransports).map(([id, name]) => {
    const account = accounts.find(p => p.id === id);
    const paste = id.startsWith("paste-");
    const ready = paste || !!account?.ready;
    const detail = paste ? pasteBuildDetail : account?.detail || "Sign in needed";
    const option = new Option(ready ? name : name + " — sign in needed", id);
    option.disabled = !ready;
    option.title = detail;
    buildProposer.add(option);
    return { id, ready, detail };
  });
  buildProposer.value = buildProposers.find(p => p.ready && p.id === buildPreferredProposer)?.id
    || (accounts.some(p => p.id === "claude" && p.ready) ? "claude" : "paste-chatgpt");
}

function setBuildText(id, value) {
  const element = $(id);
  if (element.textContent !== value) element.textContent = value;
}

function updateBuildRun() {
  const request = buildRequest.value.trim();
  let count = 0;
  for (const _ of buildRequestSegmenter ? buildRequestSegmenter.segment(request) : request) count++;
  const proposer = buildProposers.find(p => p.id === buildProposer.value && p.ready);
  const test = buildTests.find(t => t.id === buildTest.value && t.available);
  const workspace = nextFolder();
  setBuildText("build-project-name", buildFolder ? folderName(buildFolder) || buildFolder : "No project selected");
  setBuildText("build-path", buildFolder || "Choose the folder Relay may edit.");
  $("build-path").classList.toggle("has-folder", !!buildFolder);
  setBuildText("build-choose-label", buildFolder ? "Change folder" : "Choose folder");
  $("build-use-workspace").hidden = !workspace || workspace === buildFolder;
  $("build-use-workspace").title = workspace || "";
  $("build-use-workspace").disabled = buildStarting;
  $("build-choose").disabled = buildStarting;
  $("build-refresh").disabled = buildOptionsLoading || buildStarting;
  buildRequest.readOnly = buildStarting;
  buildProposer.disabled = buildOptionsLoading || buildStarting || !buildProposers.length;
  buildTest.disabled = buildOptionsLoading || buildStarting || !buildTests.length;

  setBuildText("build-request-count", `${count.toLocaleString()} / 8,000`);
  $("build-request-count").classList.toggle("is-over", count > 8000);
  buildRequest.setAttribute("aria-invalid", String(count > 8000));

  const providerState = buildOptionsLoading ? "checking" : proposer ? "ready" : "unavailable";
  $("build-provider-state").dataset.state = providerState;
  setBuildText("build-provider-label", buildOptionsLoading ? "Checking" : proposer ? "Ready" : buildProposers.length ? "Sign-in needed" : "Unavailable");
  setBuildText("build-detail", buildOptionsLoading ? "Checking eligible AI accounts…" : proposer
    ? proposer.detail
    : buildProposers.length ? "Connect an eligible ChatGPT or Claude account, then refresh." : "Could not check AI accounts. Refresh to retry.");

  const hasTest = !!test?.command;
  $("build-test-command").hidden = !hasTest;
  setBuildText("build-command-text", test?.command || "");
  $("build-test-detection").hidden = !buildFolder || !hasTest || test.id !== buildDetectedTest;
  setBuildText("build-test-detail", buildOptionsLoading ? "Checking supported test commands…"
    : !buildFolder ? "Choose a project folder to detect its test command."
    : hasTest ? "Relay uses the selected preset and attempts to restore files if tests fail."
    : test && buildDetectedTest === "none" ? "No supported test detected. Choose a preset or continue with file verification."
    : test ? "Tests are skipped. Relay still verifies the written files." : "Choose an available test option.");


  const blocked = buildStarting ? "Starting your build…"
    : !buildFolder ? "Choose a project folder to begin."
    : !count ? "Describe the change you want to make."
    : count > 8000 ? "Keep your request within 8,000 characters."
    : buildOptionsLoading ? "Checking build options…"
    : !proposer ? buildProposers.length ? "Connect an eligible AI account to continue." : "Refresh to load build options."
    : !test ? "Choose an available verification option." : "";
  const readiness = blocked || (hasTest ? "Ready to build with verification tests." : "Ready to build. Tests are skipped.");
  setBuildText("build-readiness", readiness);
  $("build-readiness").classList.toggle("is-ready", !blocked);
  setBuildText("build-run-label", buildStarting ? "Starting…" : "Start build");
  $("build-run").disabled = !!blocked;
}

async function refreshBuildOptions() {
  const version = ++buildVersion;
  buildOptionsLoading = true;
  buildProposers = [];
  buildTests = [];
  buildProposer.replaceChildren(new Option("Checking accounts…", ""));
  buildTest.replaceChildren(new Option("Checking tests…", ""));
  $("build-error").textContent = "";
  updateBuildRun();
  try {
    const { proposers, tests, detectedTest } = await relay.call("localBuildOptions", buildFolder ? { folder: buildFolder } : {});
    if (version !== buildVersion) return;
    buildTests = tests;
    buildDetectedTest = detectedTest;
    populateBuildTransports(proposers);
    buildTest.replaceChildren();
    for (const t of tests) {
      const option = new Option(t.available ? t.name : t.name + " — unavailable", t.id);
      option.disabled = !t.available;
      buildTest.add(option);
    }
    const manual = tests.find(t => t.available && t.id === buildPreferredTest);
    const selected = manual || tests.find(t => t.available && t.id === detectedTest) || tests.find(t => t.available);
    if (!manual) buildPreferredTest = "";
    buildTest.selectedIndex = selected ? tests.indexOf(selected) : -1;
  } catch (err) {
    if (version !== buildVersion) return;
    populateBuildTransports([]);
    buildTest.replaceChildren(new Option("Tests unavailable", ""));
    $("build-error").textContent = err.message || String(err);
  } finally {
    if (version === buildVersion) {
      buildOptionsLoading = false;
      updateBuildRun();
    }
  }
}

async function selectBuildFolder(folder) {
  if (!folder) return;
  if (buildFolder !== folder) buildPreferredTest = "";
  buildFolder = folder;
  await refreshBuildOptions();
}

$("build-choose").addEventListener("click", async () => {
  try {
    await selectBuildFolder(await relay.call("pickFolder"));
  } catch (err) { $("build-error").textContent = err.message || String(err); }
});
$("build-use-workspace").addEventListener("click", () => selectBuildFolder(nextFolder()));
$("build-refresh").addEventListener("click", refreshBuildOptions);
buildRequest.addEventListener("input", updateBuildRun);
buildProposer.addEventListener("change", () => { buildPreferredProposer = buildProposer.value; updateBuildRun(); });
buildTest.addEventListener("change", () => { buildPreferredTest = buildTest.value; updateBuildRun(); });
$("build-form").addEventListener("submit", async event => {
  event.preventDefault();
  if ($("build-run").disabled) return;
  buildStarting = true;
  updateBuildRun();
  $("build-error").textContent = "";
  try {
    const session = await relay.call("buildLoopStart", {
      folder: buildFolder, request: buildRequest.value.trim(), transport: buildProposer.value, test: buildTest.value
    });
    openBuildSession(session);
    refreshBuildSessions();
  } catch (err) { $("build-error").textContent = err.message || String(err); }
  finally { buildStarting = false; updateBuildRun(); }
});

const buildStatusNames = { waiting: "Waiting for the chat's reply", running: "Working…", done: "Done", stopped: "Stopped", failed: "Failed" };
const buildToolNames = { list_directory: "List", glob: "Find", code_search: "Search", read_files: "Read", write_file: "Write", str_replace: "Edit", run_command: "Run", finish: "Finish", test: "Tests", undo: "Undo", note: "Note" };
const sessionPanel = $("build-session");
const sessionPart = name => sessionPanel.querySelector(`[data-${name}]`);
let openBuildId = "", currentBuild = null, buildFetchVersion = 0, recentBuildVersion = 0;
let copyTimer, pendingBuildAction = null;

function renderBuildSession(session) {
  currentBuild = session;
  const { transport, status, round, originals, events } = session;
  const waiting = status === "waiting", running = status === "running";
  sessionPart("session-status").textContent = buildStatusNames[status] || status;
  sessionPart("session-context").textContent = `Round ${round} · ${buildTransports[transport]} · ${folderName(session.folder) || session.folder}`;
  sessionPart("paste-steps").hidden = !(waiting && transport.startsWith("paste-"));
  const message = $("build-message");
  if (message.value !== (session.message || "")) message.value = session.message || "";
  $("build-open-chat").textContent = transport === "paste-claude" ? "Open Claude" : "Open ChatGPT";
  sessionPart("loop-running").hidden = !running;
  const result = status === "done" ? session.summary : session.error;
  sessionPart("loop-result").textContent = result || "";
  sessionPart("loop-result").hidden = !result;
  const rows = [];
  let previousRound;
  for (const event of events) {
    if (event.round !== previousRound) rows.push(`<h4>Round ${esc(event.round)}</h4>`);
    previousRound = event.round;
    const badge = text => `<span class="build-badge">${esc(text)}</span>`;
    rows.push(`<div class="build-event"><strong>${esc(buildToolNames[event.tool] || event.tool)}</strong>
      <span>${esc(event.detail)}</span> ${badge(event.status)} ${event.guessed ? badge("guessed") : ""}
      ${event.output ? `<details><summary>Output</summary><pre>${esc(event.output)}</pre></details>` : ""}</div>`);
  }
  $("build-log").innerHTML = rows.join("") || "No activity yet.";
  const paths = Object.keys(originals);
  sessionPart("loop-files").innerHTML = paths.length ? `<ul>${paths.map(path =>
    `<li>${esc(path)} ${originals[path] === false ? '<span class="build-badge">new</span>' : ""}</li>`).join("")}</ul>` : "No changed files.";
  $("build-diff").hidden = !paths.length;
  $("build-stop").hidden = !(waiting || running);
  $("build-undo").hidden = !paths.length || running || !!session.undone;
  updateSessionControls();
}

function updateSessionControls() {
  $("build-send").disabled = !!pendingBuildAction || !$("build-reply").value.trim();
  $("build-stop").disabled = $("build-undo").disabled = !!pendingBuildAction;
}

function resetBuildPanel(id) {
  openBuildId = id;
  currentBuild = null;
  pendingBuildAction = null;
  ++buildFetchVersion;
  clearTimeout(copyTimer);
  $("build-copy").textContent = "Copy message";
  $("build-reply").value = "";
  sessionPart("loop-diff").replaceChildren();
  sessionPart("loop-error").textContent = "";
  sessionPanel.hidden = true;
}

function openBuildSession(session) {
  if (session.id !== openBuildId) resetBuildPanel(session.id);
  renderBuildSession(session);
  sessionPanel.hidden = false;
  sessionPanel.scrollIntoView({ block: "start" });
  refreshOpenBuild();
}

async function refreshOpenBuild() {
  const version = ++buildFetchVersion;
  try {
    const session = await relay.call("buildLoopGet", { id: openBuildId });
    if (version === buildFetchVersion) {
      if (currentBuild?.updatedAt !== session.updatedAt) sessionPart("loop-diff").replaceChildren();
      renderBuildSession(session);
    }
  } catch (err) {
    if (version === buildFetchVersion) sessionPart("loop-error").textContent = err.message || String(err);
  }
}

let recentBuilds = [];
async function refreshBuildSessions() {
  const version = ++recentBuildVersion;
  try {
    const sessions = await relay.call("buildLoopList", {});
    if (version !== recentBuildVersion) return;
    recentBuilds = sessions;
    $("build-sessions").innerHTML = sessions.map((s, index) => `<button class="build-recent" data-build-index="${index}">
      <strong>${esc(s.request.split(/\r?\n/)[0])}</strong>
      <span>${esc(buildStatusNames[s.status] || s.status)} · ${esc(timeAgo(s.updatedAt))} · ${esc(folderName(s.folder) || s.folder)}</span></button>`).join("") || "No builds yet.";
  } catch (err) {
    if (version === recentBuildVersion) $("build-sessions").textContent = err.message || String(err);
  }
}
$("build-sessions").addEventListener("click", event => {
  const button = event.target.closest("[data-build-index]");
  if (button) openBuildSession(recentBuilds[Number(button.dataset.buildIndex)]);
});
$("build-reply").addEventListener("input", updateSessionControls);
$("build-new").addEventListener("click", () => {
  resetBuildPanel("");
  buildRequest.value = "";
  updateBuildRun();
  buildRequest.focus();
});
$("build-copy").addEventListener("click", async () => {
  const id = openBuildId;
  const message = $("build-message");
  try {
    await navigator.clipboard.writeText(message.value);
  } catch {
    if (id !== openBuildId) return;
    message.select();
    if (!document.execCommand("copy")) {
      sessionPart("loop-error").textContent = "Copy the selected message manually.";
      return;
    }
  }
  if (id !== openBuildId) return;
  $("build-copy").textContent = "Copied";
  clearTimeout(copyTimer);
  copyTimer = setTimeout(() => { $("build-copy").textContent = "Copy message"; }, 2000);
});
$("build-open-chat").addEventListener("click", async () => {
  const id = openBuildId;
  try {
    await relay.call("buildLoopOpenChat", { app: currentBuild.transport === "paste-claude" ? "claude" : "chatgpt" });
  } catch (err) {
    if (id === openBuildId) sessionPart("loop-error").textContent = err.message || String(err);
  }
});
$("build-diff").addEventListener("click", async () => {
  const session = currentBuild;
  try {
    const changes = await relay.call("buildLoopDiff", { id: session.id });
    if (session.id !== openBuildId || session.updatedAt !== currentBuild?.updatedAt) return;
    sessionPart("loop-diff").innerHTML = changes.map(file => `<h4>${esc(file.path)} ${file.created ? "(new)" : file.deleted ? "(deleted)" : ""}</h4>
      <div class="build-comparison"><div>Before<pre>${esc(file.before)}</pre></div><div>After<pre>${esc(file.after)}</pre></div></div>`).join("");
  } catch (err) {
    if (session.id === openBuildId) sessionPart("loop-error").textContent = err.message || String(err);
  }
});

async function runBuildAction(method) {
  if (pendingBuildAction) return;
  if (method === "buildLoopUndo" && !confirm("Put every changed file back as it was before this build? Files this build created are removed.")) return;
  const action = { id: openBuildId };
  pendingBuildAction = action;
  updateSessionControls();
  sessionPart("loop-error").textContent = "";
  try {
    const params = { id: action.id };
    if (method === "buildLoopReply") params.reply = $("build-reply").value;
    const result = await relay.call(method, params);
    if (pendingBuildAction !== action) return;
    if (method === "buildLoopReply" && $("build-reply").value === params.reply) $("build-reply").value = "";
    if (method === "buildLoopUndo") {
      sessionPart("loop-diff").replaceChildren();
      if (result.failed?.length) sessionPart("loop-error").textContent = "Could not restore: " + result.failed.join(", ");
    } else if (result.updatedAt >= currentBuild.updatedAt) {
      renderBuildSession(result);
    }
    await refreshOpenBuild();
  } catch (err) {
    if (pendingBuildAction === action) sessionPart("loop-error").textContent = err.message || String(err);
  } finally {
    if (pendingBuildAction === action) {
      pendingBuildAction = null;
      updateSessionControls();
    }
  }
}
$("build-send").addEventListener("click", () => runBuildAction("buildLoopReply"));
$("build-stop").addEventListener("click", () => runBuildAction("buildLoopStop"));
$("build-undo").addEventListener("click", () => runBuildAction("buildLoopUndo"));

function setMode(next) {
  if (!MODES[next]) return;
  mode = next;
  document.querySelectorAll(".mode-tab").forEach(t => { const on = t.dataset.mode === next; t.classList.toggle("active", on); t.setAttribute("aria-pressed", String(on)); t.tabIndex = on ? 0 : -1; });
  if (!currentThread) $("task-prompt").placeholder = MODES[next].placeholder;
  renderRoute();
}

// Wide windows show an inline panel. Compact windows open it over the conversation.
const setupViewport = window.matchMedia("(max-width: 1080px)");
const setupPanel = $("task-inspector");
let wideSetupOpen = true;
function setInspectorOpen(open, moveFocus = true) {
  const narrow = setupViewport.matches;
  if (!narrow) wideSetupOpen = open;
  const restoreFocus = !open && setupPanel.contains(document.activeElement);
  $("view-work").classList.toggle("setup-open", open);
  $("toggle-task-setup").setAttribute("aria-expanded", String(open));
  setupPanel.hidden = !open;
  document.querySelector(".setup-scrim").hidden = !open || !narrow;
  document.querySelector(".conversation-column").inert = open && narrow;
  if (open && narrow && moveFocus) setupPanel.querySelector("button")?.focus();
  if (!open && (moveFocus || restoreFocus) && page === "work") $("toggle-task-setup").focus();
  resizeBrief();
}
function syncInspector() { setInspectorOpen(!setupViewport.matches && wideSetupOpen, false); }
setupViewport.addEventListener("change", syncInspector);
syncInspector();
document.addEventListener("keydown", e => {
  const tab = e.target.closest?.(".mode-tab");
  if (tab && ["ArrowRight", "ArrowLeft", "Home", "End"].includes(e.key)) {
    const tabs = [...document.querySelectorAll(".mode-tab")], i = tabs.indexOf(tab);
    const next = e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : (i + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
    e.preventDefault(); setMode(tabs[next].dataset.mode); tabs[next].focus();
  }
  if (e.key === "Escape" && setupViewport.matches && !setupPanel.hidden && $("modal-backdrop").hidden) { e.preventDefault(); setInspectorOpen(false); }
});

function renderHomeRoute() {
  const box = $("home-route"); if (!box) return;
  const route = routeAgents(), flow = allWorkflows().find(w => w.id === state.activeWorkflow);
  if (!route.length) {
    const message = !isNative ? "Open Relay.app to connect your agents."
      : agentCheckFinished ? "Choose an available agent to start your next task."
      : "Checking the agents on your Mac…";
    const action = isNative && agentCheckFinished ? '<button class="text-link" data-page="connections">Open connected agents →</button>' : "";
    box.innerHTML = `<div class="home-route-empty"><span>${message}</span>${action}</div>`;
    return;
  }
  const steps = resolveSteps(flow?.steps || MODES[mode].fallback, route);
  const usesPlanner = !flow && state.settings.planner !== "none";
  const caption = flow ? esc(flow.title) : usesPlanner ? "Suggested handoff" : "Default handoff";
  const description = flow ? `${steps.length} steps · saved workflow` : usesPlanner ? "Relay adapts this route to your brief" : "Based on your mode and selected agents";
  box.innerHTML = `<div class="home-route-caption"><span>${caption}</span><small>${description}</small></div><ol class="home-route-chain">${steps.slice(0, 4).map(s => `<li><span class="handoff-mark" aria-hidden="true">${agentMark(s.agent)}</span><span><strong>${esc(s.role)}</strong><small>${esc(agentName(s.agent))}</small></span></li>`).join("")}</ol>${steps.length > 4 ? `<span class="home-route-more">+ ${steps.length - 4} more steps in this workflow</span>` : ""}`;
}

// ───────────────────────── Rendering: shell ─────────────────────────

function renderProfile() {
  const name = (state.name || appInfo.userName || "").trim();
  const initial = name ? [...name][0].toUpperCase() : "?";
  $("profile-name").textContent = name || "Set up your profile";
  $("profile-avatar").textContent = initial;
  $("top-avatar").textContent = initial;
  $("welcome-title").textContent = name ? `What would you like to build, ${name}?` : "What would you like to build?";
}

function renderStatus() {
  const ready = readyRunnable();
  $("ready-count").textContent = ready.length;
  $("connection-count").textContent = ready.length;
  $("ready-track").style.width = `${Math.min(100, ready.length * 25)}%`;
  const pill = $("status-pill");
  if (!isNative) { pill.innerHTML = `<span class="warn"></span> Open in Relay.app to run agents`; pill.classList.add("is-demo"); return; }
  pill.innerHTML = ready.length ? `<span></span> ${ready.length} agent${ready.length > 1 ? "s" : ""} ready on this Mac` : `<span class="warn"></span> No agents ready yet`;
}

function renderRoute() {
  renderHomeRoute();
  const runningStep = currentThread?.runs.flatMap(r => r.steps).find(s => ["running", "waiting"].includes(s.status));
  const route = routeAgents();
  const flow = allWorkflows().find(w => w.id === state.activeWorkflow);
  $("active-workflow").textContent = flow ? flow.title : "None";
  const list = $("agent-route-list");
  const ready = readyAgents().filter(a => a.canRun || route.includes(a.id));
  const hiddenApps = readyAgents().filter(a => !a.canRun && !route.includes(a.id)).length;
  $("agent-selected-count").textContent = route.length;
  list.innerHTML = (ready.length ? ready.map(a => {
    const on = route.includes(a.id);
    return `<div class="agent-route-card ${on ? "selected" : ""}">
      <span class="agent-mark" data-agent="${a.id}">${agentMark(a.id)}</span>
      <span class="agent-meta"><strong>${esc(a.name)}</strong><small>${esc(roleFor(a.id))}</small><span class="agent-availability ${runningStep?.agent === a.id ? "is-working" : ""}">${runningStep?.agent === a.id ? runningStep.status === "waiting" ? "Waiting for handoff" : "Working" : a.canRun ? "Ready on this Mac" : "Manual handoff"}</span></span>
      <button class="agent-tick" data-action="toggle-agent" data-id="${esc(a.id)}" aria-label="${on ? "Remove" : "Add"} ${esc(a.name)}" aria-pressed="${on}">${icon("check")}</button>
      <button class="role-edit" data-action="edit-role" data-id="${esc(a.id)}" aria-label="Edit ${esc(a.name)} role">Edit role ↗</button>
    </div>`;
  }).join("") : `<p class="usage-empty">Relay hasn't found a ready agent. Open Agents to see what to install.</p>`) +
    (hiddenApps ? `<button class="text-link add-apps" data-page="connections">+ Add a desktop app to the route (${hiddenApps} available)</button>` : "");
  renderRunFacts();
}

function bytes(value) { if (!Number.isFinite(value)) return "Unavailable"; const gb = value / 1073741824; return gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.round(value / 1048576)} MB`; }
function formatCount(value) { return Number(value).toLocaleString(); }
function currentRun() { return currentThread?.runs[currentThread.runs.length - 1]; }
function renderFolder() {
  const run = currentRun();
  const selected = nextFolder() || appInfo.workspaceFolder || "";
  const path = run?.workingFolder || selected;
  const auto = !nextFolder();
  const active = run && ["planning", "running", "awaiting_approval"].includes(run.status);
  const differs = run && (run.projectPath || "") !== nextFolder();
  $("working-folder").innerHTML = `<div class="folder-title">${icon("folder")}<strong>${esc(folderName(path) || "Relay workspace")}</strong></div><div class="folder-path">${esc(path || (isNative ? "Loading workspace path…" : "Available in Relay.app"))}</div><p class="section-note">${run ? "This run's working directory. Files agents create are written here." : auto ? "Each new task gets its own folder here. Files agents create are written inside it." : "Files agents create are written to this folder."}</p>${path && isNative ? `<button class="folder-reveal" data-action="reveal" data-path="${esc(path)}">Show in Finder ${icon("arrow")}</button>` : ""}<button class="access-row" data-action="pick-permission">${icon("shield")}<span>${esc(PERMISSIONS[run?.permission || state.permission].label)}${run ? " · this run" : ""}</span></button>${differs ? `<div class="next-folder"><strong>${active ? "Next run" : "Next follow-up"}</strong><span>${esc(nextFolder() || appInfo.workspaceFolder || "Relay workspace")}</span><small>${esc(PERMISSIONS[state.permission].label)} · selected folder</small></div>` : run && run.permission !== state.permission ? `<p class="section-note">Next run: ${esc(PERMISSIONS[state.permission].label)}</p>` : ""}`;
}
function renderSystem() {
  const box = $("system-metrics");
  if (!isNative) { $("metrics-status").textContent = "Browser preview"; box.innerHTML = '<p class="usage-empty">System metrics are available in Relay.app.</p>'; return; }
  if (!metrics) { box.innerHTML = `<p class="usage-empty">${metricsFailed ? "System metrics unavailable." : "Reading this Mac…"}</p>`; return; }
  const stale = metricsFailed || Date.now() - metrics.sampledAt > 15000;
  $("metrics-status").textContent = stale ? "Last sample · stale" : "Live · every 5s";
  const ram = metrics.memoryUsedBytes;
  const cpu = metrics.cpuPercent;
  const ramPercent = Number.isFinite(ram) && metrics.memoryTotalBytes > 0 ? Math.min(100, ram / metrics.memoryTotalBytes * 100) : null;
  box.innerHTML = `<div class="system-grid"><div class="system-tile"><span>Mac memory</span><strong>${bytes(ram)}</strong><small>of ${bytes(metrics.memoryTotalBytes)}</small><div class="metric-track"><span style="width:${ramPercent ?? 0}%"></span></div></div><div class="system-tile"><span>Mac CPU</span><strong>${Number.isFinite(cpu) ? `${Math.round(cpu)}%` : "Sampling…"}</strong><small>all cores</small><div class="metric-track"><span style="width:${Number.isFinite(cpu) ? Math.max(0, Math.min(100, cpu)) : 0}%"></span></div></div><div class="system-tile compact"><span>Relay memory</span><strong>${bytes(metrics.relayResidentBytes)}</strong></div><div class="system-tile compact"><span>Disk available</span><strong>${bytes(metrics.diskFreeBytes)}</strong></div></div><p class="metric-scope">Mac memory: active + wired + compressed. Relay: resident memory of the app process; excludes WebView and agent processes.</p>${stale ? `<p class="metric-scope">Last read ${new Date(metrics.sampledAt).toLocaleTimeString()}.</p>` : ""}`;
}
async function refreshMetrics() {
  if (!isNative || document.hidden || metricsPending) return;
  metricsPending = true;
  try { metrics = await relay.call("systemMetrics", { path: currentRun()?.workingFolder || nextFolder() || appInfo.dataFolder }); metricsFailed = false; }
  catch { metricsFailed = true; }
  finally { metricsPending = false; renderSystem(); }
}
function renderAIUsage() {
  const steps = currentThread?.runs.flatMap(r => r.steps) || [];
  const extra = currentThread?.runs.flatMap(r => r.extraUsage || []) || [];
  const ids = [...new Set([...steps.map(s => s.agent), ...extra.map(e => e.agent)])];
  $("ai-usage").innerHTML = ids.length ? ids.map(id => {
    const own = steps.filter(s => s.agent === id);
    const ownExtra = extra.filter(e => e.agent === id);
    const records = [...own, ...ownExtra];
    const reported = records.filter(s => s.usage && Object.values(s.usage).some(v => typeof v === "number"));
    const sum = key => reported.reduce((n, s) => n + (s.usage[key] || 0), 0);
    const input = sum("inputTokens"), output = sum("outputTokens");
    const hasInput = reported.some(s => Number.isFinite(s.usage.inputTokens)), hasOutput = reported.some(s => Number.isFinite(s.usage.outputTokens));
    const cost = records.filter(s => Number.isFinite(s.costUsd));
    const total = sum("totalTokens");
    const hasTotal = reported.some(s => Number.isFinite(s.usage.totalTokens));
    const tokens = reported.length ? hasTotal && !hasInput && !hasOutput ? `${formatCount(total)} tokens` : `${hasInput ? `${formatCount(input)} in` : "Input not reported"} · ${hasOutput ? `${formatCount(output)} out` : "Output not reported"}` : "Tokens not reported";
    const cached = sum("cachedInputTokens"), writes = sum("cacheWriteTokens");
    return `<div class="ai-usage-row"><div><span class="usage-agent-mark">${agentMark(id)}</span><strong>${esc(agentName(id))}</strong><small>${own.filter(s => s.status === "done").length} steps${ownExtra.some(e => e.kind === "planner") ? " · planning" : ""}${ownExtra.some(e => e.kind === "retry") ? " · retries" : ""}</small></div><p>${tokens}</p>${cached || writes ? `<p class="usage-cache">${formatCount(cached)} cached read${writes ? ` · ${formatCount(writes)} cache write` : ""}</p>` : ""}<small>${cost.length ? `~$${cost.reduce((n, s) => n + s.costUsd, 0).toFixed(4)} API-equivalent · reported estimate` : "Cost not reported"}</small>${cost.length && cost.length < records.length ? `<small>${cost.length} of ${records.length} calls reported cost</small>` : ""}${reported.length && reported.length < records.length ? `<small>${reported.length} of ${records.length} calls reported tokens</small>` : ""}</div>`;
  }).join("") : '<p class="usage-empty">Usage appears here as agents complete work.</p>';
}
function renderRunFacts() {
  updateSendButton();
  const run = currentRun();
  const modeNote = $("mode-run-note");
  const noteText = run && run.mode !== mode ? `${["planning", "running", "awaiting_approval"].includes(run.status) ? "Current" : "Last"} run: ${MODES[run.mode]?.label || run.mode}. Next run: ${MODES[mode].label}.` : "";
  if (modeNote.textContent !== noteText) modeNote.textContent = noteText;
  modeNote.hidden = !noteText;
  const rows = run ? [["Task", STATUS_TEXT[run.status] || run.status], ["Steps", (() => { const main = run.steps.filter(s => !s.delegatedBy); const ok = main.filter(s => s.status === "done" && (s.outcome ?? "completed") === "completed").length; const unconfirmed = main.filter(s => s.status === "done" && s.outcome && s.outcome !== "completed").length; return `${ok} / ${main.length} completed${unconfirmed ? ` · ${unconfirmed} not confirmed` : ""}`; })()], ["Duration", duration(run.startedAt, run.finishedAt)]] : [];
  $("run-facts").innerHTML = rows.map(([k, v]) => `<div class="fact-row"><span>${k}</span><span>${esc(v)}</span></div>`).join("");
  renderFolder(); renderAIUsage();
}

function resizeBrief() {
  const input = $("task-prompt");
  if (!input.clientWidth) return;
  input.style.height = "auto";
  input.style.height = `${input.scrollHeight}px`;
}

function renderComposer() {
  resizeBrief();
  $("project-label").textContent = nextFolder() ? folderName(nextFolder()) : "Relay workspace";
  $("permission-label").textContent = PERMISSIONS[state.permission].label;
  $("task-prompt").placeholder = currentThread ? "Ask a follow-up, or describe the next step…" : MODES[mode].placeholder;
  renderRoute();
}

function renderRecent() {
  const list = $("recent-list");
  list.innerHTML = threadList.length ? threadList.slice(0, 30).map(t => `<button class="recent-thread ${currentThread?.id === t.id ? "active" : ""}" data-action="open-thread" data-id="${esc(t.id)}" title="${esc(t.title)}"><span class="recent-dot status-${esc(t.status)}"></span>${esc(t.title)}</button>`).join("") : `<div class="recent-empty">Your work will appear here.</div>`;
  $("workflow-count").textContent = allWorkflows().length;
  $("skill-count").textContent = allSkills().filter(s => state.skills[s.id] !== false).length;
}

// ───────────────────────── Rendering: thread ─────────────────────────

function nearBottom() { const s = $("conversation-stage"); return s.scrollHeight - s.scrollTop - s.clientHeight < 160; }
function scrollToBottom() { const s = $("conversation-stage"); s.scrollTop = s.scrollHeight; }

function renderThread() {
  $("view-work").classList.toggle("is-empty", !currentThread);
  const box = $("thread-messages");
  const welcome = $("welcome-scene");
  const hasThread = !!currentThread;
  $("view-work").setAttribute("aria-labelledby", hasThread ? "work-title" : "welcome-title");
  welcome.style.display = hasThread ? "none" : "";
  box.classList.toggle("has-messages", hasThread);
  $("rename-thread").hidden = !hasThread;
  $("delete-thread").hidden = !hasThread;
  $("work-eyebrow").textContent = hasThread ? `${(MODES[currentThread.mode]?.label || "Task").toUpperCase()} · ${timeAgo(currentThread.updatedAt).toUpperCase()}` : "NEW TASK";
  $("work-title").textContent = hasThread ? currentThread.title : "What are we working on?";
  $("work-subtitle").textContent = hasThread ? (currentThread.projectPath ? `Working in ${shortPath(currentThread.projectPath)}` : "Working in Relay's own folder for this task") : "One brief, the right agents, a clear handoff.";
  if (!hasThread) { box.innerHTML = ""; renderRunFacts(); return; }
  const stick = nearBottom();
  const unsavedNote = unsavedThreads[currentThread.id] ? `<div class="save-warning" role="alert"><strong>This task isn't saved.</strong><span>${esc(unsavedThreads[currentThread.id])}</span><span class="save-warning-actions"><button class="mini-button" data-action="retry-save">Save again</button><button class="mini-button" data-action="copy-thread">Copy its history</button></span></div>` : "";
  box.innerHTML = unsavedNote + currentThread.runs.map(renderRun).join("") + renderComments();
  renderRunFacts();
  if (stick) scrollToBottom();
}

function renderRun(run) {
  const isLive = ["planning", "awaiting_approval", "running"].includes(run.status);
  const head = `<div class="run-head"><span class="run-status status-${esc(run.status)}">${isLive ? '<i class="spinner"></i>' : ""}${esc(STATUS_TEXT[run.status] || run.status)}</span>
    <span class="run-meta">${run.workflowTitle ? `Workflow · ${esc(run.workflowTitle)} · ` : ""}${esc(PERMISSIONS[run.permission]?.label || "")} · ${esc(duration(run.startedAt, run.finishedAt))}</span>
    <span class="run-actions">${isLive ? `<button class="mini-button danger" data-action="stop-run" data-run="${esc(run.id)}">${icon("stop")} Stop</button>` : ""}${!isLive && run === currentThread.runs[currentThread.runs.length - 1] && (previewTargets[currentThread.id] || []).length ? `<button class="mini-button primary" data-action="preview" id="preview-button">Preview</button>` : ""}${run.workingFolder ? `<button class="mini-button" data-action="reveal" data-path="${esc(run.workingFolder)}">${icon("folder")} Folder</button>` : ""}</span></div>`;
  const note = run.planNote ? `<p class="plan-note">${esc(run.planNote)}</p>` : "";
  let body;
  if (run.status === "planning" && !run.steps.length) body = `<div class="planning-card"><i class="spinner"></i> Working out which agents should do what…</div>`;
  else if (run.status === "awaiting_approval") body = renderPlanEditor(run);
  else body = run.steps.map((s, i) => renderStep(run, s, i)).join("");
  const error = run.error && ["failed", "interrupted"].includes(run.status) && !run.steps.some(s => ["failed", "interrupted"].includes(s.status)) ? `<div class="step-error">${esc(run.error)}</div>` : "";
  const opt = run.config?.optimization;
  const chip = opt ? `<details class="optimization-chip"><summary>Optimized · ${tokenDifference(opt.originalTokens, opt.optimizedTokens)}</summary><div>${esc(opt.original)}</div></details>` : "";
  return `<article class="thread-message user-message"><div class="user-bubble">${esc(run.brief)}${uploadChips(run)}${chip}</div></article>
    <article class="thread-message run-card" data-run="${esc(run.id)}">${head}${note}${body}${error}</article>`;
}

function renderStep(run, step, i) {
  const text = step.status === "running" || step.status === "waiting" ? (live[step.id] ?? step.output) : step.output;
  const tools = step.tools || [];
  const toolList = tools.length ? `<details class="step-tools" ${step.status === "running" ? "open" : ""}><summary>${icon("tool")} ${tools.filter(t => t.kind === "tool").length} actions</summary><ul>${tools.slice(-40).map(t => `<li class="${esc(t.kind)}">${esc(t.label)}</li>`).join("")}</ul></details>` : "";
  let content = "";
  if (text) content = step.status === "running" ? `<div class="step-output streaming" id="out-${esc(step.id)}">${md.render(text)}</div>` : `<div class="step-output">${md.render(text)}</div>`;
  else if (step.status === "running") content = `<div class="step-output streaming" id="out-${esc(step.id)}"><p class="thinking">${esc(agentName(step.agent))} is working…</p></div>`;
  if (step.status === "waiting") {
    const appName = agentName(step.agent);
    content += `<div class="handoff-box"><p><strong>Your turn in ${esc(appName)}.</strong> The brief is on your clipboard. Paste it into ${esc(appName)}, then paste the answer here so the next agent can use it.</p>
      <textarea id="handoff-${esc(step.id)}" rows="4" placeholder="Paste ${esc(appName)}'s answer here…">${esc(handoffDrafts[step.id] || "")}</textarea>
      <div class="handoff-actions"><button class="mini-button" data-action="open-app" data-app="${esc(step.agent)}">Open ${esc(appName)}</button><button class="mini-button primary" data-action="complete-handoff" data-run="${esc(run.id)}" data-index="${i}" data-step="${esc(step.id)}">Use this answer</button></div></div>`;
  }
  if (["failed", "interrupted", "skipped"].includes(step.status) && step.error) content += `<div class="step-error">${esc(step.error)}</div>`;
  if (step.status === "done" && step.outcome && step.outcome !== "completed") content += `<p class="step-outcome outcome-${esc(step.outcome)}"><strong>${step.outcome === "blocked" ? "Blocked" : "Not confirmed"}:</strong> ${esc(step.outcomeReason || "")}</p>`;
  if (step.files?.length) content += `<div class="artifact-list"><p class="artifact-head">${step.files.length} file${step.files.length === 1 ? "" : "s"} changed on disk</p>${step.files.slice(0, 30).map(f => `<div class="artifact-card"><span><strong>${esc(f.path.split("/").pop())}</strong><small>${esc(f.change)} · ${esc(f.bytes < 1024 ? f.bytes + " B" : Math.round(f.bytes / 1024) + " KB")} · ${esc(shortPath(f.path))}</small></span><span class="artifact-actions">${/\.html?$/i.test(f.path) ? `<button class="mini-button primary" data-action="preview-file" data-path="${esc(f.path)}">Preview</button>` : ""}<button class="mini-button" data-action="open-path" data-path="${esc(f.path)}">Open</button><button class="mini-button" data-action="reveal" data-path="${esc(f.path)}">Reveal</button><button class="mini-button" data-action="copy-text" data-text="${esc(f.path)}">Copy path</button></span></div>`).join("")}</div>`;
  if (step.attempts?.length) content += `<details class="step-attempts"><summary>${step.attempts.length} earlier attempt${step.attempts.length === 1 ? "" : "s"}</summary>${step.attempts.map((a, n) => `<div class="attempt"><p><strong>Attempt ${n + 1}</strong> · ${esc(STATUS_TEXT[a.status] || a.status)}${a.model ? ` · ${esc(a.model)}` : ""}</p>${a.error ? `<div class="step-error">${esc(a.error)}</div>` : ""}${a.output ? `<div class="step-output">${md.render(a.output)}</div>` : ""}</div>`).join("")}</details>`;
  const parent = step.delegatedBy ? run.steps.find(s => s.id === step.delegatedBy) : null;
  const canRetry = !parent && ["failed", "cancelled", "done", "skipped", "interrupted"].includes(step.status) && !["planning", "running", "awaiting_approval"].includes(run.status);
  const actions = [
    step.status === "running" || step.status === "waiting" || (step.status === "pending" && run.status === "running") ? `<button class="mini-button" data-action="skip-step" data-run="${esc(run.id)}" data-index="${i}">${icon("skip")} Skip</button>` : "",
    canRetry ? `<button class="mini-button" data-action="retry-step" data-run="${esc(run.id)}" data-index="${i}">${icon("retry")} ${step.status === "done" ? "Redo from here" : "Retry"}</button>` : "",
    step.status === "done" && step.output ? `<button class="mini-button" data-action="copy-output" data-run="${esc(run.id)}" data-index="${i}">${icon("copy")} Copy</button>` : "",
  ].join("");
  const number = parent ? "↳" : String(run.steps.slice(0, i + 1).filter(s => !s.delegatedBy).length).padStart(2, "0");
  const handedBy = parent ? `<p class="handed-by">${icon("arrow")} Handed off by ${esc(agentName(parent.agent))} · ${esc(parent.role)}</p>` : "";
  return `<section class="step-card status-${esc(step.status)}${parent ? " is-helper" : ""}">
    ${handedBy}<header class="step-head"><span class="step-index">${number}</span><span class="agent-mark small" data-agent="${step.agent}">${agentMark(step.agent)}</span>
      <span class="step-title"><strong>${esc(step.role)}</strong><small>${esc(agentName(step.agent))}${step.model ? ` · ${esc(step.model)}` : ""}${step.effort ? ` · ${esc(step.effort)} effort` : ""}${step.resumedSession ? " · continued session" : ""}${step.startedAt ? ` · ${esc(duration(step.startedAt, step.finishedAt))}` : ""}</small></span>
      <span class="step-status">${step.status === "running" ? '<i class="spinner"></i>' : ""}${esc(step.status === "done" && step.outcome === "blocked" ? "Blocked" : step.status === "done" && step.outcome === "needs_verification" ? "Needs attention" : STATUS_TEXT[step.status] || step.status)}</span></header>
    <p class="step-instruction">${esc(step.instruction)}</p>${step.contextNote ? `<p class="context-note">${esc(step.contextNote)}</p>` : ""}${step.deferredChars > 0 ? `<p class="context-note">Token saver · ≈${Math.round(step.deferredChars / 4).toLocaleString()} tokens of earlier results sent as a file</p>` : ""}${toolList}${content}${actions ? `<div class="step-actions">${actions}</div>` : ""}</section>`;
}

function agentOptions(selected, includeAuto = false, team = null) {
  const options = readyAgents().filter(a => !team || team.includes(a.id)).map(a => `<option value="${esc(a.id)}" ${a.id === selected ? "selected" : ""}>${esc(a.name)}${a.canRun ? "" : " (handoff)"}</option>`);
  if (includeAuto) options.unshift(`<option value="auto" ${selected === "auto" ? "selected" : ""}>Best available agent</option>`, `<option value="auto-2" ${selected === "auto-2" ? "selected" : ""}>A second agent (for review)</option>`);
  if (selected && !includeAuto && !readyAgents().some(a => a.id === selected)) options.unshift(`<option value="${esc(selected)}" selected>${esc(agentName(selected))} (not ready)</option>`);
  if (includeAuto && selected && !["auto", "auto-2"].includes(selected) && !readyAgents().some(a => a.id === selected)) options.push(`<option value="${esc(selected)}" selected>${esc(agentName(selected))} (not ready)</option>`);
  return options.join("");
}

function stepEditorRows(steps, includeAuto, team = null) {
  return steps.map((s, i) => `<div class="plan-row" data-row="${i}" data-needs="${esc(JSON.stringify(s.needs || []))}"><span class="step-index">${String(i + 1).padStart(2, "0")}</span>
    <div class="plan-fields"><div class="plan-line"><select class="plan-agent" aria-label="Agent for step ${i + 1}">${agentOptions(s.agent, includeAuto, team)}</select><input class="plan-role" maxlength="40" value="${esc(s.role)}" aria-label="Role for step ${i + 1}" /></div>
    <textarea class="plan-instruction" rows="2" aria-label="Instruction for step ${i + 1}">${esc(s.instruction)}</textarea></div>
    <div class="plan-row-actions"><button class="plain-icon" data-action="plan-up" data-index="${i}" aria-label="Move step up">↑</button><button class="plain-icon" data-action="plan-remove" data-index="${i}" aria-label="Remove step">${icon("close")}</button></div></div>`).join("");
}

function readStepEditor(container) {
  return [...container.querySelectorAll(".plan-row")].map(row => { let needs = []; try { needs = JSON.parse(row.dataset.needs || "[]"); } catch {} return { agent: row.querySelector(".plan-agent").value, role: row.querySelector(".plan-role").value.trim() || "Agent", instruction: row.querySelector(".plan-instruction").value.trim(), needs }; }).filter(s => s.instruction);
}

function renderPlanEditor(run) {
  return `<div class="plan-editor" id="plan-${esc(run.id)}"><p class="plan-intro">Here's the plan. Change any agent, role or instruction, then run it.</p>
    <div class="plan-rows">${stepEditorRows(planDrafts[run.id] || run.steps, false, run.config?.readyAgents || null)}</div>
    <div class="plan-actions"><button class="mini-button" data-action="plan-add" data-run="${esc(run.id)}">${icon("plus")} Add step</button><span></span><button class="mini-button" data-action="stop-run" data-run="${esc(run.id)}">Cancel</button><button class="mini-button primary" data-action="approve-plan" data-run="${esc(run.id)}">Run this plan ${icon("arrow")}</button></div></div>`;
}

// ───────────────────────── Rendering: pages ─────────────────────────

function renderWorkflows() {
  const flows = allWorkflows();
  const assignment = id => id === "auto" ? "Best available agent" : id === "auto-2" ? "A second agent" : agentName(id);
  $("workflow-cards").innerHTML = flows.length ? flows.map(f => {
    const selected = state.activeWorkflow === f.id;
    return `<article class="workflow-card ${selected ? "is-active" : ""}"><header class="workflow-card-top"><span class="workflow-mode">${esc(MODES[f.mode]?.label || "Workflow")} <span>· ${f.steps.length} steps</span></span><span class="workflow-status">${selected ? "Selected for next task" : f.custom ? "Custom" : state.workflowOverrides[f.id] ? "Edited template" : "Template"}</span></header>
    <h2>${esc(f.title)}</h2><p class="workflow-purpose">${esc(f.desc || "A saved sequence of agent handoffs.")}</p>
    <ol class="workflow-sequence">${f.steps.map((s, i) => `<li><span class="sequence-number" aria-hidden="true">${i + 1}</span><div><strong>${esc(s.role)}</strong><small>${esc(assignment(s.agent))}</small><p>${esc(s.instruction)}</p></div></li>`).join("")}</ol>
    <footer class="workflow-card-footer"><button class="mini-button" data-action="edit-workflow" data-id="${esc(f.id)}" aria-label="Edit ${esc(f.title)}">Edit workflow</button><button class="mini-button ${selected ? "" : "primary"}" data-action="use-workflow" data-id="${esc(f.id)}">${selected ? "Clear selection" : `Use workflow ${icon("arrow")}`}</button></footer></article>`;
  }).join("") : `<div class="page-empty"><h2>Build your first workflow</h2><p>A workflow gives each step a role, an agent, and a clear instruction.</p><button class="primary-action" data-action="new-workflow">Create workflow</button></div>`;
  renderRecent();
}

let skillFilter = "all";
function renderSkills() {
  const all = allSkills();
  const term = ($("skill-search").value || "").toLowerCase().trim();
  document.querySelectorAll("[data-skill-filter]").forEach(b => {
    const f = b.dataset.skillFilter;
    b.querySelector("span").textContent = f === "all" ? all.length : all.filter(s => f === "custom" ? s.custom : !s.custom).length;
  });
  const rows = all.filter(s => (!term || `${s.name} ${s.desc} ${s.category}`.toLowerCase().includes(term)) && (skillFilter === "all" || (skillFilter === "custom" ? s.custom : !s.custom)));
  $("skills-list").innerHTML = rows.map(s => {
    const on = state.skills[s.id] !== false;
    return `<div class="skill-row"><span class="skill-glyph">${esc(s.mark || "S")}</span><span class="skill-name"><strong>${esc(s.name)}</strong><small>${esc(s.category)} · ${s.custom ? "custom" : "built-in"}</small></span><span class="skill-description">${esc(s.desc)}</span><span class="skill-agent"><span>APPLIES TO</span>Every agent in a run</span><span class="skill-enabled"><button class="skill-edit" data-action="edit-skill" data-id="${esc(s.id)}">Edit</button><label class="switch" title="${on ? "Turn off" : "Turn on"} ${esc(s.name)}"><input type="checkbox" data-action="toggle-skill" data-id="${esc(s.id)}" ${on ? "checked" : ""} aria-label="Use ${esc(s.name)}"><span class="switch-track"></span></label></span></div>`;
  }).join("") || `<p class="empty-list">No matching skills.</p>`;
  renderRecent();
}

function handoffUnavailable(a) { return a.handoff === "key_only" || a.handoff === "unsupported"; }
function agentCard(a) {
  const unavailable = handoffUnavailable(a);
  const state_ = unavailable ? "Handoff unavailable" : !a.canRun ? a.installed ? a.runsViaReady && handoffAuto(a.id) ? "Automatic" : "Manual handoff" : "Not installed" : a.ready ? "Ready" : !a.installed ? "Not installed" : a.authState === "signed_out" ? "Sign in needed" : a.authState === "unknown" ? "Not verified" : "Needs attention";
  const inRoute = routeAgents().includes(a.id);
  const hint = a.installHint ? `<div class="install-hint"><code>${esc(a.installHint)}</code><button class="plain-icon" data-action="copy-text" data-text="${esc(a.installHint)}" aria-label="Copy install command">${icon("copy")}</button></div>` : "";
  const next = unavailable ? "" : a.ready ? `<button class="provider-connect ${inRoute ? "on" : ""}" data-action="toggle-agent" data-id="${esc(a.id)}" aria-pressed="${inRoute}">${inRoute ? "In your team ✓" : "Add to team"}</button>` : a.setupAction ? `<button class="provider-connect action-next" data-action="setup-agent" data-id="${esc(a.id)}">${esc(a.setupLabel || "Set up")}</button>` : a.installURL ? `<button class="provider-connect action-next" data-action="open-url" data-url="${esc(a.installURL)}">How to connect</button>` : "";
  const more = [
    a.ready && !a.canRun ? `<button class="provider-connect" data-action="open-app" data-app="${esc(a.id)}">Open app</button>` : "",
    a.canRun && a.installed && a.access?.[state.permission]?.enforcement === "none" ? `<button class="provider-connect ${(state.grants || []).includes(a.id) ? "on" : ""}" data-action="toggle-grant" data-id="${esc(a.id)}" title="Relay can't limit this agent at the current access level">${(state.grants || []).includes(a.id) ? "Allowed without limits ✓" : "Allow without limits"}</button>` : "",
    !a.canRun && a.runsVia && a.runsViaReady ? `<button class="provider-connect ${handoffAuto(a.id) ? "on" : ""}" data-action="toggle-handoff-auto" data-id="${esc(a.id)}">${handoffAuto(a.id) ? "Automatic ✓" : "Copy and paste"}</button>` : "",
    a.id === "manus" && a.ready ? `<button class="provider-connect" data-action="disconnect-manus">Disconnect</button>` : "",
    a.custom ? `<button class="provider-connect" data-action="edit-custom-agent" data-id="${esc(a.id)}">Edit agent</button>` : "",
    !unavailable && a.installed && a.canRun && a.authState !== "signed_out" ? `<button class="provider-connect" data-action="test-agent" data-id="${esc(a.id)}" ${agentTests[a.id]?.running ? "disabled" : ""}>${agentTests[a.id]?.running ? "Testing…" : "Test connection"}</button>` : "",
  ].filter(Boolean).join("");
  const test = agentTests[a.id];
  const testLine = test && !test.running ? `<p class="agent-test ${test.ok ? "ok" : "bad"}" role="status">${test.ok ? `Answered in ${Number(test.seconds).toFixed(1)}s${test.model ? ` · ${esc(test.model)}` : ""}` : esc(test.error || "No answer.")}</p>` : "";
  const detail = `${a.runsViaNote ? `<p class="agent-via ${a.runsViaReady ? "ok" : ""}">${esc(a.runsViaReady && !handoffAuto(a.id) ? "Copy and paste (you switched automatic off)" : a.runsViaNote)}</p>` : ""}${a.checkedAt ? `<p class="agent-checked">Checked ${esc(timeAgo(a.checkedAt))}</p>` : ""}${a.version ? `<p>Version ${esc(a.version)}</p>` : ""}${a.path && a.canRun ? `<p class="agent-path">${esc(shortPath(a.path))}</p>` : ""}${hint}`;
  return `<article class="provider-card ${a.ready ? "is-ready" : ""}" data-provider-id="${esc(a.id)}"><div class="provider-card-top"><span class="provider-logo" data-agent="${esc(a.id)}">${agentMark(a.id)}</span><span class="provider-title"><strong>${esc(a.name)}</strong><small>${esc(a.maker)} · ${a.canRun ? a.kind === "api" ? "Cloud agent" : a.kind === "local-server" || a.kind === "builtin" ? "Local model" : "Command-line agent" : "Desktop app"}</small></span><span class="provider-state state-${unavailable ? "setup" : a.ready ? "ready" : a.installed ? "setup" : "missing"}">${state_}</span></div>
    <p class="provider-description">${esc(a.detail)}</p>${a.account ? `<p class="agent-account">${esc(a.account)}</p>` : ""}${testLine}
    <div class="provider-card-bottom"><span class="provider-capability">${unavailable ? "Automatic handoff unavailable" : a.canRun ? a.kind === "api" ? "Works in its cloud" : "Runs directly" : a.runsViaReady && handoffAuto(a.id) ? "Connected automatically" : "Copy and paste"}</span><span class="provider-buttons">${next}</span></div>
    ${detail || more ? `<details class="agent-advanced"><summary>Connection details & actions</summary>${detail}<div class="provider-secondary-actions">${more}</div></details>` : ""}</article>`;
}

function customAgentForm(c) {
  const kind = c?.kind || "cli";
  openModal({ title: c ? `Edit ${c.name}` : "Add any AI", subtitle: "Relay runs it with your own install and sign-in, like every other agent.",
    body: `<div class="kind-choice"><label><input type="radio" name="custom-kind" value="cli" data-action="custom-kind" ${kind === "cli" ? "checked" : ""}/> Command-line agent</label><label><input type="radio" name="custom-kind" value="server" data-action="custom-kind" ${kind === "server" ? "checked" : ""}/> Local model server</label></div>
      <label class="field-label" for="custom-name">Name<input id="custom-name" maxlength="40" value="${esc(c?.name || "")}" placeholder="e.g. opencode" /></label>
      <div data-kind-field="cli" ${kind === "cli" ? "" : "hidden"}><label class="field-label" for="custom-command">Command<input id="custom-command" value="${esc(c?.command || "")}" placeholder="opencode run {prompt}" spellcheck="false" /></label><p class="field-help">Put <code>{prompt}</code> where the task goes. Without it, Relay sends the task on standard input. Relay reads what the command prints.</p><label class="check-row"><input type="checkbox" id="custom-ack" ${c && (state.grants || []).includes(c.id) ? "checked" : ""}/> <span><strong>Let it run without limits</strong><small>Relay can't limit what a command-line agent does: it runs with your Mac user's permissions in the folder, even when the access level is Read only.</small></span></label></div>
      <div data-kind-field="server" ${kind === "server" ? "" : "hidden"}><label class="field-label" for="custom-url">Server address<input id="custom-url" value="${esc(c?.baseURL || "")}" placeholder="http://127.0.0.1:1234/v1" spellcheck="false" /></label><label class="field-label" for="custom-model">Model <small>(optional)</small><input id="custom-model" value="${esc(c?.model || "")}" placeholder="Leave empty to use the loaded model" spellcheck="false" /></label></div>
      <label class="field-label" for="custom-about">Good at <small>(helps the planner and other agents pick it)</small><input id="custom-about" maxlength="200" value="${esc(c?.about || "")}" placeholder="e.g. fast at writing code" /></label>`,
    actions: `${c ? `<button class="danger" data-action="delete-custom-agent" data-id="${esc(c.id)}">Remove</button><span class="spacer"></span>` : ""}<button data-action="close-modal">Cancel</button><button class="primary" data-action="save-custom-agent" data-id="${esc(c?.id || "")}">${c ? "Save" : "Add agent"}</button>` });
}

function renderAgentsPage() {
  const expanded = new Set([...document.querySelectorAll(".provider-card")].filter(card => card.querySelector(".agent-advanced")?.open).map(card => card.dataset.providerId));
  const focused = document.activeElement, focusedCard = focused?.closest?.(".provider-card");
  const focusKey = focusedCard ? { provider: focusedCard.dataset.providerId, action: focused.dataset.action, id: focused.dataset.id, app: focused.dataset.app, summary: focused.tagName === "SUMMARY" } : null;
  const runnable = sortAgents(agents.filter(a => a.canRun));
  const apps = sortAgents(agents.filter(a => !a.canRun));
  $("provider-grid").innerHTML = runnable.map(agentCard).join("") || `<p class="empty-list">Checking…</p>`;
  $("app-grid").innerHTML = apps.map(agentCard).join("");
  for (const card of document.querySelectorAll(".provider-card")) {
    const details = card.querySelector(".agent-advanced"); if (details && expanded.has(card.dataset.providerId)) details.open = true;
    if (focusKey?.provider === card.dataset.providerId) {
      const next = focusKey.summary ? card.querySelector("summary") : [...card.querySelectorAll("button")].find(b => b.dataset.action === focusKey.action && b.dataset.id === focusKey.id && b.dataset.app === focusKey.app);
      (next?.disabled ? card.querySelector("summary") : next)?.focus({ preventScroll: true });
    }
  }
  if (!document.getElementById("add-any-agent")) {
    $("provider-grid").insertAdjacentHTML("afterend", `<div class="add-agent-row"><button class="outline-button" id="add-any-agent" data-action="add-custom-agent">+ Add any AI</button><span>Any command-line agent, or any local model server that speaks the OpenAI API (LM Studio, Jan, llama.cpp…).</span><button class="outline-button" id="connect-accounts" data-action="open-accounts">Connect accounts</button>${agents.some(a => ["codex", "gemini"].includes(a.id) && !a.installed) ? `<button class="outline-button" data-action="install-recommended">Install Codex + Gemini CLI</button>` : ""}</div>`);
  }
  $("provider-count").textContent = `${runnable.filter(a => a.ready).length} ready`;
  $("team-summary").innerHTML = `<span><strong>${runnable.filter(a => a.ready).length}</strong> ready to run</span><span><strong>${runnable.filter(a => a.installed && !a.ready).length}</strong> need attention</span><span><strong>${apps.filter(a => a.installed).length}</strong> desktop apps available</span>`;
}

function renderSettings(section = "profile") {
  document.querySelectorAll("[data-settings-tab]").forEach(b => {
    const active = b.dataset.settingsTab === section; b.classList.toggle("active", active);
    if (active) b.setAttribute("aria-current", "true"); else b.removeAttribute("aria-current");
  });
  const c = $("settings-content"); c.dataset.section = section;
  if (section === "profile") {
    c.innerHTML = `<div class="settings-section"><div class="settings-section-heading"><h2>Your profile</h2><p>A familiar place for your work. These preferences stay on this Mac.</p></div>
      <div class="settings-identity"><span class="settings-avatar" aria-hidden="true">${esc((state.name || "R").slice(0, 1).toUpperCase())}</span><div><strong>${esc(state.name || "Your workspace")}</strong><small>Personal workspace</small></div></div>
      <section class="preference-group"><label class="preference-row" for="profile-name-input"><span><strong>Display name</strong><small>How Relay greets you on Home.</small></span><input id="profile-name-input" maxlength="60" placeholder="Your name" value="${esc(state.name)}" autocomplete="given-name" /></label></section>
      <div class="settings-save-row"><span>Saved locally</span><div><span class="save-status" id="profile-save-status" role="status"></span><button class="primary-action" data-action="save-profile">Save profile</button></div></div></div>`;
  } else if (section === "agents") {
    const list = sortAgents(agents.filter(a => a.installed));
    c.innerHTML = `<div class="settings-section"><div class="settings-section-heading"><h2>Agent roles</h2><p>Give each agent a clear job. Its role and standing instructions are included whenever it runs.</p></div><div class="preference-group roles-group">${list.map(a => `<div class="role-setting-row"><span class="settings-agent-mark" aria-hidden="true">${agentMark(a.id)}</span><div><strong>${esc(a.name)}</strong><span class="role-label">${esc(roleFor(a.id))}</span><small>${esc(state.profiles[a.id]?.instructions || "No standing instructions yet.")}</small>${state.profiles[a.id]?.model ? `<small>Model · ${esc(state.profiles[a.id].model)}</small>` : ""}</div><button data-action="edit-role" data-id="${esc(a.id)}" aria-label="Edit ${esc(a.name)} role">Edit role</button></div>`).join("") || '<div class="page-empty"><h3>Connect your first agent</h3><p>Once a tool is installed, give it a role here.</p><button class="outline-button" data-page="connections">Connected agents</button></div>'}</div><p class="settings-bottom-note">Leave a model blank to use the agent's own default.</p></div>`;
  } else if (section === "runs") {
    const s = state.settings;
    const plannerOptions = [`<option value="auto" ${s.planner === "auto" ? "selected" : ""}>Automatic (best ready agent)</option>`, `<option value="none" ${s.planner === "none" ? "selected" : ""}>Use the mode's default route</option>`, ...readyRunnable().map(a => `<option value="${esc(a.id)}" ${s.planner === a.id ? "selected" : ""}>${esc(a.name)}</option>`), ...(!["auto", "none"].includes(s.planner) && !readyRunnable().some(a => a.id === s.planner) ? [`<option value="${esc(s.planner)}" selected>${esc(agentName(s.planner))} (not available now — Relay uses Automatic until it is)</option>`] : [])].join("");
    c.innerHTML = `<div class="settings-section"><div class="settings-section-heading"><h2>How tasks run</h2><p>Set the defaults for planning, handoffs, and agent execution.</p></div>
      <section class="preference-group"><header><h3>Planning & handoffs</h3><p>Decide where you want to stay involved.</p></header>
        <label class="preference-row" for="planner-select"><span><strong>Planner</strong><small>Chooses the steps before agents begin.</small></span><select id="planner-select">${plannerOptions}</select></label>
        <label class="check-row setting-check"><input type="checkbox" role="switch" id="token-saver" ${s.tokenSaver !== false ? "checked" : ""}/><span><strong>Token saver</strong><small>Skips planning for simple tasks, sends long earlier results as files, asks agents to be concise.</small></span></label>
        <label class="check-row setting-check"><input type="checkbox" id="review-plan" ${s.reviewPlan ? "checked" : ""}/><span><strong>Review the plan first</strong><small>Approve or edit the steps before the work starts.</small></span></label>
        <label class="check-row setting-check"><input type="checkbox" id="allow-delegation" ${s.allowDelegation !== false ? "checked" : ""}/><span><strong>Let agents hand work to each other</strong><small>Claude Code and Codex can ask another selected agent for help. Each handoff remains visible in the thread.</small></span></label>
      </section>
      <section class="preference-group"><header><h3>Execution defaults</h3><p>Individual agent roles can override the model.</p></header>
        <label class="preference-row" for="claude-model"><span><strong>Claude model</strong><small>Used for planning and Claude Code steps.</small></span><input id="claude-model" maxlength="60" spellcheck="false" value="${esc(s.claudeModel || "claude-opus-5-5")}" /></label>
        <label class="preference-row" for="step-timeout"><span><strong>Step time limit</strong><small>Stop a step after this many minutes.</small></span><input id="step-timeout" type="number" min="2" max="240" value="${esc(s.stepTimeoutMin)}" /></label>
      </section>
      <fieldset class="preference-group optimizer-setting"><legend>Prompt optimizer</legend><p>Choose which provider rewrites a draft when you press Optimize.</p><div class="optimizer-options"></div></fieldset>
      <div class="settings-save-row"><span>Applies to future tasks</span><div><span class="save-status" id="run-save-status" role="status"></span><button class="primary-action" data-action="save-run-settings">Save preferences</button></div></div></div>`;
    refreshOptimizerChoices();
  } else {
    c.innerHTML = `<div class="settings-section"><div class="settings-section-heading"><h2>Data & privacy</h2><p>Your task history and preferences live on this Mac. Agents use their own providers and accounts.</p></div>
      <section class="preference-group"><header><h3>Local workspace</h3><p>Threads, workflows, skills, and settings are stored together.</p></header><div class="preference-row"><span><strong>Relay data folder</strong><small>Find your saved work and preferences.</small></span><button class="outline-button" data-action="open-data-folder">${icon("folder")} Show folder</button></div><div class="data-state">${icon("shield")}<span>Relay does not read or store your provider logins. Each agent keeps its own sign-in.</span></div></section>
      <section class="preference-group danger-group"><div class="preference-row"><span><strong>Delete Relay data</strong><small>Remove saved tasks, workflows, skills, and settings. You will be asked to confirm.</small></span><button class="outline-button danger" data-action="delete-all">Delete data</button></div></section></div>`;
  }
}

// ───────────────────────── Modals ─────────────────────────

// Dialogs: focus moves in, Tab stays inside, the page behind is inert, and focus returns to whatever opened it.
let modalReturnFocus = null;
function modalOpen() { return !$("modal-backdrop").hidden; }
function setBackgroundInert(on) {
  for (const el of document.body.children) {
    if (el.id === "modal-backdrop" || el.id === "toast" || el.tagName === "SCRIPT") continue;
    if (on) el.setAttribute("inert", ""); else el.removeAttribute("inert");
  }
}
function modalFocusables() {
  return [...$("modal-content").querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter(el => !el.disabled && el.offsetParent !== null);
}
function openModal({ title, subtitle = "", body = "", actions = "", wide = false }) {
  if (!modalOpen()) modalReturnFocus = document.activeElement;
  setBackgroundInert(true);
  const root = $("modal-content");
  root.classList.toggle("wide", wide);
  root.innerHTML = `<div class="modal-head"><div><h2 id="modal-title">${esc(title)}</h2>${subtitle ? `<p>${esc(subtitle)}</p>` : ""}</div><button class="modal-close" data-action="close-modal" aria-label="Close">${icon("close")}</button></div><div class="modal-body">${body}</div>${actions ? `<div class="modal-actions">${actions}</div>` : ""}`;
  $("modal-backdrop").hidden = false;
  requestAnimationFrame(() => (root.querySelector("input, textarea, select") || root.querySelector("button"))?.focus());
}
function closeModal() {
  if (!modalOpen()) return;
  $("modal-backdrop").hidden = true; accountsOpen = false;
  setBackgroundInert(false);
  const back = modalReturnFocus; modalReturnFocus = null;
  if (back && document.contains(back) && !back.disabled) back.focus();
}

function editRole(id) {
  const p = state.profiles[id] || {};
  const a = agents.find(x => x.id === id);
  openModal({ title: `${agentName(id)} role`, subtitle: "Added to every step this agent runs.",
    body: `<label class="field-label" for="role-name">Default role<input id="role-name" maxlength="40" value="${esc(roleFor(id))}" /></label>
      <label class="field-label" for="role-instructions">Standing instructions<textarea id="role-instructions" rows="4" placeholder="e.g. Write in plain English. Prefer TypeScript.">${esc(p.instructions || "")}</textarea></label>
      ${a?.canRun ? `<label class="field-label" for="role-model">Model ID (optional)<input id="role-model" maxlength="100" spellcheck="false" placeholder="${id === "claude" ? "Empty uses the Claude model in Settings → Runs" : "Empty uses the agent's own default"}" value="${esc(p.model || "")}" /></label>` : ""}
      ${a?.canRun ? (a.efforts?.length ? `<label class="field-label" for="role-effort">Reasoning effort<select id="role-effort"><option value="">Agent's default</option>${a.efforts.map(e => `<option value="${esc(e)}" ${p.effort === e ? "selected" : ""}>${esc(e)}</option>`).join("")}</select></label>` : `<label class="field-label" for="role-effort">Reasoning effort<select id="role-effort" disabled><option value="">Not supported</option></select><small>${esc(agentName(id))} has no reasoning-effort setting Relay can pass.</small></label>`) : ""}
      ${id === "codex" ? `<div class="preset-note"><strong>Your routing preset</strong><small>GPT-6 Astra · Medium for decisions, GPT-6.1 Sol · High for implementation. Codex doesn't publish model IDs for these names, so Relay can't select them for you yet: enter the exact ID Codex accepts (shown by its /model picker) and pick the effort. Relay never substitutes another model.</small></div>` : ""}`,
    actions: `<button data-action="close-modal">Cancel</button><button class="primary" data-action="save-role" data-id="${esc(id)}">Save</button>` });
}

let builderFlow = null;
function openBuilder(flow) {
  builderFlow = JSON.parse(JSON.stringify(flow));
  drawBuilder();
}
function drawBuilder() {
  const f = builderFlow;
  const modeOptions = Object.entries(MODES).map(([k, v]) => `<option value="${k}" ${f.mode === k ? "selected" : ""}>${v.label}</option>`).join("");
  openModal({ title: f.custom ? (f.isNew ? "New workflow" : "Edit workflow") : "Edit template", subtitle: "Each step is done by one agent, in order. Later steps see earlier results.", wide: true,
    body: `<div class="builder-grid"><label class="field-label" for="flow-title">Name<input id="flow-title" maxlength="70" value="${esc(f.title)}" /></label><label class="field-label" for="flow-mode">Mode<select id="flow-mode">${modeOptions}</select></label></div>
      <label class="field-label" for="flow-desc">Description<input id="flow-desc" maxlength="140" value="${esc(f.desc || "")}" /></label>
      <div class="plan-rows" id="builder-rows">${stepEditorRows(f.steps, true)}</div>
      <button class="mini-button" data-action="builder-add">${icon("plus")} Add step</button>`,
    actions: `${f.custom && !f.isNew ? `<button class="danger" data-action="delete-workflow">Delete</button>` : !f.custom && state.workflowOverrides[f.id] ? `<button data-action="reset-workflow">Reset to template</button>` : ""}<span class="spacer"></span><button data-action="close-modal">Cancel</button><button class="primary" data-action="save-workflow">Save workflow</button>` });
}
function syncBuilder() {
  if (!builderFlow) return;
  builderFlow.title = $("flow-title")?.value.trim() || builderFlow.title;
  builderFlow.desc = $("flow-desc")?.value.trim() ?? builderFlow.desc;
  builderFlow.mode = $("flow-mode")?.value || builderFlow.mode;
  const rows = $("builder-rows");
  if (rows) builderFlow.steps = [...rows.querySelectorAll(".plan-row")].map(row => ({ agent: row.querySelector(".plan-agent").value, role: row.querySelector(".plan-role").value.trim() || "Agent", instruction: row.querySelector(".plan-instruction").value.trim() }));
}

function showHelp() {
  openModal({ title: "How Relay works", subtitle: "One brief, a team of agents, all on your Mac.",
    body: `<p><strong>1 · Plan.</strong> A planner agent splits your brief into steps, or you pick a workflow. Turn on “review the plan first” in Settings to approve each plan.</p>
      <p><strong>2 · Run.</strong> Each step goes to one agent: Claude Code, Codex, Gemini CLI, Ollama or Apple's on-device model. They run under your own sign-ins, and every step sees the earlier results.</p>
      <p><strong>3 · Hand off.</strong> For ChatGPT, Claude desktop or Cardboard, Relay copies the brief and opens the app, then waits for you to paste the answer back. Manus is API-key only, so automatic handoff is unavailable. Use the Manus app by hand.</p>
      <p><strong>Folders and access.</strong> Agents work in the folder you choose (or a private Relay folder), at the access level you set: read only, edit files, or full.</p>
      <p><strong>Shortcuts.</strong> ↵ run · ⇧↵ new line · ⌘N new task · ⌘1–5 switch pages.</p>`,
    actions: `<button class="primary" data-action="close-modal">Got it</button>` });
}

// ───────────────────────── Actions ─────────────────────────

async function refreshAgents(showToast = false) {
  try {
    agents = await relay.call("detectAgents");
  } catch (err) { toast(`Couldn't check agents: ${err.message || err}`); }
  agentCheckFinished = true;
  renderStatus(); renderRoute(); if (page === "connections") renderAgentsPage();
  if (showToast) toast(`${readyRunnable().length} agent${readyRunnable().length === 1 ? "" : "s"} ready.`);
}

async function checkStorage() {
  try {
    const h = await relay.call("storageHealth");
    const note = $("storage-note") || (() => { const p = document.createElement("p"); p.id = "storage-note"; p.className = "storage-note"; $("recent-list")?.before(p); return p; })();
    note.textContent = h.ok ? "" : h.error || (h.unreadable?.length ? `${h.unreadable.length} saved task${h.unreadable.length === 1 ? "" : "s"} can't be read (${h.unreadable.slice(0, 2).join(", ")}). They're still in ${h.folder}.` : h.writable === false ? "Relay can't write to its history folder, so new tasks won't start." : "");
    for (const [id, msg] of Object.entries(h.unsaved || {})) unsavedThreads[id] = msg;
  } catch { /* browser preview */ }
}

async function refreshThreads() {
  try { threadList = await relay.call("listThreads") || []; } catch { threadList = []; }
  renderRecent();
}

// The folder the next run uses. With no task open it's the folder chosen for new tasks. With a task open it's that
// task's own folder (from its last run; empty means Relay's private workspace), unless the user picked another one
// while that task was open. Switching tasks never carries one task's folder into another.
const threadFolderChoice = {};   // threadId → folder picked for that task's next follow-up ("" = private workspace)
function nextFolder() {
  if (!currentThread) return state.projectPath || "";
  if (currentThread.id in threadFolderChoice) return threadFolderChoice[currentThread.id];
  const last = currentThread.runs[currentThread.runs.length - 1];
  return (last ? (last.config?.projectPath ?? last.projectPath) : currentThread.projectPath) || "";
}
function setNextFolder(path) {
  if (currentThread) threadFolderChoice[currentThread.id] = path || "";
  else state.projectPath = path || "";
  persist();
}

async function openThread(id) {
  try {
    currentThread = await relay.call("getThread", { id });
    loadPreviewTargets(id);
    setPage("work");
    setMode(currentThread.mode);
    renderComposer(); renderThread(); renderRecent();
    scrollToBottom();
  } catch (err) { toast(err.message || String(err)); refreshThreads(); }
}

function newTask() {
  currentThread = null;
  setPage("work");
  renderComposer(); renderThread(); renderRecent();
  $("task-prompt").focus();
}

function taskParams(brief, route, uploads = []) {
  const flow = allWorkflows().find(w => w.id === state.activeWorkflow);
  return {
    threadId: currentThread?.id || null,
    mode, brief,
    projectPath: nextFolder() || null,
    permission: state.permission,
    reviewPlan: !!state.settings.reviewPlan,
    planner: state.settings.planner,
    readyAgents: route,
    profiles: route.map(id => ({ id, role: roleFor(id), instructions: state.profiles[id]?.instructions || "", model: state.profiles[id]?.model || null, effort: state.profiles[id]?.effort || null })),
    skillsPrompt: skillsPrompt(),
    workflow: flow ? { title: flow.title, steps: resolveSteps(flow.steps, route) } : null,
    fallbackPlan: resolveSteps(MODES[mode].fallback, route),
    stepTimeoutSeconds: Math.max(2, Number(state.settings.stepTimeoutMin) || 30) * 60,
    tokenSaver: state.settings.tokenSaver !== false,
    allowDelegation: state.settings.allowDelegation !== false,
    claudeModel: state.settings.claudeModel || "claude-opus-5-5",
    unrestrictedGrants: state.grants || [],
    uploads,
    handoffVia: handoffVia(route),
  };
}

let submitting = false;
async function runTask() {
  if (submitting) return;
  const input = $("task-prompt");
  const brief = input.value.trim();
  if (!brief) { input.focus(); toast("Describe the outcome first."); return; }
  if (pendingUploads.some(u => u.uploading)) { toast("Wait for the files to finish attaching."); return; }
  const route = routeAgents();
  if (!route.length) { toast("No agents are ready. Open Agents to set one up."); setPage("connections"); return; }
  const params = taskParams(brief, route, pendingUploads.map(u => u.id));
  if (acceptedOptimization?.text === brief) params.optimization = acceptedOptimization.metadata;
  clearOptimizerCard();
  const button = $("run-task");
  button.disabled = true;
  submitting = true;
  try {
    const { threadId } = await relay.call("startRun", params);
    clearOptimizerCard();
    acceptedOptimization = null;
    input.value = "";
    resizeBrief();
    pendingUploads = []; renderAttachments();
    if (!currentThread || currentThread.id !== threadId) currentThread = await relay.call("getThread", { id: threadId });
    renderThread(); scrollToBottom(); refreshThreads();
  } catch (err) { toast(err.message || String(err)); }
  finally { button.disabled = false; submitting = false; }
}

// ───────────────────────── Desktop apps through accounts ─────────────────────────
// ChatGPT and Claude app steps can run with Codex / Claude Code on the same account, and
// Cardboard through its own agent tools. On by default where available; the app's card switches it off.
function handoffAuto(id) { return (state.handoffAuto || {})[id] !== false; }
function handoffVia(route) {
  const out = {};
  for (const id of route) {
    const a = agents.find(x => x.id === id);
    if (a && !a.canRun && a.runsVia && a.runsViaReady && handoffAuto(id)) out[id] = a.runsVia;
  }
  return out;
}
// ───────────────────────── Attached files ─────────────────────────
// Files go to Relay's own uploads folder (a copy; the original is never touched) and are sent with the next message.

let pendingUploads = [];   // [{ id, name, kind, bytes, detail, ... }] or { uploading, name, percent }
const KIND_ICON = { image: "🖼", video: "🎬", audio: "🎧", document: "📄", text: "📝", other: "📎" };
function fileSize(n) { return n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(2)} GB`; }
function renderAttachments() {
  const box = $("attachment-chips");
  if (!box) return;
  box.hidden = !pendingUploads.length;
  box.innerHTML = pendingUploads.map((u, i) => u.uploading
    ? `<span class="attachment-chip is-uploading"><span>${esc(u.name)}</span><small>${u.percent}%</small></span>`
    : `<span class="attachment-chip" title="${esc(u.name)}"><span class="attachment-kind">${KIND_ICON[u.kind] || "📎"}</span><span>${esc(u.name)}</span><small>${esc([u.detail, fileSize(u.bytes)].filter(Boolean).join(" · "))}</small><button class="plain-icon" data-action="remove-upload" data-index="${i}" aria-label="Remove ${esc(u.name)}">${icon("close")}</button></span>`).join("");
}
async function attachViaPicker() {
  try { const added = await relay.call("pickFiles"); if (added?.length) { pendingUploads.push(...added); renderAttachments(); } }
  catch (err) { toast(err.message || String(err)); }
}
// Drag and drop: the page only gets the file's bytes, so they're sent to Relay in 4 MB pieces.
const CHUNK = 4 * 1024 * 1024;
async function uploadFile(file) {
  if (pendingUploads.length >= 20) { toast("Attach up to 20 files at a time."); return; }
  const slot = { uploading: true, name: file.name, percent: 0 };
  pendingUploads.push(slot); renderAttachments();
  try {
    const { token } = await relay.call("uploadBegin", { name: file.name, bytes: file.size });
    for (let at = 0; at < file.size; at += CHUNK) {
      const buf = new Uint8Array(await file.slice(at, at + CHUNK).arrayBuffer());
      let bin = ""; for (let i = 0; i < buf.length; i += 32768) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 32768));
      await relay.call("uploadChunk", { token, data: btoa(bin) });
      slot.percent = Math.round(Math.min(at + CHUNK, file.size) / file.size * 100); renderAttachments();
    }
    const upload = await relay.call("uploadFinish", { token });
    pendingUploads[pendingUploads.indexOf(slot)] = upload;
  } catch (err) {
    pendingUploads = pendingUploads.filter(u => u !== slot);
    toast(err.message || String(err));
  }
  renderAttachments();
}
function uploadChips(run) {
  return (run.uploads || []).length ? `<div class="message-attachments">${run.uploads.map(u => `<span class="attachment-chip"><span class="attachment-kind">${KIND_ICON[u.kind] || "📎"}</span><span>${esc(u.name)}</span><small>${esc([u.detail, fileSize(u.bytes)].filter(Boolean).join(" · "))}</small><button class="mini-button" data-action="open-path" data-path="${esc(u.path)}">Open</button><button class="mini-button" data-action="reveal" data-path="${esc(u.path)}">Reveal</button></span>`).join("")}</div>` : "";
}

// ───────────────────────── Preview and comments ─────────────────────────
// Websites a task built open in their own preview window (never inside Relay). Comments made there land on the task
// and can be sent to Claude Code or Codex as one change request.

const previewTargets = {};   // threadId → [{ path, name, folder }]
async function loadPreviewTargets(threadId) {
  try { previewTargets[threadId] = await relay.call("previewTargets", { threadId }); } catch { previewTargets[threadId] = []; }
  if (currentThread?.id === threadId) renderThread();
}
function changeAgents() { return readyRunnable().filter(a => ["claude", "codex", "gemini"].includes(a.id) || a.id.startsWith("custom:")); }
const previewSubmitting = new Set();
function renderComments() {
  const all = currentThread?.comments || [];
  if (!all.length) return "";
  const open = all.filter(c => c.status === "open"), applying = all.filter(c => c.status === "applying"), sent = all.filter(c => c.status === "sent");
  const choices = changeAgents(), preferred = choices.find(a => a.id === state.changeAgent) || choices[0];
  const targets = [...new Set(open.map(c => c.target))], threadId = currentThread.id;
  return `<section class="comments-panel" id="comments-panel"><header><strong>Preview changes</strong><small>${open.length} queued${applying.length ? ` · ${applying.length} applying` : ""}${sent.length ? ` · ${sent.length} applied` : ""}</small></header>
    ${[...open, ...applying].map(c => `<div class="comment-row"><div><p>${esc(c.note)}</p><small>${esc(c.element || c.selector)} · ${esc(c.page || "")} · ${esc(c.viewport)}${c.screenshot ? " · screenshot attached" : ""}</small>${c.status === "applying" ? '<small>Applying to source files…</small>' : ""}</div>${c.status === "open" ? `<span class="comment-actions"><button class="mini-button" data-action="edit-comment" data-thread="${esc(threadId)}" data-id="${esc(c.id)}">Edit</button><button class="plain-icon" data-action="delete-comment" data-thread="${esc(threadId)}" data-id="${esc(c.id)}" aria-label="Remove preview request">${icon("close")}</button></span>` : ""}</div>`).join("")}
    ${open.length ? `<div class="comments-send">${targets.length > 1 ? `<label>Preview <select id="change-target">${targets.map(t => `<option value="${esc(t)}">${esc(t.split("/").pop() || t)}</option>`).join("")}</select></label>` : ""}<label>Agent <select id="change-agent">${choices.map(a => `<option value="${esc(a.id)}" ${a.id === preferred?.id ? "selected" : ""}>${esc(a.name)}</option>`).join("")}</select></label><label>Access <select id="change-permission" aria-label="File access for preview changes"><option value="read">Read only</option><option value="edit">Edit files</option><option value="full">Run commands</option></select></label><button class="mini-button primary" data-action="send-comments" ${choices.length && !previewSubmitting.has(threadId) ? "" : "disabled"}>Apply queued changes</button></div><p class="preview-access-note">Choose file access explicitly. Changes use the preview's original task and source folder, regardless of the composer's next-run folder.</p>` : ""}
    ${sent.length ? `<details class="comments-sent"><summary>Applied requests</summary>${sent.map(c => `<p>${esc(c.note)} <small>· ${esc(c.element || c.selector)}</small></p>`).join("")}</details>` : ""}</section>`;
}
async function sendComments() {
  const threadId = currentThread?.id, agent = $("change-agent")?.value, permission = $("change-permission")?.value || "read";
  const target = $("change-target")?.value || currentThread?.comments?.find(c => c.status === "open")?.target;
  const ids = (currentThread?.comments || []).filter(c => c.status === "open" && c.target === target).map(c => c.id);
  if (!threadId || !agent || !ids.length || previewSubmitting.has(threadId)) return;
  if (permission === "read") { toast("Read only. Choose Edit files explicitly before applying changes."); return; }
  state.changeAgent = agent; persist(); previewSubmitting.add(threadId);
  const button = document.querySelector('[data-action="send-comments"]'); if (button) button.disabled = true;
  try {
    await relay.call("applyPreviewChanges", { threadId, ids, agent, permission });
    toast(`Applying ${ids.length} change${ids.length === 1 ? "" : "s"} to the preview's source files. Requests stay queued if changes fail.`);
  } catch (err) { toast(err.message || String(err)); }
  finally { previewSubmitting.delete(threadId); if (currentThread?.id === threadId) renderThread(); }
}
function choosePreview() {
  const targets = previewTargets[currentThread.id] || [];
  if (targets.length === 1) return relay.call("openPreview", { threadId: currentThread.id, path: targets[0].path }).catch(err => toast(err.message || String(err)));
  openModal({ title: "Preview", subtitle: "Opens in its own window. Choose Edit there, select an element, queue changes, then Apply them with a coding agent.",
    body: `${targets.map(t => `<button class="step-choice" data-action="preview-file" data-path="${esc(t.path)}"><span class="provider-logo">◧</span><span><strong>${esc(t.name)}</strong><small>${esc(shortPath(t.folder))}</small></span></button>`).join("")}
      <label class="field-label" for="preview-url">Or a local dev server<input id="preview-url" placeholder="http://localhost:3000" spellcheck="false" /></label>`,
    actions: `<button data-action="close-modal">Cancel</button><button class="primary" data-action="preview-url">Open address</button>` });
}

// Tasks whose latest state Relay couldn't write to disk (kept in memory until a save works).
const unsavedThreads = {};

// Drafts in plan and handoff editors, kept across re-renders only while that same plan/handoff is still pending.
const planDrafts = {}, handoffDrafts = {};
function captureDrafts() {
  document.querySelectorAll(".plan-editor").forEach(ed => {
    planDrafts[ed.id.slice(5)] = [...ed.querySelectorAll(".plan-row")].map(row => { let needs = []; try { needs = JSON.parse(row.dataset.needs || "[]"); } catch {} return { agent: row.querySelector(".plan-agent").value, role: row.querySelector(".plan-role").value, instruction: row.querySelector(".plan-instruction").value, needs }; });
  });
  document.querySelectorAll(".handoff-box textarea").forEach(ta => { handoffDrafts[ta.id.slice(8)] = ta.value; });
  const f = document.activeElement;
  const row = f?.closest?.(".plan-row");
  const where = f?.id ? { id: f.id } : row ? { plan: f.closest(".plan-editor").id, row: row.dataset.row, cls: [...f.classList].find(c => c.startsWith("plan-")) } : null;
  const sel = f && "selectionStart" in f ? [f.selectionStart, f.selectionEnd] : null;
  return () => {
    let el = null;
    if (where?.id) el = document.getElementById(where.id);
    else if (where?.plan) el = document.querySelector(`#${CSS.escape(where.plan)} .plan-row[data-row="${where.row}"] .${where.cls}`);
    if (el && !el.disabled) { el.focus(); if (sel) try { el.setSelectionRange(sel[0], sel[1]); } catch {} }
  };
}
function clearDrafts(runId, stepId) { if (runId) delete planDrafts[runId]; if (stepId) delete handoffDrafts[stepId]; }

function findRun(runId) { return currentThread?.runs.find(r => r.id === runId); }

const actions = {
  "toggle-inspector": () => setInspectorOpen(!$("view-work").classList.contains("setup-open")),
  "close-inspector": () => setInspectorOpen(false),
  "open-profile": () => { setPage("settings"); renderSettings("profile"); },
  "new-task": newTask,
  "help": showHelp,
  "close-modal": closeModal,
  "refresh-agents": () => refreshAgents(true),
  "open-thread": t => openThread(t.dataset.id),
  "toggle-agent": t => {
    const id = t.dataset.id;
    const hadFocus = t === document.activeElement;
    const current = routeAgents();
    state.selectedAgents = current.includes(id) ? current.filter(x => x !== id) : [...current, id];
    persist(); renderRoute(); if (page === "connections") renderAgentsPage();
    if (hadFocus) {
      const toggle = $("agent-route-list").querySelector(`[data-action="toggle-agent"][data-id="${CSS.escape(id)}"]`);
      (toggle || setupPanel.querySelector('[data-page="connections"]'))?.focus();
    }
  },
  "edit-role": t => editRole(t.dataset.id),
  "open-agent-settings": () => { setPage("settings"); renderSettings("agents"); },
  "save-role": t => {
    const id = t.dataset.id;
    state.profiles[id] = { role: $("role-name").value.trim() || DEFAULT_ROLES[id] || "Agent", instructions: $("role-instructions").value.trim(), model: $("role-model")?.value.trim() || "", effort: $("role-effort")?.value || "" };
    persist(); closeModal(); renderRoute(); if (page === "settings") renderSettings("agents"); toast("Role saved.");
  },
  "pick-project": async () => {
    openModal({ title: "Where should agents work?", subtitle: "Choose a project folder, or let Relay keep a private folder for each task.",
      body: `${nextFolder() ? `<p class="current-folder">${icon("folder")} ${esc(shortPath(nextFolder()))}</p>` : ""}<button class="step-choice" data-action="choose-folder">${icon("folder")}<span><strong>Choose a folder…</strong><small>Agents read and work inside it</small></span></button><button class="step-choice" data-action="clear-folder"><span class="provider-logo">◌</span><span><strong>Relay workspace</strong><small>A private folder per task, inside Relay's data</small></span></button>`,
      actions: `<button data-action="close-modal">Close</button>` });
  },
  "choose-folder": async () => {
    closeModal();
    const path = await relay.call("pickFolder").catch(() => null);
    if (path) { setNextFolder(path); renderComposer(); toast(`Agents will work in ${folderName(path)}.`); }
  },
  "clear-folder": () => { setNextFolder(""); closeModal(); renderComposer(); },
  "pick-permission": () => openModal({ title: "What may agents do?", subtitle: "Applies to the folder agents work in. A working folder isn't a hard boundary unless the agent enforces it.",
    body: Object.entries(PERMISSIONS).map(([k, v]) => `<button class="step-choice ${state.permission === k ? "selected" : ""}" data-action="set-permission" data-value="${k}"><span class="provider-logo">${k === "read" ? "◌" : k === "edit" ? "✎" : "⚡"}</span><span><strong>${v.label}</strong><small>${v.desc}</small>${routeAgents().map(id => agents.find(a => a.id === id)).filter(a => a?.access?.[k]).map(a => `<small class="access-line access-${esc(a.access[k].enforcement)}">${esc(a.name)}: ${esc(a.access[k].label)} · ${esc(ENFORCEMENT_TEXT[a.access[k].enforcement] || a.access[k].enforcement)}</small>`).join("")}</span>${state.permission === k ? icon("check") : ""}</button>`).join(""),
    actions: `<button data-action="close-modal">Close</button>` }),
  "set-permission": t => { state.permission = t.dataset.value; persist(); closeModal(); renderComposer(); },
  "workflow-picker": () => openModal({ title: "Use a workflow", subtitle: "A saved sequence of agent steps for this task.",
    body: `<button class="step-choice" data-action="choose-workflow" data-id=""><span class="provider-logo">◌</span><span><strong>No workflow</strong><small>Relay plans the steps for each task</small></span></button>${allWorkflows().map(w => `<button class="step-choice ${state.activeWorkflow === w.id ? "selected" : ""}" data-action="choose-workflow" data-id="${esc(w.id)}"><span class="provider-logo">${w.steps.length}</span><span><strong>${esc(w.title)}</strong><small>${esc(w.steps.map(s => s.role).join(" → "))}</small></span>${icon("arrow")}</button>`).join("")}`,
    actions: `<button data-action="close-modal">Close</button>` }),
  "choose-workflow": t => { state.activeWorkflow = t.dataset.id || ""; const flow = allWorkflows().find(w => w.id === state.activeWorkflow); if (flow) setMode(flow.mode); persist(); closeModal(); renderRoute(); renderWorkflows(); },
  "use-workflow": t => { state.activeWorkflow = state.activeWorkflow === t.dataset.id ? "" : t.dataset.id; const flow = allWorkflows().find(w => w.id === state.activeWorkflow); persist(); renderWorkflows(); renderRoute(); if (flow) { setMode(flow.mode); newTask(); toast(`Next task will use “${flow.title}”.`); } },
  "new-workflow": () => openBuilder({ id: `wf-${Date.now()}`, title: "Untitled workflow", desc: "", mode, custom: true, isNew: true, steps: [{ agent: "auto", role: "Agent", instruction: "" }] }),
  "edit-workflow": t => { const flow = allWorkflows().find(w => w.id === t.dataset.id); if (flow) openBuilder(flow); },
  "builder-add": () => { syncBuilder(); builderFlow.steps.push({ agent: "auto", role: "Agent", instruction: "" }); drawBuilder(); },
  "save-workflow": () => {
    syncBuilder();
    const f = builderFlow;
    f.steps = f.steps.filter(s => s.instruction);
    if (!f.title) { toast("Give the workflow a name."); return; }
    if (!f.steps.length) { toast("Add at least one step with an instruction."); return; }
    delete f.isNew;
    if (f.custom) { const i = state.customWorkflows.findIndex(w => w.id === f.id); if (i >= 0) state.customWorkflows[i] = f; else state.customWorkflows.push(f); }
    else state.workflowOverrides[f.id] = { title: f.title, desc: f.desc, mode: f.mode, steps: f.steps };
    persist(); closeModal(); builderFlow = null; renderWorkflows(); renderRoute(); toast("Workflow saved.");
  },
  "delete-workflow": () => { if (!builderFlow || !confirm(`Delete “${builderFlow.title}”?`)) return; state.customWorkflows = state.customWorkflows.filter(w => w.id !== builderFlow.id); if (state.activeWorkflow === builderFlow.id) state.activeWorkflow = ""; persist(); closeModal(); renderWorkflows(); renderRoute(); },
  "reset-workflow": () => { delete state.workflowOverrides[builderFlow.id]; persist(); closeModal(); renderWorkflows(); renderRoute(); toast("Template restored."); },
  "plan-add": t => { const box = $(`plan-${t.dataset.run}`)?.querySelector(".plan-rows"); if (!box) return; const steps = readStepEditor(box.parentElement); const team = findRun(t.dataset.run)?.config?.readyAgents || null; steps.push({ agent: (team || routeAgents())[0], role: "Agent", instruction: "" }); box.innerHTML = stepEditorRows(steps, false, team); },
  "plan-remove": t => editRows(t, (rows, i) => rows.splice(i, 1)),
  "plan-up": t => editRows(t, (rows, i) => { if (i > 0) [rows[i - 1], rows[i]] = [rows[i], rows[i - 1]]; }),
  "approve-plan": async t => {
    const editor = $(`plan-${t.dataset.run}`);
    const steps = readStepEditor(editor);
    if (!steps.length) { toast("Keep at least one step with an instruction."); return; }
    try { await relay.call("approvePlan", { runId: t.dataset.run, steps }); clearDrafts(t.dataset.run); document.activeElement?.blur?.(); renderThread(); }
    catch (err) { toast(err.message || String(err)); }
  },
  "stop-run": async t => { try { await relay.call("stopRun", { runId: t.dataset.run }); clearDrafts(t.dataset.run); } catch (err) { toast(err.message || String(err)); } },
  "skip-step": async t => { try { await relay.call("skipStep", { threadId: currentThread.id, runId: t.dataset.run, index: Number(t.dataset.index) }); } catch (err) { toast(err.message || String(err)); } },
  "retry-step": async t => { try { await relay.call("retryStep", { threadId: currentThread.id, runId: t.dataset.run, index: Number(t.dataset.index) }); } catch (err) { toast(err.message || String(err)); } },
  "complete-handoff": async t => {
    const text = $(`handoff-${t.dataset.step}`)?.value || "";
    try { await relay.call("completeHandoff", { runId: t.dataset.run, index: Number(t.dataset.index), text }); clearDrafts(null, t.dataset.step); document.activeElement?.blur?.(); renderThread(); }
    catch (err) { toast(err.message || String(err)); }
  },
  "copy-output": async t => { const step = findRun(t.dataset.run)?.steps[Number(t.dataset.index)]; if (step) { await relay.call("copyText", { text: step.output }); toast("Copied."); } },
  "copy-text": async t => { await relay.call("copyText", { text: t.dataset.text }); toast("Copied. Paste it into Terminal."); },
  "open-app": t => relay.call("openApp", { appId: t.dataset.app }).catch(err => toast(err.message || String(err))),
  "add-custom-agent": () => customAgentForm(null),
  "edit-custom-agent": t => customAgentForm(agents.find(a => a.id === t.dataset.id)?.custom || null),
  "custom-kind": t => { document.querySelectorAll("[data-kind-field]").forEach(el => { el.hidden = el.dataset.kindField !== t.value; }); },
  "save-custom-agent": async t => {
    const kind = document.querySelector("input[name=custom-kind]:checked")?.value || "cli";
    const agent = { id: t.dataset.id || "", name: $("custom-name").value, kind, about: $("custom-about").value,
      command: kind === "cli" ? $("custom-command").value : null, baseURL: kind === "server" ? $("custom-url").value : null, model: kind === "server" ? $("custom-model").value : null };
    if (kind === "cli" && !$("custom-ack").checked) { toast("Tick “Let it run without limits” to add a command-line agent: Relay can't limit what it does."); return; }
    try {
      const saved = await relay.call("saveCustomAgent", { agent });
      if (kind === "cli") state.grants = [...new Set([...(state.grants || []), saved.id])]; else state.grants = (state.grants || []).filter(x => x !== saved.id);
      persist();
      closeModal();
      await refreshAgents();
      if (!t.dataset.id) { state.selectedAgents = [...new Set([...routeAgents(), saved.id])]; persist(); renderRoute(); }
      renderAgentsPage();
      toast(`${saved.name} ${t.dataset.id ? "saved" : "added to your team"}. Press Test to check it answers.`);
    } catch (err) { toast(err.message || String(err)); }
  },
  "delete-custom-agent": async t => {
    if (!confirm(`Remove ${agentName(t.dataset.id)} from Relay? Nothing is uninstalled.`)) return;
    try { await relay.call("deleteCustomAgent", { id: t.dataset.id }); closeModal(); state.selectedAgents = routeAgents().filter(x => x !== t.dataset.id); persist(); await refreshAgents(); renderAgentsPage(); }
    catch (err) { toast(err.message || String(err)); }
  },
  "setup-agent": async t => {
    t.disabled = true;
    try { const r = await relay.call("setupAgent", { id: t.dataset.id }); toast(r.message); }
    catch (err) { toast(err.message || String(err)); }
    finally { t.disabled = false; }
  },
  "test-agent": async t => {
    const id = t.dataset.id;
    if (!confirm(`Test ${agentName(id)}? Relay sends one small real request ("Reply with exactly: Relay check OK") through your ${agentName(id)} sign-in. It counts toward your plan's usage.`)) return;
    agentTests[id] = { running: true }; renderAgentsPage();
    try { agentTests[id] = await relay.call("testAgent", { id }); }
    catch (err) { agentTests[id] = { ok: false, seconds: 0, error: err.message || String(err) }; }
    renderAgentsPage();
    toast(agentTests[id].ok ? `${agentName(id)} answered.` : `${agentName(id)} didn't answer.`);
    refreshAgents().then(() => { if (accountsOpen) loadAccounts(); });   // a passing test can change the state (Gemini CLI has no other way to confirm sign-in)
  },

  "preview": () => choosePreview(),
  "attach-files": () => attachViaPicker(),
  "remove-upload": async t => {
    const u = pendingUploads[Number(t.dataset.index)];
    if (!u || u.uploading) return;
    pendingUploads.splice(Number(t.dataset.index), 1); renderAttachments();
    relay.call("removeUpload", { id: u.id }).catch(() => {});
  },
  "preview-file": t => { closeModal(); relay.call("openPreview", { threadId: currentThread.id, path: t.dataset.path }).catch(err => toast(err.message || String(err))); },
  "preview-url": () => { const url = $("preview-url").value.trim(); closeModal(); relay.call("openPreview", { threadId: currentThread.id, url }).catch(err => toast(err.message || String(err))); },
  "edit-comment": t => {
    const c = currentThread?.comments?.find(c => c.id === t.dataset.id && c.status === "open"); if (!c) return;
    openModal({ title: "Edit preview request", subtitle: c.element || c.selector,
      body: `<label class="field-label">What should change?<textarea id="preview-request-note" maxlength="2000" rows="5">${esc(c.note)}</textarea></label>`,
      actions: `<button data-action="close-modal">Cancel</button><button class="primary" data-action="save-comment" data-thread="${esc(t.dataset.thread)}" data-id="${esc(c.id)}">Save request</button>` });
  },
  "save-comment": async t => { try { await relay.call("updateComment", { threadId: t.dataset.thread, id: t.dataset.id, note: $("preview-request-note").value }); closeModal(); } catch (err) { toast(err.message || String(err)); } },
  "delete-comment": t => relay.call("deleteComment", { threadId: t.dataset.thread || currentThread.id, id: t.dataset.id }).catch(err => toast(err.message || String(err))),
  "send-comments": () => sendComments(),
  "retry-save": async () => { try { await relay.call("retrySave", { threadId: currentThread.id }); toast("Saved."); } catch (err) { toast(err.message || String(err)); } },
  "copy-thread": async () => { try { await relay.call("copyThreadJSON", { threadId: currentThread.id }); toast("The task's full history is on your clipboard."); } catch (err) { toast(err.message || String(err)); } },
  "open-path": t => relay.call("openPath", { path: t.dataset.path }).catch(err => toast(err.message || String(err))),
  "open-url": t => relay.call("openURL", { url: t.dataset.url }).catch(err => toast(err.message || String(err))),
  "reveal": t => relay.call("revealPath", { path: t.dataset.path }).catch(err => toast(err.message || String(err))),
  "rename-thread": () => { if (!currentThread) return; openModal({ title: "Rename task", body: `<label class="field-label" for="thread-title">Name<input id="thread-title" maxlength="80" value="${esc(currentThread.title)}" /></label>`, actions: `<button data-action="close-modal">Cancel</button><button class="primary" data-action="save-thread-title">Save</button>` }); },
  "save-thread-title": async () => { const title = $("thread-title").value.trim(); if (!title) return; await relay.call("renameThread", { id: currentThread.id, title }); closeModal(); refreshThreads(); },
  "delete-thread": async () => { if (!currentThread || !confirm(`Delete “${currentThread.title}”? Its results in Relay will be removed. Files the agents made stay where they are.`)) return; await relay.call("deleteThread", { id: currentThread.id }); currentThread = null; renderThread(); renderComposer(); refreshThreads(); toast("Task deleted."); },
  "new-skill": () => openModal({ title: "Create a skill", subtitle: "Instructions every agent follows when they apply.", body: `<label class="field-label" for="skill-name">Name<input id="skill-name" maxlength="60" placeholder="e.g. Indian market context" /></label><label class="field-label" for="skill-desc">Short description<input id="skill-desc" maxlength="120" placeholder="What it's for" /></label><label class="field-label" for="skill-instructions">Instructions<textarea id="skill-instructions" rows="5" placeholder="e.g. Use Indian examples, prices in ₹, and note regional differences."></textarea></label>`, actions: `<button data-action="close-modal">Cancel</button><button class="primary" data-action="save-skill">Save skill</button>` }),
  "save-skill": () => { const name = $("skill-name").value.trim(), instructions = $("skill-instructions").value.trim(); if (!name || !instructions) { toast("Add a name and instructions."); return; } state.customSkills.push({ id: `skill-${Date.now()}`, mark: [...name][0].toUpperCase(), name, desc: $("skill-desc").value.trim() || instructions.slice(0, 100), category: "Custom", instructions, custom: true }); persist(); closeModal(); renderSkills(); toast("Skill saved and switched on."); },
  "edit-skill": t => { const s = allSkills().find(x => x.id === t.dataset.id); if (!s) return; openModal({ title: `Edit ${s.name}`, body: `<label class="field-label" for="skill-name">Name<input id="skill-name" maxlength="60" value="${esc(s.name)}" /></label><label class="field-label" for="skill-desc">Short description<input id="skill-desc" maxlength="120" value="${esc(s.desc)}" /></label><label class="field-label" for="skill-instructions">Instructions<textarea id="skill-instructions" rows="6">${esc(s.instructions || s.desc)}</textarea></label>`, actions: `${s.custom ? `<button class="danger" data-action="delete-skill" data-id="${esc(s.id)}">Delete</button>` : state.skillOverrides[s.id] ? `<button data-action="reset-skill" data-id="${esc(s.id)}">Reset</button>` : ""}<span class="spacer"></span><button data-action="close-modal">Cancel</button><button class="primary" data-action="save-skill-edit" data-id="${esc(s.id)}">Save</button>` }); },
  "save-skill-edit": t => { const id = t.dataset.id, name = $("skill-name").value.trim(), desc = $("skill-desc").value.trim(), instructions = $("skill-instructions").value.trim(); if (!name || !instructions) { toast("Add a name and instructions."); return; } const i = state.customSkills.findIndex(s => s.id === id); if (i >= 0) state.customSkills[i] = { ...state.customSkills[i], name, desc, instructions }; else state.skillOverrides[id] = { name, desc, instructions }; persist(); closeModal(); renderSkills(); toast("Skill saved."); },
  "delete-skill": t => { state.customSkills = state.customSkills.filter(s => s.id !== t.dataset.id); delete state.skills[t.dataset.id]; persist(); closeModal(); renderSkills(); },
  "reset-skill": t => { delete state.skillOverrides[t.dataset.id]; persist(); closeModal(); renderSkills(); },
  "save-profile": () => { state.name = $("profile-name-input").value.trim(); persist(); renderProfile(); $("profile-save-status").textContent = "Saved."; },
  "save-onboarding": () => { const v = $("onboarding-name").value.trim(); if (!v) { toast("Enter a name to continue."); return; } state.name = v; state.onboardingDone = true; persist(); renderProfile(); closeModal(); openAccounts(); },
  "open-accounts": () => openAccounts(),
  "toggle-handoff-auto": t => { state.handoffAuto = { ...(state.handoffAuto || {}), [t.dataset.id]: !handoffAuto(t.dataset.id) }; persist(); renderAgentsPage(); renderRoute(); },
  "disconnect-manus": async () => {
    if (!confirm("Disconnect Manus? Relay deletes the API key from your Keychain. The key itself stays valid until you revoke it in Manus.")) return;
    await relay.call("disconnectManus"); await refreshAgents(); renderAgentsPage(); toast("Manus is disconnected.");
  },
  "toggle-grant": t => {
    const id = t.dataset.id, granted = (state.grants || []).includes(id);
    if (!granted && !confirm(`Let ${agentName(id)} run without limits? Relay can't restrict what it does: it runs with your Mac user's permissions, even at Read only.`)) return;
    state.grants = granted ? state.grants.filter(x => x !== id) : [...new Set([...(state.grants || []), id])];
    persist(); renderAgentsPage();
  },
  "install-recommended": async t => {
    t.disabled = true;
    try { const r = await relay.call("installRecommended"); toast(r.message); await loadAccounts(); }
    catch (err) { toast(err.message || String(err)); }
    finally { t.disabled = false; }
  },
  "connect-account": async t => {
    t.disabled = true;
    try { const r = await relay.call("connectAccount", { id: t.dataset.id }); toast(r.message); await loadAccounts(); }
    catch (err) { toast(err.message || String(err)); }
    finally { t.disabled = false; }
  },
  "refresh-accounts": async () => { await loadAccounts(); await refreshAgents(); renderAgentsPage(); },
  "save-run-settings": () => { state.settings = { ...state.settings, tokenSaver: $("token-saver").checked, planner: $("planner-select").value, reviewPlan: $("review-plan").checked, stepTimeoutMin: Math.min(240, Math.max(2, Number($("step-timeout").value) || 30)), allowDelegation: $("allow-delegation").checked, claudeModel: $("claude-model").value.trim() || "claude-opus-5-5" }; persist(); renderRoute(); $("run-save-status").textContent = "Saved."; },
  "open-data-folder": () => relay.call("openDataFolder"),
  "delete-all": async () => { if (!confirm("Delete all of Relay's threads, workflows, skills, settings, attached files and saved connections (including the Manus key in your Keychain) on this Mac? This can't be undone. Files agents made in your own folders aren't touched.")) return; await relay.call("deleteAllData"); state = baseState(); currentThread = null; renderAll(); refreshThreads(); toast("Relay's data was deleted."); },
};

function editRows(t, change) {
  const box = t.closest(".plan-rows");
  const container = box.parentElement;
  const isBuilder = box.id === "builder-rows";
  if (isBuilder) { syncBuilder(); change(builderFlow.steps, Number(t.dataset.index)); if (!builderFlow.steps.length) builderFlow.steps.push({ agent: "auto", role: "Agent", instruction: "" }); drawBuilder(); return; }
  const steps = [...box.querySelectorAll(".plan-row")].map(row => { let needs = []; try { needs = JSON.parse(row.dataset.needs || "[]"); } catch {} return { agent: row.querySelector(".plan-agent").value, role: row.querySelector(".plan-role").value, instruction: row.querySelector(".plan-instruction").value, needs }; });
  change(steps, Number(t.dataset.index));
  const runId = container.id?.startsWith("plan-") ? container.id.slice(5) : null;
  box.innerHTML = stepEditorRows(steps, false, runId ? findRun(runId)?.config?.readyAgents || null : null);
  void container;
}

document.addEventListener("click", event => {
  const target = event.target.closest("button, [data-action], [data-page]");
  if (!target) return;
  if (target.dataset.page) { event.preventDefault(); setPage(target.dataset.page); return; }
  if (target.dataset.mode) { setMode(target.dataset.mode); return; }
  if (target.dataset.prompt) { resetOptimization(); if (target.dataset.promptMode) setMode(target.dataset.promptMode); $("task-prompt").value = target.dataset.prompt; resizeBrief(); $("task-prompt").focus(); return; }
  if (target.dataset.settingsTab) { renderSettings(target.dataset.settingsTab); return; }
  if (target.dataset.skillFilter) { skillFilter = target.dataset.skillFilter; document.querySelectorAll("[data-skill-filter]").forEach(b => b.classList.toggle("active", b === target)); renderSkills(); return; }
  const fn = actions[target.dataset.action];
  if (fn) { if (target.tagName !== "INPUT") event.preventDefault(); fn(target); }
});
document.addEventListener("change", event => {
  const t = event.target;
  if (t.matches("[data-action='toggle-skill']")) { state.skills[t.dataset.id] = t.checked; persist(); renderRecent(); toast(`${t.checked ? "Turned on" : "Turned off"} ${allSkills().find(s => s.id === t.dataset.id)?.name}.`); }
});
$("skill-search").addEventListener("input", renderSkills);
function updateSendButton() {
  const active = currentThread?.runs.find(r => ["planning", "running", "awaiting_approval"].includes(r.status));
  const label = active ? "Stop current task" : currentThread ? "Send follow-up" : state.settings.reviewPlan ? "Plan task" : "Run task";
  $("run-label").textContent = active ? "Stop" : currentThread ? "Follow up" : state.settings.reviewPlan ? "Plan" : "Run";
  $("composer-footnote").hidden = !!active;
  $("run-task").classList.toggle("is-stopping", !!active);
  $("run-task").setAttribute("aria-label", label);
  $("run-task").title = label;
  const svg = $("run-task").querySelector("svg");
  if (svg) svg.innerHTML = active ? '<rect x="5" y="5" width="10" height="10" rx="1.5"/>' : '<path d="M4 10h12m-5-5 5 5-5 5"/>';
}
// One guarded path for the button and Enter. While a task runs, the button stops it and Enter does nothing but say so;
// while a start request is in flight, neither can send another.
function composerAction(source) {
  const active = currentThread?.runs.find(r => ["planning", "running", "awaiting_approval"].includes(r.status));
  if (active) {
    if (source === "button") relay.call("stopRun", { runId: active.id }).catch(e => toast(e.message));
    else toast("A task is running. Press Stop to end it, or wait for it to finish.");
    return;
  }
  runTask();
}
let choices = [], choiceError = "", optimizerRequest = 0, acceptedOptimization = null;
const promptInput = $("task-prompt"), optimizerCard = $("optimizer-card"), optimizerMenu = $("optimizer-menu");
const optimizerId = () => state.settings.optimizer?.id || "relay";
const optimizerName = id => choices.find(c => c.id === id)?.name || id;

function drawOptimizerChoices() {
  document.querySelectorAll(".optimizer-options").forEach((box, index) => {
    box.innerHTML = choices.map(c => `<label class="check-row"><input type="radio" name="optimizer-${index}" value="${esc(c.id)}" ${c.id === optimizerId() ? "checked" : ""} ${c.ready ? "" : "disabled"}><span><strong>${esc(c.name)}</strong><small>${esc(c.detail)}</small></span></label>`).join("") || esc(choiceError || "Loading optimizers…");
  });
  const selected = choices.find(c => c.id === optimizerId());
  $("optimize").disabled = !optimizerCard.hidden || !selected?.ready;
  $("optimize").title = selected ? `${selected.name} · ${selected.detail}` : choiceError || "Loading optimizers…";
}
async function refreshOptimizerChoices() {
  try { choices = await relay.call("optimizerChoices"); choiceError = ""; }
  catch (err) { choices = []; choiceError = err.message || String(err); }
  drawOptimizerChoices();
}
optimizerMenu.addEventListener("toggle", () => { if (optimizerMenu.open) refreshOptimizerChoices(); });
document.addEventListener("click", e => { if (!optimizerMenu.contains(e.target)) optimizerMenu.open = false; });
optimizerMenu.addEventListener("keydown", e => {
  if (e.key === "Escape") { optimizerMenu.open = false; optimizerMenu.querySelector("summary").focus(); }
});
document.addEventListener("change", e => {
  if (!e.target.matches(".optimizer-options input")) return;
  state.settings.optimizer = { id: e.target.value };
  persist();
  if (optimizerMenu.open) { optimizerMenu.open = false; optimizerMenu.querySelector("summary").focus(); }
  drawOptimizerChoices();
});

function clearOptimizerCard() {
  optimizerRequest++;
  optimizerCard.hidden = true;
  optimizerCard.replaceChildren();
  $("optimize").disabled = !choices.find(c => c.id === optimizerId())?.ready;
}
function resetOptimization() { clearOptimizerCard(); acceptedOptimization = null; }
promptInput.addEventListener("input", resetOptimization);

function tokenDifference(before, after) {
  return `≈${Math.abs(before - after).toLocaleString()} tokens ${after > before ? "longer" : "shorter"}`;
}
// Match PromptOptimizer.estimateTokens for user edits. Untouched rewrites use the bridge estimate.
function editedTokens(text) {
  const chunks = text.match(/\p{L}+|\p{Nd}+|\n|[^\s]/gu) || [];
  return chunks.reduce((sum, chunk) => {
    if (/^\p{L}/u.test(chunk)) return sum + Math.ceil([...chunk].reduce((n, c) => n + (c.codePointAt(0) < 128 ? 1 : 3), 0) / 6);
    if (/^\p{Nd}/u.test(chunk)) return sum + Math.ceil([...chunk].length / 3);
    return sum + 1;
  }, 0);
}

$("optimize").addEventListener("click", async () => {
  const prompt = promptInput.value, optimizer = optimizerId();
  if (!prompt.trim()) { promptInput.focus(); toast("Describe the outcome first."); return; }
  const request = ++optimizerRequest;
  optimizerMenu.open = false;
  optimizerCard.hidden = false;
  $("optimize").disabled = true;
  optimizerCard.innerHTML = `<span role="status">Optimizing with ${esc(optimizerName(optimizer))}… ${optimizer === "manus" ? "This can take a few minutes." : ""}</span> <button class="mini-button">Cancel</button>`;
  function dismiss() { clearOptimizerCard(); promptInput.focus(); }
  const cancel = optimizerCard.querySelector("button");
  cancel.onclick = dismiss;
  cancel.focus();
  try {
    const r = await relay.call("optimizePrompt", { prompt, optimizer });
    if (request !== optimizerRequest) return;
    const hadFocus = optimizerCard.contains(document.activeElement);
    const note = optimizer === "relay" ? r.note?.replace(/^Free: no AI call\.\s*/, "") : r.note;
    optimizerCard.innerHTML = `<strong>Original</strong><div class="optimizer-original">${esc(r.original)}</div>
      <label class="field-label">Optimized<textarea id="optimizer-edit" rows="3"></textarea></label>
      <div id="optimizer-stats"></div>
      ${optimizer === "relay" ? "<div>Free · no AI call</div>" : ""}
      ${note ? `<div>${esc(note)}</div>` : ""}
      ${r.missing.length ? `<div class="optimizer-warning"><strong>Missing from rewrite</strong><ul>${r.missing.map(m => `<li>${esc(m)}</li>`).join("")}</ul></div>` : ""}
      <div><button id="optimizer-use" class="mini-button">Use optimized</button> <button id="optimizer-keep" class="mini-button">Keep original</button></div>`;
    const edit = $("optimizer-edit"), use = $("optimizer-use"), keep = $("optimizer-keep");
    edit.value = r.optimized;
    function counts() { return edit.value.trim() === r.optimized ? r.optimizedTokens : editedTokens(edit.value.trim()); }
    function update() {
      const after = counts(), delta = r.originalTokens - after;
      const percent = edit.value === r.optimized ? r.savedPercent : Math.round(Math.abs(delta) * 100 / Math.max(1, r.originalTokens));
      $("optimizer-stats").textContent = `≈${r.originalTokens} → ≈${after} tokens · ${percent}% ${delta < 0 ? "longer" : "shorter"} · by ${optimizerName(optimizer)} · ${(r.ms / 1000).toFixed(1)} s`;
      use.disabled = !edit.value.trim();
      const recommended = r.recommended && delta > 0;
      use.classList.toggle("primary", recommended);
      keep.classList.toggle("primary", !recommended);
    }
    update();
    edit.oninput = update;
    keep.onclick = dismiss;
    use.onclick = () => {
      promptInput.value = edit.value.trim();
      resizeBrief();
      acceptedOptimization = { text: promptInput.value, metadata: { original: r.original, optimizer: r.optimizer, originalTokens: r.originalTokens, optimizedTokens: counts() } };
      dismiss();
    };
    if (hadFocus) edit.focus();
  } catch (err) {
    if (request === optimizerRequest) { dismiss(); toast(err.message || String(err)); }
  }
});

$("run-task").addEventListener("click", () => composerAction("button"));
// Drop files anywhere on the composer to attach them.
const composerShell = document.querySelector(".composer-shell");
if (composerShell) {
  composerShell.addEventListener("dragover", e => { if ([...(e.dataTransfer?.types || [])].includes("Files")) { e.preventDefault(); composerShell.classList.add("is-dropping"); } });
  composerShell.addEventListener("dragleave", () => composerShell.classList.remove("is-dropping"));
  composerShell.addEventListener("drop", e => {
    composerShell.classList.remove("is-dropping");
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    [...e.dataTransfer.files].forEach(f => uploadFile(f));
  });
}
// Dropping a file elsewhere must not navigate the window away from Relay.
window.addEventListener("dragover", e => e.preventDefault());
window.addEventListener("drop", e => e.preventDefault());
$("task-prompt").addEventListener("input", resizeBrief);
window.addEventListener("resize", resizeBrief);
$("task-prompt").addEventListener("keydown", e => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); composerAction("enter"); } });
$("modal-backdrop").addEventListener("mousedown", e => { if (e.target.id === "modal-backdrop") closeModal(); });
document.addEventListener("keydown", e => {
  if (modalOpen()) {
    if (e.key === "Escape") { e.preventDefault(); closeModal(); return; }
    if (e.key === "Tab") {
      const items = modalFocusables();
      if (!items.length) { e.preventDefault(); return; }
      const first = items[0], last = items[items.length - 1];
      if (!$("modal-content").contains(document.activeElement)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
    if (e.metaKey && (e.key.toLowerCase() === "n" || /^[1-5]$/.test(e.key))) e.preventDefault();   // no page changes behind a dialog
    return;
  }
  if (e.metaKey && e.key.toLowerCase() === "n") { e.preventDefault(); newTask(); }
  if (e.metaKey && /^[1-5]$/.test(e.key)) { e.preventDefault(); setPage(["work", "workflows", "skills", "connections", "settings"][Number(e.key) - 1]); }
});

// ───────────────────────── Accounts ─────────────────────────
// Relay works through the accounts the user already has. Each agent keeps its own sign-in; Relay never sees a password.

let accounts = [];
let accountsOpen = false;
async function loadAccounts() {
  try { accounts = await relay.call("accounts") || []; } catch { accounts = []; }
  if (accountsOpen) drawAccounts();
  return accounts;
}
function accountRow(a) {
  const unavailable = handoffUnavailable(a);
  const status = unavailable ? "Automatic handoff unavailable" : a.connected ? `Connected${a.signedInAs ? ` · ${esc(a.signedInAs)}` : ""}`
    : a.kind === "app" ? (a.installed ? "Sign in inside the app" : "Not installed")
    : a.watching ? "Waiting for you to finish signing in…"
    : a.authState === "unknown" ? "Sign-in can't be confirmed · use Test connection on the Connected agents page"
    : a.authState === "needs_attention" ? "Needs attention"
    : a.installed ? "Not signed in" : "Not installed";
  const button = unavailable || a.connected ? "" : a.id === "gemini" && a.installed && a.handoff === "unknown" ? `<button class="primary" data-action="test-agent" data-id="gemini">Test connection</button>` : a.action ? `<button class="${a.kind === "app" ? "outline-button" : "primary"}" data-action="connect-account" data-id="${esc(a.id)}">${esc(a.actionLabel || "Connect")}</button>` : "";
  return `<div class="account-row ${a.connected ? "is-connected" : ""}"><div><strong>${esc(a.account)}</strong><small>${esc(a.provider)} · ${esc(a.via)}</small>${a.connected && a.authMethod ? `<small>${esc(a.authMethod)}</small>` : ""}<small class="account-status">${status}</small>${unavailable && a.handoffNote ? `<small class="field-help">${esc(a.handoffNote)}</small>` : ""}</div>${button}</div>`;
}
function drawAccounts() {
  const cli = accounts.filter(a => a.kind === "cli"), apps = accounts.filter(a => a.kind === "app");
  const missing = cli.filter(a => ["codex", "gemini"].includes(a.id) && !a.installed);
  const body = `<p>Use each provider’s official sign-in. Eligible account plans and usage limits are set by the provider. Local Build never asks for an API key or switches to API billing.</p>
    ${missing.length ? `<div class="install-recommended"><div><strong>Install ${esc(missing.map(a => a.name).join(" and "))}</strong><small>Free command-line agents. Relay downloads them from the official sources into ~/.local (no admin password), then opens each sign-in.</small></div><button class="primary" data-action="install-recommended">Install</button></div>` : ""}
    <div class="account-list">${cli.map(accountRow).join("") || "<p>Checking…</p>"}</div>
    <h3 class="account-sub">Desktop apps</h3><div class="account-list">${apps.map(accountRow).join("")}</div>`;
  const wasOpen = !$("modal-backdrop").hidden && $("modal-title")?.textContent === "Connect your accounts";
  if (wasOpen) { $("modal-content").querySelector(".modal-body").innerHTML = body; return; }
  openModal({ title: "Connect your accounts", subtitle: "Relay works through your own sign-ins.", body,
    actions: `<button data-action="refresh-accounts">Check again</button><button class="primary" data-action="close-modal">Done</button>` });
}
async function openAccounts() {
  accountsOpen = true;
  state.accountsPrompted = true; persist();
  drawAccounts();
  await loadAccounts();
}

// ───────────────────────── Live events from the app ─────────────────────────

relay.on(event => {
  if (event.type === "buildloop") {
    refreshBuildSessions();
    if (event.id === openBuildId) refreshOpenBuild();
    return;
  }
  if (event.type === "thread") {
    const t = event.thread;
    const summary = { id: t.id, title: t.title, mode: t.mode, status: t.runs[t.runs.length - 1]?.status || "done", updatedAt: t.updatedAt };
    const i = threadList.findIndex(x => x.id === t.id);
    if (i >= 0) threadList.splice(i, 1);
    threadList.unshift(summary);
    renderRecent();
    for (const run of t.runs) for (const s of run.steps) if (!["running", "waiting"].includes(s.status)) delete live[s.id];
    if (currentThread?.id === t.id) {
      const wasLive = currentThread.runs.some(r => ["planning", "running", "awaiting_approval"].includes(r.status));
      const nowLive = t.runs.some(r => ["planning", "running", "awaiting_approval"].includes(r.status));
      if (wasLive && !nowLive) loadPreviewTargets(t.id);
      currentThread = t;
      renderRoute();
      // Always show state changes. Text typed into a plan or handoff that is still pending is kept, with focus.
      const restore = captureDrafts();
      renderThread();
      restore();
    }
  } else if (event.type === "saveError") {
    unsavedThreads[event.threadId] = event.message;
    toast("Relay couldn't save a task. It's kept open; see the note in the task.");
    if (currentThread?.id === event.threadId) renderThread();
  } else if (event.type === "saved") {
    delete unsavedThreads[event.threadId];
    if (currentThread?.id === event.threadId) renderThread();
  } else if (event.type === "accounts") {
    accounts = event.accounts || [];
    if (accountsOpen && !$("modal-backdrop").hidden && $("modal-title")?.textContent === "Connect your accounts") drawAccounts();
  } else if (event.type === "accountConnected") {
    toast(`${event.name} is connected${event.account ? ` · ${event.account}` : ""}.`);
    refreshAgents().then(() => { renderAgentsPage(); renderRoute(); });
  } else if (event.type === "delta" || event.type === "replace") {
    // Keep every task's stream, even ones not on screen, so switching back shows all of it exactly once.
    if (event.stepId) live[event.stepId] = event.type === "replace" ? event.text : (live[event.stepId] || "") + event.text;
    if (currentThread?.id !== event.threadId) return;
    const run = currentThread.runs.find(r => r.id === event.runId);
    const step = run?.steps.find(s => s.id === event.stepId) || run?.steps[event.index];
    if (!step) return;
    if (!event.stepId) live[step.id] = event.type === "replace" ? event.text : (live[step.id] || "") + event.text;
    const out = document.getElementById(`out-${step.id}`);
    if (out) { const stick = nearBottom(); out.innerHTML = md.render(live[step.id]); if (stick) scrollToBottom(); }
    else renderThread();
  }
});

// ───────────────────────── Start ─────────────────────────

function renderAll() { renderProfile(); renderStatus(); renderComposer(); renderThread(); renderWorkflows(); renderSkills(); renderRecent(); }

(async function boot() {
  try {
    const raw = await relay.call("getState");
    if (raw) { const saved = typeof raw === "string" ? JSON.parse(raw) : raw; state = { ...baseState(), ...saved, settings: { ...baseState().settings, ...(saved.settings || {}) } }; }
  } catch { /* first launch */ }
  try { appInfo = await relay.call("appInfo") || {}; } catch {}
  if (!state.name && appInfo.userName) state.name = appInfo.userName;
  renderAll();
  setMode(mode);
  renderSystem(); refreshMetrics();
  setInterval(refreshMetrics, 5000);
  await Promise.all([refreshAgents(), refreshThreads(), checkStorage(), refreshOptimizerChoices()]);
  if (!state.onboardingDone) {
    openModal({ title: "Welcome to Relay", subtitle: "Your AI agents, working as one team on your Mac.",
      body: `<p>Relay found <strong>${readyRunnable().length}</strong> agent${readyRunnable().length === 1 ? "" : "s"} ready to run${readyRunnable().length ? `: ${esc(readyRunnable().map(a => a.name).join(", "))}` : ""}. Nothing to pay, no API keys: each agent uses your own sign-in.</p><label class="field-label" for="onboarding-name">What should we call you?<input id="onboarding-name" maxlength="60" value="${esc(state.name)}" autocomplete="given-name" /></label>`,
      actions: `<button class="primary" data-action="save-onboarding">Start</button>` });
  } else if (!state.accountsPrompted) {
    openAccounts();   // once, for people who finished onboarding before this existed; later it lives under Connected agents
  }
  setInterval(() => { if (currentThread?.runs.some(r => ["planning", "running"].includes(r.status))) renderRunFacts(); }, 1000);
})();

// ───────────────────────── Outside Relay.app ─────────────────────────
// Agents, folders and threads exist only in the Mac app. In a plain browser, reads come back empty
// and every action explains where to go instead of pretending to work.

function installUnavailableBridge() {
  const message = "This only works in Relay.app on your Mac. Build it with relay-app/build.sh and open dist/Relay.app.";
  const empty = { getState: null, detectAgents: [], listThreads: [], appInfo: {}, saveState: true };
  window.relay = {
    native: false,
    on() { return () => {}; },
    async call(method) {
      if (method in empty) return empty[method];
      throw new Error(message);
    },
  };
}
