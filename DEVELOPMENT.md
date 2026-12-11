# H3Yun CMax 开发手册

本文档面向插件维护者和二次开发者，用于说明项目目录结构、核心流程和关键代码文件职责。本文档仅用于开发协作，不需要随 VSIX 插件包发布。

## 项目概览

H3Yun CMax 是一个 VSCode 插件，用于从氚云平台拉取应用、表单、字段和自定义代码到本地目录，并提供后续同步、冲突处理和 Git 初始化提交能力。

插件主要提供以下命令：

- `h3yun-cmax.buildProject`：从氚云构建本地项目。填写 engineCode 和 Token 后可查询企业下的全部应用，勾选多个应用后批量构建；应用重名或数量超过 20 个时自动改为填写应用编码。
- `h3yun-cmax.syncProject`：从氚云同步已有本地项目，同步表单设计、代码与自动化。
- `h3yun-cmax.syncAllApps`：打开批量同步 Webview，勾选多个应用后逐个执行完整同步。
- `h3yun-cmax.syncFormDesign`：分项同步，仅同步表单设计（`fields.md`）。
- `h3yun-cmax.syncCode`：分项同步，仅同步表单与列表的前后端代码。
- `h3yun-cmax.syncAutomation`：分项同步，仅同步自动化配置（`automation.md`）。
- `h3yun-cmax.syncBusinessRule`：分项同步，仅同步业务规则（`business-rule.md`）。业务规则仅老版本氚云支持，新版氚云已禁用，因此不包含在“从氚云构建”和“从氚云同步”中。
- `h3yun-cmax.updateProjectToken`：更新“氚云代码”目录共用的 Token。
- `h3yun-cmax.queryFormName`：根据表单或子表编码查询所属表单名称。

其中 `h3yun-cmax.syncFormDesign`、`h3yun-cmax.syncCode`、`h3yun-cmax.syncAutomation`、`h3yun-cmax.syncBusinessRule` 四项通过 `contributes.submenus` 组合为“从氚云分项同步”子菜单，在资源管理器选中文件夹时可用（右键菜单与命令面板均会显示）。`h3yun-cmax.syncAllApps` 在右键菜单和命令面板中均可用，右键菜单显示为“从氚云批量同步”。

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
│   ├── ui/                 # Webview、冲突弹窗、差异预览等 UI 逻辑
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

- 注册 `从氚云构建项目` 命令。
- 注册 `从氚云同步` 命令。
- 注册 `从氚云批量同步` 命令,打开批量同步 Webview。
- 注册 `从氚云分项同步` 子菜单下的 `同步表单设计`、`同步代码`、`同步自动化`、`同步业务规则` 命令,分别以 `formDesign`、`code`、`automation`、`businessRule` 范围调用同一个同步处理器。
- 将命令订阅加入 VSCode 扩展上下文。
- 捕获命令执行异常并通过 VSCode 消息提示用户。

### 从氚云构建项目

主文件：`src/commands/buildProject.ts`（单应用构建逻辑在 `src/services/appBuildService.ts`，界面在 `src/ui/buildWizardForm.ts`）

构建是两步式向导，不再逐个输入应用编码：

1. 第一步填写企业引擎编码 `enginecode` 与 `h3_token`，点“查询应用”。
2. `listApps` 回调调用 `h3yunApi.getApplications()` 拉取企业下全部应用，按 `cmax.json` 已有配置标记为“新应用”或“已构建（附带表单数）”。多选列表中**默认全部不勾选**，由用户逐个勾选，避免误同步整个企业的应用。
3. 向导判断展示哪种选择方式：**应用名称有重名**（`forceManualOnDuplicate`，默认开启）或**应用数量超过 `maxMultiSelectApps`**（默认 20）时，不展示多选列表，改为让用户逐行填写应用编码——因为重名时无法靠名称区分应用，应用过多时多选容易勾错且一次构建量过大；只有两者都不满足时才展示多选列表，列表**默认全部不勾选**。
4. 第二步勾选应用或填写编码后点“构建勾选应用”（手工模式下按钮为“构建指定应用”），所有目标应用按列表/填写顺序逐个串行构建。手工模式为“每行一个编码”的输入框（带序号、可增删行），编码会与第一步查询到的应用列表即时比对（忽略空格和换行），未匹配或重复的行标红提示；**每一行都必须填写**，否则提示第几行为空。结果展示区独立于选择区，两种模式都能看到每个应用的进度和日志；构建开始后第一步会自动收起，只保留进度和“关闭”按钮。
5. 每个应用复用 `buildSingleApp()`：创建/复用应用目录 → 获取表单列表 → 拉取表单与代码 → 写自动化 → 更新根 `cmax.json` 中该应用的配置。
6. 全部结束后重写根 `README.md`、保存 `.h3token` 与 `.gitignore`，并询问是否统一提交一次 Git（提交信息形如 `添加A、B应用`，通过 `gitService.commitPaths()` 一次暂存多个应用目录）。

