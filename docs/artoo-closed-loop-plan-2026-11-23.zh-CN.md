# Artoo 端到端闭环设计与实现总纲

> **状态：实施方案，不是验收报告。** 原方案基线为 `4f7278b`（2026-11-23），按 `6598aa1` 整合（2026-12-01）；2026-12-02 明确了项目决策者、部署放行时机和上线版本专项验收。
>
> **配套定稿 UI 原型**：[artoo-linear-final.html](prototypes/artoo-linear-final.html)（Linear 风格 · 明/暗双主题 · 桌面 1280px & 窄屏 390px 响应式）

**产品目标是一个项目负责人工作台，而不是多台机器的遥控器。** 用户在 Web 说明要交付什么、授权团队能做到哪一步；团队负责选 Agent、排机器、交接代码和返修。用户随时能回答：团队在做什么、是否在等我、线上到底是哪个版本。

**首版用一个产品贯穿验收**：「给我的产品做一个可筛选的更新日志站」。两台物理机器上的 Agent 按同一数据约定分别实现列表筛选和版本详情，第三个 Agent 独立评审集成版本，最后将该版本发布到预先授权的 HTTPS 地址。负责人在该地址筛选日志并打开详情，完成业务验收。首版以真实 GitHub 目标仓库和静态站点为范围，不承诺任意 CLI、任意云或带数据库迁移的后端部署。

**当前起点**：已有机器配对、项目团队、Goal、任务、评审和发布页面；但 [npm daemon](../scripts/npm-daemon/platforms.mjs) 只开放 Windows x64，[自治 Goal](../apps/server/src/services/goal-automation-service.ts) 的并发上限仍为 1，[新调度路径](../apps/server/src/services/scheduler-start-proposal-service.ts) 尚不接收带受保护验证或节点自有结果的任务。[本地静态站点发布](product-publication.md)也不是双机生产交付证据。因此先验证跨机交接的是同一版本，再开放并发，最后验目标站点，而不是先调高并发数。

---

## 一、已锁定的 8 项核心产品与架构决策

以下是目标设计，平台和执行器按实际通过资格验证的范围开放：

1. **算力端形态聚焦 `npm-daemon`**：冻结 `apps/desktop`（Electron 壳暂不投入），全部工程资源集中于 **Web 端 + Server 端 + 全平台 `npm-daemon`（`@jiayunxie/artood`：Windows x64 / macOS / Linux）**。
2. **建项后再组队 + 严格「1 Agent Instance = 1 Project」隔离**：新建项目默认 `0` 成员，随后为该项目连接专属隔离的 Agent 实例。**同一个 Agent Instance 严格独占 1 个项目**，拥有独立 `memory_scope` 与独立本地工作区目录，杜绝跨项目记忆与上下文污染（同台电脑可通过「派生全新隔离实例」安全复用算力与 CLI）。
3. **起点是「模糊想法」，由团队自由讨论拆成多个需求**：用户无需上来就手写精细工单；在 **`① 想法讨论`** 抛出最初想法 → 多 Agent 自由辩论、提出分歧 → **彻底去掉虚构的“共识百分比”**，直接展示**具体未决分歧 + 「参与决定」** → 确认后一键将拆出的多个需求写入统一项目进度；执行或评审遇方案级问题时支持**一键拉回讨论室修订**。
4. **一个项目 = 一套扁平统一的 4 步工作台**：取消按需求重复嵌套 4 大 Tab，统一为 **`① 想法讨论 › ② 项目进度 › ③ 任务评审 › ④ 交付发布`**；`② 项目进度` 首屏优先回答 **“团队现在在等我做什么”**（置顶具体待拍板问题 + 影响需求编号），待验收排第二，普通讨论归入动态，不重复堆叠总百分比。
5. **首版聚焦托管 Git Remote**：以一个真实 GitHub 仓库跑通 **Per-Run Worktree + 节点受保护的 `GitSyncAdapter`**（模型不接触凭据，只允许推送 `refs/heads/artoo/*`），不再扩写 H2–H9 单跳 JSON 胶囊状态机。保留 **`WorkspaceSource`、`VersionRef`、`WorkspaceSyncAdapter`、`DeliveryExecutor`** 接口；GitLab、Gitea、自建裸仓库及 `local_folder` / `vcs_plugin` 分别接入和验收，未启用的来源不接受任务。
6. **同一版本、同一验证结论**：Inbox、项目进度、任务列表和评审页读取同一份节点验证回执，验证失败由服务端拦截验收。仓库交付区分 **`已验收待提 PR` → `已提 PR（未合入）` → `已合并 main` → `已发布 Release（如需要）`**。目标环境的部署、当前健康状态和用户业务验收另行记录；不能从仓库状态推断已经上线。
7. **首批仓库交付执行器为 `git_pr` / `github_release`**：支持勾选一个已验收需求提 PR，或把多个需求打包成 Release，提供远端 CI Check Runs、资产 SHA-256 校验、仓库侧撤回与 `ed25519-v1` 签名审计包。线上回滚由目标环境的发布执行器负责。
8. **Linear 明/暗双主题 + 390px 移动窄屏原生可用**：Web UI 采用 Linear 极简发丝分割与高密度列表、**14–15px 标题 / 12px 元信息层次**、内置 **Linear Dark & Linear Light 双主题切换**；390px 窄屏自动收起固定侧栏至顶部 `☰` 抽屉、默认优先看「待我处理」、讨论室切为「分歧与草案 / 讨论记录」双视图。

### 负责人如何使用 Web

