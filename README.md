# tiaAutomation

VS Code 扩展：通过 TIA Portal Openness（V21）与西门子博途项目进行离线**编程与编译**。

## 功能

- **活动栏 TIA 资源管理器**：活动栏 `TIA Portal` 图标打开侧边栏视图，项目根节点下包含「设备和网络」与「PLC 程序块」（PLC → 块组 → 块，展示博途程序块与同步状态：已同步 / 本地已修改 / 远程已修改 / 未拉取 / 不可导出）；点击块打开本地文件，未拉取时按需导出。
- **设备和网络**：项目树「设备和网络」节点提供「网络视图」「拓扑视图」「网络组态 (network.json)」入口：
  - 网络视图只显示以太网/PROFINET 节点（隐藏 MPI/DP 等非以太网接口），设备标题使用博途网络视图名称（如 `PLC_1` / `HMI_1`），渲染子网、接口节点、IP / 子网掩码 / 网关 / PROFINET 设备名、IO 系统与 IO 连接器，并可在节点/接口/子网面板中直接编辑；新增子网可选择类型（Ethernet/PROFINET、PROFIBUS、MPI、PTP、AS-i）；设备卡片可选择操作模式 / IO 角色（无 / IO 控制器 / IO 设备），IO 设备可直接选择上层 IO 控制器（所属 IO 系统）；视图最下方提供「IO 传输区」区块，可修改传输区名称、类型、方向（IO设备传输 / IO控制器传输 / 双向传输）、两向传输长度及本地/伙伴起始地址。
  - 拓扑视图按物理端口连接关系自上而下分层（以「从博途读取」时的连接为布局基线，编辑连线不移动设备与端口），端口固定显示在设备框底边，连线为正交折线并自动绕开设备卡片；单击空闲端口选中后再单击下一个空闲端口即可连接，双击连接线直接断开，支持拖拽平移。
  - **网络组态写入**。编辑面板或保存 `network/network.json` 只更新工作区。点击「同步到博途」可查看目标工程及变更列表。确认后，扩展重新核对工程路径、组态基线和本地内容，再通过 Openness 事务提交，保存工程并回读。保存或回读失败时保留本地文件，请在博途中核对工程状态。扩展不自动重试，也不创建设备或模块。
- **启动自动激活**：打开 VS Code 后扩展自动激活（`onStartupFinished`），状态栏与活动栏图标自动显示；不会自动连接博途。
- **Openness 访问白名单**：连接前会自动检查并把当前 `TiaAutomation.Bridge.exe` 注册到 TIA Portal Openness 防火墙白名单（按路径 + 修改时间 + SHA-256）；若 VS Code 未以管理员权限运行可执行命令「TIA Automation: 允许 Openness 访问（加入白名单）」（UAC 提权一次）或安装后运行 `npm run openness:whitelist`。桥接程序重建或升级后哈希/时间戳会变化，需要重新注册。
- **状态栏一键连接**：点击底部 `TIA: 未连接`（或连接失败）→ 通过 TIA Openness 附加到正在运行的博途并读取当前已打开项目的程序块列表。若有多个博途实例、工程或 PLC，连接时会提示选择目标。
- **快捷菜单**：已连接时点击状态栏可拉取 / 推送 / 同步并编译 / 切换 PLC / 断开；资源树标题栏提供连接 / 拉取 / 推送 / 同步并编译 / 切换 PLC / 刷新 / 断开按钮，树节点提供右键菜单。
- **浏览块（只读查看）**：
  - TIA 资源树块节点右键「浏览块」：通过桥接实时单块导出到内存并渲染，不写入工作区文件，未拉取的块也能看。
  - **梯形图（LAD）**：借鉴 `asckye/automation-engineering-workbench` 的渲染方案，按 SimaticML 逻辑连接自动布局，绘制左右电源轨、常开/常闭/上升沿/下降沿触点、普通/置位/复位/取反/边沿线圈、比较块（`==` / `<>` / `>` / `>=` / `<` / `<=`）、取反块（`NOT`）、并联分支（`O` / `Or` / `Wire` / `Connector` 等布线元件自动折叠为分支线，汇合处画节点）、调用框/功能框（常见指令默认引脚、实例名、参数值、未连接 `×` / 未解析 `?` 标记）及操作数注释；未识别指令以通用功能框兜底并给出渲染说明。支持缩放（Ctrl+滚轮围绕指针）、适应宽度、重置、拖拽平移、折叠/展开程序段、跨程序段查找变量、点击元件高亮同名引用与相连网络、双击调用框打开被调用块，刷新后保留缩放与折叠状态。
  - **DB 块**：TIA 风格接口/声明表（Input / Output / InOut / Static / Temp / Constant 分区，含数据类型、起始值、保持性、注释，嵌套结构缩进显示）。
  - **SCL 块**：只读语法高亮源码。
  - 工作区 `blocks/` 下的 `.xml` / `.s7dcl`（配套 `.s7res`）/ `.scl` / `.db` 文件：资源管理器右键或编辑器标题栏「浏览块」离线预览（`.s7dcl` 中的 LAD 网络渲染为梯形图、SCL/FBD/STL 网络显示源码，`.db` 数据块源文本渲染为接口表，`.xml` 按 SimaticML 解析），保存后自动刷新；断开连接后远程预览保留并提示内容可能过期。
  - 浏览入口统一复用编辑器旁侧的一个预览面板；FBD / GRAPH / STL / UDT 等暂不做图形化，可导出时回退显示只读原文。
