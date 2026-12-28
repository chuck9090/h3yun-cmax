import * as path from 'path';
import { CmaxFormEntry, CmaxWorkspaceConfig } from '../types';
import { buildFolderName } from '../utils/folderUtils';
import { fileService } from './fileService';

export const PROJECT_README_FILENAME = 'README.md';

/**
 * 拼接表单在 README 中的展示行
 */
function renderFormLine(entry: CmaxFormEntry, suffix: string): string {
  const formName = entry.formName || '未命名表单';
  return `- 表单：${formName} —— 目录：\`${buildFolderName(formName, suffix)}\`，编码：\`${entry.formCode}\``;
}

/**
 * 输出单个应用的“应用-分组-表单”层级
 */
function renderAppStructure(
  appName: string,
  appSuffix: string,
  appCode: string,
  forms: Record<string, CmaxFormEntry>
): string[] {
  const displayName = appName || '未命名应用';
  const lines: string[] = [];
  lines.push(`### 应用：${displayName}`);
  lines.push('');
  lines.push(`- 应用目录：\`${buildFolderName(displayName, appSuffix)}\``);
  lines.push(`- 应用编码：\`${appCode}\``);
  lines.push('');

  const entries = Object.entries(forms || {});
  if (entries.length === 0) {
    lines.push('该应用下暂无表单。');
    lines.push('');
    return lines;
  }

  // 同一分组的表单归入同一个小节;小节顺序取该分组首次出现的位置,
  // 表单顺序保持 cmax.json(即氚云应用菜单)中的记录顺序。
  const sections: Array<{
    title: string;
    forms: Array<[string, CmaxFormEntry]>;
  }> = [];
  const sectionIndex = new Map<string, number>();

  for (const [suffix, entry] of entries) {
    const groupPath = entry.groupPath || '';
    let index = sectionIndex.get(groupPath);

    if (index === undefined) {
      index = sections.length;
      sectionIndex.set(groupPath, index);
      sections.push({
        title: groupPath
          ? `分组：${groupPath}`
          : '顶层表单（未分组）',
        forms: []
      });
    }

    sections[index].forms.push([suffix, entry]);
  }

  for (const section of sections) {
    if (lines[lines.length - 1] !== '') {
      lines.push('');
    }
    lines.push(`#### ${section.title}`);
    lines.push('');
    for (const [suffix, entry] of section.forms) {
      lines.push(renderFormLine(entry, suffix));
    }
  }
  lines.push('');

  return lines;
}

/**
 * 生成“氚云代码”目录下 README.md 的内容
 */