单个应用内的流程要点：

- 创建应用目录、表单目录，后缀分别为 `a`/`f` 加编码 MD5 前缀，冲突时逐步加长。
- 按应用菜单顺序写入表单映射，并记录分组名称 `groupPath`。
- 已知表单的 `LoadForm` 失败会中断该应用的构建，不把“这次没取到”的表单当成已删除。
- 单个表单处理失败只记录警告，并保留既有表单配置；该应用标记为“部分完成”，仍会出现在 Git 提交中。
- Token 失效时停止整批构建，保留已完成的应用结果。
- `systemUserId` 在本次构建中查询一次后供所有应用复用；`companyName` 由 `ensureCompanyName()` 按需补查。

构建命令如果发现当前工作区就是“氚云代码”目录且已有根配置,会从根 `cmax.json` 和 `.h3token` 预填根级共享的企业引擎编码与 Token,并把 enginecode 设为只读。Token 保持可编辑;Token 验证失败时向导不关闭,用户可替换 Token 后重新查询。一个“氚云代码”工作区只使用一个根级企业引擎编码。若根配置缺少 `systemUserId`，本次构建会查询一次并写入。

企业名称 `companyName` 由 `src/services/companyNameService.ts` 的 `ensureCompanyName()` 统一维护,构建和同步开始时各调用一次:根 `cmax.json` 已有该字段时直接复用,不发请求;为空时才调用 `POST /Console/Systemintergration/OnAction`（`ActionName: GetCompanyDevelopmentInfo`）查询一次并写入。企业名称注册后基本不变,不要改成每次构建/同步都请求。接口失败或未返回名称时保持缺失,下次再补查;手工填写的值不会被覆盖。

构建命令是本插件最重要的入口之一。涉及文件夹创建、API 调用、代码写入、配置生成和 Git 初始化。

### 从氚云同步项目（含分项同步）

主文件：`src/commands/syncProject.ts`

“从氚云同步”与“从氚云分项同步”下的四个子项共用同一个处理器：子项对应的命令入口 `syncFormDesign`、`syncCode`、`syncAutomation`、`syncBusinessRule` 只是分别以 `formDesign`、`code`、`automation`、`businessRule` 调用 `handleSyncProject`，命令注册见 `src/extension.ts`。

“从氚云批量同步”（`src/commands/syncAllApps.ts` + `src/ui/syncAllAppsForm.ts`）复用同一个 `handleSyncProject`，通过第三个参数传入 `codeFolderPath`、`appSuffix`、`isCancelled` 和进度回调：Webview 勾选应用后逐个串行调用，应用内部仍使用原有并发控制；Webview 关闭后 `isCancelled` 变为 `true`，同步在下一个 `throwIfCancelled()` 检查点抛出 `SyncCancelledError` 并停止后续应用。只有 Webview 关闭或取消 Token/引擎编码等批次共享前置条件才会中止整个批次；关闭冲突对话框等应用内取消只把当前应用标记为已取消并继续下一个应用。批量模式不显示右下角进度通知，进度和应用级提示通过回调写回 Webview；Token/引擎编码输入和冲突选择仍使用 VS Code 原生界面。