- **校验与 agent 编写**：命令「TIA: 校验块」（`blocks/**/*.xml` 编辑器标题按钮与命令面板）校验结构、连线、引脚与 UId，结果写入「问题」面板；保存 `.xml` 时自动校验；推送前对 `.xml` 自动校验，有错的文件拒绝推送并报告原因。梯形图 / DB 的 SimaticML 格式说明与可复制示例见 [`docs/simaticml-format.md`](docs/simaticml-format.md) 与 `docs/examples/`。
- **双向同步**：
  - 拉取：按 TIA 组结构导出到工作区 `blocks/<组路径>/<块名>`，采用与 tia-viewer / tia-import 一致的源格式：SCL → `.scl`（`GenerateSource`）；LAD / FBD / STL → `.s7dcl` + `.s7res`（Openness `ExportAsDocuments` 原生 SD 文档）；GlobalDB → `.db`（`GenerateSource` 的 `DATA_BLOCK` 源文本）；InstanceDB / GRAPH / 其他及导出回退 → SimaticML `.xml`。清单记录 `kind`（`scl | db | sd | xml`）与 `language`；拉取/推送/单块导出时自动把旧版 `<块名>.lad.xml` / `.db.xml` 等双后缀重命名为 `.xml` 并更新清单（目标冲突时保留并报告）；当块的格式升级（如旧 `.xml` → `.s7dcl`）且旧文件未修改时自动替换，本地已修改则保护并报告冲突。
  - 推送：`.s7dcl` + `.s7res` 成对通过 `ImportFromDocuments` 原生导回博途，`.db` / `.scl` 走外部源导入，`.xml` 走 `PlcBlockComposition.Import`；手工放入 `blocks/` 的 `.xml` 同样可推送。
  - 图标：TIA 资源树按块语言显示不同图标；检测到 Material Icon Theme 时自动为其补充 `.s7dcl` / `.s7res` / `.scl` / `.db` / `.udt` 的文件图标关联（可在设置 `tiaAutomation.autoConfigureFileIcons` 关闭，或执行命令「TIA Automation: 配置块文件图标」）。
  - 推送：只推送新增/修改的 `.scl` / `.db` / `.s7dcl`+`.s7res` / `.xml`；绝不因工作区文件消失而删除 TIA 中的块；TIA 侧被改动或本地有未推送修改时拒绝覆盖并提示。
