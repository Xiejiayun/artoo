# artood 一键接入指南

`1.1.0` 提供安装、配对、登记和后台启动的一条命令，并保留受保护的本地团队配置入口。标准安装来源是官方 npm 包 [`@jiayunxie/artood`](https://www.npmjs.com/package/@jiayunxie/artood)。当前分支仅为 Windows x64 构建和验证客户端；不支持 Windows arm64。上线连接入口前，须确认页面指定的精确版本已发布到官方 registry 并通过安装验证；本文本身不表示发布或生产验收已经完成。

## 从任务到回答（当前源码）

只运行这个闭环时，启动 Server 前设置 `ARTOO_MVP_MODE=1`，启动或构建 Web 前设置 `VITE_MVP_MODE=true`。前者停用非 MVP 后台轮询，后者隐藏非 MVP 页面。两个开关相互独立，不改变节点权限。

1. **Web Portal**：配对电脑，在项目中选择电脑、工作目录和运行时，创建 Agent 实例。可指定模型、思考强度和只读或读写权限；不指定模型时使用相应 CLI 的默认值。
2. **Server**：检查用户权限、数据分享同意、节点状态和任务要求，再通过已配对的连接派发任务。管理员启用 Grok 前，须在 `ARTOO_AI_DATA_SHARING_POLICY` 的 `external` 提供商列表中加入 `xai`（见根目录 `.env.example`），保留其他已用提供商。策略更新后，用户需在 Web 重新确认。
3. **Windows x64 Daemon**：使用运行 daemon 的 Windows 账号安装并登录所需 CLI。源码包含 Codex CLI（`codex`）、Antigravity CLI（`agy`）、xAI Grok Build（`grok`）、GitHub Copilot CLI（`copilot`）和 Claude Code（`claude`）的适配器。安装或更新 CLI 后，正常 `stop`、`start` 重新探测。未适配的命令不会因为在 PATH 中就能被远程执行。
4. **回到 Web**：创建一项小任务，标记为 Ready，手动指派给目标实例。例如让只读实例概述工作区的 README。查看运行状态、活动、房间里的最终回答，以及 CLI 实际上报的用量。电脑在线或检测到可执行文件不等于模型登录成功。

Grok Build 通过 PATH 或 `%USERPROFILE%\.grok\bin\grok.exe` 发现，需要支持非交互式文件提示和流式 JSON。只读模式只开放文件读取、搜索和目录列表；读写模式额外开放编辑和写入。不开放 Shell 或 MCP，不要指派需要执行测试命令的任务。直接从源码以环境变量启动时，可设置 `ARTOO_RUNTIMES=codex,agy,grok`，用 `ARTOO_GROK_BINARY` 指定本机绝对路径；一键接入使用自动探测。

支持按机器安装原生技能的正式版目标为 `1.1.0`。先发布 npm 包，确认 `latest` 指向该版本并验证 Windows 安装，再部署配套的 Server 和 Web，最后升级本机 daemon。

## 从 Web 连接电脑

1. 用实际操作这台电脑的账号登录 Artoo，打开 **Machines → Connect Local Node**。
2. 选择 Windows，复制页面上的完整命令，在本机终端运行。命令内只有短期单次配对码，不需要手工复制 node token、computer ID 或配置数据库。
3. 等待 Web 显示电脑在线，选择该电脑已启用的运行时创建 Agent 实例。运行模型任务前，在同一个本地账号下安装并登录对应 CLI。

在 Windows PowerShell 中运行以下命令，先安装 Node.js 24+ 和 npm 11+：

```powershell
npx -y @jiayunxie/artood@1.1.0 connect --server https://artoo.example.com --code XXXX-XXXX
```

请复制 Web 生成的实际地址和配对码。`npx -y` 从 npm 安装指定版本并运行 `connect`，不需要仓库或 .NET。本机网络或组织 npm feed 无法访问官方包，只能说明本机的访问限制；不要据此把所有用户的安装入口改成 GitHub tarball 或下载脚本。先检查本机 npm registry 设置及网络权限，保持 TLS 校验开启。

默认任务目录是当前用户主目录下的 `ArtooWorkspaces`。Windows 可附加 `--workspace 'C:\ArtooWorkspaces'`。目录不能包含 Artoo 凭据或安装文件。Web 的 workspace roots 来自节点上报，执行时仍由节点本地检查允许范围。

经常管理节点时，可选择一次全局安装，之后直接使用 `artood`：

```powershell
npm install --global @jiayunxie/artood@1.1.0
artood connect --server https://artoo.example.com --code XXXX-XXXX
```

owner/admin 会自动完成电脑登记。普通成员配对后会保存凭据并提示等待管理员在 Web 完成 **Enroll computer**，完成后运行下面的 `start` 即可。网络中断后重试会继续同一身份，不必生成第二个配对码；已有同一网站的保存配置时，再次 `connect` 不消耗新码。

## 启动、查询和停止

首次连接会把完整安装保留到 npm 缓存之外，并打印稳定的管理命令。默认位置如下。

Windows：

```powershell
& "$env:USERPROFILE\.artoo\daemon\artood.cmd" status
& "$env:USERPROFILE\.artoo\daemon\artood.cmd" stop
& "$env:USERPROFILE\.artoo\daemon\artood.cmd" start
```

`start` 在后台运行；`start --foreground` 在当前终端运行，Ctrl+C 正常停止。`stop` 等待任务按 daemon 原有退出流程停止，保留连接配置。无法认证或无响应的未知进程不会被强制杀死。受管理的启动使用同一份本地锁，避免重复 daemon。

当前实现不注册系统服务、计划任务或登录自启；重启电脑后再次运行 `start`。`npx` 不会创建全局 PATH 命令，请使用终端打印的完整 launcher 路径。已全局安装同一版本时，可直接运行 `artood status`、`artood stop` 和 `artood start`。

Windows 使用 DPAPI CurrentUser 加密凭据，并限制目录 ACL。受管理的 daemon 不把长期 node token 放进命令行或模型子进程继承的环境变量。不要把状态目录发给别人、提交到 Git 或复制到另一台电脑。高级隔离配置可使用绝对路径 `ARTOO_HOME`。

## 允许原生 Skill 安装（可选，默认关闭）

仅在正式版通过发布验证后使用以下命令。每台目标机器要由本地 Windows 用户主动开启一次；Web 无法替用户开通。先确认没有运行中的任务，再停止原 daemon，用新版启动。已保存的配对无需重新登记。不要只运行旧版保留目录里的 `start` 来升级。

```powershell
& "$env:USERPROFILE\.artoo\daemon\artood.cmd" stop
$env:ARTOO_ALLOW_SKILL_INSTALL = '1'
npx -y @jiayunxie/artood@1.1.0 start
Remove-Item Env:ARTOO_ALLOW_SKILL_INSTALL
```

该变量仅对本次启动有效，不写进配对文件，也不传给模型子进程。普通后台和 `start --foreground` 均支持。重启后如需继续接收安装，再次显式设置；关闭时停止进程、不设置该变量重新启动。关闭不会删除之前安装的文件。启用了 managed journal 或受保护产品源的执行节点不接受此安装通道。

在 **Skills → Online catalog** 中搜索，核对来源、提交号、说明及所有附带文件后，选择 Codex 或 Claude Code、单机或 **All eligible**，勾选信任确认并提交。只写该 daemon 用户的运行时目录；离线机器排队最多 24 小时。到 **Install history** 查看逐机结果。管理员不能覆盖本地不同内容，也不能通过此功能执行下载的脚本。第三方指令可能影响后续项目，请按 [技能管理说明](skills-discovery.md) 复核、取消排队或处理冲突。

## 已有手动 daemon 的迁移

原来的 `ARTOO_NODE_URL`、`ARTOO_NODE_ID`、`ARTOO_ALLOWED_ROOTS`、`ARTOO_RUNTIMES` 和 `ARTOO_CODEX_BINARY` 环境接口继续支持。显式提供这些配置时，`artood start` 保持原来的前台行为。`connect` 不会读取任意旧私密文件、停止旧进程或撤销旧设备。

迁移前，先通过旧 launcher 正常停止 daemon，并在 Web 确认离线。如果必须保留已有 computer 和 Agent 关联，由操作人员将旧配置中的真实 device ID、computer ID、node token 和允许目录写入新的受保护连接格式，然后使用新 launcher 启动；不要重新 claim，也不要同时运行同一凭据的两个 daemon。私密配置的格式由 `scripts/npm-daemon/local-config.mjs` 的校验及保存接口定义，不应手写明文 `connection.dat`。

如果准备创建替代身份，先在 Web 撤销旧设备，再生成新的连接命令；重新分配 Agent workspace 到新 computer。不要直接删除唯一一份旧配置。故障恢复时先停止新 daemon、确认离线，再用保留的旧配置与旧版本启动；撤销旧 token 后无法用该凭据回退。

## 服务器与高级执行

客户端需要匹配的 server/Web。历史设备数据与迁移保持兼容；管理员升级前按部署手册备份并确认恢复方案，daemon 安装不会替服务器迁移数据库。本次一键接入复用既有配对和登记接口，不新增数据库迁移。

所有节点连接由本机主动发起出站 WebSocket，不需要开放电脑公网入站端口或配置路由器转发。生产连接使用 HTTPS/WSS，不能关闭 TLS 校验。电脑在线只是连接成功，应使用一项小任务验证实际模型登录和工作目录。未检测到模型 CLI 时，节点会在线但不注册模型 runtime；安装并登录后，运行 `stop` 和 `start` 重新发现。

Agent Team 还需要不同 Agent 身份、同项目的专用工作目录、真实研究能力和受保护验证器。`configure --file` 的配置格式与重启步骤见 [npm 包说明](../scripts/npm-daemon/README.md)；保存配置或电脑在线不代表已经通过真实团队验收。

`0.1.0-rc.6` 可在同一份本地配置中加入 `codex.home_directory`，为 Artoo 单独保存 Codex 状态目录，例如：

```json
{
  "version": 1,
  "codex": {
    "home_directory": "C:\\ArtooControl\\private\\codex-home"
  }
}
```

先准备已存在的空目录，放在所有 Agent 工作目录之外，并设置私有权限。Windows 必须使用本地固定磁盘；目录、内容及祖先权限须满足 [npm 包说明](../scripts/npm-daemon/README.md) 的检查。Artoo 只检查，不修改所选目录的权限，也不复制任何原有 Codex 配置或凭据。首次选择非空目录会被拒绝；已经保存的同一个目录可以保留 Codex 生成的状态，重启时仍检查权限、链接和有界目录结构。超过限制或检查失败会阻止启动。

把字段合并进已有团队配置后运行 `configure --file`，再正常 `stop`、`start`；不要仅保存上面的示例覆盖需要保留的研究、验证器或 provider 配置。后台重启和 `--foreground` 都会把这个目录作为实际模型子进程的 `CODEX_HOME`。原有 provider key 文件仍通过环境认证，不复制到该目录。未配置此字段时，保留原来的 Codex home 继承行为。

专用 home 不等于已经隔离所有工具：Codex 仍可能读取托管、系统或受信任项目配置。真实团队验收前，要独立检查有效 MCP/plugin 工具集合是否符合当前角色；目录权限通过不代表其中的配置内容已获批准。用户日常 Codex 的全局配置不会被改写。

`0.1.0-rc.6` 还可显式选择团队专用的临时目录。Windows 的默认临时目录及其祖先可能允许其他身份修改，即使临时子目录是私有的，也会被浏览器验证器拒绝。将下面的字段合并进已有团队配置：

```json
{
  "version": 1,
  "temporary_directory": "C:\\ArtooControl\\private\\team-temp"
}
```

先在所有 Agent 工作目录之外准备已存在的空目录，并设置私有权限；该目录也不能包含任何 Agent 工作目录。Windows 需要本地固定 NTFS 磁盘，目录树及祖先均须通过权限检查；不要为了通过检查放宽验证规则或修改整个 AppData 的权限。Artoo 只检查权限，不替用户修改 ACL。首次选择非空目录会被拒绝；已保存的同一路径可保留安全且有界的临时状态，每次配置和启动仍重新检查。

运行 `configure --file` 后正常 `stop`、`start`。后台和前台受管理运行都会将所选目录设置为实际 daemon 及其子进程的 `TEMP`、`TMP`、`TMPDIR`，从而涵盖浏览器验证等运行时临时文件；停止或启动失败时恢复启动进程原有的环境。未配置时保留原来的系统临时目录行为。临时目录与 `codex.home_directory` 分别配置，不能以配置成功代替真实任务和浏览器验收。

`start --windows-supervised` 仍仅支持 Windows x64，需要显式配置配对身份、绝对路径 Codex binary、受保护的 source/verifier/release profiles 以及原生执行资格，不由一键普通接入自动启用。详见 [Windows 原生运行手册](windows-native-development.md)。普通连接、受监督执行、真实模型验收和产品发布各自验证，不能互相代替。

发布维护者须按 [npm 包说明](../scripts/npm-daemon/README.md) 和 GitHub release 工作流保存精确 source commit、tarball hash、Windows x64 必需平台报告。受控 CLI 或 loopback server 的测试不等于生产 OAuth、真实模型、原生 supervisor 或已部署产品健康验收。