`handleSyncProject(uri?, scope?, options?)` 的 `scope` 参数控制本次同步范围：`all`（默认，表单设计、代码与自动化）、`formDesign`（仅 `fields.md`）、`code`（仅 4 个前后端代码文件）、`automation`（仅 `automation.md`）、`businessRule`（仅 `business-rule.md`）。右键菜单“从氚云同步”传默认值，“从氚云分项同步”下的子项分别传 `formDesign`、`code`、`automation`、`businessRule`；各范围共用同一套流程，只在拉取和写入文件时按范围过滤，范围外的本地文件不会被读取或覆盖。`options` 用于批量同步和外部取消，见上文“从氚云批量同步”说明。

整体同步的自动化配置通过独立接口获取,直接覆盖各表单目录下的 `automation.md`,不参与代码文件冲突确认。业务规则仅老版本氚云支持,新版氚云已禁用,因此只存在于 `businessRule` 分项范围,`all` 范围不处理它。同步流程不再按应用单独弹出 Git commit 信息或自动提交,因为整个“氚云代码”目录由系统统一管理 Git；只有“从氚云构建”继续保留构建提交确认。

`automation` 范围在主流程前置步骤之后、`getForms()` **之前**插入一个独立分支并直接返回。原因：

- 写 `automation.md` 用不到表单列表和表单结构；`getForms()` 会为应用下每个表单各发一次 LoadForm 请求（并发 `FORM_REQUEST_CONCURRENCY = 10`），表单多的应用会瞬间产生几十个并发请求。
- 自动化数据由 `LoadTriggersByAppCode` 一次返回整个应用，因此同步自动化除了前置的应用信息请求外不再发其他请求，**完全不发 LoadForm**。

改动这一部分时不要把 automation 分支移回 `getForms()` 之后，否则同步自动化会重新产生大量无谓的并发请求。

`businessRule` 范围同样在 `getForms()` 之前插入独立分支并直接返回。业务规则接口 `/Console/FormulaEventHandler/OnAction` 按表单返回，请求参数只需要表单编码，因此该分支直接遍历 `cmax.json` 中当前应用的表单映射，为每个本地已同步表单请求一次，不拉取表单列表，也不发 LoadForm。请求按批发送：每批最多 10 个并发（`BUSINESS_RULE_REQUEST_BATCH_SIZE`），一批全部完成后才发下一批，避免表单较多的应用瞬间压垮接口。业务规则仅老版本氚云支持；新版氚云已禁用该功能，故不纳入构建与整体同步。单个表单请求失败不会中断本次同步：失败表单不写入 `business-rule.md`，其本地旧文件保持原样，并在结果提示中列出失败表单。Token 失效时重新输入后只重试失败的表单。

范围还决定是否处理“应用下表单增减”（`handlesStructure = scope !== 'code' && scope !== 'automation' && scope !== 'businessRule'`）：

- `all`、`formDesign`：按最新表单列表新建表单目录、重命名改名表单目录、清理已删除表单目录，并把最新表单列表写回 `cmax.json`。
- `code`、`automation`、`businessRule`：只处理本地已有表单目录。氚云侧新增的表单、以及 `cmax.json` 有记录但本地目录已不存在的表单都跳过并计入“跳过”数量；不重命名、不删除任何目录。

`automation` 范围在该分支内拉取应用下全部自动化后，直接按表单写入 `automation.md`，不涉及字段表与代码的拉取和冲突检测。

核心流程：

