/**
 * Centralized TanStack Query keys so WS patches and mutations invalidate the
 * exact cached snapshot. Keys mirror the server WS topics
 * (`task:`/`room:`/`run:`/`inbox:`).
 */
export const queryKeys = {
  bootstrap: ["bootstrap"] as const,
  agentConfiguration: (id: string) => ["agent-configuration", id] as const,
  projectSquad: (id?: string) => (id ? (["project-squad", id] as const) : (["project-squad"] as const)),
  projectAuthorization: (id?: string) =>
    id ? (["project-authorization", id] as const) : (["project-authorization"] as const),
  projectDecisions: (id?: string) => (id ? (["project-decisions", id] as const) : (["project-decisions"] as const)),
  projectIdeas: (id?: string | null) => (id ? (["project-ideas", id] as const) : (["project-ideas"] as const)),
  ideaDetail: (id?: string | null) => (id ? (["idea-detail", id] as const) : (["idea-detail"] as const)),
  projectRequirements: (id?: string | null) =>
    id ? (["project-requirements", id] as const) : (["project-requirements"] as const),
  unifiedInbox: ["unified-inbox"] as const,
  liveDeployments: (projectId?: string | null) =>
    projectId ? (["live-deployments", projectId] as const) : (["live-deployments"] as const),
  computerAdmission: (id: string) => ["computer-admission", id] as const,
  schedulingPolicy: (kind: string, id: string) => ["scheduling-policy", kind, id] as const,
  session: ["session"] as const,
  allTasks: ["tasks"] as const,
  allApprovals: ["approvals"] as const,
  allMemories: ["memories"] as const,
  allMemoryContext: ["memoryContext"] as const,
  allComputerRuntimes: ["computerRuntimes"] as const,
  goals: (projectId?: string | null) => (projectId ? (["goals", projectId] as const) : (["goals"] as const)),
  linkedGoal: (goalId: string | null, organizationId?: string, userId?: string) =>
    ["linked-goal", organizationId, userId, goalId] as const,
  plans: (goalId?: string) => (goalId ? (["plans", goalId] as const) : (["plans"] as const)),
  checkpoints: (goalId?: string) => (goalId ? (["checkpoints", goalId] as const) : (["checkpoints"] as const)),
  goalAutomation: (goalId?: string) =>
    goalId ? (["goal-automation", goalId] as const) : (["goal-automation"] as const),
  goalRelease: (goalId?: string) => (goalId ? (["goal-release", goalId] as const) : (["goal-release"] as const)),
  goalApplicationPublication: (goalId?: string) =>
    goalId ? (["goal-application-publication", goalId] as const) : (["goal-application-publication"] as const),
  discussions: (goalId?: string) => (goalId ? (["discussions", goalId] as const) : (["discussions"] as const)),
  channels: (projectId?: string | null) => (projectId ? (["channels", projectId] as const) : (["channels"] as const)),
  room: (roomId: string | null) => ["room", roomId] as const,
  notificationProject: (
    roomId: string | null,
    projectId: string | null | undefined,
    organizationId?: string,
    userId?: string,
  ) => ["notification-project", roomId, projectId, organizationId, userId] as const,
  message: (roomId: string, messageId: string | undefined) => ["message", roomId, messageId] as const,
  collaboration: (roomId: string) => ["collaboration", roomId] as const,
  devices: ["devices"] as const,
  dependencies: (taskId?: string) => (taskId ? (["dependencies", taskId] as const) : (["dependencies"] as const)),
  leases: (projectId?: string) => (projectId ? (["leases", projectId] as const) : (["leases"] as const)),
  pairing: (pairingId: string | undefined) => ["pairing", pairingId] as const,
  desktopConnection: ["desktopConnection"] as const,
  desktopDaemon: ["desktopDaemon"] as const,
  moderationReports: (before?: string) => ["moderation", "reports", before] as const,
  moderationRules: ["moderation", "rules"] as const,
  moderationMembers: ["moderation", "members"] as const,
  myContentReports: (before?: string) => ["moderation", "my-reports", before] as const,
  tasks: (projectId: string) => ["tasks", projectId] as const,
  projectControlView: (projectId?: string) =>
    projectId ? (["project-control-view", projectId] as const) : (["project-control-view"] as const),
  task: (taskId: string) => ["task", taskId] as const,
  taskAgentReviews: (taskId: string) => ["task-agent-reviews", taskId] as const,
  delegationTrees: (projectId: string) => ["delegation-trees", projectId] as const,
  delegationTree: (projectId: string, taskId: string) => ["delegation-trees", projectId, taskId] as const,
  messages: (roomId: string, threadRootId?: string) =>
    threadRootId ? (["messages", roomId, "thread", threadRootId] as const) : (["messages", roomId] as const),
  messageSearch: (roomId: string, q?: string, threadRootId?: string) =>
    q === undefined
      ? (["message-search", roomId] as const)
      : (["message-search", roomId, threadRootId ?? null, q] as const),
  members: ["members"] as const,
  notifications: ["notifications"] as const,
  daemons: ["daemons"] as const,
  assistantTurns: (roomId: string, threadRootId?: string) =>
    threadRootId
      ? (["assistantTurns", roomId, "thread", threadRootId] as const)
      : (["assistantTurns", roomId] as const),
  runOutputs: (taskId: string) => ["runOutputs", taskId] as const,
  runUsage: (runId: string) => ["runUsage", runId] as const,
  agentHistory: (agentId: string, filters: Record<string, string>) => ["agentHistory", agentId, filters] as const,
  agentHistoryRunPrefix: ["agentHistoryRun"] as const,
  agentHistoryRun: (agentId: string, runId: string) => ["agentHistoryRun", agentId, runId] as const,
  computerRuntimes: (computerId: string) => ["computerRuntimes", computerId] as const,
  skillInstalls: ["skillInstalls"] as const,
  approvals: (status: string) => ["approvals", status] as const,
  memories: (filters: Record<string, string | undefined> = {}) => ["memories", filters] as const,
  memory: (memoryId: string) => ["memory", memoryId] as const,
  memoryContext: (projectId: string, taskId?: string) => ["memoryContext", projectId, taskId ?? null] as const,
  auditBundle: (taskId: string) => ["auditBundle", taskId] as const,
};
