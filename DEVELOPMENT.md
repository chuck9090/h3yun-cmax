# H3Yun CMax 开发手册

本文档面向插件维护者和二次开发者，用于说明项目目录结构、核心流程和关键代码文件职责。本文档仅用于开发协作，不需要随 VSIX 插件包发布。

## 项目概览

H3Yun CMax 是一个 VSCode 插件，用于从氚云平台拉取应用、表单、字段和自定义代码到本地目录，并提供后续同步、冲突处理和 Git 初始化提交能力。

插件主要提供以下命令：

- `h3yun-cmax.buildProject`：从氚云构建本地项目。填写 engineCode 和 Token 后可查询企业下的全部应用，勾选多个应用后批量构建；应用重名或数量超过 20 个时自动改为填写应用编码。
- `h3yun-cmax.syncProject`：从氚云同步已有本地项目，同步表单设计、代码、自动化与流程设计。
- `h3yun-cmax.syncAllApps`：打开批量同步 Webview，勾选多个应用后逐个执行完整同步。
- `h3yun-cmax.syncFormDesign`：分项同步，仅同步表单设计（`fields.md`）。
- `h3yun-cmax.syncCode`：分项同步，同步表单与列表的前后端代码，以及自定义列表页 `.vue` 文件。
- `h3yun-cmax.syncAutomation`：分项同步，仅同步自动化配置（`automation.md`）。
- `h3yun-cmax.syncBusinessRule`：分项同步，仅同步业务规则（`business-rule.md`）。业务规则仅老版本氚云支持，新版氚云已禁用，因此不包含在“从氚云构建”和“从氚云同步”中。
- `h3yun-cmax.syncWorkflow`：分项同步，仅同步流程设计（`workflow.md`）。
- `h3yun-cmax.updateProjectToken`：更新“氚云代码”目录共用的 Token。支持在“氚云代码”目录、其下应用文件夹或工作区根目录执行，其他目录会提示只能在“氚云代码”目录或应用文件夹上操作；保存前用 `readEngineCodeFromToken()` 校验 Token 属于根 `cmax.json` 配置的企业，不一致时不保存并提示；保存成功后同时确保 `.gitignore` 已包含 `.h3token`。
- `h3yun-cmax.queryFormName`：根据表单或子表编码查询所属表单。选中的编码只允许字母、数字和下划线，并自动去掉前导 `i_`；当前应用已在 `cmax.json` 登记该表单时直接打开对应 `fields.md`，未命中时才调用氚云 SQL 接口并弹出主表名称、主表编码和子表编码。缺少 `.h3token` 时会先提示查看更新指南并重新输入 Token；缺少 `systemUserId` 时提示重新构建项目。

其中 `h3yun-cmax.syncFormDesign`、`h3yun-cmax.syncCode`、`h3yun-cmax.syncAutomation`、`h3yun-cmax.syncWorkflow`、`h3yun-cmax.syncBusinessRule` 五项通过 `contributes.submenus` 组合为“从氚云分项同步”子菜单，在资源管理器选中文件夹时可用（右键菜单与命令面板均会显示）。`h3yun-cmax.syncAllApps` 在右键菜单和命令面板中均可用，右键菜单显示为“从氚云批量同步”。

运行入口由 `package.json` 指向编译后的 `dist/extension.js`。源码位于 `src/`，通过 Webpack 打包到 `dist/`。

## 目录结构

```text
h3yun-cmax/
├── assets/                 # Webview 使用的静态资源
├── default-code/           # 氚云未配置代码时使用的默认代码模板
├── dist/                   # Webpack 编译输出目录，VSCode 实际加载这里的 extension.js
├── src/                    # 插件 TypeScript 源码
│   ├── commands/           # VSCode 命令处理逻辑
│   ├── constants/          # 共享常量（如请求并发数）
│   ├── parsers/            # 氚云接口响应解析逻辑
│   ├── providers/          # 代码补全与悬浮提示的 API 提供程序
│   ├── services/           # 文件、API、Git 等服务封装
│   ├── types/              # 项目共享类型定义
│   ├── ui/                 # Webview 表单、原生对话框、差异视图等 UI 逻辑
│   └── utils/              # 通用工具函数
├── .vscodeignore           # VSIX 打包排除规则
├── package.json            # 插件清单、命令贡献点和 npm 脚本
├── tsconfig.json           # TypeScript 配置
└── webpack.config.js       # Webpack 打包配置
```

## 核心运行流程

### 插件激活

入口文件：`src/extension.ts`

职责：

- 注入扩展版本号（`fileService.setExtensionVersion()`），供后续写入 `cmax.json` 的 `cmaxVersion`。
- 注册前端与后端 API 智能提示（`registerH3yunFrontendApiProvider()`、`registerH3yunBackendApiProvider()`），提示只在同名同步代码文件中生效。
- 注册差异视图所需的虚拟文档 provider 与标题栏决策命令（`registerDiffPreviewSupport()`）。
- 注册 `从氚云构建项目` 命令。
- 注册 `从氚云同步` 命令。
- 注册 `从氚云批量同步` 命令,打开批量同步 Webview。
- 注册 `从氚云分项同步` 子菜单下的 `同步表单设计`、`同步代码`、`同步自动化`、`同步流程设计`、`同步业务规则` 命令,分别以 `formDesign`、`code`、`automation`、`workflow`、`businessRule` 范围调用同一个同步处理器。
- 注册“更新氚云 Token”和“查询氚云表单名称”命令。
- 将命令订阅加入 VSCode 扩展上下文。
- 捕获命令执行异常并通过 VSCode 消息提示用户；停用扩展时通过 `disposeAllDiffPreviews()` 结束所有未决差异会话。

### 从氚云构建项目

主文件：`src/commands/buildProject.ts`（单应用构建逻辑在 `src/services/appBuildService.ts`，界面在 `src/ui/buildWizardForm.ts`）

构建是两步式向导，不再逐个输入应用编码：

1. 第一步填写企业引擎编码 `enginecode` 与 `h3_token`，点“查询应用”。
2. `listApps` 回调调用 `h3yunApi.getApplications()` 拉取企业下全部应用，按 `cmax.json` 已有配置标记为“新应用”或“已构建（附带表单数）”。多选列表中**默认全部不勾选**，由用户逐个勾选，避免误同步整个企业的应用。
3. 向导判断展示哪种选择方式：**应用名称有重名**（`forceManualOnDuplicate`，默认开启）或**应用数量超过 `maxMultiSelectApps`**（默认 20）时，不展示多选列表，改为让用户逐行填写应用编码——因为重名时无法靠名称区分应用，应用过多时多选容易勾错且一次构建量过大；只有两者都不满足时才展示多选列表，列表**默认全部不勾选**。
4. 第二步勾选应用或填写编码后点“构建勾选应用”（手工模式下按钮为“构建指定应用”），所有目标应用按列表/填写顺序逐个串行构建。手工模式为“每行一个编码”的输入框（带序号、可增删行），编码会与第一步查询到的应用列表即时比对（忽略空格和换行），未匹配或重复的行标红提示；**每一行都必须填写**，否则提示第几行为空。结果展示区独立于选择区，两种模式都能看到每个应用的进度和日志；构建开始后第一步会自动收起，只保留进度和“关闭”按钮。
5. 每个应用复用 `buildSingleApp()`：创建/复用应用目录 → 获取表单列表 → 拉取表单与代码 → 写 `automation.md` 与 `workflow.md` → 更新根 `cmax.json` 中该应用的配置。
6. 全部结束后重写根 `README.md`、保存 `.h3token` 与 `.gitignore`，并询问是否统一提交一次 Git（提交信息形如 `添加A、B应用`，通过 `gitService.commitPaths()` 一次暂存多个应用目录；成功应用超过 5 个时提交信息截断为“添加前 5 个名称 等 N 个应用”）。询问前先通过 `gitService.isGitAvailable()` 检测本机 Git 命令是否可用，不可用时跳过提交确认，只提示构建结果并说明已跳过自动提交。若“氚云代码”目录位于另一个 Git 仓库内，`commitPaths()` 会抛错，向导提示跳过自动提交，不会创建嵌套仓库。

单个应用内的流程要点：

- 创建应用目录、表单目录，后缀分别为 `a`/`f` 加编码 MD5 前缀，冲突时逐步加长；自定义列表页 `.vue` 文件后缀为 `v` 加 `viewPageId` 的 MD5 前缀，冲突规则相同。
- 按应用菜单顺序写入表单映射，并记录分组名称 `groupPath`。
- 已知表单的 `LoadForm` 失败会中断该应用的构建，不把“这次没取到”的表单当成已删除。
- 单个表单处理失败只记录警告，并保留既有表单配置；该应用标记为“部分完成”，仍会出现在 Git 提交中。
- Token 失效时停止整批构建，保留已完成的应用结果。
- `systemUserId` 在本次构建中查询一次后供所有应用复用；`companyName` 由 `ensureCompanyName()` 按需补查。

构建命令如果发现当前工作区就是“氚云代码”目录且已有根配置,会从根 `cmax.json` 和 `.h3token` 预填根级共享的企业引擎编码与 Token,并把 enginecode 设为只读。Token 保持可编辑;Token 验证失败时向导不关闭,用户可替换 Token 后重新查询。点击“查询应用”和开始构建前都会先用 `readEngineCodeFromToken()` 校验 Token 的 `enginecode` 与所填 engineCode 是否一致,不一致时提示重新输入本项目的 Token,避免把其他企业的应用构建进当前项目。一个“氚云代码”工作区只使用一个根级企业引擎编码。若根配置缺少 `systemUserId`，本次构建会查询一次并写入。

企业名称 `companyName` 由 `src/services/companyNameService.ts` 的 `ensureCompanyName()` 统一维护,构建和同步开始时各调用一次:根 `cmax.json` 已有该字段时直接复用,不发请求;为空时才调用 `POST /Console/Systemintergration/OnAction`（`ActionName: GetCompanyDevelopmentInfo`）查询一次并写入。企业名称注册后基本不变,不要改成每次构建/同步都请求。接口失败或未返回名称时保持缺失,下次再补查;手工填写的值不会被覆盖。

构建命令是本插件最重要的入口之一。涉及文件夹创建、API 调用、代码写入、配置生成和 Git 初始化。

### 从氚云同步项目（含分项同步）

主文件：`src/commands/syncProject.ts`

“从氚云同步”与“从氚云分项同步”下的五个子项共用同一个处理器：子项对应的命令入口 `syncFormDesign`、`syncCode`、`syncAutomation`、`syncWorkflow`、`syncBusinessRule` 只是分别以 `formDesign`、`code`、`automation`、`workflow`、`businessRule` 调用 `handleSyncProject`，命令注册见 `src/extension.ts`。

“从氚云批量同步”（`src/commands/syncAllApps.ts` + `src/ui/syncAllAppsForm.ts`）复用同一个 `handleSyncProject`，通过第三个参数传入 `codeFolderPath`、`appSuffix`、`isCancelled` 和进度回调：Webview 勾选应用后逐个串行调用，应用内部仍使用原有并发控制；Webview 关闭后 `isCancelled` 变为 `true`，同步在下一个 `throwIfCancelled()` 检查点抛出 `SyncCancelledError` 并停止后续应用。只有 Webview 关闭或取消 Token/引擎编码等批次共享前置条件才会中止整个批次；关闭冲突对话框等应用内取消只把当前应用标记为已取消并继续下一个应用。关闭差异视图不属于取消，按保留本地版本处理。批量模式不显示右下角进度通知，进度和应用级提示通过回调写回 Webview；Token/引擎编码输入和冲突选择仍使用 VS Code 原生界面。

`handleSyncProject(uri?, scope?, options?)` 的 `scope` 参数控制本次同步范围：`all`（默认，表单设计、代码、自动化与流程设计）、`formDesign`（仅 `fields.md`）、`code`（4 个前后端代码文件及自定义列表页 `.vue` 文件）、`automation`（仅 `automation.md`）、`workflow`（仅 `workflow.md`）、`businessRule`（仅 `business-rule.md`）。右键菜单“从氚云同步”传默认值，“从氚云分项同步”下的子项分别传 `formDesign`、`code`、`automation`、`workflow`、`businessRule`；各范围共用同一套流程，只在拉取和写入文件时按范围过滤，范围外的本地文件不会被读取或覆盖。`options` 用于批量同步和外部取消，见上文“从氚云批量同步”说明。