1. 从右键菜单传入的文件夹或当前编辑器推断应用目录；批量同步则直接从 `cmax.json` 中的应用后缀定位目录。
2. 检查“氚云代码”目录下是否存在根 `cmax.json`,并从应用目录后缀定位当前应用配置。
3. 读取根 `cmax.json` 中的共享配置和当前应用配置,并根据根级 `h3yunApiVersion` 选择氚云接口版本。
4. 根级 `engineCode` 缺失时提示用户补充并写回根 `cmax.json`;Token 缺失或失效时提示用户重新输入。
5. 拉取氚云最新应用名和表单列表（`automation`、`businessRule` 范围跳过表单列表）。表单列表来自一次 `children` 接口调用,按节点之间的 `parentCode` 关系还原菜单树,再按接口返回顺序深度优先展开,每条表单记录其分组名称 `groupPath`。
6. 同步应用文件夹名；处理结构的范围还会同步表单文件夹名。
7. 整体同步先调用自动化接口确认远端自动化配置可用；自动化请求失败时在写入表单文件前终止本次同步，避免形成部分同步结果。分项 `automation` 仍在获取表单列表前单独调用该接口。`businessRule` 不获取表单列表，直接按本地已有表单目录逐批请求业务规则。
8. 按 `scope` 获取远端表单设计或代码（`getFormCodes`），不请求范围外的接口；返回值按固定键顺序构造。
9. 检测本次范围内本地文件与远端文件是否存在差异。
10. 出现冲突时提供批量处理或差异预览。
11. 写入用户确认后的远端内容。
12. 整体同步在远端没有表单时仍处理自动化配置，然后清理本地旧表单目录和其中的 `automation.md`；处理结构的其他范围会清理已删除表单目录，并更新根 `cmax.json` 中当前应用的同步时间和表单结构；`code`、`businessRule` 范围只刷新同步时间，表单映射保持原样。
13. 保存节点获取失败报告。
14. 根据最新 `cmax.json` 重写“氚云代码”根目录的 `README.md`；`automation`、`businessRule` 分支在获取表单列表前已返回，不会重写该文件。
15. 同步完成后保留整个“氚云代码”目录的文件变更,不按应用弹出 commit 信息或自动提交,由系统统一执行 Git 管理。

同步命令需要特别注意本地修改保护，不能无提示覆盖用户本地编辑。

## 关键代码文件说明

### `src/commands/syncAllApps.ts`

“从氚云批量同步”命令入口。

主要职责：

- 从右键目录或当前工作区定位“氚云代码”目录。
- 读取根 `cmax.json` 中的应用列表并交给 Webview。
- 按用户勾选顺序串行调用 `handleSyncProject(undefined, 'all', options)`。
- 把每个应用的进度、信息和警告通过回调写回 Webview。
- Webview 关闭后通过 `isCancelled` 停止后续应用。

### `src/services/fileService.ts`

文件管理服务，负责本地项目文件和配置文件读写。

主要职责：

- 创建应用文件夹和表单文件夹。
- 保存表单代码文件。
- 创建和读取“氚云代码”目录下的统一 `cmax.json`。
- 保存和读取“氚云代码”目录下统一的 `.h3token`。
- 在“氚云代码”目录创建或更新 `.gitignore`。
- 在“氚云代码”根目录保存 `failed-nodes(应用名称).md` 失败报告。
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
- 调用 `setApiVersion()` 后,后续应用、表单、代码等请求会分发到对应版本实现。
- 调用 `setToken()` 时同时同步到新旧两个实现,保证切换版本后认证信息可用。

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

- 设置和缓存全局 Token 与 `enginecode`,并在请求 Headers 中携带二者。
- 获取应用信息与应用列表。`getApplicationsWithSource()` 优先调用 `/v1/functionnode/app/list`；该接口失败或返回空时回退到 `/v1/toolkit/internalmessage/list`，按站内消息中的 `appCode`/`appName` 去重提取应用（站内消息只能覆盖产生过消息的应用，仅作兜底），返回值同时带 `source` 标记列表是否完整。
- 按应用编码确认应用是否存在：`resolveApplication()` 先查应用列表取名称；列表里没有时再用 `/v1/functionnode/children`（`parentCode=appCode`）验证。返回 `resolved`（存在且有名称）、`existNoName`（存在但拿不到名称）或 `undefined`（无效）。`existNoName` 由调用方按失败处理，不使用应用编码作为文件夹名。
- 获取应用下的功能节点和表单列表,应用菜单只调用一次 `children` 接口,按节点间的 `parentCode` 关系识别分组节点并还原菜单树,再按接口返回顺序深度优先展开,得到与氚云应用菜单一致的表单顺序和分组名称。
- 判断功能节点是否是表单。
- 获取字段设计数据。
- 获取表单自定义代码。
- 获取列表设计器代码。
- 按同步范围获取内容: `getFormCodes(formCode, scope)` 只请求范围内需要的接口,`getFormAllCodes()` 等价于 `scope = 'all'`。
- 获取应用下全部自动化: `getAutomations(appCode, fieldLabelIndex)` 调用 `/Automatic/OnAction` 的 `LoadTriggersByAppCode`,一次取回该应用下所有表单的自动化。
- 获取单个表单的业务规则: `getBusinessRules(formCode)` 调用 `/Console/FormulaEventHandler/OnAction` 的 `LoadFormulaEventHandlers`,由 `businessRuleParser` 解析为 `BusinessRule[]`。
- 查询企业名称: `getCompanyName()` 调用 `/Console/Systemintergration/OnAction` 的 `GetCompanyDevelopmentInfo`,返回 `ReturnData.CompanyName`,失败时返回空字符串。
- 在远端代码为空时使用 `default-code/` 中的默认模板。
- 记录部分节点请求失败信息，供构建或同步后生成报告。

