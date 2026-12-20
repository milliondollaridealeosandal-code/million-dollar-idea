import Foundation

func now() -> Double { Date().timeIntervalSince1970 * 1000 }
func newId(_ prefix: String) -> String { "\(prefix)_\(UUID().uuidString.prefix(8).lowercased())" }

struct ToolEvent: Codable {
    var kind: String      // tool | note | error
    var label: String
    var at: Double
}

struct ProviderUsage: Codable {
    var inputTokens: Int?
    var outputTokens: Int?
    var cachedInputTokens: Int?
    var cacheWriteTokens: Int?
    var totalTokens: Int?
    var source: String
}

/// Usage that isn't on a current step: the planner's call, or an earlier attempt replaced by Retry.
struct UsageRecord: Codable {
    var agent: String
    var kind: String          // planner · retry
    var usage: ProviderUsage?
    var costUsd: Double?
    var at: Double
}

struct Step: Codable {
    var id: String
    var agent: String          // adapter id: claude, codex, gemini, apple, ollama, handoff:<app>
    var role: String
    var instruction: String
    var status: String         // pending · running · waiting · done · failed · skipped · cancelled
    var output: String
    var tools: [ToolEvent]
    var sessionId: String?
    var model: String?
    var error: String?
    var costUsd: Double?
    var usage: ProviderUsage?
    var delegatedBy: String? = nil     // id of the step whose agent handed this work off (agent-to-agent)
    var effort: String? = nil          // reasoning effort sent to the agent, when it supports one
    var resumedSession: String? = nil  // provider session this step continued (verified resume), if any
    var contextNote: String? = nil     // why a follow-up started a new provider session instead of resuming
    var files: [ArtifactFile]? = nil   // files that changed in the working folder while this step ran (checked on disk)
    var attempts: [StepAttempt]? = nil // earlier tries replaced by Retry, oldest first
    var needs: [String]? = nil         // files · web · commands, from the plan
    var deferredChars: Int? = nil      // Token saver: characters of earlier results sent as a file path instead of inline
    var outcome: String? = nil         // completed · needs_verification · blocked — whether the requested work happened (status says whether the turn ran)
    var outcomeReason: String? = nil   // why, in words, when not completed
    var ranAs: String? = nil           // for a desktop-app step run automatically: the agent that did it (codex, claude, manus)
    var reportedCostUsd: Double? = nil // the provider's raw cost figure when it is a running session total (costUsd is then this step's share)
    var startedAt: Double?
    var finishedAt: Double?

    init(_ plan: PlanStep) {
        self.init(agent: plan.agent, role: plan.role, instruction: plan.instruction)
        needs = plan.needs
    }

    init(agent: String, role: String, instruction: String) {
        id = newId("step")
        self.agent = agent
        self.role = role
        self.instruction = instruction
        status = "pending"
        output = ""
        tools = []
    }
}

/// A file Relay saw change on disk during a step. Only files that exist when the step ends are listed.
struct ArtifactFile: Codable {
    var path: String          // absolute, canonical
    var change: String        // created · modified
    var bytes: Int
}

/// An earlier try of a step, kept when the user retries it. Its usage lives in Run.extraUsage (kind "retry") so it is counted once.
struct StepAttempt: Codable {
    var status: String
    var output: String
    var error: String?
    var model: String?
    var sessionId: String?
    var startedAt: Double?
    var finishedAt: Double?
    var files: [ArtifactFile]?
}

/// What an access level really means for one agent.
struct AccessInfo: Codable {
    var supported: Bool
    var label: String         // what the agent can actually do at this level
    var enforcement: String   // enforced (by the agent's own permission system or sandbox) · partial · none
    var note: String
}

struct Run: Codable {
    var id: String
    var brief: String
    var mode: String
    var status: String         // planning · awaiting_approval · running · done · needs_attention · blocked · failed · cancelled · interrupted
    var permission: String     // read · edit · full
    var projectPath: String?
    var planSource: String     // workflow · planner · default
    var planNote: String?
    var workflowTitle: String?
    var steps: [Step]
    var startedAt: Double
    var finishedAt: Double?
    var error: String?
    var workingFolder: String?
    var config: StartRunParams?
    var extraUsage: [UsageRecord]? = nil
    var uploads: [Upload]? = nil      // files the user attached to this message
    var plannerSkipped: Bool? = nil   // Token saver sent a simple task straight to one agent, without a planning call
}