整体同步的自动化配置通过独立接口获取,直接覆盖各表单目录下的 `automation.md`,不参与代码文件冲突确认。整体同步还会按表单逐个拉取流程设计并覆盖 `workflow.md`,同样不参与冲突确认。业务规则仅老版本氚云支持,新版氚云已禁用,因此只存在于 `businessRule` 分项范围,`all` 范围不处理它。同步流程不再按应用单独弹出 Git commit 信息或自动提交,因为整个“氚云代码”目录由系统统一管理 Git；只有“从氚云构建”继续保留构建提交确认。

`automation` 范围在主流程前置步骤之后、`getForms()` **之前**插入一个独立分支并直接返回。原因：

- 写 `automation.md` 用不到表单列表和表单结构；`getForms()` 会为应用下每个表单各发一次 LoadForm 请求（并发 `FORM_REQUEST_CONCURRENCY = 10`），表单多的应用会瞬间产生几十个并发请求。
- 自动化数据由 `LoadTriggersByAppCode` 一次返回整个应用，因此同步自动化除了前置的应用信息请求外不再发其他请求，**完全不发 LoadForm**。

改动这一部分时不要把 automation 分支移回 `getForms()` 之后，否则同步自动化会重新产生大量无谓的并发请求。

`businessRule` 范围同样在 `getForms()` 之前插入独立分支并直接返回。业务规则接口 `/Console/FormulaEventHandler/OnAction` 按表单返回，请求参数只需要表单编码，因此该分支直接遍历 `cmax.json` 中当前应用的表单映射，为每个本地已同步表单请求一次，不拉取表单列表，也不发 LoadForm。请求按批发送：每批最多 10 个并发（`BUSINESS_RULE_REQUEST_BATCH_SIZE`），一批全部完成后才发下一批，避免表单较多的应用瞬间压垮接口。业务规则仅老版本氚云支持；新版氚云已禁用该功能，故不纳入构建与整体同步。单个表单请求失败不会中断本次同步：失败表单不写入 `business-rule.md`，其本地旧文件保持原样，并在结果提示中列出失败表单。Token 失效时重新输入后只重试失败的表单。

`workflow` 范围与 `businessRule` 结构相同，也在 `getForms()` 之前插入独立分支并直接返回：流程设计接口 `/Console/WorkflowDesigner/OnAction` 按表单返回，只需表单编码，因此直接遍历 `cmax.json` 中当前应用的表单映射逐个请求，同样每批最多 10 个表单（每个表单会先后发 `GetMenuInfo` 与 `Init` 两次请求，单批在途请求最多 20 个；从未开启流程或已关闭流程时只发 `GetMenuInfo` 一次）。判断流程是否开启不能只看 `Init`：设计器点“关闭流程”后，该接口仍会返回关闭前的完整 `WorkflowTemplate`。`getWorkflow()` 因此先发一次同接口的 `GetMenuInfo`：`ReturnData.IsNeedStartWF` 为 `true` 表示流程已关闭，`Successful=false` + “流程节点不存在”表示该表单从未配置过流程，两者都直接按“无流程”返回，不再请求 `Init`；只有确认开启时才继续请求 `Init` 并解析模板。未开启流程的表单写入内容只有「未开启」的 `workflow.md`；单个表单请求失败时保留其本地旧文件，并在结果提示中列出失败表单。Token 失效时重新输入后只重试失败的表单。整体同步在写入表单文件前按表单列表一次性拉取流程设计，失败同样只告警不中断；远端没有表单时不拉取流程设计。

范围还决定是否处理“应用下表单增减”（`handlesStructure = scope !== 'code' && scope !== 'automation' && scope !== 'businessRule' && scope !== 'workflow'`）：

- `all`、`formDesign`：按最新表单列表新建表单目录、重命名改名表单目录、清理已删除表单目录，并把最新表单列表写回 `cmax.json`。
- `code`、`automation`、`workflow`、`businessRule`：只处理本地已有表单目录。氚云侧新增的表单、以及 `cmax.json` 有记录但本地目录已不存在的表单都跳过；不重命名、不删除任何目录。`workflow` 与 `businessRule` 分项在请求前已按本地目录过滤，因此“跳过本地未同步的表单”通常为 0，非 0 一般来自写盘失败。

`automation` 范围在该分支内拉取应用下全部自动化后，直接按表单写入 `automation.md`，不涉及字段表与代码的拉取和冲突检测。

核心流程：

1. 从右键菜单传入的文件夹或当前编辑器推断应用目录；批量同步则直接从 `cmax.json` 中的应用后缀定位目录。
2. 检查“氚云代码”目录下是否存在根 `cmax.json`,并从应用目录后缀定位当前应用配置；随后确保 `.gitignore` 存在，并清理该应用上一次遗留的 `failed-nodes(应用名称).md` 报告，本次如再有失败会重新生成。
3. 读取根 `cmax.json` 中的共享配置和当前应用配置,并根据根级 `h3yunApiVersion` 选择氚云接口版本。
4. 根级 `engineCode` 缺失时提示用户补充并写回根 `cmax.json`;Token 缺失或失效时提示用户重新输入。读取 Token 前若 `.h3token` 缺失，会先弹出“可能仍在使用旧版目录方案”的提示，可跳转更新指南。读到 Token 后会解析 JWT 中的 `enginecode`（`src/utils/tokenUtils.ts` 的 `readEngineCodeFromToken()`）并与根配置比对；不一致时提示用户重新输入本项目的 Token，输入后仍不一致则停止同步。解析失败（非 JWT）时跳过该校验，仍以接口结果为准。
5. 拉取氚云最新应用名和表单列表（`automation`、`workflow`、`businessRule` 范围跳过表单列表）。表单列表来自一次 `children` 接口调用,按节点之间的 `parentCode` 关系还原菜单树,再按接口返回顺序深度优先展开,每条表单记录其分组名称 `groupPath`。`getForms()` 会按 `FORM_REQUEST_CONCURRENCY = 10` 并发请求各表单的 `LoadForm`；已知表单（`cmax.json` 有记录）请求失败或没有表单结构时会记入失败并中断本次同步，未同步过的报表等非表单节点直接跳过。应用名以接口返回为准；接口暂时查不到名称时只提示一次警告并保留本地名称继续同步，不中断流程（名称只影响目录名）。
6. 同步应用文件夹名；处理结构的范围还会同步表单文件夹名。同步开始时与 Token 失效重试后会各更新一次名称，两次调用失败都不终止同步。
7. 整体同步先调用自动化接口确认远端自动化配置可用；自动化请求失败时在写入表单文件前终止本次同步，避免形成部分同步结果。同时按表单列表拉取流程设计。分项 `automation` 仍在获取表单列表前单独调用该接口；`workflow` 不获取表单列表，直接按本地已有表单目录逐批请求流程设计；`businessRule` 同理，直接按本地已有表单目录逐批请求业务规则。
8. 按 `scope` 获取远端表单设计或代码（`getFormCodes`），不请求范围外的接口；返回值按固定键顺序构造。表单代码或列表代码接口失败时只记录失败并继续返回其余内容，不写默认模板，调用方会保留对应本地旧文件。列表代码中的自定义列表页会按 `显示名称(v1a2b3c).vue` 追加到返回映射，和普通代码文件一样参与冲突检测；同时通过 `customListViewPageIds` 返回本次响应中出现的 `viewPageIds`，供写入阶段清理旧 `.vue`。
9. 检测本次范围内本地文件与远端文件是否存在差异。
10. 出现冲突时先弹出批量处理对话框；选择“逐个询问”后，用 VS Code 原生差异视图逐个确认。
11. 写入用户确认后的远端内容。列表代码成功获取且响应结构完整时，按 `customListViewPageIds`（来自列表响应的 `viewPageIds`）和 cmax.json 中的 `customListViewFiles` 历史清单清理旧 `.vue`：`viewPageId` 已消失的清单文件删除；`viewPageId` 仍在响应中且本次成功生成新文件名时，删除 `displayName` 变化后的旧文件；仍在响应中但本次未生成 vue（无可用模板或解析失败）的页面保留本地旧文件并继续登记清单。`returnData` 非数组、为空、包含非对象项或页面缺少/非法 `viewPageId` 时跳过清理，避免把解析不完整误判成页面已删除。单个表单同步失败时保留其既有 `cmax.json` 映射，避免下次被当成已删除表单。
12. 整体同步在远端没有表单时只处理自动化配置（表单为空时不拉取流程设计），然后清理本地旧表单目录；处理结构的其他范围会清理已删除表单目录，但只有本次没有表单同步失败时才执行删除。随后更新根 `cmax.json` 中当前应用的同步时间和表单结构，`lastSyncTime` 与 `cmaxVersion` 每次同步都会刷新；`code`、`automation`、`workflow`、`businessRule` 范围保留原有表单映射。
13. 保存节点获取失败报告。
14. 根据最新 `cmax.json` 重写“氚云代码”根目录的 `README.md`；`automation`、`workflow`、`businessRule` 分支在获取表单列表前已返回，不会重写该文件。
15. 同步完成后保留整个“氚云代码”目录的文件变更,不按应用弹出 commit 信息或自动提交,由系统统一执行 Git 管理。

同步命令需要特别注意本地修改保护，不能无提示覆盖用户本地编辑。

## 关键代码文件说明

### `src/commands/syncAllApps.ts`

“从氚云批量同步”命令入口。

主要职责：

- 从右键目录或当前工作区定位“氚云代码”目录。右键菜单优先使用所选资源所属的工作区，避免多根工作区同步到其他项目；命令面板没有选中资源时遍历全部工作区，存在多个候选目录时用 QuickPick 让用户选择。
- 读取根 `cmax.json` 中的应用列表并交给 Webview。
- 按用户勾选顺序串行调用 `handleSyncProject(undefined, 'all', options)`。
- 把每个应用的进度、信息和警告通过回调写回 Webview。
- Webview 关闭后通过 `isCancelled` 停止后续应用。
- 使用模块级 `batchLocked` 保证同一时间只有一个批量同步任务：页面保持打开但空闲时允许再次打开，只有真正开始同步后才占用锁；已有任务时点击同步会返回“已有同步任务正在进行,请等待完成后再试”。

### `src/commands/queryFormName.ts`

“查询氚云表单名称”命令入口。

主要职责：

- 从活动编辑器选区读取表单或子表编码，校验只含字母、数字、下划线，并去掉前导 `i_`（业务表名前缀）。
- 从当前文件向上定位“氚云代码”目录下的应用目录，并解析应用目录后缀；不在应用目录内或仍使用旧版目录方案时给出提示（后者可打开更新指南）。
- 先在当前应用的 `cmax.json` 中按 `formCode` 查找表单：命中时直接打开该表单目录下的 `fields.md`，不请求接口。
- 未命中时读取 `.h3token` 与根配置；缺少 `systemUserId` 时提示先重新构建项目，否则设置接口版本与认证信息，调用 `h3yunApi.queryFormNames()`（`H_PublishedBizObjectSchema` 的 SQL 查询）并弹出主表名称、主表编码和子表编码。
- 该命令按文件名查找当前应用配置，不跨应用查询本地表单。

### `src/commands/updateProjectToken.ts`

“更新氚云 Token”命令入口。

主要职责：

- 支持在“氚云代码”目录、其下应用文件夹或当前工作区根目录执行；其他无关目录提示只能在“氚云代码”目录或应用文件夹上操作。从命令面板执行或右键工作区根目录时，以第一个工作区根目录解析“氚云代码”目录的位置。
- 通过 `fileService.findAppFolders()` 统计当前项目已登记的应用数量，在输入框提示本次会更新多少个应用共用的 Token。
- 使用 VS Code 原生密码输入框，`ignoreFocusOut: true`，空值不允许提交。
- 保存前用 `readEngineCodeFromToken()` 解码 JWT 的 `enginecode` 并与根 `cmax.json` 的 `engineCode` 比对，不一致时直接提示且不保存；Token 不是 JWT 或无法解码时跳过校验，由后续同步请求兜底。
- 保存成功后写 `.h3token` 并调用 `ensureGitIgnore()`，保证 `.h3token` 已在忽略列表中。