此文件聚合了多个 parser 的解析结果,是老版本氚云 API 调用的主要实现。

### `src/services/h3yunApiNew.ts`

氚云新版本接口服务。

当前该文件继承 `H3YunLegacyApiService`，并覆盖以下新版接口：

- 表单设计：`GET /v1/formdesign/load?schemaCode=...`，取 `returnData.designContent` 生成 `fields.md`
- 表单前后端代码：`POST /v1/codeeditor/loadcode`，body 为 `{ "schemaCode": "...", "type": 1 }`，取 `returnData.jsCode` / `returnData.behindCode`
- 列表前后端代码：`GET /v1/view/designer/load?schemaCode=...`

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

### `src/services/businessRuleReport.ts`

`business-rule.md` 生成器，负责把解析后的业务规则渲染成便于人工和 AI 阅读的 Markdown。

主要职责：

- 一个表单生成一份 `business-rule.md`，该表单的全部业务规则都写在同一个文件里。
- 文件头输出表单名称、编码、规则数量和阅读约定，不输出同步时间。
- 每条规则分别输出“数据生效时”和“数据作废时”的执行代码与设计器可读文本，并给出规则编号、规则状态（生成文件中显示为“已启用 / 已停用”）和备注；已停用的规则会额外标注不会执行。
- 代码使用 Markdown 代码块；代码中若包含三个连续反引号，会自动改用四个反引号作为围栏。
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
- 说明本地目录结构、`cmax.json`、`.h3token` 等核心文件的用途。
- 按 `cmax.json` 中记录的顺序展示表单,弥补本地目录按名称排序、且不体现分组层级的问题。
- 构建和同步完成后调用,重写 `README.md`。

### `src/services/gitService.ts`

Git 操作服务，当前封装了初始化和提交逻辑。

主要职责：

- 执行 `git init`。
- 按应用目录范围执行 `git add`，并同步纳入仓库级 `.gitignore`。
- 执行 `git commit -m <message>`。
- `commitPaths()` 支持一次暂存并提交多个应用目录，用于构建时批量勾选应用的场景。
- 捕获 Git 命令错误并返回可读错误信息。

当前实现使用 `execFile`，避免拼接 shell 命令带来的转义问题。只有“从氚云构建项目”会执行 Git 提交：批量构建结束后统一询问一次，按本次勾选的应用目录范围执行 `git add`，并同步纳入根 `cmax.json`、`README.md` 和 `.gitignore`，不会暂存其他应用目录的代码。同步流程不执行任何 Git 操作。

### `src/ui/buildWizardForm.ts`

“从氚云构建项目”的两步式 Webview 向导。

主要职责：

