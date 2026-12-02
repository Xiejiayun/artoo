# Artoo 20-PR 端到端闭环实施与 Layer A 验收记录（2026-12-02）

> **证据边界声明**：本文记录 **Layer A（受控多节点、真实本地 Git 裸仓库与 worktree、真实本地 HTTP 目标站点、Chromium Playwright 桌面/窄屏明暗双主题回归）** 的实际执行结果。**Layer B（两台真实物理机器 + 真实外部模型 Provider 凭据 + 真实 GitHub 生产仓库 + 外部公网 HTTPS 目标站点 + 5 位未参与开发用户的 30 秒可用性测试）** 尚未在物理环境中执行，本记录不以 Layer A 替代 Layer B 验收。

## 一、20 个 PR 合入清单（PR 01 – PR 20）

| 序号 | PR | 范围 | 核心落地与迁移 |
| --- | --- | --- | --- |
| 01 | #219 | 方案与基线 | 定稿 [20-PR 闭环总纲](artoo-closed-loop-plan-2026-11-23.zh-CN.md) 与索引；修复 `Nav.tsx` 鼠标离开误退出项目问题 |
| 02 | #220 | 多平台接入 | `npm-daemon` 放开 `win32-x64`/`linux-x64`/`darwin-arm64`/`darwin-x64`（`win32-arm64` 仍 fail-closed）；`bootstrap.daemon_connect` 动态下发；三平台连接引导 |
| 03 | #221 | 常驻与自检 | `artood service install/uninstall/status`、`artood doctor`、`artood init-private-dirs --confirm`、日志轮转与真实 CPU/内存/磁盘心跳采样 |
| 04 | #222 | 1:1 实例隔离 | 迁移 `0080_instance_isolation.sql`（`memory_scope`）；`claim`（`409 INSTANCE_PROJECT_EXCLUSIVE`）、`release`（归档轮换 `memory_scope`）、`clone-instance`、`provision` 与空团队引导 |
| 05 | #223 | 运行时分级 | `RuntimeTierSchema`（Tier 1/2/3）；POSIX Tier 1 单轮资格与进程组闭合；解除 Managed Journal 与 Copilot 单轮互斥；`auth_required` 登录提示 |
| 06 | #224 | 项目决策者 | 迁移 `0081_project_decision_maker.sql`（`project_authorizations` + 不可变 `project_decisions`）；严格区分发起用户授权与决策者决定；拒绝越权代签真人审批 |
| 07 | #225 | 想法拆解闭环 | 迁移 `0082_ideas_and_requirements.sql`；`max_rounds` 防发散护栏、分歧拍板、幂等无环需求/任务 DAG 物化、逆向回流 `escalate-to-idea` 与 `/ideas` 工作台 |
| 08 | #226 | 隔离与版本封存 | `WorkspaceSourceV1`/`VersionRefV1`（`local_folder`/`vcs_plugin` 严格 fail-closed）；OS 进程确认的 `recoverStaleRepositoryLease` 与 `WorkspaceSyncRegistry` |
| 09 | #227 | 跨机 Git 交接 | 迁移 `0083_workspace_sources_and_handoffs.sql`；`GitSyncAdapter`（仅推 `refs/heads/artoo/*`、零模型凭据、SHA-256 内容清单校验、并行集成与冲突结构化捕获） |
| 10 | #228 | 多机调度并行 | 负载与评审公平性打分；授权并发 `max_concurrent_runs > 1`；`dispatchParallelProjectWave`；Blocker 真实挂起与解决唤醒 |
| 11 | #229 | 断线与轮次恢复 | 迁移 `0084_run_epoch_fencing.sql`；紧急停止保留槽位至进程树 0 残留；租约超时标记 `expired_uncertain` 阻断重派；旧 epoch 写入返回 `409 STALE_EPOCH_FENCED` |
| 12 | #230 | SSOT 验证与 UI | 迁移 `0085_requirement_verifications.sql`；统一 `/api/v1/inbox` 与 `/inbox` 页面；`409 VERIFICATION_NOT_PASSED` 硬门禁；Linear 发丝密排 + `T` 快捷键双主题 + 390px 防溢出 |
| 13 | #231 | 独立评审与返修 | 迁移 `0086_requirement_reviews_and_repairs.sql`；数据库级禁止自审（`409 SELF_REVIEW_FORBIDDEN`）；变更请求锁死验收；有界 `auto-repair` 超限自动升级到负责人 Inbox |
| 14 | #232 | `git_pr` 交付 | 迁移 `0087_delivery_executors.sql`；可插拔 `DeliveryExecutorRegistry` 与 `git_pr` 执行器；在线节点权限门禁；诚实 `pr_open → merged` 推进与未合入撤回 |
| 15 | #233 | `github_release` | `github_release` 执行器（`SHA256SUMS.txt`、资产字节校验、prerelease 撤回）；`ed25519-v1` 签名审计包导出与离线验签 |
| 16 | #234 | 合入即部署门禁 | 迁移 `0088_deployment_gates_and_live.sql`；`deploy_on_merge` 合并前放行；`main` 推进自动作废旧批准（0 次部署）；单次 `merge_pipeline` 记录不重复触发 |
| 17 | #235 | 合并后单独部署 | `post_merge_manual` 合并后核验实际 `merge_commit_sha`（拒绝拿 PR 旧提交替代）；单次幂等显式触发（`deploy_count = 1`） |
| 18 | #236 | 外部探测与回滚 | 外部探测严格区分 `healthy_verified` / `version_unproven` / `version_mismatch` / `failed`；独立业务验收门禁；受控回滚须经外部复测证实；`LiveDeploymentPanel` |
| 19 | #237 | E2E-16 专项 | `external-site-prober.ts` 与 `e2e-16-version-consistency.test.ts`（对接真实本地 HTTP 站点验证头缺失、摘要不符、基线漂移与单次触发） |
| 20 | 本 PR | 全链路自动化验收 | `apps/web/e2e/closed-loop-acceptance.spec.ts`（1280×800 & 390×844 明暗双主题 + 想法→分歧→SSOT Inbox→验收闭环）与本验收记录 |