- **编译**：编译所选 PLC 的整个软件，消息进入 VS Code「问题」面板并在输出面板显示。
- 示例命令 `TIA Automation: Hello`（`tia-automation.hello`）。

## 工程对象树（连接后显示全部对象类别）

连接 TIA 后，侧边栏「TIA 资源管理器」按类别显示当前 PLC 与项目级对象（列表只读取元数据，变量/表项在展开时按需读取）：

- **程序块**：按块组展示 SCL / LAD / FBD / STL / GRAPH / DB 等块（保留同步状态与拉取/推送菜单）。
- **变量表**：按组展示，展开显示变量名、地址、数据类型、注释与安全标记。
- **监控表 / 强制表**：按组展示，展开显示行地址、监视/修改值或强制值。
- **PLC 数据类型**：UDT / Struct 等数据类型（按组展示）。
- **软件单元**：普通软件单元与安全单元，各自包含程序块、数据类型与变量表。
- **工艺对象、报警文本列表**。
- **安全程序 (Safety)**：标记出的安全程序块与安全软件单元。
- **HMI**：经典 WinCC（HmiTarget）与 WinCC Unified（HmiSoftware），包含画面、HMI 变量表、报警、脚本、连接。
- **库**：项目库与已打开的全局库，递归显示类型文件夹、主副本文件夹及其中的类型/主副本。
- **设备和网络**：保留网络视图、拓扑视图、`network.json` 入口，并列出从博途读取的设备与子网。

> 跨程序集的可选 API（WinCC / WinCC Unified / 库 / 软件单元 / 工艺对象）通过反射读取；某个 TIA 安装不提供对应对象时该类目显示为空，不影响其他类目。

## 校验与导入保护（推送工作流）

推送（工作区 → 博途）参考 Automation Engineering Workbench 的写入保护模式实现：

1. **只读预检（preflight）**：检查 SimaticML 结构、`.s7dcl` 解析与 `.s7res` 配套、DB 重复成员、SCL 头部声明，并运行语义规则（`Temp` 中的定时器/边沿实例、同一输出多线圈、主循环与循环中断共写同一点、CASE 无出口状态）。可在命令面板执行「TIA Automation: 导入前检查（预检）」或「工作区离线检查」，结果同时写入「问题」面板与报告面板。
2. **确定性计划与 planHash**：预检通过后生成推送计划（目标项目/PLC、每个块的新建/覆盖动作、内容哈希、TIA 目标状态），以规范 JSON + SHA-256 计算 `planHash`；相同输入得到相同哈希。
3. **人工批准**：模态批准卡列出目标项目、`planHash`、每个待写入块的动作与哈希前缀；拒绝则不写入并记入审计日志。可在设置 `tiaAutomation.requirePushApproval` 关闭审批（预检、计划哈希、过期复核、读回与审计仍生效）。
4. **批准后复核（PLAN_STALE）**：派发前重新读取 TIA 目标块元数据并重算本地文件内容哈希；TIA 侧修改时间/一致性/同名块状态或本地内容发生变化时返回 `PLAN_STALE` 并拒绝写入。
5. **导入、保存与验证**。同一批程序块通过 Openness 事务导入，全部成功后才提交并保存工程。扩展逐块回读元数据并重新导出，核对源文件和配套资源，忽略 BOM 和换行符差异。若博途重新生成的源文件格式或内容不同，扩展会提示核对。整批验证通过后才更新同步清单。取消推送、推送失败或验证未通过时，「同步并编译」会停止。保存失败时，已提交的更改可能仍在打开的工程中。
6. **结果未知不重放**：执行期间桥接中断/异常时记为结果未知并写入 `.tia-automation/unsettled.json`，命令「TIA Automation: 核对未确认写入」按内容哈希回读 TIA 中的目标块进行结算（applied / not-applied / 仍未知），绝不自动重试写入。
7. **哈希链审计日志**：审批决定、开始、结束、结算记录追加到 `.tia-automation/audit/audit.jsonl`，每条包含 `index` 与上一条记录的 `previousHash`（规范 JSON 的 SHA-256）；命令「TIA Automation: 查看/校验审计日志」可校验链路并查看最近记录。