### `src/services/fileService.ts`

文件管理服务，负责本地项目文件和配置文件读写。

主要职责：

- 创建应用文件夹和表单文件夹。
- 保存表单代码文件；写入 `fields.md` 时顺带删除旧版遗留的 `fields.json`。
- `deleteStaleCustomListViewFiles()` 按 `cmax.json` 表单条目中的 `customListViewFiles` 历史清单清理自定义列表页 `.vue`：只删除清单里记录过的文件，不扫描目录中的其他 `.vue`；返回删除列表和下次同步要继续保存的清单。页面仍存在但本次未生成 vue 时保留并继续记录旧文件。
- 创建和读取“氚云代码”目录下的统一 `cmax.json`，保存时按 `version → engineCode → companyName → h3yunApiVersion → systemUserId → apps` 的顺序重建根对象；空的可选字段不写入。
- 在同步/构建时写入当前安装的插件版本号 `cmaxVersion`；`updateLastSyncTime()` 重建应用对象后会保留 `CmaxConfig` 之外的扩展字段。
- 保存和读取“氚云代码”目录下统一的 `.h3token`。
- 在“氚云代码”目录创建或更新 `.gitignore`，只追加缺失条目，不覆盖用户已有内容。
- 在“氚云代码”根目录保存 `failed-nodes(应用名称).md` 失败报告；失败列表为空时删除该应用已有的旧报告。
- 按根配置查找实际存在的应用目录（`findAppFolders()`），用于更新 Token 时统计应用数量。
- 使用既有后缀重命名应用和表单文件夹。

重要常量：

```ts
const CMAX_CONFIG_FILENAME = 'cmax.json';
const H3_TOKEN_FILENAME = '.h3token';
const GITIGNORE_FILENAME = '.gitignore';
const GITIGNORE_ENTRIES = [
  H3_TOKEN_FILENAME,
  'failed-nodes*.md',
  '.opencode/',
  '.lingma/',
  '.cursor/',
  '.windsurf/',
  '.continue/',
  '.claude/',
  '.gemini/',
  '.codex/',
  '.qwen/',
  '.qoder/',
  '.trae/',
  '.roo/',
  '.cline/',
  '.kilocode/',
  '.augment/',
  '.tabnine/',
  '.codegraph/'
];
```

后续如果需要新增默认忽略项，只需要维护 `GITIGNORE_ENTRIES`。

### 氚云接口版本分层

为兼容氚云平台接口新旧版本差异,项目在根 `cmax.json` 中维护所有应用共用的接口版本:

```json
{
  "h3yunApiVersion": "new"
}
```

取值说明:

- `new`：新版本接口,也是默认值。
- `legacy`：老版本接口。

使用规则:

- 新建工作区时默认写入 `"h3yunApiVersion": "new"`。
- 已有根级配置时,新增应用和同步均保留当前配置值,不会覆盖用户手动修改的值（包括 `legacy`）。
- 旧版 `cmax.json` 若缺少 `h3yunApiVersion` 字段,按默认值 `new` 处理,并在下次写回时补全。
- 旧项目需要使用新版工具重新构建项目结构,不会读取旧应用目录中的配置。

相关文件:

- `src/types/index.ts`：定义 `H3YunApiVersion` 和 `CmaxWorkspaceConfig.h3yunApiVersion`。
- `src/services/fileService.ts`：创建、读取和写回 `cmax.json` 时处理接口版本默认值和保留逻辑。
- `src/services/companyNameService.ts`：按需补查并写回根级企业名称 `companyName`，已有值时直接复用。
- `src/commands/buildProject.ts`：新建工作区时默认使用 `new`,已有工作区时复用根级配置。
- `src/commands/syncProject.ts`：同步时按根级 `cmax.json` 中的 `h3yunApiVersion` 设置接口版本。
- `src/ui/buildWizardForm.ts`：构建向导不再做接口版本选择，接口版本由 `buildProject.ts` 读取根 `cmax.json` 后通过 `setApiVersion()` 设置；Token 重新输入改用 `syncProject.ts` 中的原生输入框。

### `src/services/h3yunApi.ts`

氚云接口统一入口,负责按当前接口版本分发到具体实现。

主要职责:

- 维护当前接口版本,缺省为 `new`。
- 对外保持原有 `h3yunApi` 单例入口,避免命令层大面积修改 import。
- 调用 `setApiVersion()` 后,后续应用、表单、代码等请求会分发到对应版本实现；版本发生变化时同时清空新旧实现的缓存。
- 调用 `setToken()` 时同时同步到新旧两个实现,保证切换版本后认证信息可用。
- 统一暴露 `consumeLoadFormFailures()`、`consumeCodeFailures()`、`getSystemUserId()`、`getCompanyName()`、`queryFormNames()` 等版本无关能力，命令层不需要判断当前使用哪套接口。

调用关系:

```text
commands/ui
  ↓
src/services/h3yunApi.ts
  ├── legacy → src/services/h3yunApiLegacy.ts
  └── new    → src/services/h3yunApiNew.ts
```

### `src/services/h3yunApiLegacy.ts`

氚云老版本接口服务,由原 `h3yunApi.ts` 迁移而来,负责和老版本氚云接口交互。

主要职责：

- 设置和缓存全局 Token 与 `enginecode`,并在请求 Headers 中携带二者。Token 所属企业与项目配置是否一致由调用方在请求前用 `readEngineCodeFromToken()` 校验，避免用其他企业的 Token 请求出空应用/空表单。
- 获取应用信息与应用列表。`getApplicationsWithSource()` 优先调用 `/v1/functionnode/app/list`；该接口失败或返回空时回退到 `/v1/toolkit/internalmessage/list`，按站内消息中的 `appCode`/`appName` 去重提取应用（站内消息只能覆盖产生过消息的应用，仅作兜底），返回值同时带 `source` 标记列表是否完整。
- `getApplication(appCode)` 按编码取应用名称：先查应用列表，列表里没有该编码时（例如部分自定义应用只出现在站内消息中）再用 `/v1/toolkit/internalmessage/list` 按编码匹配名称；两个接口都查不到才报错。
- 按应用编码确认应用是否存在：`resolveApplication()` 先按上面的方式（应用列表优先、站内消息补齐名称）取名称；仍查不到时再用 `/v1/functionnode/children`（`parentCode=appCode`）验证，空节点视为无效（该接口对任意编码都返回成功）。返回 `resolved`（存在且有名称）、`existNoName`（存在但拿不到名称）或 `undefined`（无效或接口异常）。`undefined` 与 `existNoName` 都按失败处理，不使用本地 `cmax.json` 中的旧名称，也不使用应用编码作为文件夹名；应用名称始终以接口返回的最新名称为准。
- 获取应用下的功能节点和表单列表,应用菜单只调用一次 `children` 接口,按节点间的 `parentCode` 关系识别分组节点并还原菜单树,再按接口返回顺序深度优先展开,得到与氚云应用菜单一致的表单顺序和分组名称。`getForms()` 会按 `FORM_REQUEST_CONCURRENCY = 10` 并发请求各表单的 `LoadForm`；已登记表单请求失败或没有表单结构时记入失败，交由上层中断同步，避免把本次没取到的表单当成已删除；未同步过的报表等非表单节点直接跳过。
- 判断功能节点是否是表单。
- 获取字段设计数据。
- 获取表单自定义代码和列表设计器代码。`getFormCodes(formCode, scope)` 只请求范围内需要的接口（`all`、`formDesign` 取字段表，`all`、`code` 取前后端代码），返回值按固定键顺序构造；单个代码接口失败时用 `loadCustomCodeSafely()` / `loadListViewCodeSafely()` 记录到 `codeFailures` 并返回 `undefined`，不写默认模板，由同步层保留本地旧文件；只有远端成功返回空代码时才使用 `default-code/` 中的默认模板。列表响应中的自定义列表页会作为 `customViews` 附加到 `list-frontend.js` / `list-backend.cs` 之后，由同步与构建流程按文件名写入 `.vue` 文件；列表响应还会返回 `viewPageIds`，`getFormCodes` 将其转为 `customListViewPageIds`，并结合 `customListViewFiles` 清理历史清单中已删除页面或改名后遗留的旧 `.vue` 文件。`returnData` 结构不完整或 `viewPageId` 缺失/非法时 `viewPageIds` 为 `undefined`，不触发清理。自定义页面解析失败记为 `part: 'customList'`，不影响普通列表代码。
- 获取应用下全部自动化: `getAutomations(appCode, fieldLabelIndex)` 调用 `/Automatic/OnAction` 的 `LoadTriggersByAppCode`,一次取回该应用下所有表单的自动化。
- 获取单个表单的业务规则: `getBusinessRules(formCode)` 调用 `/Console/FormulaEventHandler/OnAction` 的 `LoadFormulaEventHandlers`,由 `businessRuleParser` 解析为 `BusinessRule[]`。
- 获取单个表单的流程设计: `getWorkflow(formCode, formName, fieldLabelMap)` 先调用同一接口的 `GetMenuInfo`（`ReturnData.IsNeedStartWF` 为 `true` 表示流程已关闭，或 `Successful=false` + “流程节点不存在”表示从未配置流程，都直接返回 `null`），确认已开启后再调用 `Init`，由 `workflowParser` 解析为 `FormWorkflow`。
- 查询企业名称: `getCompanyName()` 调用 `/Console/Systemintergration/OnAction` 的 `GetCompanyDevelopmentInfo`,返回 `ReturnData.CompanyName`,失败时返回空字符串。
- 查询 System 用户 ID: `getSystemUserId()` 调用 `/Console/Reporting/OnAction` 的 `CheckSQL`，执行 `select ObjectId from h_user where name='System'`，供“查询氚云表单名称”和 MCP SQL 查询使用；失败时返回空字符串。
- 查询表单名称: `queryFormNames(formCode, systemUserId)` 调用 `/rx-report/integrate/data-source/v1/customsql/previewSql`，按主表或子表编码查询 `H_PublishedBizObjectSchema` 的 `SchemaCode`、`ChildSchemas` 和 `DisplayName`，返回主表名称、主表编码与子表编码列表。
- 维护请求缓存与失败记录：`clearCaches()` 清空字段、表单代码、列表代码缓存及代码失败记录；`consumeLoadFormFailures()` / `consumeCodeFailures()` 取出并清空对应失败记录。
- 记录部分节点请求失败信息，供构建或同步后生成报告。

此文件聚合了多个 parser 的解析结果,是老版本氚云 API 调用的主要实现。

### `src/services/h3yunApiNew.ts`

氚云新版本接口服务。

当前该文件继承 `H3YunLegacyApiService`，并覆盖以下新版接口：

- 表单设计：`GET /v1/formdesign/load?schemaCode=...`，取 `returnData.designContent` 生成 `fields.md`
- 表单前后端代码：`POST /v1/codeeditor/loadcode`，body 为 `{ "schemaCode": "...", "type": 1 }`，取 `returnData.jsCode` / `returnData.behindCode`
- 列表前后端代码与自定义列表页：`GET /v1/view/designer/load?schemaCode=...`。`returnData[0]` 是普通列表页，取 `javascript` / `behindCode`；第 2 项起 `customViewSetting` 是 JSON 字符串，解析后优先取 `type=1`（其次 `isDefault`）的 `templates[].template`，按 `displayName(v1a2b3c).vue` 生成 Vue 单文件组件；后缀为 `v` + `viewPageId` 的 MD5 前缀，冲突时自动增加前缀长度

新版实现细节：