## 二、Layer A 实测验证结果（2026-12-02，Linux x64 / Node v26.13.0）

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| 静态类型检查 | `npm run typecheck` | 通过（exit 0） |
| 全仓构建与生产 Bundle | `npm run build` | 通过（exit 0） |
| npm-daemon 全套测试（含服务/自检/轮转） | `npm run test:daemon:npm` | **56 passed, 0 failed**（15 项 Windows 专属测试在 Linux 跳过） |
| 闭环 20-PR 核心 Vitest 套件（Domain/Artood/Server/Web） | 33 个测试文件（含 `git-sync-adapter`、`e2e-16-version-consistency`、`live-deployment-acceptance` 等） | **33 files / 162 tests passed, 0 failed** |
| Chromium Playwright Web E2E（桌面 1280px & 手机 390px · Dark/Light） | `closed-loop-acceptance.spec.ts`、`connect-node.spec.ts`、`project-navigation.spec.ts` | **7 passed, 0 failed** |

## 三、待物理环境执行的 Layer B 清单

以下事项需要操作者在真实环境中提供凭据、硬件和用户参与后独立补齐并留档证据：

1. **双物理机实测（Windows x64 + Linux/macOS）**：安装已发布版本的 `@jiayunxie/artood`、运行 `artood service install` 与 `artood doctor`，重启机器后确认自动重连与真实负载上报。
2. **真实模型与真实 GitHub 目标仓库**：在专用示例仓库（可筛选更新日志站）分别演练「关键节点确认」与「项目决策者全权托管」两条路径，记录人工介入次数与双机并行耗时对比。
3. **公网 HTTPS 目标站点与真人可用性测试**：在真实 HTTPS 环境运行 `probeExternalHttpSite` 与回滚演练；邀请 5 位未参与开发的受试者在 30 秒内回答「卡在哪里、是否需要我、线上是哪个版本」。