## 离线分析（不需要连接 TIA，也不需要 TIA 安装）

所有离线能力直接分析工作区 `blocks/` 下的 `.xml`、`.s7dcl`（+ `.s7res`）、`.scl`、`.db` 导出：

- **离线分析命令**（命令面板「TIA Automation: 离线分析」）：块清单、调用者、被调用块、调用路径、不可达块、未解析调用、符号引用（带网络号/行号）、信号追踪（同网络 读→写 逐跳）、影响面（读者及逐级调用者）、未使用定义、只读未写、只写未读、SCL 状态机。
- **SCL 状态机**（「TIA Automation: 查看 SCL 状态机」）：从 `CASE` 提取状态、转移与行号，标记无出口、无入口、未定义目标与未解析转移，并生成 Mermaid 状态图文本。
- **语义诊断**：保存块文件时自动刷新，写入「问题」面板（规则：`temp-instance`、`multi-assign-coil`、`cross-ob-shared-write`、`case-no-exit`、`case-undefined-target`、`SCL001` 行宽、`SCL002` TODO 标记、`SCL003` 嵌套深度）。可在设置 `tiaAutomation.semanticRules` 关闭语义规则。
- **DB 偏移表**（「TIA Automation: 计算 DB 偏移表」）：按标准访问布局计算全局 DB 成员（含 Struct / UDT / Array / String）的字节、位偏移与 S7 地址，显示在报告面板并导出 `.tia-automation/exports/<DB>.db-layout.csv` 与 `.xlsx`；优化访问 DB、64 位类型与未确认的填充规则会明确拒绝。
- **LAD 逻辑表达式**（「TIA Automation: 查看 LAD 逻辑表达式」）：把 LAD 程序段还原为 `AND` / `OR` 布尔表达式与线圈赋值，并提示常量触点/线圈。
- **块差异**（「TIA Automation: 比较块差异」）：比较两个块文件的接口成员、逐程序段逻辑表达式差异（图形块）或文本增删行（SCL/DB）。
- **组件库包**（「TIA Automation: 提取组件库包」）：分析 FB/FC 及其可解析调用闭包的全局耦合，列出候选；选择后先显示 `packageHash` 与文件清单并请求批准，批准后把原始导出字节与清单打包为 `.tia-automation/library/<名称>.tia-library.zip` 并记入审计日志。
- **IO 对账表**（连接 TIA 后「TIA Automation: 导出 IO 对账表」）：按所选 PLC 匹配硬件地址和变量表，分别检查输入区和输出区。多 PLC 工程缺少控制器归属时停止导出并列出待核对的模块。成功后输出 `io/io-list.xlsx`（IO 点表、地址冲突、有变量无硬件、有硬件无变量）、四份 CSV 及 `io-list.summary.json`，并在报告面板展示冲突与缺口。

> 离线分析仅覆盖显式 SimaticML `CallInfo`/`Symbol` 与文本源中的显式调用和全局符号读写；HMI、外部客户端、间接/动态调用与未导出的块不在覆盖范围内，空结果不代表可安全删除。详细示例与限制见 [docs/simaticml-format.md](docs/simaticml-format.md)。

## 语言支持