- 维护独立的 `newLoadFormCache`、`newCustomCodeCache`；`setToken()` 与 `clearCaches()` 会同时清空继承来的缓存和这两个新版缓存。
- 新版表单设计接口对报表、看板等非表单编码会返回 `form.designer.notExist` / `form.designer.type.failed` 或“表单不存在 / 不是正确的表单”，这些响应按“不是表单”返回给 `hasFormSchema()` 跳过，不记入失败；其他 `successful=false` 或空 `returnData` 抛 `H3YunLoadFormError`。
- 列表设计接口 `returnData` 为空表示没有列表配置，返回空代码，由 `useDefaultCodeIfEmpty()` 使用默认模板；接口明确失败时抛错。`returnData` 有多项时，第一项仍是普通列表页，后续项解析为自定义列表页 `.vue` 文件；`customViewSetting` 解析失败、结构异常时记录到 `warnings`；`customViewSetting` 非字符串、`returnData` 结构不完整或页面缺少/非法 `viewPageId` 时也会记录，并跳过该次清理。warnings 由 `loadListViewCodeSafely()` 转为 `codeFailures` 提示用户，但不阻塞普通列表代码写入。同步与构建在写入完成后按 `customListViewPageIds` 与历史清单清理旧 `.vue`。

后续确认更多新版本接口差异时，只需要在 `H3YunNewApiService` 中覆盖对应方法，不要把新版本判断散落到命令层或 parser 外层。

### `src/services/automationReport.ts`

`automation.md` 生成器，负责把解析后的自动化数据渲染成便于人工和 AI 阅读的 Markdown。

主要职责：

- 一个表单生成一份 `automation.md`，该表单下的多个自动化都写在同一个文件里，避免表单目录下文件过多。
- 文件头输出表单名称、编码、自动化数量；有自动化时再输出阅读约定。
- 每个自动化输出名称、启用状态、触发事件与说明、重复周期（定时触发）、触发字段（指定字段/任意字段）、触发条件。
- 执行动作按设计器语义呈现：先给一句摘要（如“在【X】中查找符合条件的数据并更新”），再列具体配置，包括触发节点数据（全部数据/满足条件的数据）。
- 分开输出“执行条件 / 主表筛选条件 / 子表筛选条件”和“更新时赋值 / 新增时赋值”，与设计器的独立区域对应。
- 标注动作间的“节点数据”引用，如“第 1 步「查找数据」的结果”，还原自动化的数据流。
- 子表动作以 `1.1`、`1.2` 的编号挂在父动作下，体现父子关系。
- 没有自动化的表单也会生成文件，内容只有“无”，避免残留旧内容。

### `src/services/automationSync.ts`

`automation.md` 写入器。

主要职责：

- 按表单编码从 `cmax.json` 找到对应后缀，再按后缀定位真实表单目录，避免表单改名后写错位置。
- 自动化配置直接覆盖写入，不参与代码冲突确认。
- 没有自动化的本地表单写入内容为“无”的文件，避免残留已删除的自动化。
- 接口未返回自动化记录、但本地仍存在的表单也会被清理为“无”。

### `src/services/workflowReport.ts`

`workflow.md` 生成器，负责把解析后的流程设计渲染成便于人工和 AI 阅读的 Markdown。

主要职责：

- 一个表单生成一份 `workflow.md`，该表单的流程节点与连线都写在同一个文件里。
- 文件头输出表单名称、编码、流程版本、节点数量和阅读约定，不输出同步时间。
- 全文只有两节：**流程走向**（Mermaid 流程图）与**节点一览**（补充表格）。早期版本还有流程概览、节点详情、流转条件与分支、连线清单，实测其中约 70% 内容与流程图重复，保留只会拉长篇幅，因此已移除；原文独有的信息（节点流转规则、通知发起人、处理时限）并入节点一览的「出口与通知」列。
- 流程走向用 Mermaid `flowchart TD` 表达，是正文第一节：节点形状按类型区分（圆角=开始、方框=经办、菱形=审批、斜角=抄送、双框=子流程、旗形=汇合点、六边形=结束），**节点内依次是名称、节点编码、节点类型**（名称与类型同名时只显示一次），连线标签是分支名称与流转条件。**线型与氚云设计器一致：无条件流转用实线 `-->`，带条件的流转（自定义条件与 else 条件）用虚线 `-.->`**，由 `WorkflowRule.isConditional` 决定。因为只是逐条输出连线，不做深度遍历，所以环形流程与多分支汇合都不会无限展开或重复。
- 节点内必须带节点编码（`Activity3` 这类）：设计器允许重名，实测有流程存在 3 个都叫“审批节点”的节点，图中同形无法区分；读文档的 AI 也需要编码才能在流程图与节点一览之间建立映射，不必靠名称猜。编码与名称相同时不重复输出。
- 发起节点的类型文字单独显示为“发起节点”：接口的 `FillSheet` 同时包含发起节点与中途手工节点，直接用“经办节点”会和设计器里的节点名（例如叫“发起节点”）组成看起来重复的标签。名称与类型同名时只显示一次，所以原名“发起节点”的节点只有一个标签，原名“待申请”的节点显示为“待申请 / 发起节点”。
- Mermaid 标签必须转义：`&`、`<`、`>` 转成 HTML 实体，`"` 转成 `'`，`|` 转成 `/`，换行转空格。否则公式里的 `!= ""`、`{字段} > 100` 会截断语句；节点 ID 用 `n0`、`n1` 这类短标识，不直接用节点编码，避免编码里的特殊字符破坏语法。
- 节点一览表作为走向图的补充，按流程顺序（从发起节点沿连线做广度优先）列出节点编码、名称、类型、参与人、操作与「出口与通知」；开始节点单独提到最前，连线覆盖不到的孤立节点排在最后。
- 「出口与通知」列按设计器「节点流转规则」的文案呈现：`FinishExit`、`ApproveExit`、`DisapproveExit` 的值是人数时输出“有 N 人提交/同意时进入下一节点”，是百分比（如 `100%`）时输出“有 N% 同意时进入下一节点”，是数据项名称时输出“同意条件为 … 时”；纯数字表示按人数、带 `%` 表示按百分比，同一节点的同意与不同意可以分别采用不同方式（实测常见“审批通过 100%；审批不通过 1”）。`DisapproveExitType` 同时兼容枚举名（Start/Previous/Any/Cancel）与 0～3 序号（模板接口实测返回数字，1 对应“前一个经办节点”），与 `DisapproveExitActivityCode` 一起翻译为“驳回到第一个经办节点 / 前一个经办节点 / 指定节点（附节点名称）/ 直接否决流程且不再流转”；`NotifyOriginator` 与 `AllowedTime` 分别输出“通知发起人”和“时限 N”。出口与操作按节点类型取值：审批节点取同意/不同意出口，经办与子流程节点取完成出口，开始/结束/汇合点/抄送节点不输出出口与操作，避免接口默认值（如经办节点的 `ApproveExit=100%`、结束节点的“提交”）造成误导。空值不输出，否决后节点设置缺失时明确标注接口未返回。
- 发起节点标注：开始节点的直接下游节点在名称后补「（发起节点）」，名称保留设计器原始值（实测有一个流程叫“待申请”）。**不能用 `IsFirstActivity` 判断**——实测 46 个真实流程该字段全为 false 甚至缺失，`FirstActivityCode` 也是空串，只能按 `开始 → 节点` 的连线拓扑识别（`findFirstActivityCodes`）。名称本身已是“发起节点”时不再重复追加。
- 子流程节点额外输出“目标流程表单”（`SchemaCode`）与“流转方式”（`Sync` 为真表示子流程结束后才继续，为 `null` 时说明接口未返回、无法判断）。
- 参与人按设计器“审批人”的五种来源呈现（部门、人员、角色、人员部门控件、通过函数查找）；函数参数递归展开，例如 `RECURSIVEMANAGERSOF(u(...),2)` 显示为“逐层经理函数（人员 …, 层级 2）”。
- 未开启流程的表单也会生成文件，内容只有「未开启」。

### `src/services/workflowSync.ts`

`workflow.md` 写入器。

主要职责：

- 按表单编码从 `cmax.json` 找到对应后缀，再按后缀定位真实表单目录，避免表单改名后写错位置。
- 只写本次请求成功的表单；请求失败的表单不出现在结果映射中，其本地旧文件保持不变。
- 未开启流程的本地表单写入内容为「未开启」的文件，避免残留旧内容。
- 接收字段/表单名称索引 `FieldLabelIndex`，把子流程节点引用的目标表单编码翻译成表单名称；整体同步复用自动化那一次扫描结果，`workflow` 分项同步则单独扫描一次。
- 单个表单的渲染或写盘失败会被捕获并计入跳过数，不会中断其余表单，避免留下“写了一半”的部分结果。

### `src/services/businessRuleReport.ts`

`business-rule.md` 生成器，负责把解析后的业务规则渲染成便于人工和 AI 阅读的 Markdown。

主要职责：

- 一个表单生成一份 `business-rule.md`，该表单的全部业务规则都写在同一个文件里。
- 文件头输出表单名称、编码、规则数量和阅读约定，不输出同步时间；阅读约定中列出业务规则支持的高级函数说明。
- 每条规则分别输出“数据生效时”和“数据作废时”的执行代码与设计器可读文本，并给出规则编号、规则状态（生成文件中显示为“已启用 / 已停用”）和备注；已停用的规则会额外标注不会执行。
- 代码使用 Markdown 代码块；代码中若包含连续反引号，会按最长连续反引号动态选择更长的围栏，避免提前截断。
- 没有业务规则的表单也会生成文件，内容只有“无”。

### `src/services/businessRuleSync.ts`

`business-rule.md` 写入器。

主要职责：

- 按表单编码从 `cmax.json` 找到对应后缀，再按后缀定位真实表单目录，避免表单改名后写错位置。
- 只为本次成功获取到规则的表单写文件；请求失败的表单不出现在结果映射中，其本地旧文件保持不变。
- 没有规则的本地表单写入内容为“无”的文件，避免残留旧内容。

### `src/services/fieldLabelService.ts`

字段名称索引服务，用于把氚云控件编码翻译成可读名称。

主要职责：

- 解析 `fields.md` 的表格，得到“字段编码 → 字段名称”映射，同时解析子表章节（`## 子表名称` + `子表编码：xxx`），记录子表名称。
- 扫描整个“氚云代码”目录下所有应用的 `fields.md` 与 `cmax.json`，构建全局索引：字段名称、子表名称、表单名称。自动化可以跨应用引用其他表单的字段和目标表单，因此不能只扫描当前应用。
- 维护“表单编码 → 子表编码列表”关系，供字段编码不带前缀时回退查找。
- 同一编码来自多个表单时（复制应用共用子表编码），合并时以先写入的为准并补充缺失项，避免互相覆盖。

字段名称只是展示层优化：查不到时回退显示字段编码，不影响同步结果。

### `src/services/projectReadme.ts`

“氚云代码”根目录 `README.md` 生成器。

主要职责：

- 读取根 `cmax.json`,按应用、分组、表单三级生成项目结构说明。
- 在文件顶部标注所属企业名称(`companyName`),便于打开目录即确认这批代码属于哪个客户。
- 正文固定为五部分：目录结构、核心文件说明、系统结构（应用 → 分组 → 表单）、如何更新本目录、AI 辅助资源（技能与 MCP）。
- 说明本地目录结构、`cmax.json`、`.h3token`、`.gitignore`、失败报告等文件的用途，以及每个表单目录下各文件的用途。
- 介绍本机配套的 `h3yun-dev-assistant` 开发技能与 `h3yun-sql-troubleshooter` SQL 查询 MCP（只读 `query_sql`，`projectDir` 传本目录绝对路径），说明 MCP 从同目录 `.h3token`、`cmax.json` 读取 Token、EngineCode、`systemUserId` 等认证信息。
- 按 `cmax.json` 中记录的顺序展示表单,弥补本地目录按名称排序、且不体现分组层级的问题；同一分组的表单归入同一个小节。
- 构建、整体同步、同步表单设计、同步代码完成后调用；批量同步在每个应用完成后调用。`automation`、`workflow`、`businessRule` 范围不会调用。
- 生成失败只记录警告，不影响构建或同步结果。

### `src/services/gitService.ts`

Git 操作服务，当前封装了初始化和提交逻辑。

主要职责：