- 第一步填写 `enginecode` 与 `h3_token`，点“查询应用”后通过 `listApps` 回调拉取应用列表。
- 列表按 `state` 区分“新应用”和“已构建”，已构建的显示本地表单数量，**默认全部不勾选**，支持全选/取消全选。
- 应用重名或数量超过 `maxMultiSelectApps`（默认 20）时，不展示多选列表，改为“填写应用编码”模式：默认为一行带序号的输入框，点“+”增行、点“−”删行；输入时用第一步查到的 `knownCodes` 即时校验（按 `normalizeCode` 去掉空白后比对），未匹配/重复标红；点击构建时校验每一行必填，列表完整时还要求编码必须命中列表。
- 应用列表接口 `/v1/functionnode/app/list` 失败时会回退到 `/v1/toolkit/internalmessage/list`，该兜底只覆盖产生过消息的应用，因此 `getApplicationsWithSource()` 会返回 `source`，前端据 `listComplete` 决定是否用列表硬校验编码。
- 编码是否真实存在由 `h3yunApi.resolveApplication(appCode)` 判断：先查应用列表取名称，列表里没有时再调用 `/v1/functionnode/children`（`parentCode=appCode`）。返回三种结果：`resolved`（存在且拿到名称）、`existNoName`（编码有效但拿不到名称）、`undefined`（编码无效）。**`existNoName` 按失败处理**，不会用应用编码充当文件夹名，避免污染本地项目结构。
- 第二步点“构建勾选应用”（手工模式下为“构建指定应用”）后按选定顺序调用 `run`，在同一窗口展示每个应用的状态、当前步骤和日志。结果条目放在独立的 `#resultList`，不随多选/手工模式切换而隐藏。
- 构建开始后收起第一步（`#paramSection`），只保留进度、结果和“关闭”按钮；“关闭”在构建结束后等同于“完成”，直接进入 Git 提交确认。
- 窗口关闭时把 `isCancelled` 置为 `true`，停止后续应用与当前应用剩余的表单请求；支持回到参数页重新查询。
- 查询阶段的错误显示在参数区独立的提示条（`#queryError`），不依赖构建进度区。
- 样式沿用批量同步页面的视觉风格（各自内联 CSS），保持 VSCode 主题变量一致。

### `src/services/companyNameService.ts`

企业名称按需补查。

主要职责：

- `ensureCompanyName()` 先读根 `cmax.json` 中的 `companyName`，已有值直接返回、不发请求；只有缺失时才调用 `h3yunApi.getCompanyName()` 查询一次并写回。
- 查询失败或接口未返回名称时返回 `undefined`，不写入空值，下次构建或同步时再补查。
- 通过 `fileService.setCompanyName()` 写入，不覆盖用户手工填写的值。企业名称注册后基本不变，不要在每次构建或同步时都请求该接口。

### `src/services/appBuildService.ts`

单个应用的构建实现，构建命令与向导共用。

主要职责：

- `buildSingleApp()` 完成一个应用的完整构建：创建/复用应用目录、取表单列表、拉取表单与代码、写 `automation.md`，最后才写入 `cmax.json` 中的应用配置（自动化失败不会留下“配置里有、目录没提交”的不一致）。
- 单个表单失败只回调 `warning` 并保留既有配置，不影响其他表单；应用级失败（如表单列表获取异常）直接抛出，由调用方决定是否继续。
- 应用下没有表单属于正常情况，只回调进度不记警告，因此不会被评为“部分完成”。
- 返回构建的表单数、自动化数量和是否出现过警告，供向导展示和 Git 提交汇总。

### `src/ui/syncAllAppsForm.ts`

批量同步应用选择与进度 Webview。

主要职责：

- 展示 `cmax.json` 中的应用名称和后缀,默认全部勾选。
- 提供全选、取消全选和“同步勾选应用”按钮。
- 显示每个应用的等待、同步中、完成、部分完成、失败、已取消状态及当前步骤。
- 每个应用下方显示该应用自己的信息/警告日志，并自动滚动到当前同步的应用。
- 显示总进度条和汇总结果。
- 正常同步完成后隐藏“同步勾选应用”，只保留“关闭”；取消或异常结束时恢复按钮。
- 面板关闭时把 `isCancelled` 置为 `true`,通知执行逻辑停止后续应用。
- 样式沿用构建向导页面的视觉风格（各自内联 CSS），保持 VSCode 主题变量一致。

### `src/ui/conflictDialog.ts`

同步冲突批量处理弹窗，以及跨文件的冲突处理状态。

主要职责：

- 展示冲突文件列表。
- 让用户选择批量使用本地、批量使用远端或逐个处理。
- 为同步流程提供冲突处理决策。
- 通过 `ConflictSession` 记录“本次同步是否已放弃逐项确认”，供后续文件直接跳过、不再弹窗。

### `src/ui/diffPreview.ts`

文件差异预览界面。

主要职责：

- 展示本地内容和远端内容的差异。
- 让用户选择使用本地版本、使用远端版本或放弃确认。
- 避免同步过程直接覆盖用户本地修改。