全局只保留**待我处理、项目、机器与 Agent** 三个主入口。每台电脑首次在本机完成配对和必要的 CLI 登录，之后在 Web 查看实例、能力、占用与可用槽位，管理团队、暂停接新任务或撤销接入。**电脑在线、CLI 已安装、Agent 可接单**是三件事；未具备资格时显示原因和修复办法。暂停接单不停止已有 Run。

项目内沿用四步：**想法讨论**明确做什么、不做什么、怎样算完成；**项目进度**先显示需要决定的问题、影响和可选操作，再显示团队动态；**任务评审**先给可试用结果及各项验收结论，Diff 和日志按需展开；**交付发布**给出目标环境、线上地址、实测版本和业务验收清单。

| 项目授权模式 | 正常路径上负责人要做什么 |
| --- | --- |
| **关键节点确认（默认）** | 两次确认：认可范围与验收标准；在[会触发部署的动作之前](#按项目部署设置放行)批准指定版本上线。派单、独立评审和限次返修不逐项弹窗。上线后由负责人验收业务结果。 |
| **团队全权托管** | 负责人启动时指定本项目的决策者，并一次授权仓库、Agent 与数据共享范围、时间/并发/返修上限、合并权限、部署方式、环境及回滚策略。授权内的决定交给决策者；初始授权后到上线前正常路径 **0 次人工操作**，负责人只做上线后的业务验收。 |

### 项目决策者

每个全权托管项目**恰有一名生效的决策者**，由负责人从本项目团队指定一个逻辑 Agent 担任，不绑定某台机器。未指定不能启用托管；任命被撤销或决策者暂不可用时，需要其决定的动作保持等待，其他 Agent 不自动接任。更换决策者由负责人确认并生成新授权版本，旧决定保留审计记录，但不再放行尚未执行的动作。

决策者可以在已授权范围内处理方案分歧（例如更新日志默认如何排序）、确认拆解、决定限次返修，并在证据齐备且有合并或部署授权时放行相应动作。新增数据接收方、更换环境、耗尽返修次数或仓库强制真人审批时，转为「待负责人决定」。**决策不是验证**：决策者的放行意见不能替代独立评审或节点验证，也不能代签人类审批。

Server 分别记录谁授权（发起用户及授权版本）、谁决定（用户或项目决策者）、谁执行（GoalRunner、节点或已配置的发布流程）。GoalRunner 只为授权覆盖的当前任务和尝试生成单次请求，不扩大[现有 `execute_once` 的语义](scheduler-claim-consumer.md)。执行前复核授权；重放同一决定不增加派单、返修或部署次数。讨论的 `auto` / `step` 只是轮次策略，旧手动 Goal 不自动升级为托管。

---

## 二、全链路 E2E 闭环架构总图

**Web 提交意图、展示证据；Server 的 GoalRunner 按授权和项目决定编排下一步，调度器选择合格实例；artood 拥有本机进程、工作区、受保护验证和节点侧发布执行器。** Agent 可以给出方案、代码、评审意见，或担任决策者；其回答不是验证回执或部署凭证。

```mermaid
flowchart TD
  U["项目负责人 (Web: Linear 明/暗双主题 · 桌面 & 390px)"] --> Inbox["待我处理 Inbox (跨项目统一收口)"]
  U --> P0["0. 新建项目 (0成员) → 绑定 1:1 专属隔离 Agent 实例"]

  subgraph Mesh["npm-daemon 算力网（仅开放已验证的平台和能力）"]
    direction LR
    N1["Windows x64 节点<br/>项目专属实例 + 隔离工作区"]
    N2["合格的 macOS 或 Linux 节点<br/>项目专属实例 + 隔离工作区"]
  end

  P0 -->|"每实例独占 1 项目 + 独立 memory_scope"| Mesh
  P0 --> S1["① 想法讨论<br/>多 Agent 自由辩论 · 突出具体分歧 · 防发散护栏"]
  S1 -->|"按授权确认范围及验收标准，拆出需求"| S2["② 项目进度<br/>待我决定 + 需求路线图"]
  S2 --> Sched["调度器<br/>先校验权限和容量，再按负载与排队时长选机"]
  Sched --> Mesh

  subgraph Git["托管项目 Git Remote (唯一代码真相源)"]
    B1["隔离任务分支 artoo/req-X/t-Y"]
    B2["集成验证分支 artoo/req-X/integration"]
    B3["PR 已开，等待仓库要求的检查"]
  end

  Mesh <-->|"节点受保护 GitSync (模型零凭据)"| B1
  B1 -->|"Owned Worktree Merge + 冲突自愈 + 受保护验证"| B2
  B2 --> S3["③ 任务与评审<br/>Diff 审阅 · 验证失败自动返修 · 独立只读评审"]
  S3 -.->|"发现方案级缺陷 · 逆向回流修订"| S1
  S3 -->|"同一版本通过节点验证和独立评审"| S4["④ 交付发布<br/>按项目设置显示放行动作"]
  S4 --> B3
  B3 --> Trigger{"该项目如何触发部署？"}
  Trigger -->|"合入即部署"| PreMerge["验证集成候选并取得上线放行，才可合并 main"]
  Trigger -->|"合入后单独触发"| Merged["按仓库规则合并 main，状态为已合并待部署"]
  Trigger -->|"未确认或与实际规则冲突"| Hold["暂停合并与部署，提示核对设置"]
  Merged --> PreDeploy["验证实际合入版本并取得上线放行"]
  PreMerge -->|"合并触发，不再二次派发"| Deploy["项目为该环境配置的唯一部署流程"]
  PreDeploy -->|"显式触发一次"| Deploy
  Deploy -->|"部署回执与实测版本同步回总览"| S2
  Deploy -->|"外部版本和关键业务操作检查通过"| Accept["负责人上线后业务验收"]
  Deploy -->|"检查失败"| Recovery["按授权恢复上一健康版并复测；无法证实恢复则报告故障"]
```

---

## 三、五大核心子系统工程规格（对齐源码模块）

### 3.1 全平台 `npm-daemon` 算力接入与常驻运维

- **跨平台解封**：
  - [平台清单](../scripts/npm-daemon/platforms.mjs)和[打包脚本](../scripts/npm-daemon/build.mjs)按平台逐个放行：首版验 `win32-x64` 和一种 POSIX 组合（`darwin-arm64`、`darwin-x64` 或 `linux-x64`），其余组合分别完成真机资格验证后再开放。Windows 包内嵌 `.NET 10` `Artoo.WindowsProcessHost.exe`；POSIX 包复用 `apps/artood` 既有的进程组隔离与 `parent-guard.ts`。
  - [ConnectNodeDialog.tsx](../apps/web/src/components/ConnectNodeDialog.tsx) 与 [SettingsPage.tsx](../apps/web/src/components/SettingsPage.tsx) 只为已发布并验证的版本和平台生成命令，daemon 版本由服务端 `bootstrap` 下发。
- **常驻服务与一键自检**：
  - [scripts/npm-daemon/cli.mjs](../scripts/npm-daemon/cli.mjs) 新增：
    - `artood service install / uninstall / status`（Windows 用户级 Task Scheduler / macOS `launchd` / Linux `systemd --user`），常驻服务的日志按大小轮转；
    - `artood doctor`（自检 Node/Git、CLI 指纹、NTFS/POSIX 私有目录权限、Git Remote 连通性、验证 Profile 完整性）；
    - `artood init-private-dirs`（显式确认后创建合格私有 `temporary_directory` 与 `codex.home_directory`）。
  - [apps/artood/src/heartbeat.ts](../apps/artood/src/heartbeat.ts)：接入真实 CPU、内存、工作区磁盘余量采样；`node.hello` 上报只读 `verification_profiles[]` 与 `git_remote_profiles[]` 元数据摘要（绝不暴露密钥或敏感绝对路径）。

---

### 3.2 「1 Agent Instance = 1 Project」专属实例隔离与多 CLI 分级池

- **数据库与服务端强约束（追加迁移 `0080_instance_isolation_and_ideas.sql`）**：
  - 扩展 `agent_instances`：新增 `memory_scope TEXT NOT NULL`（按 `project_id + instance_id` 强制隔离），新增服务层与事务级校验：**已绑定到 `project A` 的实例禁止被 `project B` 的 Squad/Task 引用（返回 `409 INSTANCE_PROJECT_EXCLUSIVE`）**；只有 `project_id IS NULL` 的空闲实例可被独占认领；释放实例时显式标记/归档旧 `memory_scope`，避免残余记忆带入下一个项目。
  - 新增 API：
    - `POST /api/v1/projects/:id/team/provision`：按角色模板一键在在线电脑上为该项目批量派生全新隔离实例（含自动生成独立 `workspace_root` 子目录与 `memory_scope`）；
    - `POST /api/v1/projects/:id/team/clone-instance`：复用指定在线电脑与 CLI 配置，但派生**全新 `agent_instance_id` + 独立记忆域**绑定给当前项目；
    - `POST /api/v1/agent-instances/:id/claim` & `POST /api/v1/agent-instances/:id/release`：独占认领空闲实例 / 释放并重置记忆域。
- **3 级多 CLI 能力模型**：
  - 协议 [packages/protocol/src/cli-discovery.ts](../packages/protocol/src/cli-discovery.ts) 新增可选 `runtime_tier`：
    - **Tier 1 只读分析与评审**：无写/无 Shell，允许挂载冻结只读上下文与 Diff。先对 [Managed Journal 与 `copilot` 单轮适配器的组合](../apps/artood/src/main.ts#L529-L530)完成隔离与真实停止验证，再开放该组合参与讨论与独立 Diff 评审；`gemini`、`opencode`、`cursor` 和 Direct Model API Adapter 分别取得资格，不作为首版前提。
    - **Tier 2 受控工作区读写**：`codex`、`claude-code` 运行于独立 Per-Run Worktree。
    - **Tier 3 受保护执行器**：验证器、Git Sync、`git_pr` / `github_release` 发布器。
  - 任何 CLI 认证失效（如 Copilot 过期）由节点精确上报 `auth_failed`，在「算力与实例」给出本机登录指引并拦截派单。

---

### 3.3 「想法自由讨论（分歧驱动）→ 拆解多需求 → 逆向回流」闭环引擎

- **数据模型（追加迁移 `0080_instance_isolation_and_ideas.sql`）**：
  - `project_ideas`：`id`, `project_id`, `title`, `prompt`, `status` (`discussing` | `ready_to_split` | `materialized`), `discussion_mode` (`auto` | `step`), `current_round`, `max_rounds`, `proposal_summary`, `split_draft_json`, `revision`。
  - `idea_disagreements`：`id`, `idea_id`, `question`, `positions_summary`, `options_json`, `status` (`open` | `resolved`), `resolution_text`, `resolution_decision_id`, `resolved_by_user_id`, `resolved_at`。已解决的分歧引用不可变的决策记录，绑定项目、议题修订、决策身份和授权版本。仅真人拍板才填写 `resolved_by_user_id`；托管决定记录决策者的逻辑 Agent ID，不代填负责人的用户 ID。
  - `project_requirements`：`id`, `project_id`, `source_idea_id`, `code`（如 `PAY-101`）, `title`, `priority`, `owner_role`, `stage`（`planned` | `dev` | `review` | `ready_to_ship` | `pr_open` | `merged` | `released`）, `latest_verification_id`, `delivery_ref`。
  - `tasks` 新增可选外键 `requirement_id REFERENCES project_requirements(id)`（保持对旧手工任务与旧 Goal 的完全兼容）。
- **核心服务端规则**：
  - **禁止虚构共识百分比**：讨论状态只输出真实可核验事实——`current_round / max_rounds`、`open_disagreements[]`、`draft_requirements_count`。
  - **防发散护栏**：支持 `auto`（自主推进直到 0 未决分歧或触达 `max_rounds` 自动暂停）与 `step`（逐轮确认），提供 `POST /api/v1/ideas/:id/pause` 与 `POST /api/v1/ideas/:id/converge`（强制架构师汇总当前最佳草案并收口）。
  - **处理分歧**：人工「参与决定」调用 `POST /api/v1/ideas/:id/disagreements/:disId/resolve`，从请求身份记录用户；托管路径仅接受当前项目决策者在授权内的结论。两条路径对同一议题修订最多生效一次，结论进入讨论上下文；超出授权时显示具体的负责人待办。用户仍可用 `POST /api/v1/ideas/:id/messages` 补充需求。
  - **一键物化拆解**：`POST /api/v1/ideas/:id/materialize` 在单个数据库事务内幂等地创建勾选的 `project_requirements` 与对应 `tasks` DAG，并将首波无依赖任务入队统一调度器。
  - **逆向回流**：`POST /api/v1/tasks/:id/escalate-to-idea` 与 `POST /api/v1/requirements/:id/escalate-to-idea` 将执行阻塞或代码评审暴露的设计缺陷直接生成修订议题并跳转回 `① 想法讨论`。

---

### 3.4 统一 v2 调度 + 托管 Git Remote + 单一真相源验证与自动返修

- **消除调度脑裂 & 负载感知**：
  - 跨机精确版本交接通过后，再扩展 [scheduler-start-proposal-service.ts](../apps/server/src/services/scheduler-start-proposal-service.ts#L52) 以支持带验证或节点自有结果的任务。保留请求、会话和执行轮次（epoch）绑定；按[现有生命周期约束](scheduler-run-lifecycle.md)，断网、租约过期或收到停止请求都不等于进程已停。拒绝旧写入；无法确认原进程闭合或隔离外部副作用时，保留占用，不盲目重派或重新发布。
  - 仅为具备相应能力并显式授权的 Goal 开放高于 1 的并发。先核对项目权限、角色、运行时、验证能力及项目/Agent/机器容量，再由[调度排序](../packages/domain/src/scheduler-ranking.ts)比较可用槽位、真实负载、排队时长与仓库位置；评审也要有机会获得槽位，不能让所有资源长期被编写任务占满。
  - [collaboration-service.ts](../apps/server/src/services/collaboration-service.ts) 的 `blockers` 真正挂起下游任务并推送到「待我处理 Inbox」，解决后自动唤醒。
- **托管项目 Git Remote 跨机代码流转与多来源扩展契约（追加迁移 `0081_workspace_sources_and_version_handoffs.sql`）**：
  - **零返工扩展抽象（`packages/domain/src/workspace-source.ts` & `apps/artood/src/sync/`）**：核心调度、讨论室、验证回执、独立评审与 Inbox **绝不硬编码 GitHub 字段**，统一面向以下 4 个薄接口编程（**v1 仅落地 `git_remote` 实现，`local_folder` 与 `vcs_plugin` 保留类型契约并严格 fail-closed**）：
    ```ts
    // 1. 项目工作区来源（可辨识联合体，DB 以 JSONB workspace_source_json 存储）
    type WorkspaceSourceV1 =
      | { version: 1; kind: "git_remote"; url: string; default_branch: string; provider?: "github" | "gitlab" | "gitea" | "generic" }
      | { version: 1; kind: "local_folder"; root_path: string; sync_mode: "single_node" | "server_snapshot" } // 预留扩展，v1 fail-closed
      | { version: 1; kind: "vcs_plugin"; vcs: "svn" | "perforce" | "hg"; endpoint: string };                 // 预留扩展，v1 fail-closed

    // 2. 不可变版本引用（替代硬编码 commit_sha 字符串，统一绑定验证与交接）
    type VersionRefV1 =
      | { kind: "git_commit"; sha: string; ref?: string; tree_sha?: string }
      | { kind: "snapshot_digest"; digest: string }              // 供后续 local_folder 使用
      | { kind: "vcs_revision"; vcs: string; revision: string }; // 供后续 SVN/P4 使用

    // 3. 节点侧受保护同步适配器（模型永不接触底层凭据）
    interface WorkspaceSyncAdapter {
      readonly kind: WorkspaceSourceV1["kind"];
      prepareIsolatedWorkspace(source, baseVersion, runId): Promise<PreparedWorkspace>;
      sealAndPublishChange(workspace, runClosureProof): Promise<{ version: VersionRefV1; manifestDigest: string }>;
      mergeVersions(source, baseVersion, inputs: VersionRefV1[]): Promise<MergeOutcome>;
      generateDiff(baseVersion, targetVersion): Promise<StructuredDiff>;
    }
    ```
  - **v1 首版具体实现（`GitSyncAdapter` + `owned/worktree-results.ts`）**：
    - 为 [apps/artood/src/owned/worktree-results.ts](../apps/artood/src/owned/worktree-results.ts) 补齐基于原 OS 进程确认的安全 `stale-lease` 崩溃恢复，并正式接入主研发与评审流；
    - 实现节点受保护 `apps/artood/src/sync/git-sync-adapter.ts`：凭据（`env_token` / 受限 `ssh_key_file` / OS Credential Helper）仅存在于节点本地 `team-config.json`，**永不注入模型子进程环境**；Author 进程树真实闭合 → Owned Git 封存不可变 `VersionRef(git_commit)` → 仅允许推送至 `refs/heads/artoo/*` 隔离分支；
    - 下游并行节点 / 集成验证节点 / 独立评审节点按精确 `VersionRef` + `manifest_digest` 执行受保护 `fetch` 与隔离 Worktree Checkout；合并产生冲突时由 Owned Merge 持久化结构化冲突记录并自动派发有界冲突修复任务。
- **验证状态单一真相源（SSOT）**：
  - `GET /api/v1/inbox`、`GET /api/v1/projects/:id/control-view`、`GET /api/v1/projects/:id/requirements` 与评审页全部从**同一张最新验证回执投影**读取 `verification: { state, passed, total, last_run_at, repair_attempt, failing_log_excerpt }`。
  - 服务端硬门禁：当 `verification.state !== "passed"` 时，`POST /api/v1/requirements/:id/accept` 返回 `409 VERIFICATION_NOT_PASSED`；支持按项目配置上限（默认 3 轮）触发有界自动返修（`POST /api/v1/requirements/:id/auto-repair`）。

---

### 3.5 仓库交付、目标环境上线与 Web 展示

#### 按项目部署设置放行

在「项目设置 → 交付」为每个目标环境明确仓库、目标分支（首版 `main`）、部署触发方式及唯一执行流程。Server 与受信发布端核对设置和实际仓库规则，包括本次变更是否修改了发布流程。未配置、无法核实或两者冲突时，只开放已确认不会触发部署的动作，不自动合并或部署。变更设置需重新授权，不沿用旧放行。

| 项目实际部署方式 | 在哪里验证和放行 | 之后由谁部署 |
| --- | --- | --- |
| **合入 `main` 即部署** | **合并前**，对即将合入的集成候选运行受保护验证、独立评审和必要 CI，并将上线放行绑定到该候选、已验产物和环境。由受保护的合并队列或等价仓库规则确保实际合并的仍是已验候选；做不到则不自动合并。Web 主动作是「批准合并并上线」。 | 合并本身触发项目既有流程。Artoo 读取该次部署的回执并从外部核实结果，不再触发第二次部署。 |
| **合入 `main` 后单独触发部署** | 合并仍须符合仓库权限、必要 CI 和分支保护，但合并不表示批准上线。Web 先显示「已合并，待部署」；**合并后、触发部署前**，针对选定的实际合入提交和不可变产物完成上线验证与放行。主动作是「部署已验版本」，不是「部署最新 main」。 | 只调用项目选定的流程一次。若该入口允许自动调用，托管模式可在授权内触发；若环境强制真人操作，则等待真人，不由决策者冒签。 |

两种触发方式都适用两种授权模式：默认由负责人在表中对应的位置确认一次上线；托管则由项目决策者在原授权内决定，Web 展示「谁已放行、哪个版本、哪个环境」，不再向负责人索要同一次批准。

每次上线放行绑定当前项目授权与部署设置版本、仓库、集成候选、节点验证回执、产物摘要和目标环境。PR 基线或内容在合并前变化，旧候选的验证和批准不覆盖新的集成结果。最终记下远端实际合入 SHA；如果 squash/rebase 产生新 SHA，不能仅凭 PR 号或相同文件树继承通过结论，必须有受信构建与合并记录证明部署的正是已验产物。合入即部署的项目在合并前重验并放行新候选，无法保证版本一致则阻止合并；独立部署的项目可在合并后验证实际合入提交的新产物再放行。已合并的指定版本不随 `main` 后续推进而被静默替换。

#### 仓库交付与线上结果

- **诚实交付状态机与可插拔 `DeliveryExecutor`（追加迁移 `0082_delivery_executors.sql`）**：
  - 在 `apps/artood/src/release/` 抽象统一 `DeliveryExecutor`（输入统一为已验收的 `VersionRefV1[]` + 验证回执摘要；**v1 落地 `git_pr` 与 `github_release`**，二期无需改动主流程即可插拔 `local_folder_apply` / `archive_bundle` / `gitlab_mr` / `svn_patch` / `container_deploy`）：
    - **`git_pr` 执行器**：校验所有勾选需求的验收记录与最新验证回执 → 推送合并后的隔离发布分支 → 幂等创建/更新 GitHub Pull Request（正文自动附需求清单、测试通过数、独立评审结论、审计摘要）→ **状态推进为 `pr_open`（已提 PR）** → 轮询 GitHub Check Runs 上报 CI 状态 → 仅当远端 PR 实际合并至 `default_branch` 后（通过 Webhook 或节点状态轮询核实合并 Commit SHA）才推进为 **`merged`（已合并 main）**！
    - **`github_release` 执行器**：在只读 Checkout 校验构建产物并生成 `SHA256SUMS.txt` → 打不可变 Tag → 创建 GitHub Release 并回查资产字节摘要 → 状态推进为 **`released`（已发布 Release）**。
    - **撤回仓库交付**：`POST /api/v1/projects/:id/releases/:releaseId/rollback` 将未合入 PR 关闭并打 `artoo:rolled-back` 标签（将对应需求退回 `ready_to_ship`），或将问题 Release 标为 prerelease/撤回最新标记，全程写入不可变回执。这两种操作都不会恢复线上版本。
  - **节点权限前置探测**：`POST /api/v1/projects/:id/releases` 只接受已验收的需求；若没有在线节点具备该仓库的 PR/Release 权限，服务端拒绝请求，`④ 交付发布` 提示缺少的权限和修复入口。
- **目标产品上线（独立于仓库状态）**：目标环境使用一个经验证的发布执行器：对接项目既有部署流程，或选用[节点静态站点发布器](product-publication.md)。须验证该执行器接收的确切产物、环境、健康条件和回滚授权；不能把可变分支、per-run 工作区或一条 CI 成功通知当成发布凭据。收到重复事件或未收到应答时，按原部署标识回查，不新建一次部署来猜测结果。
  - 从目标环境外部核对 HTTPS 地址、发布版本与内容摘要，并执行约定的关键业务操作。HTTP 200、Artoo 自身 CI 或 localhost 预览都不能证明目标产品已上线。通过后才向负责人展示业务验收入口；验收结论与部署回执分开保存。
  - 健康检查失败时，在授权范围内恢复上一已知健康版本，再从外部复测实际版本和关键操作。没有可恢复版本、缺少授权或复测失败时，保留故障并通知负责人，不能显示「已恢复」。
- **Linear 明/暗双主题 & 390px 响应式前端落地（`apps/web`）**：
  - 工作台按游标增量同步；断线时标明数据未刷新，不将上次观测显示为当前健康结论。
  - 样式系统：在 `apps/web/src/styles/theme-tokens.css` 落地 `data-theme="dark"` 与 `data-theme="light"` 完整 Linear 语义 Token（默认跟随系统偏好，顶栏提供即时 **`暗 | 明`** 切换 + `T` 快捷键 + `localStorage` 持久化），发丝分割替代厚重嵌套卡片，需求标题 `14px`、首屏待拍板问题 `15px`、元信息 `12px`。
  - 响应式断点（`< 1024px` 含 `390px` 手机）：隐藏固定侧栏转为顶部 `☰` 抽屉菜单；移动端默认落点「待我处理 Inbox」；`① 想法讨论` 在窄屏自动切换为「分歧与草案 / 讨论记录」双视图，彻底杜绝横向溢出与一字一行挤压。

---

## 四、实施顺序：九个可独立验收的任务

保留原工程包编号 WP-01 至 WP-15，按下表的**依赖顺序**实施，而不是按编号开放功能。尤其要先验 WP-09 的版本交接，再启用 WP-08 的多机写入。WP-11 的界面和 WP-14 的受控用例随各步交付，不留到最后补。

| 顺序 | 用户可见交付与对应工程包 | 这一步何时算通过 |
| --- | --- | --- |
| 1 | **冻结基线与验收样例**（WP-02、WP-01）：锁定候选 SHA、两台机器、示例仓库、独立发布环境；复现手动流程，修复项目导航误退出和相关文案。 | 同一 SHA 有可复现的基线；记录平台、真实模型账号、仓库权限和发布前置条件的可用性，不记录凭据。缺项标为阻塞，不用模拟替代。 |
| 2 | **接入机器、组建项目团队**（WP-03 安装入口、WP-04 常驻/自检、WP-05 实例隔离、WP-07 CLI 资格）：从空项目引导配对和组队。 | 一位用户能管理两台机器上的多个实例；能看见可用槽位和登录失效原因、暂停接单、撤销接入。暂停不杀在跑任务，跨项目实例不能被误派。 |
| 3 | **从想法形成授权计划**（WP-06、WP-11）：形成需求、验收标准和任务依赖；为托管项目指定决策者并保存授权范围，方案级阻塞可带证据回到讨论。 | 重放不会多建任务，依赖不能抢跑；能区分用户授权与决策者决定。更换或撤销决策者后，旧决定不能启动新动作。 |
| 4 | **跨机交接不可变版本**（WP-09、WP-10 的交接部分）：按 Run 隔离 worktree，封存作者结果，完成对应平台的 journal 和中断恢复验证。 | B 机读到 A 机提交的确切字节；摘要不符就拒绝。Git 和发布凭据不进入模型进程，不用聊天摘要或共享目录里的“最新版”充当输入。 |
| 5 | **开放多机调度与恢复**（WP-08）：对已授权的任务按资格、容量和负载选机，处理阻塞、停止、断线和重连。 | 双机上两个独立任务的真实运行时间有重叠；满载不超配，等候的评审能获得槽位。旧 epoch 写入被拒绝，状态不确定时不重复执行或发布。 |
| 6 | **独立评审、验证与返修**（WP-10、WP-11）：对集成版本运行节点验证，由非作者 Agent 对照需求评审；所有页面展示同一结果。 | 注入缺陷后，Web 和直接调用的验收 API 一致拒绝；返修产生新版本和新回执，不能沿用旧绿灯。达到返修上限后进入待办。 |
| 7 | **交付到目标仓库**（WP-12 执行器、WP-13 交付页）：按授权提 PR，核对触发方式、必要 CI 和分支保护，确认实际合入，再按需生成 Release。 | PR、合并提交、Release 资产可远端回查；重试不重复开 PR。若合入会触发部署，在步骤 8 的上线门禁就绪前不开放自动合并。 |
| 8 | **上线、业务验收与回滚**（WP-12、WP-13 的目标环境增量）：按项目设置在合并前或部署前放行，Web 显示真实地址、版本、健康结果和验收清单。 | 目标流程只部署一次；用 E2E-16 核对实际合入提交、产物和线上版本。故障演练须恢复上一健康版并复测；撤回 Release 不算线上回滚。 |
| 9 | **完整产品验收**（WP-14 受控回归、WP-15 真机验收）：分别演练关键确认与全权托管、两种部署方式，以及桌面和窄屏体验。 | 两台真实物理机、真实模型、目标仓库和 HTTPS 站点完成从想法到业务验收的流程。不得后台派单、手推代码或改数据库；留存决策、回执、外部探测和人工介入次数。 |

每步拆成可评审的小 PR，写明用户可见变化、失败路径及关闭开关后的行为。平台改动按第六节的工程检查和分支保护合入 **Artoo 的 `main`**；第 7–8 步操作的是**用户的目标仓库与环境**。两者各有自己的授权、证据和回滚边界。

### 20 个 Artoo 仓库 PR 拆分清单

| PR | 范围 | 交付内容 |
| --- | --- | --- |
| **01** | 方案与基线 | 合入最新设计，锁定基线，修复侧栏导航误退出项目问题。 |
| **02–05** | 机器与 Agent | **02** Windows x64 + 一种 POSIX 平台接入；**03** daemon 常驻、自检与真实容量上报；**04** 项目组队与 1:1 实例隔离；**05** 运行时分级与 CLI 资格验证。 |
| **06–07** | 决策与立项 | **06** 项目决策者的任命、授权、撤销和审计；**07** 想法讨论、分歧决策、需求拆解及任务依赖。 |
| **08–11** | 跨机执行 | **08** 隔离工作区与版本封存；**09** 跨机 Git 交接和摘要核验；**10** 多机容量调度与并行执行；**11** 断线、停止、重连和防重复执行。 |
| **12–13** | 验证与返修 | **12** 对集成版本运行受保护验证，Web 各页单一真相源与 Linear 响应式展示；**13** 非作者独立评审、限次返修与超限转人工。 |
| **14–18** | 仓库交付与上线 | **14** 创建 PR、读取必要 CI、回查合入结果；**15** 可选 GitHub Release、产物摘要与审计；**16** 合入即部署（合并前放行）；**17** 合入后单独部署（对实际合入版本放行并单次触发）；**18** 外部站点验证、业务验收与线上回滚。 |
| **19–20** | 专项与最终验收 | **19** 落实 E2E-16 上线版本一致性专项验收；**20** 完整 Layer A 自动化与响应式验收，并诚实留存 Layer B 真机验收状态与证据。 |

---

## 五、端到端验收矩阵

**Layer A** 是合入前的受控自动化回归；**Layer B** 是首版开放前在真实双机、模型、目标仓库和 HTTPS 环境上的产品验收。两层分开记录、互不替代。下表是通过条件，不表示已经通过。

| 用例编号 | 验证链路 | 关键操作路径 | 强制通过断言（Hard Assertions） | 验证层级 |
| :--- | :--- | :--- | :--- | :--- |
| **E2E-01** | **全平台算力接入与自检** | Windows + macOS/Linux 分别执行 `artood connect` 与 `service install`，重启电脑后观察 Web | 双机自动重连上线；`heartbeat` 上报真实 CPU/内存/磁盘、`verification_profiles` 与 `git_remote_profiles`；`artood doctor` 返回 0 | Layer A + B |
| **E2E-02** | **建项后 1:1 专属实例隔离（含负例）** | 新建项目 → 验证默认 0 成员 → 尝试 API 直接把项目 A 的实例绑定到项目 B → 再执行“同机派生新实例”与“认领空闲实例” | 跨项目复用返回 `409 INSTANCE_PROJECT_EXCLUSIVE`；派生的新实例拥有全新 ID 与独立 `memory_scope`，项目 A 原实例绑定不变 | Layer A |
| **E2E-03** | **想法自由讨论 → 分歧拍板 → 拆解多需求** | 在关键节点确认模式提出想法 → 多 Agent 讨论产生 1 条分歧 → 负责人在同一次范围确认中拍板并勾选 2/3 个需求 | 不显示虚构“共识百分比”；拆解事务幂等创建 2 个需求及对应任务，立即出现在项目进度，首批任务自动入队。 | Layer A + B |
| **E2E-04** | **讨论防发散护栏 & 逆向回流** | 触发轮次上限自动暂停 → 点击「强制收敛」；另在执行阻塞抽屉与评审页分别点击「拉回讨论室修订」 | 超过 `max_rounds` 自动停轮不继续烧额度；拉回操作自动创建修订议题并带上原阻塞/报错上下文，形成 `讨论 ⇄ 执行` 双向闭环 | Layer A |
| **E2E-05** | **多机并行、精确交接与凭据隔离** | 由两台机器在独立 worktree 上编写两个无依赖任务，再由下游取回；另提交摘要不符和未启用来源的负例。 | 两个 Run 的执行区间重叠；下游提交与内容摘要匹配，否则拒绝。模型环境和日志中无 Git/发布凭据；只推 `refs/heads/artoo/*`；未注册的来源返回 `UNSUPPORTED_WORKSPACE_SOURCE`。 | Layer A + B |
| **E2E-06** | **状态单一真相源（防矛盾负例）** | 令 `REQ-02` 的受保护验证返回失败（`39/42`），依次检查 `待我处理 Inbox`、`② 项目进度`、`③ 任务列表`、`③ 代码评审` 与验收 API | 全部 4 个界面同步显示 `39/42 失败`、**绝不出现** `42/42` 或 `测试全绿`；直接调用 `POST .../accept` 被服务端返回 `409` 拒绝 | Layer A |
| **E2E-07** | **验证失败自动返修 & Git 合并冲突自愈** | 对 `39/42` 失败触发自动返修；构造 2 个并行分支修改同一行触发合并冲突 | 自动返修不超过 `max_auto_repairs` 上限并复测转绿 `42/42`；冲突被 Owned Merge 捕获并自动派单修复后重新通过受保护验证 | Layer A + B |
| **E2E-08** | **紧急停止与 OS 进程树真实闭合** | 任务流式执行中途在抽屉点击「紧急停止」 | 确认实际子进程树（Windows Job / POSIX Group）0 残留进程退出后才将状态置为 `stopped` 并释放节点槽位，随即新任务可正常复用槽位 | Layer A + B |
| **E2E-09** | **断网、恢复与陈旧写入** | 中断 A 机网络超过租约窗口；在进程状态未知时尝试重派，再恢复连接并重放旧写入。 | 超时本身不释放槽位、不重复派发有副作用的动作。旧 epoch 写入被拒绝；只有核实原执行状态、隔离旧写入并取得本次授权后才允许 B 机接管。 | Layer A + B |
| **E2E-10** | **`git_pr` 和节点权限** | 先将唯一有权限的节点离线，再恢复并触发 PR；观察 CI、合并并回查远端。用另一个未合入 PR 演练撤回。 | 无授权节点时提示原因；建 PR 后只显示「已提 PR」，确认远端合并提交后才显示「已合并 main」。撤回未合入 PR 只使需求回到待交付，不改变线上版本。 | Layer A + B |
| **E2E-11** | **`github_release` 不可变资产发布与审计验签** | 选择 `github_release` 发布版本包，随后导出 `ed25519-v1` 签名审计包并离线验签 | 自动生成 `SHA256SUMS.txt` 并核验上传资产字节一致；签名审计包通过离线验签，完整关联需求、Commit SHA、验证回执与发布结果 | Layer A + B |
| **E2E-12** | **Linear 明/暗双主题 + 390px 窄屏视觉门禁** | 在 Playwright 中分别以 `1280×800` 与 `390×844` 视口遍历 `dark` 与 `light` 双主题全部核心页面 | 390px 下无横向滚动溢出（`scrollWidth <= clientWidth`）、侧栏自动收进顶部抽屉、默认先看「待我处理」、讨论室切换双视图、主按钮与文字对比度达标 | Layer A |
| **E2E-13** | **项目决策者、两种授权与例外** | 对两种部署方式分别演练负责人确认和决策者托管；让决策者处理一项范围内分歧，再测非本项目决策、授权撤销或换任、返修超限、扩大数据共享及强制真人审批。 | 默认正常路径确认两次；托管正常路径上线前无需追加人工操作，决策记录可区分授权用户与实际决策者。例外阻止对应动作，旧决定不能在换任后重放；待办说明原因、影响和可选操作。 | Layer A + B |
| **E2E-14** | **目标站点上线与恢复** | 从外部访问授权的 HTTPS 地址，核对已验版本、筛选日志并打开详情；在获准的验收环境演练健康失败和回滚。 | 保留部署回执、外部实测版本/摘要和业务结果；用户可独立完成最终验收。恢复只有在上一健康版本和关键操作复测通过后才成立。 | Layer A + B |
| **E2E-15** | **负责人能否读懂工作台** | 检查主操作和键盘导航、失败状态的文字提示；请 5 位未参与开发的人在不受指导的情况下查看项目。 | 主操作可见且键盘可达，失败不只靠颜色表达。建议的可用性门槛：至少 4 人能在 30 秒内说出「卡在哪里、是否需要我、线上是哪个版本」。 | Layer A（界面）+ B（真人） |
| **E2E-16** | **[上线版本一致性专项验收](#上线版本一致性专项验收)** | 在两种部署方式下改变已经评审的集成基线，并在获准的验收环境模拟「站点可访问但提供旧产物」。 | 放行挡在真正触发部署的动作之前；过期批准或错误版本不得通过，重放不增加部署次数。正确版本有从最终合入提交到外部实测产物的完整证据。 | Layer A + B |

### 上线版本一致性专项验收

E2E-16 单独出具结果，不以「各任务通过」「PR 已合并」或 E2E-14 的可用性检查代替。在专用目标仓库和获准的 HTTPS 验收环境分别演练：

1. **合入即部署**：先让 PR 的集成候选通过验证和评审，在合并前用另一项变更推进 `main`、改变集成内容。用旧决定尝试合并，断言仓库拒绝，该候选触发的部署次数为 **0**。对新基线重新集成、验证、放行后才可合并；回查既有流水线，确认新候选只部署 **1** 次。推进基线的另一项变更单独归因。
2. **合入后单独部署**：在 PR 初次评审后改变集成内容，依仓库规则完成合并，确认线上仍为上一版。用旧候选回执请求部署必须被拒绝；对实际合入提交的产物重新验证、独立评审并放行后，才可显式触发。重放同一请求或回执不得产生第二次部署。
3. **从用户访问的站点核对**：保留「最终合入 SHA → 集成验证回执与已验产物 SHA-256 → 目标环境部署记录 → 外部实测发布标识及关键资源字节摘要」。即使返回 200、筛选功能看似正常，证据缺失仍显示「版本未证实」，标识或字节不同则显示「线上版本不符」。只有该候选的证据一致且外部筛选、详情操作均通过，才开放最终业务验收。恢复并复测上一健康版本只证明回滚成功，不算新候选交付。

---

## 六、不可突破的工程与安全红线（`AGENTS.md` 对齐）

> [!CAUTION]
> 1. **模型零凭据原则**：Artoo 使用的 Git 与发布凭据只由 `artood` 本地受保护执行器读取；既有部署流水线的环境凭据留在其发布平台。两者都不进入模型子进程环境、argv、ContextPack 或审计日志。
> 2. **节点拥有验证权威**：`run.verification` 永远由节点受保护 Profile 在 Author 进程真实闭合后独立产出，模型输出与任务文本不可伪造或覆盖。
> 3. **追加式演进与向后兼容**：数据库只增新序号迁移（`0080+`），绝不修改历史已发布迁移；协议只增可选版本字段，保障新旧节点灰度兼容。
> 4. **工程合入检查**：代码提交前对适用的暂存文件执行 `npm run check:staged`。集成候选在同一 SHA 通过 `npm run typecheck`、`npm run build`、`npm test -- --maxWorkers=2` 和 `npm run test:e2e --workspace @artoo/web`，再按分支保护合入。平台 CI 通过不能代替目标产品的真机与上线验收。