- 执行 `git init`。
- `isGitAvailable()` 检测本机 Git 命令是否可用，供构建流程决定是否弹出提交确认。
- `getRepositoryState()` 比较 git 返回的仓库根与目标目录时，先用 `realpath` 展开符号链接/短路径，Windows 与 macOS 下忽略大小写，避免同一目录因路径写法不同被误判为位于其他 Git 仓库。
- 按应用目录范围执行 `git add`，并同步纳入仓库级 `.gitignore`。
- `commitPaths()` 支持一次暂存并提交多个应用目录，用于构建时批量勾选应用的场景，返回是否实际产生了提交。提交使用 `git commit -- <实际变更文件>` 限定范围：只提交本次构建的应用目录（及根 `.gitignore`、`cmax.json`、`README.md`），暂存区里其他应用或文件即使已暂存也不会被连带提交；本次路径没有变更时返回 `false`，不视为失败（空应用目录不在索引中，不会作为 pathspec 传入 commit 导致失败）。
- `initAndCommit()` 是早期的单目录提交流程，当前命令未使用；它会先调用 `ensureNoUnrelatedStagedChanges()`，发现暂存区已有其他路径时直接报错，避免误提交。
- `getRepositoryState()` 返回 `parent` 时，`initAndCommit()` / `commitPaths()` 都会抛错，提示“氚云代码”目录位于其他 Git 仓库内、为避免嵌套仓库已跳过提交；只有返回 `none` 或 `own` 时才执行 `git init` / 提交。
- `hasApplicationChanges()` 当前未被命令引用，保留用于检查单个应用目录是否存在变更。
- 捕获 Git 命令错误并返回可读错误信息。

当前实现使用 `execFile`，避免拼接 shell 命令带来的转义问题。只有“从氚云构建项目”会执行 Git 提交：批量构建结束后先检测本机是否可用 Git 命令，不可用时跳过提交确认、只提示构建结果；可用时统一询问一次，按本次勾选的应用目录范围执行 `git add`，并同步纳入根 `cmax.json`、`README.md` 和 `.gitignore`，不会暂存其他应用目录的代码。同步流程不执行任何 Git 操作。

### `src/ui/buildWizardForm.ts`

“从氚云构建项目”的两步式 Webview 向导。

主要职责：

- 第一步填写 `enginecode` 与 `h3_token`，点“查询应用”后通过 `listApps` 回调拉取应用列表。
- 列表按 `state` 区分“新应用”和“已构建”，已构建的显示本地表单数量，**默认全部不勾选**，支持全选/取消全选。
- 应用重名或数量超过 `maxMultiSelectApps`（默认 20）时，不展示多选列表，改为“填写应用编码”模式：默认为一行带序号的输入框，点“+”增行、点“−”删行；输入时用第一步查到的 `knownCodes` 即时校验（按 `normalizeCode` 去掉空白后比对），未匹配/重复标红；点击构建时校验每一行必填，列表完整时还要求编码必须命中列表。编码输入框内按 Enter 会新增下一行，便于连续录入；允许删到零行。
- 应用列表接口 `/v1/functionnode/app/list` 失败时会回退到 `/v1/toolkit/internalmessage/list`，该兜底只覆盖产生过消息的应用，因此 `getApplicationsWithSource()` 会返回 `source`，前端据 `listComplete` 决定是否用列表硬校验编码。
- 编码是否真实存在由 `h3yunApi.resolveApplication(appCode)` 判断：先查应用列表取名称（列表缺失时用站内消息补齐名称），仍查不到时再调用 `/v1/functionnode/children`（`parentCode=appCode`），返回空节点按无效编码处理。返回三种结果：`resolved`（存在且拿到名称）、`existNoName`（编码有效但拿不到名称）、`undefined`（编码无效或接口异常）。**`undefined` 与 `existNoName` 均按失败处理**，不会用应用编码充当文件夹名，也不会使用本地 `cmax.json` 中的旧名称兜底（应用在氚云上可能已改名）。构建和同步都以接口返回的最新名称为准，应用改名后 `createAppFolder()` / `syncAppFolderName()` 会重命名本地目录并更新 `cmax.json`。同步时名称接口失败只提示一次警告并保留本地名称继续，不中断同步；构建时取不到名称仍按失败处理。不会用相近编码替代用户输入的编码，构建前会记录 Webview 原始编码、应用列表编码和解析结果日志，便于核对字符是否一致。
- 第二步点“构建勾选应用”（手工模式下为“构建指定应用”）后按选定顺序调用 `run`，在同一窗口展示每个应用的状态、当前步骤和日志。结果条目放在独立的 `#resultList`，不随多选/手工模式切换而隐藏。
- 构建开始后收起第一步（`#paramSection`），只保留进度、结果和“关闭”按钮；结束后“关闭”等同于“完成”，直接进入 Git 提交确认；未开始构建时关闭则直接结束。
- 窗口关闭时把 `isCancelled` 置为 `true`，停止后续应用与当前应用剩余的表单请求；支持回到参数页重新查询。若已有构建结果，关闭窗口会在当前应用结束后按“完成”处理。
- 查询阶段的错误显示在参数区独立的提示条（`#queryError`），不依赖构建进度区。
- “📖 如何获取 enginecode 和 h3_token?”读取并展示 `assets/token-guide.html`；它与更新指南（`assets/update-guide.html`）用途不同。
- 样式沿用批量同步页面的视觉风格（各自内联 CSS），保持 VSCode 主题变量一致。
- Webview 内联脚本写在模板字符串中，正则里的反斜杠必须双写（如 `/[\\s\\u200b-\\u200d\\ufeff]+/g`）；单写 `\s` 会在模板字符串求值时变成字母 `s`，导致编码中的 `s` 被误删。构建前会同时记录输入框原文与发送后的编码，便于排查这类字符差异。

### `src/services/companyNameService.ts`

企业名称按需补查。

主要职责：

- `ensureCompanyName()` 先读根 `cmax.json` 中的 `companyName`，已有值直接返回、不发请求；只有缺失时才调用 `h3yunApi.getCompanyName()` 查询一次并写回。
- 查询失败或接口未返回名称时返回 `undefined`，不写入空值，下次构建或同步时再补查。
- 通过 `fileService.setCompanyName()` 写入，不覆盖用户手工填写的值。企业名称注册后基本不变，不要在每次构建或同步时都请求该接口。

### `src/services/appBuildService.ts`

单个应用的构建实现，构建命令与向导共用。

主要职责：

- `buildSingleApp()` 完成一个应用的完整构建：创建/复用应用目录、取表单列表、拉取表单与代码、写 `automation.md` 与 `workflow.md`（流程设计拉取失败只告警，不阻断构建），最后才写入 `cmax.json` 中的应用配置。自动化接口失败会直接抛出，不会留下“配置里有、目录没提交”的不一致；流程设计失败只告警并保留本地旧文件，表单目录和配置仍正常写入。
- 单个表单失败只回调 `warning` 并保留既有配置，不影响其他表单；应用级失败（如表单列表获取异常）直接抛出，由调用方决定是否继续。
- 应用下没有表单属于正常情况，只回调进度不记警告，因此不会被评为“部分完成”。
- 返回构建的表单数、自动化数量、流程数量、流程获取失败数和是否出现过警告，供向导展示和 Git 提交汇总；无流程表单数仅内部统计，构建日志不再输出「无流程 N 个」。

### `src/ui/syncAllAppsForm.ts`

批量同步应用选择与进度 Webview。

主要职责：

- 展示 `cmax.json` 中的应用名称和后缀,默认全部勾选。
- 提供全选、取消全选和“同步勾选应用”按钮。
- 显示每个应用的等待、同步中、完成、部分完成、失败、已取消状态及当前步骤。
- 每个应用下方显示该应用自己的信息/警告日志，并自动滚动到当前同步的应用。
- 显示总进度条和汇总结果。
- 点击同步时若其他批量任务占用了 `batchLocked`，页面内提示“已有同步任务正在进行,请等待完成后再试”，不启动本次同步。
- 正常同步完成后隐藏“同步勾选应用”，只保留“关闭”；取消或异常结束时恢复按钮。
- 面板关闭时把 `isCancelled` 置为 `true`,通知执行逻辑停止后续应用；空闲页面允许重新打开。
- 样式沿用构建向导页面的视觉风格（各自内联 CSS），保持 VSCode 主题变量一致。

### `src/ui/conflictDialog.ts`

同步冲突批量处理弹窗，以及跨文件的冲突处理状态。

主要职责：

- 统计冲突文件数量，并通过 VS Code 原生模态确认框提供“全部使用本地版本 / 全部使用远程版本 / 逐个询问”三个选项。
- 为同步流程提供冲突处理决策；关闭确认框返回 `null`，单应用同步结束，批量同步中只跳过当前应用并继续下一个。
- 通过 `ConflictSession` 记录“本次同步是否已放弃逐项确认”，供后续文件直接跳过、不再弹窗。
- 保留 `ConflictResolution` 枚举描述单文件决策；单文件差异展示由 `diffPreview.ts` 负责。

### `src/ui/diffPreview.ts`

用 VS Code 原生差异视图展示文件差异。

主要职责：

- 用 `TextDocumentContentProvider` 把本地内容和远端内容注册成临时虚拟文档（scheme 为 `h3yun-cmax-diff`），再通过 `vscode.diff` 并排打开，避免自绘 Webview 在大文件下渲染卡顿，同时获得语法高亮、概览标尺和差异跳转。
- 通过差异视图标题栏的 `使用本地版本 / 使用氚云版本 / 放弃后续确认` 命令完成决策；关闭视图等同于保留本地版本。
- 用模块级 Promise 队列串行化整个比对会话，同一时刻只保留一个待确认的差异视图，避免并发同步时互相覆盖视图或误用决策。
- 以 `window.tabGroups.onDidChangeTabs` 中差异标签页的关闭作为结算条件，不用 `onDidCloseTextDocument` 判断是否关闭（切换语言模式也会触发该事件，且官方不保证标签页关闭时一定触发）。
- 状态栏项绑定“使用本地版本”命令，作为按钮不可见或视图被拆分时的兜底出口；扩展停用时 `disposeAllDiffPreviews()` 结束所有未决会话。
- 避免同步过程直接覆盖用户本地修改。

`registerDiffPreviewSupport()` 在扩展激活时调用，负责注册虚拟文档 provider、三个决策命令和标签页监听。标题栏按钮由 `package.json` 的 `contributes.menus.editor/title` 提供，条件为 `resourceScheme == h3yun-cmax-diff`，新增或重命名按钮时需同步修改 `package.json`。

差异视图标题格式为 `表单名 / 文件名 (+N / -N)`；大文件触发行频次估算且两侧仅顺序不同时，标题回退显示“内容有差异”，避免出现 `+0 / -0`。状态栏项显示文件名与变化量，悬停可查看本地和氚云的行数。虚拟文档内容保存在内存中，会话结束或文档关闭时清理。

关于「放弃后续确认」：它不是只处理当前文件，而是让本次同步从当前文件起，剩余差异全部保留本地版本且不再打开差异视图。用户之后重新执行同步，即可在批量弹窗中统一选择“全部使用本地版本”或“全部使用远程版本”。

### `src/ui/updateGuide.ts`

“氚云代码重大更新使用指南”页面。

主要职责：

- 读取并展示 `assets/update-guide.html`，用 `enableScripts: false` 的 Webview 打开，页面只读；读取失败时提示错误。
- `promptForUpdateGuide(message)` 以原生模态警告框提示，并提供“查看更新指南”按钮；用户点击后调用 `openUpdateGuide()`。
- 触发场景：同步时缺少可用的 `.h3token`（可能仍在使用旧版目录方案）；查询表单名称时发现应用不在“氚云代码”目录下或缺少 `.h3token`。

### `src/ui/panelIcon.ts`

统一返回 Webview 标签页图标（`assets/icon.png`）。通过 `__dirname` 的上级目录定位资源；图标不存在时返回 `undefined`，面板仍可正常打开。

### `src/ui/gitCommitPrompt.ts`

早期的 Git 提交信息输入 Webview，包含输入框、提交/取消按钮和 Enter/Esc 处理。当前同步流程不提交 Git，构建流程使用原生提交确认与固定提交信息，因此该模块目前未被引用，保留作为历史实现。

### `src/providers/h3yunFrontendApiProvider.ts`

表单与列表前端 API 的补全和悬浮提示。

主要职责：