关于「放弃确认」：它不是只处理当前文件，而是让本次同步从当前文件起，剩余差异全部保留本地版本且不再弹窗。用户之后重新执行同步，即可在批量弹窗中统一选择“全部使用本地版本”或“全部使用远程版本”。

### `src/utils/diffUtils.ts`

差异检测工具。

主要职责：

- 判断本地文件和远端内容是否存在差异。
- 生成用于展示的差异报告。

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

- 判断文件夹是否存在。
- 创建文件夹。
- 根据应用或表单编码生成稳定后缀,并在冲突时增加 MD5 前缀长度。
- 拼接包含后缀的文件夹名。

应用和表单文件夹分别使用 `a`、`f` 类型前缀加编码 MD5 前缀生成稳定后缀。默认哈希部分为 6 位,发生冲突时逐步增加长度,并通过 `cmax.json` 维护后缀和氚云编码之间的映射关系。已有配置中的旧后缀继续保留。

### `src/utils/httpUtils.ts`

HTTP 请求工具。

主要职责：

- 封装 GET 请求。
- 封装 POST 请求。
- 解析 JSON 响应。

### `src/types/index.ts`

共享类型定义。

主要类型：

- `H3Application`：氚云应用信息。
- `H3Form`：氚云表单信息。
- `H3FormField`：表单字段信息。
- `CmaxConfig`：根 `cmax.json` 中的应用配置结构。
- `CmaxWorkspaceConfig`：根 `cmax.json` 的统一工作区配置结构,根级包含 `engineCode`、`companyName`、`h3yunApiVersion`、`systemUserId`。
- `CmaxFormEntry`：表单配置条目,包含表单编码、名称和可选的分组名称 `groupPath`。
- `FileContentMap`：一个表单下各代码文件的内容映射。
- `SyncScope`：同步范围,取值为 `all`、`formDesign`、`code`、`automation`、`businessRule`,用于分项同步时限定拉取与写入的文件。
- `BusinessRule`、`FormBusinessRules`：业务规则的解析结果结构,字段含义见各类型注释。
- `Automation`、`AutomationAction`、`AutomationCondition`、`AutomationFieldMapping`、`FormAutomations`：自动化配置的解析结果结构,字段含义见各类型注释。

### `src/parsers/`

解析氚云接口响应的目录。各 parser 尽量只负责响应结构解析和数据清洗，不直接进行文件写入或 UI 操作。

主要文件：

