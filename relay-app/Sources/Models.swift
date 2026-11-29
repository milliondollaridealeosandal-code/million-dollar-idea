import Foundation

func now() -> Double { Date().timeIntervalSince1970 * 1000 }
func newId(_ prefix: String) -> String { "\(prefix)_\(UUID().uuidString.prefix(8).lowercased())" }

struct ToolEvent: Codable {
    var kind: String      // tool | note | error
    var label: String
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
    var startedAt: Double?
    var finishedAt: Double?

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

struct Run: Codable {
    var id: String
    var brief: String
    var mode: String
    var status: String         // planning · awaiting_approval · running · done · failed · cancelled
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
}

struct RelayThread: Codable {
    var id: String
    var title: String
    var mode: String
    var projectPath: String?
    var createdAt: Double
    var updatedAt: Double
    var runs: [Run]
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
}

struct AgentProfile: Codable {
    var id: String
    var role: String?
    var instructions: String?
    var model: String?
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
}