- 只对 `**/{form,list}-frontend.js` 生效，按文件名区分表单 / 列表；输入 `.` 时触发补全，悬浮时按上下文返回 API 说明。
- 表单支持 `$.`、`$.SmartForm.`、`$.SmartForm.ResponseContext.`、`this.` 以及 `this.控件`、`that.控件`、`parent.控件` 后的控件实例 API。
- 列表支持 `$.` 与 `$.ListView.`。
- 静态数据表分别维护表单控件、SmartForm、ResponseContext、ListView、公共根 API 和表单根 API；补全项带参数占位模板与开发文档链接。
- 只影响编辑器提示，不写入任何声明文件。

### `src/providers/h3yunBackendApiProvider.ts`

表单与列表后端 API 的补全提示。

主要职责：

- 只对 `**/{form,list}-backend.cs` 生效；输入 `.` 或 `H`/`h` 时触发。
- 维护 `H3` 命名空间树、类 / 枚举 / 构造函数 / 静态成员 / 实例成员和枚举值数据，`new H3...` 只提示可构造的公开类型。
- 支持 `this.Engine.`、已声明变量（包括 `var` 初始化的表达式）和连续成员访问的类型推断，按类型返回对应成员。
- 提示只影响编辑器，不修改业务代码。

### `src/utils/diffUtils.ts`

差异检测工具。

主要职责：

- 判断本地文件和远端内容是否存在差异。
- 生成用于展示的差异报告。
- 比较前统一把 `\r\n`、`\r` 归一化为 `\n`，避免只有换行符不同的文件被误判为代码改动。
- 计算变化行数时先去掉公共前后缀；剩余局部行数乘积超过 `MAX_DP_CELLS = 4_000_000` 时改用行频次估算。估算结果可能不是严格 LCS，仅用于展示改动规模。LCS 长度只保留两行滚动数组，内存占用与较短一侧的行数成正比，避免大文件建完整二维表。

### `src/utils/dateUtils.ts`

日期时间格式化工具。

主要职责：

- 把氚云接口返回的 .NET JSON 日期 `/Date(1794284420000)/` 转成 `yyyy-MM-dd HH:mm:ss`。
- 兼容 `/Date(毫秒+0800)/`、ISO 字符串、毫秒时间戳和 `Date` 实例。
- 无法识别的值返回 `undefined`，由调用方决定是否展示该行。

`.NET` 的 `/Date(...)` 中毫秒始终是 UTC 毫秒，末尾的时区偏移只是随行信息，不参与换算；输出按运行环境本地时区展示。

### `src/utils/folderUtils.ts`

文件夹命名工具。

主要职责：

- 定义工作目录常量 `CODE_FOLDER_NAME = '氚云代码'`，`getCodeFolderPath()` 在打开的就是该目录时直接返回，否则拼接工作区下的子目录。
- 清理文件夹名称中的非法字符，空名称回退为“未命名”。
- 判断文件夹是否存在、创建文件夹、列出子文件夹。
- 根据应用或表单编码生成稳定后缀,并在冲突时增加 MD5 前缀长度。
- 拼接包含后缀的文件夹名。

应用和表单文件夹分别使用 `a`、`f` 类型前缀加编码 MD5 前缀生成稳定后缀。默认哈希部分为 6 位,发生冲突时逐步增加长度,并通过 `cmax.json` 维护后缀和氚云编码之间的映射关系。自定义列表页 `.vue` 文件使用 `v` 前缀加 `viewPageId` 的 MD5 前缀，完整映射记录在表单条目的 `customListViewFiles` 中。已有配置中的旧后缀继续保留。

### `src/utils/httpUtils.ts`

HTTP 请求工具。

主要职责：

- 封装 GET 请求与 POST 请求，默认超时 30 秒；按 URL 协议自动选择 `http` 或 `https`。
- 返回状态码、响应头和原始响应体，不在这里判断业务成功与否。
- `parseJsonResponse()` 统一解析 JSON，解析失败时给出可读错误。

### `src/utils/promiseUtils.ts`

并发控制工具。

主要职责：

- `mapWithConcurrency(items, concurrency, mapper)` 按固定并发数处理数组，保持结果顺序与输入一致。
- 表单结构、表单代码、流程设计等批量请求都通过它限制并发，避免表单较多的应用瞬间压垮氚云接口。

### `src/utils/tokenUtils.ts`

Token 辅助工具。

主要职责：

- `readEngineCodeFromToken()`：解码 h3_token（JWT）负载中的 `enginecode`，用于构建和同步前比对 Token 所属企业与 `cmax.json` 中的 engineCode 是否一致。
- 只解析负载、不校验签名；非 JWT 或解析失败时返回 `undefined`，由接口结果决定 Token 是否有效，不额外阻塞流程。

### `src/types/index.ts`

共享类型定义。

主要类型：

- `H3Application`：氚云应用信息。
- `H3Form`：氚云表单信息。
- `H3FormField`：表单字段信息。
- `CmaxConfig`：根 `cmax.json` 中的应用配置结构。
- `CmaxWorkspaceConfig`：根 `cmax.json` 的统一工作区配置结构,根级包含 `engineCode`、`companyName`、`h3yunApiVersion`、`systemUserId`。
- `CmaxFormEntry`：表单配置条目,包含表单编码、名称、可选的分组名称 `groupPath`，以及可选的自定义列表页文件清单 `customListViewFiles`（`viewPageId` → 本地文件名）。
- `FileContentMap`：一个表单下各代码文件的内容映射；键为文件名，除固定文件外允许自定义列表页的 `.vue` 文件。
- `FormCodesResult`：一次表单代码拉取的结果，包含待写入/覆盖的 `files`、`customListViewPageIds`（来自列表响应中出现的自定义列表页 `viewPageIds`）和 `customListViewFiles`（本次成功生成的 `viewPageId` → 文件名映射）；老版接口、列表代码未获取或列表响应结构不完整时为 `undefined`。
- `SyncScope`：同步范围,取值为 `all`、`formDesign`、`code`、`automation`、`workflow`、`businessRule`,用于分项同步时限定拉取与写入的文件。
- `BusinessRule`、`FormBusinessRules`：业务规则的解析结果结构,字段含义见各类型注释。
- `FormWorkflow`、`WorkflowActivity`、`WorkflowParticipant`、`WorkflowRule`：流程设计的解析结果结构，参与人与流转条件均按设计器语义建模，字段含义见各类型注释。
- `Automation`、`AutomationAction`、`AutomationCondition`、`AutomationFieldMapping`、`FormAutomations`：自动化配置的解析结果结构,字段含义见各类型注释。

### `src/parsers/`

解析氚云接口响应的目录。各 parser 尽量只负责响应结构解析和数据清洗，不直接进行文件写入或 UI 操作。

主要文件：

- `appListParser.ts`：解析应用列表响应，支持应用节点列表和站内消息列表两种来源；编码统一去空白后按 `appCode` 去重，名称缺失时回退为编码。`parseApplication()` 按编码匹配应用时同样忽略空白字符。
- `functionNodeChildrenParser.ts`：解析功能节点子节点响应。
- `functionNodeTypes.ts`：定义功能节点相关类型。
- `sheetDesignerParser.ts`：解析表单设计器响应，判断节点是否包含表单结构，并提取字段信息。字段表按“主表 + 若干子表”输出，子表章节带子表编码和数据库表名，并合并主表 / 子表系统字段；布局类控件（`FormGridView` 由子表章节处理，`FormLayout`、`FormGroupTitle`、`FormDescription`、`FormTab` 等）不输出为字段。备注列解析选项、选项来源、公式、计算规则、统计与汇总条件、目标表单与中间表、关联填充、数据联动、数据范围限定、隐藏条件、元数据表、人员部门系统表关联等配置；隐藏条件和数据范围限定去掉公式开头的 `$.fn.` 前缀。
- `customCodeParser.ts`：解析表单自定义代码响应。
- `listViewDesignerParser.ts`：解析列表设计器代码响应。老版本取 `ReturnData.ListViewSetting`；新版取 `returnData[0]` 作为普通列表页，并从第 2 项起的 `customViewSetting` 中提取 Vue 模板，生成自定义列表页文件名；同时返回第 2 项起的全部有效 `viewPageIds`（含未生成 vue 的页面），供同步与构建清理旧文件。`customViewSetting` 解析失败或结构异常、`customViewSetting` 非字符串、`returnData` 结构不完整或页面缺少/非法 `viewPageId` 时会记录到 `warnings`；坏分组/坏模板项会跳过并提示，不影响同一配置中的有效模板。`returnData` 为空、非数组、含非对象项或任一项 `viewPageId` 缺失/非法时 `viewPageIds` 返回 `undefined`，不触发清理。
- `automationParser.ts`：解析自动化列表响应，把触发类型、条件、执行动作翻译成可读结构，并解析字段赋值与消息内容中的字段占位符；条件组内 AND、组间 OR。
- `businessRuleParser.ts`：解析业务规则响应，把 `FormulaEventHandlers` 转换为 `BusinessRule[]`，空值与缺失字段统一归一。
- `workflowParser.ts`：解析流程设计响应，把 `WorkflowTemplate` 转换为 `FormWorkflow`；参与人表达式按 `+` 拆分后递归解析字段引用、固定人员/部门与 `MANAGEROF`、`RECURSIVEMANAGERSOF`、`SEARCHROLE`、`MANAGERBYLEVEL` 等函数；`WorkflowTemplate=null` 视为未开启流程。另提供 `isWorkflowDisabled` 判断 `GetMenuInfo` 的 `IsNeedStartWF`（兼容 `returnData`/`isNeedStartWF` 两种大小写）、`isWorkflowNeverStarted` 识别“从未配置过流程”的 `Successful=false` + “流程节点不存在”响应、`getWorkflowMenuInfoError` 校验其余 `Successful` 明确失败，以及只在 `IsRule`/`IsActivity` 显式为假时才剔除连线的过滤规则。

### `src/constants/concurrency.ts`

批量请求并发常量。

- `FORM_REQUEST_CONCURRENCY = 10`：表单结构、表单代码、列表代码等按表单请求的并发上限。
- `BUSINESS_RULE_REQUEST_BATCH_SIZE = 10`：业务规则按表单分批请求，每批最多同时发起 10 个请求，一批完成后再发下一批。

### `assets/`

扩展内置的静态资源与说明页面。

- `icon.png`：插件图标，同时用作 Webview 标签页图标。
- `token-guide.html`：构建向导中“如何获取 enginecode 和 h3_token?”打开的说明页面。
- `update-guide.html`：旧版目录方案 / 缺少 `.h3token` 时提示查看的“氚云代码重大更新使用指南”。

### `default-code/`

默认代码模板目录。

当氚云远端某类代码为空时，`h3yunApiLegacy.ts` 会读取这里的模板作为本地生成文件内容（新版服务继承该实现）。

文件说明：

- `form-frontend.js`：表单前端默认代码。
- `form-backend.cs`：表单后端默认代码。
- `list-frontend.js`：列表前端默认代码。
- `list-backend.cs`：列表后端默认代码。

后端模板中可使用 `{SchemaCode}` 占位符，生成时会替换为表单编码。

## 本地生成的氚云项目结构

用户执行构建后，插件会在当前工作区下创建“氚云代码”目录，并在其下创建应用目录。典型结构如下：

```text
氚云代码/
├── README.md                    # 自动生成的项目结构说明
├── .gitignore
├── .h3token
├── cmax.json
├── failed-nodes(应用名称).md
├── 应用名称(a1a2b3c)/
│   ├── 表单A(f1a2b3c)/
│   │   ├── fields.md
│   │   ├── form-frontend.js
│   │   ├── form-backend.cs
│   │   ├── list-frontend.js
│   │   ├── list-backend.cs
│   │   ├── 自定义列表页(视图ID).vue
│   │   ├── automation.md
│   │   ├── workflow.md
│   │   └── business-rule.md
│   └── 表单B(f4d5e6f)/
│       ├── fields.md
│       ├── form-frontend.js
│       ├── form-backend.cs
│       ├── list-frontend.js
│       ├── list-backend.cs
│       ├── automation.md
│       ├── workflow.md
│       └── business-rule.md
└── 其他应用/
```

说明：