参考 [Gunders89.vscode-scl](https://marketplace.visualstudio.com/items?itemName=Gunders89.vscode-scl)（MIT）对齐其功能，全部语法与片段为原创/整理实现：

- `.scl` / `.SCL` / `.udt` / `.TcPOU` / `.TcGVL`：Siemens SCL 语法高亮（语言 ID `tia-automation-scl`）
- `.s7dcl`：Siemens S7 声明（V20/V21 SIMATIC SD，语言 ID `tia-automation-s7dcl`）
- `.db`：Siemens S7 数据块/UDT 源（语言 ID `tia-automation-s7db`）
- `.s7res`：Siemens S7 多语言资源（语言 ID `tia-automation-s7res`）

语法覆盖：注释（`//`、`(* *)`、`(/* */)`）、`{...}` 属性块与 `S7_*` 系统属性、字符串（`''`/`$'`/`\` 转义）、块声明（含函数返回类型）、段/控制/运算符关键字、数据类型、TRUE/FALSE/NULL、进制/时间/数值字面量、`#` 局部变量、声明变量名、内置函数、类型转换函数（`DINT_TO_REAL` 等）、`REGION/END_REGION` 及区域名、运算符与分号。

代码片段（155 条，前缀与参考插件兼容）：

- 控制结构/声明/模板：`if`、`ife`、`iff`、`iffe`、`case`、`for`、`while`、`repeat`、`nvar`、`struct`、`arr`、`varat`、`region`、`fb`、`fn`
- 类型转换：`bo2b`、`di2r`、`i2s`、`s2i`、`ws2s` 等
- S7 系统属性：`S7_a_type`、`S7_m_c`、`S7_xqc` 等

语言配置支持注释、括号与引号自动闭合、`REGION/END_REGION` 折叠、`wordPattern` 及基础缩进规则（含 `CONST`、`CASE` 分支标签等）。

## 前置条件

- Windows 上已安装 TIA Portal V21，当前账户属于 `Siemens TIA Openness` 组。
- 连接前需在 TIA Portal 中打开项目（插件通过 Openness 附加到已运行的博途，不会关闭你的项目）。
- 开发构建需要 .NET 8 SDK（用于编译 `bridge/`）和 Node.js。

## 开发

```bash
npm install
npm run build      # 构建 C# 桥接（复制到 bin/）并用 esbuild 打包扩展
npm run typecheck  # TypeScript 类型检查
npm test           # 运行 node:test 单元测试（解析 / 布局 / DB 表 / 预览文档）
npm run watch      # 仅监听并重新打包扩展
```

TIA Portal 安装路径默认 `D:\TIAV21\Portal V21`，可在设置 `tiaAutomation.tiaPortalLocation` 中修改；构建 bridge 时可用环境变量 `TIA_PORTAL_LOCATION` 覆盖。

扩展设置中写入同步清单 `.tia-automation/manifest.json`。在 VS Code 中打开本目录，按 `F5` 启动扩展开发主机。

## 目录结构

- `src/`：扩展源码（状态栏、命令、资源树、同步、诊断、桥接客户端）
- `bridge/`：C# Openness 桥接进程（net48，stdio 换行分隔 JSON 协议）
- `resources/`：活动栏图标等资源
- `syntaxes/`、`snippets/`：TIA 编程语言语法与代码片段
- `docs/DECISIONS.md`：设计决策记录
- `docs/simaticml-format.md`、`docs/examples/`：SimaticML 块 XML 格式说明与 agent 可复制的最小示例
- `test/`：`node:test` 单元测试与最小 SimaticML 测试样例

## 范围与限制

- 仅支持 TIA Portal V21；仅离线编程 + 编译，不含下载到 PLC、在线连接、PLCSIM。
- 块浏览为只读，不做图形化编辑；首版图形化仅覆盖 LAD，DB 为接口表、SCL 为高亮源码，FBD / GRAPH / STL / UDT 回退显示原文。
- 同步范围是所选 PLC 的块（含组结构）；不自动删除 TIA 中的块。
- 非 SCL 块（LAD/FBD/DB 等）只有在 TIA 中处于一致状态时才能导出；若拉取时提示块不一致，请先执行编译（或点击提示中的「编译后重新拉取」）。

## 打包与发布

```bash
npx @vscode/vsce package   # 生成 .vsix
npx @vscode/vsce publish   # 发布到 VS Marketplace（需 Azure DevOps PAT）
```