struct RelayThread: Codable {
    var id: String
    var title: String
    var mode: String
    var projectPath: String?
    var createdAt: Double
    var updatedAt: Double
    var runs: [Run]
    var comments: [PreviewComment]? = nil   // comments left in the preview window, waiting to be sent as changes
}

struct ThreadSummary: Codable {
    var id: String
    var title: String
    var mode: String
    var status: String
    var updatedAt: Double
}

struct PlanStep: Codable {
    var agent: String
    var role: String
    var instruction: String
    var needs: [String]? = nil        // capabilities the step needs: files · web · commands (empty/nil = text only)
}

struct AgentProfile: Codable {
    var id: String
    var role: String?
    var instructions: String?
    var model: String?
    var effort: String? = nil         // reasoning effort, for agents that support it
}

struct StartRunParams: Codable {
    var threadId: String?
    var mode: String
    var brief: String
    var projectPath: String?
    var permission: String
    var reviewPlan: Bool
    var planner: String?              // "auto" or an agent id
    var readyAgents: [String]         // adapter ids that are installed and selected
    var profiles: [AgentProfile]      // role and instructions per agent
    var skillsPrompt: String          // enabled skills, already formatted
    var workflow: WorkflowSpec?
    var fallbackPlan: [PlanStep]      // the mode's default route
    var stepTimeoutSeconds: Double?
    var allowDelegation: Bool?        // let Claude Code and Codex hand parts of a step to other agents (default true)
    var handoffVia: [String: String]? = nil   // desktop app → connected agent that runs its steps on the same account (handoff:chatgpt → codex, …)
    var uploads: [String]? = nil      // ids of files the user attached to this message (Relay's uploads folder)
    var attachments: [String]? = nil  // screenshots from preview comments (Relay's previews folder only), shown to the agent
    var unrestrictedGrants: [String]? = nil   // agents the user explicitly allowed to run where Relay can't limit them
    var claudeModel: String?          // model for Claude Code when the agent has no model of its own (default claude-opus-5-5)
    var optimization: PromptOptimization? = nil   // set when the brief is an optimized version of what the user wrote
    var localBuild: LocalBuildConfig? = nil   // Local Build: a proposer returns typed edits; Relay validates, applies, tests
    var tokenSaver: Bool? = nil       // skip planning for simple tasks, send long earlier results as excerpts + files, ask for concise output
}

extension StartRunParams {
    static let empty = StartRunParams(mode: "", brief: "", permission: "read", reviewPlan: false, readyAgents: [], profiles: [], skillsPrompt: "", fallbackPlan: [])
}

struct WorkflowSpec: Codable {
    var title: String
    var steps: [PlanStep]
}

struct PlanApproval: Codable {
    var steps: [PlanStep]
}

struct AgentStatus: Codable {
    var id: String
    var name: String
    var maker: String
    var kind: String          // cli · builtin · local-server · app
    var installed: Bool
    var ready: Bool
    var canRun: Bool          // Relay can run it directly (vs. handoff)
    var path: String?
    var version: String?
    var detail: String
    var installHint: String?
    var installURL: String?
    var setupAction: String? = nil    // install · signin · start · model · download — the next step that makes it ready
    var setupLabel: String? = nil     // button text for that step
    var custom: CustomAgent? = nil    // set for agents the user added, so the UI can edit them
    var authState: String? = nil      // not_installed · signed_out · connected · needs_attention · unknown
    var authMethod: String? = nil     // how the agent says it's signed in, e.g. "Claude subscription", "OpenAI API key"; nil when it doesn't say
    var checkedAt: Double? = nil      // when this status was measured (ms)
    var access: [String: AccessInfo]? = nil   // read · edit · full → what each level really allows for this agent
    var efforts: [String]? = nil      // reasoning efforts this agent accepts; nil = no effort setting
    var runsVia: String? = nil        // desktop apps: the connected agent that can run its steps on the same account
    var runsViaReady: Bool? = nil     // whether that route works right now
    var runsViaNote: String? = nil    // what's needed when it doesn't
    var account: String? = nil        // the signed-in account Relay works through (email or plan), when the agent reports one
    var provider: String? = nil       // whose account it uses: Anthropic · OpenAI · Google
    var handoff: String? = nil        // HandoffPolicy state: ready · signed_out · key_only · unsupported · unknown · manual · local · explicit_only
    var handoffNote: String? = nil    // why automatic handoff is unavailable
    var autoRoute: Bool? = nil        // Relay may pick this agent on its own (substitution, delegation, planner, Cooper)
}