- 应用目录后缀默认形如 `a1a2b3c`,由 `a` 加应用编码 MD5 的前 6 位组成。
- 表单目录后缀默认形如 `f1a2b3c`,由 `f` 加表单编码 MD5 的前 6 位组成。
- 发生冲突时依次使用 MD5 前 7 位、前 8 位等更长前缀,直到生成唯一后缀。
- 根目录 `cmax.json` 按 `version`、`engineCode`、`companyName`、`h3yunApiVersion`、`systemUserId`、`apps` 顺序记录配置;其中 `apps` 的 key 即应用目录后缀,应用对象记录应用编码、应用名称、同步时间、CMax 插件版本号、表单编码和表单名称,不再重复保存 `appSuffix`。应用目录下不再保存独立的 `cmax.json`。
- 表单条目可带 `groupPath` 字符串,记录该表单在氚云应用菜单中的分组名称;没有该字段表示表单直接位于应用顶层。`forms` 中条目的书写顺序即氚云应用菜单顺序。旧配置中的数组形式会在读取时自动转换为字符串,多级数组用 `" / "` 连接。
- 表单条目可带 `customListViewFiles` 对象,记录已同步的自定义列表页文件（`viewPageId` → 本地文件名）；同步和构建只删除该清单中记录过且已失效的 `.vue`，不会扫描或误删用户自建 `.vue`。
- 本地目录只保留“应用 → 表单”两层,氚云分组不生成目录;根目录 `README.md` 负责呈现完整的三级结构。
- `automation.md` 可由构建、整体同步或同步自动化生成,一个表单的多个自动化记录在同一个文件里,不按自动化数量拆分文件。
- `workflow.md` 可由构建、整体同步或同步流程设计生成,一个表单的流程节点、参与人与流转条件记录在同一个文件里。
- `business-rule.md` 只由“同步业务规则”生成,一个表单的全部业务规则记录在同一个文件里。业务规则仅老版本氚云支持,新版氚云已禁用,因此构建和整体同步不会生成该文件。
- 根目录 `README.md` 由 `projectReadme.ts` 自动生成,构建、整体同步、同步表单设计或同步代码后重写;同步自动化、同步流程设计与同步业务规则不会重写。构建时随本次构建文件提交,同步时保留为待系统统一管理的文件变更。“从氚云批量同步”会在每个应用同步完成后重写。生成失败只记录警告,不影响构建或同步结果。
- “氚云代码”目录下的 `.h3token` 保存本地 Token，不应提交到 Git。
- “氚云代码”目录下的 `.gitignore` 由插件自动创建或更新，只追加缺失条目。
- `failed-nodes(应用名称).md` 记录构建或同步中无法读取的节点结构,并由根目录 `.gitignore` 中的 `failed-nodes*.md` 忽略。每次处理对应应用时会先删除旧报告,只有本次失败时才重新生成；报表等 `LoadForm` 响应不包含有效表单结构的非表单节点会直接跳过,不会写入失败报告。
- 应用改名后，插件会先清理旧应用名称对应的失败报告，再按新名称生成或清理。
- 写入 `fields.md` 时会顺带删除旧版本遗留的 `fields.json`。
- 表单同步失败时保留既有 `cmax.json` 映射；本次有表单同步失败时，不会删除任何本地旧表单目录。

## 自动化配置的接口与数据结构

自动化同步使用氚云设计器接口：

```text
POST /Automatic/OnAction
Content-Type: application/x-www-form-urlencoded
Body: PostData={"ActionName":"LoadTriggersByAppCode","AppCode":"<应用编码>"}
```

该接口一次返回整个应用下的自动化，按表单分组：

```text
ReturnData.Triggers[]           每个元素是一个表单
  ├── SchemaCode                表单编码
  ├── SchemaDisplayName         表单名称
  └── TriggerModels[]           该表单下的自动化
        ├── ObjectId
        ├── DisplayName         自动化名称
        ├── State               是否启用
        ├── ExcuteType          触发类型
        ├── Condition           触发条件
        ├── Action[]            执行动作
        └── ModifiedTime        最后修改时间,格式为 `/Date(毫秒)/`
```

解析时需要注意的几处结构：

- `ModifiedTime`：接口返回的是 .NET JSON 日期 `/Date(1794284420000)/`（JSON 文本里写作 `\/Date(...)\/`），毫秒为 UTC 时间戳。直接用 `String()` 输出会得到不可读的原始形式，必须经 `src/utils/dateUtils.ts` 的 `formatDateTime()` 转成 `yyyy-MM-dd HH:mm:ss` 本地时间再写入 Markdown。
- `ExcuteType`：`111` 数据生效时、`112` 数据更新时、`113` 数据失效时、`114` 数据生效或更新时、`100` 定时触发、`401` 自定义触发、`60` 日期字段触发、`10` 数据发生变化时。
- `Condition.Expression`：二维数组，外层是条件组、内层是条件，**组间为 OR、组内为 AND**。条件节点字段为 `PropertyName`、`Operator`、`ValueType`、`Value`；渲染时 `ValueType=Fixed` 输出 `固定值：值`，`ValueType=PropertyName` 输出 `字段：字段名称（字段编码）`。
- `Condition.Schedule.Value`：定时触发配置，`Frequency`（0 仅一次、1 每天、2 每周、3 每月、4 每年、5 自定义）、`Repeat`（每周为星期 1-7，每月为日期、`-1` 表示每月最后一天，每年为 `月-日`）、`Time`、`TriggerEndTime`、`SkipHolidays`；自定义周期还包含 `CustomFrequency` 和 `CustomFrequencyUnit`（0 天、1 周、2 月）。
- `Condition.UpdatedFiled.Value`：数据更新时触发的限定字段列表，元素可能是字段编码、子表编码或“子表编码.字段编码”。有值时对应页面的“指定字段”，为空时对应“任意字段”；仅 `112` 数据更新时、`114` 数据生效或更新时输出触发字段。
- `Condition.ButtonTrigger`：自定义按钮触发配置，`TriggerButtonName` 是按钮名称，`ButtonFrom` 区分表单/列表来源。
- `Condition.DateFieldTrigger`：日期字段触发配置，`PropertyName` 是“指定日期”字段；`TriggerStartTime.Day` 小于 0 表示“按指定日期之前”，大于 0 表示“按指定日期之后”，等于 0 表示“按指定日期当天”，`Hour`/`Minute` 是具体触发时间；`RepeatCycle` 是重复周期（0 仅触发一次、1 每天、2 每周、3 每月、4 每年）；`SkipHolidays` 表示是否跳过法定节假日。
- `CustomBizObjectSchema.CustomPropertySchemas`：自定义触发的自动化参数，`Name` 是参数编码、`DisplayName` 是参数名称、`FormControlType` 决定参数类型（1 文本、2 长文本、3 日期、4 数字、8 是/否、11 人员多选、12 人员单选、13 部门单选、14 部门多选、15 附件、301 关联表单、302 关联表单多选）；`IsDevMode` 表示开发者模式；`Code` 是开发者模式下配置的自动化编码。
- `Action[].PluginCode`：`insertdata` 新增数据、`updatedata` 更新数据、`removedata` 删除数据、`querydata` 查找数据、`notification` 发送消息通知、`robotnotification` 钉钉群消息、`sms`、`email` 等。
- 目标表单的取法**按动作类型不同而不同**：
  - `querydata`：`RequestMapping.TargetSchemaConfigs[0].TargetSchemaCode`，其 `TargetChildSchemaCode` 与主表编码不同时表示针对子表。
  - 其余数据类动作：`RequestMapping.TargetSchemaValue`，形如 `[应用编码, 目标表单编码, 目标子表或主表编码]`。
  - **`Action.SchemaCode` 是动作所在（源）表单，不是目标表单**。用错会导致不同表单的相同字段编码张冠李戴。
- 字段赋值：新增用 `InsertFieldMappings`、更新用 `UpdateFieldMappings`，两者对应设计器中两个独立页签，**不可合并**。元素为 `{ TargetField, ValueSetType, SourceType, SourceField }`，其中 `SourceType` 才是取值方式：`1` 字段、`2` 公式计算、`3` 固定值、`4` 自定义业务对象字段。`Extension.AssociationPropertyName` 是关联字段的关联属性。
- 动作自定义名称在 `Action.DisplayName`；子表动作范围在 `Action.OnlyCreateChildren`、`OnlyUpdateChildren`、`OnlyRemoveChildren`，仅在动作目标确实是子表时输出。
- 查找动作的关联条件在 `RequestMapping.TargetSchemaConfigs[].JoinOns`，元素包含 `SourcePropertyName` 和 `TargetPropertyName`。
- 以下字段属于内部/派生信息，当前不写入 `automation.md`：`Action.DataSetType`（由触发类型推导）、`Action.ResponseMapping`、`Action.ParentConditionV2`、各类 `SchemaCodeAlias`/`RelatedSchemaCodeAliases`、`PluginAction`、`TriggerTypeList`/`ExcuteTypeList`。
- 字段引用格式：`表单编码@序号.字段编码`，子表引用会出现多级形式 `表单编码@1.子表编码@1.字段编码`，统一取最后两段（所属编码、字段编码）解析。
- 动作筛选条件分四处：动作自身的执行条件用 `Action.Condition`，子表动作用 `RequestMapping.ChildCondition`，主表动作用 `RequestMapping.ParentCondition`，查找动作用 `RequestMapping.Condition.Expression`，结构与触发条件相同。`Action.Condition` 有值时页面的“触发节点数据”为“满足条件的数据”，为空时为“全部数据”。
- **节点数据引用**：某动作的 `SourceId` 指向同一自动化中前面某个动作的 `ObjectId` 时，表示使用该动作的结果（设计器中的“可使用的查找数据的执行节点数据”）。这是自动化的数据流，必须还原，否则看不出数据从哪来。
- `RequestMapping.State`：**新增数据方式**，`0` 暂存草稿、`1` 新增生效数据、`2` 发起流程。该值由用户在动作的齿轮菜单中显式选择，属于真实配置；但它只对“新增”分支有意义，因此只在新增数据动作、或更新动作开启了“无可更新数据时新增”时才需要输出。
- `RequestMapping.IsInsert`：更新数据时“无可更新数据时新增”，开启后才有上面的新增分支。
- `Action.DataSetType`：取数数据集版本（`1` 最新数据、`2` 变更前数据 …）。实测**完全由触发类型推导**（`113` 数据失效时为 `2`，其余为 `1`），页面上没有对应配置项，因此不输出，避免把推导值当成用户配置。
- `RequestMapping.SortBys`、`Limit`、`IgnoreOverLimit`：查找结果的排序、数量上限，以及超限时是取前 N 条继续还是停止。
- 消息通知的 `Title`、`Content`、`Receivers` 中会内嵌 `{表单编码@1.字段编码}` 占位符，需要替换成字段名称才可读。
- 子动作在 `Action[].ChildrenTriggerAction`，与父动作结构相同，需要递归解析。

## 业务规则的接口与数据结构

业务规则同步使用氚云设计器接口（仅老版本氚云支持，新版氚云已禁用）：

```text
POST /Console/FormulaEventHandler/OnAction
Content-Type: application/x-www-form-urlencoded
Headers: EngineCode: <企业引擎编码>, SchemaCode: <表单编码>
Body: PostData={"ActionName":"LoadFormulaEventHandlers","SchemaCode":"<表单编码>"}
```

该接口按表单返回，单个表单一次请求：

```text
ReturnData.
  ├── IsSuccess
  └── FormulaEventHandlers[]
        ├── RuleNo          规则编号，可能重复，不代表执行顺序
        ├── SubmitCode      数据生效时执行的代码
        ├── SubmitText      数据生效时的可读文本（可能为 null）
        ├── RollbackCode    数据作废时执行的代码（可为空）
        ├── RollbackText    数据作废时的可读文本（可能为 null）
        ├── Description     用户填写的规则备注
        └── RuleStatus      规则状态：0 已启用，3 已停用（生成文件时转换为文字）
```