- `appListParser.ts`：解析应用列表响应，支持应用节点列表和站内消息列表两种来源，并根据应用编码找到目标应用。
- `functionNodeChildrenParser.ts`：解析功能节点子节点响应。
- `functionNodeTypes.ts`：定义功能节点相关类型。
- `sheetDesignerParser.ts`：解析表单设计器响应，判断节点是否包含表单结构，并提取字段信息。
- `customCodeParser.ts`：解析表单自定义代码响应。
- `listViewDesignerParser.ts`：解析列表设计器代码响应。
- `automationParser.ts`：解析自动化列表响应，把触发类型、条件、执行动作翻译成可读结构，并解析字段赋值与消息内容中的字段占位符。
- `businessRuleParser.ts`：解析业务规则响应，把 `FormulaEventHandlers` 转换为 `BusinessRule[]`，空值与缺失字段统一归一。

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
│   │   ├── automation.md
│   │   └── business-rule.md
│   └── 表单B(f4d5e6f)/
│       ├── fields.md
│       ├── form-frontend.js
│       ├── form-backend.cs
│       ├── list-frontend.js
│       ├── list-backend.cs
│       ├── automation.md
│       └── business-rule.md
└── 其他应用/
```

说明：

- 应用目录后缀默认形如 `a1a2b3c`,由 `a` 加应用编码 MD5 的前 6 位组成。
- 表单目录后缀默认形如 `f1a2b3c`,由 `f` 加表单编码 MD5 的前 6 位组成。
- 发生冲突时依次使用 MD5 前 7 位、前 8 位等更长前缀,直到生成唯一后缀。
- 根目录 `cmax.json` 按 `version`、`engineCode`、`companyName`、`h3yunApiVersion`、`systemUserId`、`apps` 顺序记录配置;其中 `apps` 的 key 即应用目录后缀,应用对象记录应用编码、应用名称、同步时间、CMax 插件版本号、表单编码和表单名称,不再重复保存 `appSuffix`。应用目录下不再保存独立的 `cmax.json`。
- 表单条目可带 `groupPath` 字符串,记录该表单在氚云应用菜单中的分组名称;没有该字段表示表单直接位于应用顶层。`forms` 中条目的书写顺序即氚云应用菜单顺序。旧配置中的数组形式会在读取时自动转换为字符串,多级数组用 `" / "` 连接。
- 本地目录只保留“应用 → 表单”两层,氚云分组不生成目录;根目录 `README.md` 负责呈现完整的三级结构。
- `automation.md` 可由构建、整体同步或同步自动化生成,一个表单的多个自动化记录在同一个文件里,不按自动化数量拆分文件。
- `business-rule.md` 只由“同步业务规则”生成,一个表单的全部业务规则记录在同一个文件里。业务规则仅老版本氚云支持,新版氚云已禁用,因此构建和整体同步不会生成该文件。
- 根目录 `README.md` 由 `projectReadme.ts` 自动生成,构建或同步后重写;构建时随本次构建文件提交,同步时保留为待系统统一管理的文件变更。“从氚云批量同步”会在每个应用同步完成后重写。
- “氚云代码”目录下的 `.h3token` 保存本地 Token，不应提交到 Git。
- “氚云代码”目录下的 `.gitignore` 由插件自动创建或更新。
- `failed-nodes(应用名称).md` 记录本次构建或同步中无法读取的节点,并由根目录 `.gitignore` 中的 `failed-nodes*.md` 忽略。
- 报表等 `LoadForm` 响应不包含有效表单结构的非表单节点会直接跳过,不会写入失败报告。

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
- 修改构建流程时，重点检查 `buildProject.ts`、`fileService.ts` 和 `h3yunApi.ts`。
- 修改同步流程时，重点检查 `syncProject.ts`、`diffUtils.ts`、`conflictDialog.ts` 和 `diffPreview.ts`。
- 修改氚云接口字段时，优先调整 `src/parsers/` 下对应 parser，不要把响应解析逻辑散落到命令处理器中。
- 修改氚云接口版本差异时,优先在 `h3yunApiLegacy.ts` 或 `h3yunApiNew.ts` 中调整具体实现,通过 `h3yunApi.ts` 统一分发。
- 修改本地项目结构时，需要同步调整 `CmaxConfig` 类型、`fileService.ts` 读写逻辑和同步流程。
- 修改 `cmax.json` 结构或表单排序方式时,同步检查 `projectReadme.ts` 生成的项目结构说明是否需要调整。
- 修改批量同步或耗时较长的同步流程时,确保新增的 `await` 前后仍有 `throwIfCancelled()` 检查点,避免关闭 Webview 后继续发起请求。
- 新增需要忽略的本地文件或目录时，维护 `fileService.ts` 中的 `GITIGNORE_ENTRIES`。
- 每次提交前建议至少运行 `npm run compile`。

## 常见扩展点

- 新增氚云接口：先在 `h3yunApi.ts` 门面中添加方法,再在 `h3yunApiLegacy.ts` 和 `h3yunApiNew.ts` 中实现对应版本逻辑,并在 `src/parsers/` 中新增或复用 parser。
- 新增生成文件：扩展 `FileContentMap`，调整 `h3yunApi.ts` 的获取逻辑和 `fileService.ts` 的保存逻辑。
- 新增同步冲突策略：调整 `syncProject.ts` 的冲突处理流程，并扩展 `conflictDialog.ts` 或 `diffPreview.ts`。
- 新增默认忽略项：调整 `fileService.ts` 中的 `GITIGNORE_ENTRIES`。
- 新增命令：在 `package.json` 的 `contributes.commands` 中声明，并在 `src/extension.ts` 中注册。
- 新增批量操作页面：参考 `src/commands/syncAllApps.ts` 与 `src/ui/syncAllAppsForm.ts` 的模式，通过回调把进度写入 Webview，并在页面关闭时取消后续任务。