export function buildProjectReadmeContent(config: CmaxWorkspaceConfig): string {
  const appEntries = Object.entries(config.apps || {});
  const lines: string[] = [];

  lines.push('# 氚云代码项目说明');
  lines.push('');
  if (config.companyName) {
    lines.push(`> 所属企业：${config.companyName}`);
    lines.push('');
  }
  lines.push('本目录由 H3Yun CMax 插件从氚云平台构建或同步生成，包含项目中所有氚云应用的字段表、前后端代码、自定义列表页以及自动化与流程说明，可作为 Git 仓库和 AI 辅助开发的统一代码视图。');
  lines.push('本文件由插件自动生成，在“从氚云构建项目”“从氚云同步”“同步表单设计”或“同步代码”后按最新结构重写；“从氚云批量同步”会在每个应用同步完成后重写。请勿手工修改；同步自动化、同步流程设计与同步业务规则不会重写本文件。');
  lines.push('');
  lines.push('使用 AI 辅助开发时，请先阅读“五、AI 辅助资源（技能与 MCP）”，按说明查阅氚云搭建技能、调用 SQL 查询 MCP。');
  lines.push('');

  lines.push('## 一、目录结构');
  lines.push('');
  lines.push('```text');
  lines.push('氚云代码/');
  lines.push('├── README.md                     # 本文件：项目结构说明（自动生成）');
  lines.push('├── cmax.json                     # 项目结构配置：应用、分组、表单与编码的对应关系');
  lines.push('├── .h3token                      # 本地氚云认证 Token（已被 .gitignore 忽略，不提交）');
  lines.push('├── .gitignore                    # 忽略 Token、失败报告和常见 AI 工具本地目录');
  lines.push('├── failed-nodes(应用名称).md     # 节点获取失败报告（仅在出现失败时生成）');
  lines.push('├── 应用名称(a1a2b3c)/            # 一个氚云应用一个目录');
  lines.push('│   ├── 表单名称(f1a2b3c)/        # 一个表单一个目录，直接平铺在应用目录下');
  lines.push('│   │   ├── fields.md             # 字段表');
  lines.push('│   │   ├── form-frontend.js      # 表单前端代码');
  lines.push('│   │   ├── form-backend.cs       # 表单后端代码');
  lines.push('│   │   ├── list-frontend.js      # 列表前端代码');
  lines.push('│   │   ├── list-backend.cs       # 列表后端代码');
  lines.push('│   │   ├── 自定义列表页(视图ID).vue # 自定义列表页的 Vue 单文件组件（新版接口）');
  lines.push('│   │   ├── automation.md         # 自动化配置（构建、整体同步或“同步自动化”后生成）');
  lines.push('│   │   ├── workflow.md           # 流程设计（构建、整体同步或“同步流程设计”后生成）');
  lines.push('│   │   └── business-rule.md      # 业务规则（“同步业务规则”后生成，仅老版本氚云支持）');
  lines.push('│   └── ...');
  lines.push('└── ...');
  lines.push('```');
  lines.push('');
  lines.push('- 应用目录、表单目录名称后面的 `(a1a2b3c)`、`(f1a2b3c)` 是由氚云编码计算出的稳定后缀，用于避免同名目录冲突；完整对应关系记录在 `cmax.json` 中。');
  lines.push('- 本地目录只保留“应用 → 表单”两层：氚云系统中的“分组”不会生成文件夹，同一应用下的所有表单目录都直接放在应用目录下。');
  lines.push('- 新版接口中如果列表存在自定义列表页且能取到可用模板，每个页面会生成一个 `显示名称(v1a2b3c).vue` 的 Vue 单文件组件（后缀为 `v` + `viewPageId` 的 MD5 前缀）；普通列表页的前后端代码仍写入 `list-frontend.js` 与 `list-backend.cs`。displayName 变化且本次成功生成新文件时，构建或同步会写入新文件名并清理旧文件；viewPageId 从接口响应中消失后，对应 `.vue` 会被删除；仍在响应中但本次未生成 vue 的页面会保留旧文件。清理只针对 `cmax.json` 的 `customListViewFiles` 中记录过的历史文件，不会删除用户自建的 `.vue`。');
  lines.push('- `automation.md` 可由构建、整体同步或“同步自动化”生成；一个表单的多个自动化都记录在同一个文件里，不会为每个自动化单独建文件。');
  lines.push('- `workflow.md` 可由构建、整体同步或“同步流程设计”生成；按节点与连线呈现流程节点、参与人（部门/人员/角色/表单字段/函数查找）、流转条件与分支。');
  lines.push('- `business-rule.md` 只在执行“从氚云分项同步 → 同步业务规则”后生成；业务规则仅老版本氚云支持，新版氚云已禁用该功能。');
  lines.push('- 资源管理器按文件夹名称排序，与氚云系统中应用菜单的实际顺序不同。查找表单时，请以本文档“系统结构”章节或 `cmax.json` 中的记录顺序为准。');
  lines.push('');

  lines.push('## 二、核心文件说明');
  lines.push('');
  lines.push('### cmax.json');
  lines.push('');
  lines.push('插件自动生成的统一项目配置，记录所有应用、分组和表单的对应关系，供增量同步定位目录，也用于生成本文档。');
  lines.push('');
  lines.push('```json');
  lines.push('{');
  lines.push('  "version": 2,');
  lines.push('  "engineCode": "企业引擎编码",');
  lines.push('  "companyName": "企业名称",');
  lines.push('  "h3yunApiVersion": "new",');
  lines.push('  "systemUserId": "System 用户的 ObjectId",');
  lines.push('  "apps": {');
  lines.push('    "a1a2b3c": {');
  lines.push('      "appCode": "应用编码",');
  lines.push('      "appName": "应用名称",');
  lines.push('      "lastSyncTime": "最后同步时间（ISO 格式）",');
  lines.push('      "cmaxVersion": "同步时的 CMax 插件版本号",');
  lines.push('      "forms": {');
  lines.push('        "f1a2b3c": {');
  lines.push('          "formCode": "表单编码",');
  lines.push('          "formName": "表单名称",');
  lines.push('          "groupPath": "分组名称",');
  lines.push('          "customListViewFiles": {');
  lines.push('            "viewPageId": "显示名称(v1a2b3c).vue"');
  lines.push('          }');
  lines.push('        }');
  lines.push('      }');
  lines.push('    }');
  lines.push('  }');
  lines.push('}');
  lines.push('```');
  lines.push('');
  lines.push('- `version`：根配置格式版本，当前为 `2`。');
  lines.push('- `engineCode`：企业引擎编码，同一“氚云代码”目录下的所有应用共用。');
  lines.push('- `companyName`：企业名称，构建或同步时通过系统集成接口自动获取，用于标识这批代码所属客户；接口查询失败时不写入。');
  lines.push('- `h3yunApiVersion`：氚云接口版本，`new` 为新版接口，`legacy` 为老版接口。');
  lines.push('- `systemUserId`：System 用户的 ObjectId，供 MCP 等工具执行 SQL 查询时使用。');
  lines.push('- `apps`：以应用目录后缀（如 `a1a2b3c`）为 key 的应用配置映射。');
  lines.push('- `cmaxVersion`：执行构建或同步时写入的 CMax 插件版本号。');
  lines.push('- `forms`：以表单目录后缀（如 `f1a2b3c`）为 key 的表单配置映射；对象的书写顺序即氚云应用菜单中的表单顺序。');
  lines.push('- `groupPath`：表单在应用菜单中的分组名称；没有该字段表示表单直接位于应用顶层。');
  lines.push('- `customListViewFiles`：已同步的自定义列表页文件清单（`viewPageId` → 本地文件名）；同步和构建时只据此清理插件自己生成的旧 `.vue`，不会删除用户自建的 `.vue` 文件。');
  lines.push('');
  lines.push('`cmax.json` 不包含 Token，可以提交到 Git，供团队共享项目结构。修改目录或表单结构后，插件会在下次同步时自动更新。');
  lines.push('');
  lines.push('### .h3token');
  lines.push('');
  lines.push('保存当前氚云账号的 `h3_token`，构建和同步时用于调用氚云接口。');
  lines.push('');
  lines.push('- 以明文保存，已被 `.gitignore` 忽略，不要提交到公开仓库。');
  lines.push('- Token 有有效期，失效时插件会提示重新输入，并自动覆盖该文件。');
  lines.push('- 团队成员 clone 项目后，首次同步按提示输入自己的 Token 即可，无需共享 Token。');
  lines.push('');

  lines.push('## 三、系统结构（应用 → 分组 → 表单）');
  lines.push('');
  lines.push(`> 以下顺序与氚云应用菜单一致；表单条目中的“目录”即本地实际文件夹名称。共 ${appEntries.length} 个应用。`);
  lines.push('');
  if (appEntries.length === 0) {
    lines.push('当前项目中还没有应用。');
    lines.push('');
  } else {
    for (const [appSuffix, appConfig] of appEntries) {
      lines.push(...renderAppStructure(appConfig.appName, appSuffix, appConfig.appCode, appConfig.forms));
    }
  }

  lines.push('## 四、如何更新本目录');
  lines.push('');
  lines.push('- 更新单个应用：在资源管理器中右键点击应用目录，选择“从氚云同步”。');
  lines.push('- 批量更新多个应用：右键点击“氚云代码”目录（或任意文件夹），选择“从氚云批量同步”，勾选后逐个同步。');
  lines.push('- 只更新部分内容：右键点击应用目录，选择“从氚云分项同步”，可分别同步“表单设计”“代码”“自动化”“流程设计”“业务规则”。');
  lines.push('- 新增应用：按 `Ctrl+Shift+P` 打开命令面板，执行“从氚云构建项目”。');
  lines.push('- Token 失效：按提示重新输入 Token，或右键点击“氚云代码”目录，选择“更新氚云 Token”。');
  lines.push('');

  lines.push('## 五、AI 辅助资源（技能与 MCP）');
  lines.push('');
  lines.push('本节介绍两项与氚云开发相关的 AI 资源，读取本项目的 AI 可按需使用：');
  lines.push('');
  lines.push('- 技能 `h3yun-dev-assistant`：氚云二次开发助手，提供氚云 C# 后端、ES5 前端与 SQL 的 API 用法、开发规范与报错排查建议；编写或排查本目录代码前先查阅该技能，确认每个氚云专属 API 的作用与用法。');
  lines.push('- MCP `h3yun-sql-troubleshooter`：提供只读 `query_sql` 工具，可把 SQL 发到氚云平台执行并返回真实数据；需要查询或核对氚云业务数据时主动调用该 MCP，并把本目录的绝对路径作为 `projectDir` 传入，MCP 会读取本文档同目录下的 `.h3token`（Token）与 `cmax.json`（企业引擎编码 EngineCode、`systemUserId` 等）完成认证。');
  lines.push('');
  lines.push('以上资源请按名称在 AI 工具的技能目录与 MCP 配置中查找。');
  lines.push('');

  return lines.join('\n');
}

/**
 * 读取根 cmax.json 并生成“氚云代码”目录下的 README.md
 */
export function saveProjectReadme(codeFolderPath: string): void {
  try {
    const config = fileService.readWorkspaceConfig(codeFolderPath);
    const content = buildProjectReadmeContent(config);
    fileService.saveFile(path.join(codeFolderPath, PROJECT_README_FILENAME), content);
  } catch (error) {
    // README 只是辅助文档,生成失败不应影响构建或同步结果。
    console.warn('生成 README.md 失败:', error);
  }
}