- `SubmitCode` / `RollbackCode` 使用 `{表单编码.字段编码}` 引用表单和字段；`SubmitText` / `RollbackText` 使用名称，二者可互相对照。
- 数据生效时按规则列表从上到下执行；数据作废时从下到上执行；编辑并重新提交数据时，先执行数据作废（从下到上），再执行数据生效（从上到下）。
- 接口中的 `RuleNo` 可能重复（同一表单出现多个相同编号），不能作为执行顺序或唯一键；渲染时以数组顺序编号为“第 N 条”。
- 单个表单请求失败时同步不会中断；该表单不写入 `business-rule.md`，本地旧文件保留，并在结果提示中列出失败表单。

业务规则支持的高级函数（与设计器「函数列表 → 高级函数」一致）：

| 函数 | 说明 |
| --- | --- |
| `INSERT` | 向目标表单新增数据 |
| `UPDATE` | 更新目标表单中符合条件的数据 |
| `UPSERT` | 先查找目标表单数据，存在则更新，不存在则新增 |
| `DELETE` | 删除目标表单中符合条件的数据 |
| `ADDFILE` | 向目标表单附件控件添加文件（`TRUE` 覆盖写入，`FALSE` 追加写入）；目标表单只能是当前表单中关联表单控件对应的表单 |
| `REMOVEFILE` | 移除目标表单附件控件中与当前表单指定附件相同的文件；目标表单只能是当前表单中关联表单控件对应的表单 |

生成 `business-rule.md` 时会在文件头输出上述函数说明。

## 流程设计的接口与数据结构

流程设计同步使用氚云流程设计器接口：

```text
POST /Console/WorkflowDesigner/OnAction
Content-Type: application/x-www-form-urlencoded
Body: PostData={"ActionName":"GetMenuInfo","WorkflowCode":"<表单编码>","time":<毫秒时间戳>}
Body: PostData={"ActionName":"Init","WorkflowCode":"<表单编码>","time":<毫秒时间戳>}
```

单个表单需要两次请求：先 `GetMenuInfo` 确认流程是否开启，已开启才继续请求 `Init`。流程模板位于 `ReturnData.Data.WorkflowTemplate`：

```text
ReturnData.Data
  ├── WorkflowCode
  ├── SchemaCode
  ├── ClauseName
  └── WorkflowTemplate            从未开启流程时为 null；已关闭流程仍返回旧模板
        ├── WorkflowName          流程名称
        ├── WorkflowVersion       流程版本
        ├── Description           流程说明
        ├── SchemaCode            表单编码
        ├── StartActivityCode     开始节点编码
        ├── EndActivityCode       结束节点编码
        ├── StartActivity         开始节点对象
        ├── EndActivity           结束节点对象
        ├── Activities[]          流程节点
        │     ├── ActivityCode    节点编码，如 Activity3
        │     ├── DisplayName     节点名称
        │     ├── ToolTipText     节点类型标识（Start/End/FillSheet/Approve/Connection/SubInstance/Circulate）
        │     ├── ActivityType    节点类型数值（0 开始、1 结束、2 汇合点、3 经办、4 审批、9 子流程、25 抄送）
        │     ├── Participants    参与人表达式
        │     ├── ApproveExit / DisapproveExit / FinishExit   同意/不同意/完成出口条件（人数、百分比或数据项名称）
        │     ├── DisapproveExitType / DisapproveExitActivityCode  不同意后的去向（Start/Previous/Any/Cancel）与指定节点编码
        │     ├── AllowedTime     处理时限
        │     └── Actions[]       启用的操作（`Name`、`IsActive`）
        └── Rules[]               连线（流转规则）
              ├── Id
              ├── DisplayName     连线名称/分支名称
              ├── PreActivityCode 起始节点编码
              ├── PostActivityCode 目标节点编码
              ├── Formula         流转条件公式
              ├── FormulaText     条件可读文本
              ├── Exclusive       是否为“使用 else 条件”
              ├── FixedPoint      是否固定流转
              └── IsSpecialRule   是否特殊规则
```

解析时需要注意的几处结构：

- 流程是否开启**不能**只看 `Init` 的 `WorkflowTemplate`：在设计器点“关闭流程”后，该接口仍会返回关闭前的完整模板（节点、连线都在），只是 `ObjectId` 会变。唯一可靠的判断是同一接口的 `GetMenuInfo` → `ReturnData.IsNeedStartWF`，为 `true` 表示流程已关闭。`getWorkflow()` 会先查这一步，再决定是否请求 `Init`。
- `GetMenuInfo` 的结构兼容与失败校验：字段名可能是 `ReturnData` 或小写 `returnData`、`IsNeedStartWF` 或 `isNeedStartWF`，只认一种大小写会让关闭检测静默失效。`Successful`/`successful` 显式为假时**不能一律抛错**：从未配置过流程的表单会返回 `Successful=false` + `ErrorMessage="流程节点不存在"`，`ReturnData` 为空对象，这是正常业务语义，由 `isWorkflowNeverStarted` 识别并按“无流程”处理。只有其余明确失败（如“用户未登陆!”、Token 过期）才抛错，由上层保留本地旧文件，不能拿过期的 `ReturnData` 下“已关闭”结论。这三点分别由 `isWorkflowDisabled`、`isWorkflowNeverStarted` 与 `getWorkflowMenuInfoError` 处理。
- `WorkflowTemplate=null`：这种响应按“无流程”处理，写入内容只有「未开启」的 `workflow.md`。字段缺失、空对象、数组或字符串都表示响应结构异常，必须抛错让上层保留本地旧文件，不能静默覆盖。
- `Successful`：可能是 boolean、`0/1` 或 `"true"/"false"`，`undefined` 不能当作失败，否则成功的无该字段响应会被误判。
- 节点类型优先取 `ToolTipText`，它比 `ActivityType` 稳定；两者都识别不出时依次按 `IsEnd`、`IsApproveActivity` 兜底为结束/审批，其余按经办节点处理。已实测对照：`Start`=0、`End`=1、`Connection`=2、`FillSheet`=3、`Approve`=4、`SubInstance`=9、`Circulate`=25。
- `StartActivity` / `EndActivity` 是模板上的独立节点对象，通常已包含在 `Activities` 中；只有编码非空且未被覆盖时才补入列表，避免出现空节点。`ActivityCode` 为空的节点项会被剔除，避免节点数量虚增；若过滤后没有任何可用节点编码，则抛错而不是写「未开启」。
- `Rules[]` 需要过滤掉 `IsActivity=true` 或 `IsRule=false` 的条目，它们不是连线。注意 `IsRule` **缺失不等于 false**：只在字段显式为假时才剔除，否则某版接口不返回该字段会把整份连线过滤为空，生成“有节点、零连线”的文档。
- 布尔字段（`IsRule`、`IsActivity`、`Exclusive`、`FixedPoint` 等）可能返回 boolean、数字 `0/1` 或字符串，必须显式判断；`Boolean("0")` 会得到 `true`。
- `Exclusive=true` 且 `Formula` 为空表示设计器的“使用 else 条件”，即不满足同级其它条件时进入，文档中标注为 `else 分支`；它不代表“排他”。自定义条件的公式保存在 `Formula`。
- 判断“是否分流”要看该节点的流出连线数量，而不是“有多少条连线带条件”：设计器允许一条带条件、另一条完全无条件地并联出去，只按条件判断会把无条件出口漏掉。
- 子流程节点（`ToolTipText=SubInstance`）用 `SchemaCode` 指向目标流程表单编码，`Sync` 表示是否等子流程结束后才继续。目标表单编码在其它节点上取空串；`Sync` 在其它节点上取 `false`，在子流程节点上若接口未返回则记为 `null`，渲染为“接口未返回，无法判断是否等待子流程结束”，避免对未知状态做出确定性断言。
- 参与人 `Participants` 以 `+` 表示并集，但函数参数里也可能出现 `+`，需按括号深度和引号状态拆分。`{字段编码}` 为人员部门控件引用，解析时用本地 `fields.md` 翻译成字段名称；`u(...)` 为人员、`d(...)` 为部门、`o(...)` 为组织、`r(...)` 为角色；`MANAGEROF`、`RECURSIVEMANAGERSOF`、`SEARCHROLE`、`MANAGERBYLEVEL` 等函数递归展开参数后拼成“函数名（参数，参数）”的可读文本。

## 打包与发布

常用脚本定义在 `package.json`：

```bash
npm run compile
npm run watch
npm run package
npm run lint
```

脚本说明：

- `npm run compile`：使用 Webpack 生产模式编译插件。
- `npm run watch`：使用 Webpack 开发模式监听编译。
- `npm run package`：使用 `vsce package` 生成 VSIX。
- `npm run lint`：运行 ESLint 检查源码。

`.vscodeignore` 控制 VSIX 打包时排除的文件。开发文档、源码、构建配置、依赖目录和本地包文件应尽量排除，避免 VSIX 体积过大或包含不必要信息。

## 开发注意事项

- 修改命令入口时，先检查 `src/extension.ts` 和 `package.json` 中的命令贡献点是否一致。
- 修改构建流程时，重点检查 `buildProject.ts`、`appBuildService.ts`、`fileService.ts` 和 `h3yunApi.ts`。
- 修改同步流程时，重点检查 `syncProject.ts`、`diffUtils.ts`、`conflictDialog.ts` 和 `diffPreview.ts`。
- 修改氚云接口字段时，优先调整 `src/parsers/` 下对应 parser，不要把响应解析逻辑散落到命令处理器中。
- 修改氚云接口版本差异时,优先在 `h3yunApiLegacy.ts` 或 `h3yunApiNew.ts` 中调整具体实现,通过 `h3yunApi.ts` 统一分发。
- 修改表单或列表的前端 / 后端 API 提示时，直接维护 `src/providers/h3yunFrontendApiProvider.ts` 或 `h3yunBackendApiProvider.ts` 中的静态 API 表；提示只按文件名生效，不要修改生成的项目文件。
- 修改本地项目结构时，需要同步调整 `CmaxConfig` 类型、`fileService.ts` 读写逻辑和同步流程。
- 修改 `cmax.json` 结构、字段顺序或表单排序方式时,同步检查 `projectReadme.ts` 生成的项目结构说明是否需要调整。
- 修改更新指南、Token 获取指南时，更新 `assets/update-guide.html`、`assets/token-guide.html`；两者用途不同，不要混用。
- 修改批量同步时，保持 `syncAllApps.ts` 中的批次互斥锁语义：页面空闲可重开，只有真正开始同步后才占用锁，任务结束（包括异常）必须在 `finally` 中释放。
- 修改批量同步或耗时较长的同步流程时,确保新增的 `await` 前后仍有 `throwIfCancelled()` 检查点,避免关闭 Webview 后继续发起请求。
- 修改 Git 提交逻辑时，注意不能创建嵌套仓库：目标目录位于其他仓库内时直接提示，不要执行 `git init`；提交范围用实际变更路径限定，避免带上暂存区其他文件。
- 新增需要忽略的本地文件或目录时，维护 `fileService.ts` 中的 `GITIGNORE_ENTRIES`。
- 每次提交前建议至少运行 `npm run compile`；功能完成后按项目规范执行 `npm run package`。

## 常见扩展点

- 新增氚云接口：先在 `h3yunApi.ts` 门面中添加方法,再在 `h3yunApiLegacy.ts` 和 `h3yunApiNew.ts` 中实现对应版本逻辑,并在 `src/parsers/` 中新增或复用 parser。
- 新增生成文件：扩展 `FileContentMap`，调整 `h3yunApi.ts` 的获取逻辑和 `fileService.ts` 的保存逻辑；同步范围需要新增 `SyncScope` 分支与对应的写入器。
- 新增同步冲突策略：调整 `syncProject.ts` 的冲突处理流程，并扩展 `conflictDialog.ts` 或 `diffPreview.ts`。
- 新增默认忽略项：调整 `fileService.ts` 中的 `GITIGNORE_ENTRIES`。
- 新增命令：在 `package.json` 的 `contributes.commands` 中声明，并在 `src/extension.ts` 中注册；涉及右键菜单时同步修改 `contributes.menus`。
- 新增批量操作页面：参考 `src/commands/syncAllApps.ts` 与 `src/ui/syncAllAppsForm.ts` 的模式，通过回调把进度写入 Webview，并在页面关闭时取消后续任务。
- 新增前端或后端 API 提示：在 `src/providers/` 对应的静态 API 表或命名空间树中追加条目，填写参数模板与说明；不需要生成声明文件。
