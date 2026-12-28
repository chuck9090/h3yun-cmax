import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  folderExists,
  createFolder,
  generateCodeSuffix,
  buildFolderName,
  sanitizeFolderName,
  isCustomListViewFileNameFor
} from '../utils/folderUtils';
import { CmaxConfig, CmaxFormEntry, CmaxWorkspaceConfig, FileContentMap, H3YunApiVersion } from '../types';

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

const DEFAULT_H3YUN_API_VERSION: H3YunApiVersion = 'new';

let installedCmaxVersion: string | undefined;

/**
 * 获取当前安装的 CMax 插件版本号
 * @returns 扩展版本号,获取失败时返回 undefined
 */
function getInstalledCmaxVersion(): string | undefined {
  if (installedCmaxVersion) {
    return installedCmaxVersion;
  }
  const extension =
    vscode.extensions.getExtension('ChuckFu.h3yun-cmax') ??
    vscode.extensions.all.find((item) => item.packageJSON?.name === 'h3yun-cmax');
  return extension?.packageJSON?.version;
}

/**
 * 文件管理服务类
 */
export class FileService {
  /**
   * 注入当前扩展版本号,供同步时写入 cmax.json。
   * 由扩展 activate 阶段传入 context.extension.packageJSON.version。
   */
  setExtensionVersion(version: string | undefined): void {
    installedCmaxVersion = version;
  }

  /**
   * 保存文本文件
   * @param filePath 文件完整路径
   * @param content 文件内容
   */
  saveFile(filePath: string, content: string): void {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(filePath, content, 'utf-8');
  }

  /**
   * 读取文本文件
   * @param filePath 文件完整路径
   * @returns 文件内容
   */
  readFile(filePath: string): string {
    if (!fs.existsSync(filePath)) {
      throw new Error(`文件不存在: ${filePath}`);
    }
    return fs.readFileSync(filePath, 'utf-8');
  }

  /**
   * 读取 JSON 文件并解析
   * @param filePath 文件完整路径
   * @returns 解析后的对象
   */
  readJsonFile<T = unknown>(filePath: string): T {
    const content = this.readFile(filePath);
    try {
      return JSON.parse(content) as T;
    } catch (error) {
      throw new Error(`JSON 解析失败: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * 创建应用文件夹
   * @param workspaceRoot 工作区根目录
   * @param appName 应用名称
   * @param appCode 应用编码
   * @returns 应用文件夹路径和编码后缀
   */
  createAppFolder(codeFolderPath: string, appName: string, appCode: string): { folderPath: string; suffix: string } {
    const existingMappings = new Map<string, string>();
    const workspaceConfig = this.readWorkspaceConfig(codeFolderPath);
    for (const [appSuffix, config] of Object.entries(workspaceConfig.apps)) {
      try {
        existingMappings.set(appSuffix, config.appCode);
        if (config.appCode === appCode) {
          const existingFolderPath = path.join(codeFolderPath, buildFolderName(config.appName, appSuffix));
          const folderPath = folderExists(existingFolderPath) && config.appName !== appName
            ? this.renameFolderWithSuffix(existingFolderPath, appName, appSuffix)
            : path.join(codeFolderPath, buildFolderName(appName, appSuffix));
          createFolder(folderPath);
          return { folderPath, suffix: appSuffix };
        }
      } catch {
        // 忽略无法读取的其他应用配置,不影响当前构建。
      }
    }

    const suffix = generateCodeSuffix(
      'a',
      appCode,
      existingMappings,
      (candidate) => !this.hasChildFolderWithSuffix(codeFolderPath, candidate)
    );
    const folderPath = path.join(codeFolderPath, buildFolderName(appName, suffix));

    createFolder(folderPath);
    return { folderPath, suffix };
  }

  /**
   * 创建表单文件夹
   * @param codeFolderPath 氚云代码目录路径
   * @param formName 表单名称
   * @param existingMappings 已使用后缀到表单编码的映射
   * @param formCode 表单编码
   * @returns 表单文件夹路径和编码后缀
   */
  createFormFolder(
    appFolderPath: string,
    formName: string,
    formCode: string,
    existingMappings: Map<string, string>
  ): { folderPath: string; suffix: string } {
    const existingSuffix = Array.from(existingMappings.entries())
      .find(([, existingCode]) => existingCode === formCode)?.[0];
    if (existingSuffix) {
      const existingFolderPath = this.findChildFolderWithSuffix(appFolderPath, existingSuffix);
      if (!existingFolderPath) {
        throw new Error(`表单编码 ${formCode} 的配置后缀 ${existingSuffix} 对应目录不存在`);
      }
      const existingConfig = path.basename(existingFolderPath);
      const expectedFolderName = buildFolderName(formName, existingSuffix);
      const folderPath = existingConfig === expectedFolderName
        ? existingFolderPath
        : this.renameFolderWithSuffix(existingFolderPath, formName, existingSuffix);
      return { folderPath, suffix: existingSuffix };
    }

    const suffix = generateCodeSuffix(
      'f',
      formCode,
      existingMappings,
      (candidate) => !this.hasChildFolderWithSuffix(appFolderPath, candidate)
    );
    const folderPath = path.join(appFolderPath, buildFolderName(formName, suffix));
    createFolder(folderPath);
    return { folderPath, suffix };
  }

  /**
   * 检查目录下是否已有使用指定后缀的子文件夹。
   */
  private hasChildFolderWithSuffix(parentPath: string, suffix: string): boolean {
    return !!this.findChildFolderWithSuffix(parentPath, suffix);
  }

  /**
   * 查找目录下以指定后缀结尾的子文件夹。
   */
  private findChildFolderWithSuffix(parentPath: string, suffix: string): string | undefined {
    if (!folderExists(parentPath)) {
      return undefined;
    }

    const escapedSuffix = suffix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const suffixPattern = new RegExp(`\\(${escapedSuffix}\\)$`);
    const entry = fs.readdirSync(parentPath, { withFileTypes: true })
      .find((item) => item.isDirectory() && suffixPattern.test(item.name));
    return entry ? path.join(parentPath, entry.name) : undefined;
  }

  /**
   * 保存表单的所有代码文件
   * @param formFolderPath 表单文件夹路径
   * @param codes 代码内容映射
   */
  saveFormCodes(formFolderPath: string, codes: FileContentMap): void {
    for (const [filename, content] of Object.entries(codes)) {
      if (filename === 'fields.md') {
        this.deleteFileIfExists(path.join(formFolderPath, 'fields.json'));
      }

      const filePath = path.join(formFolderPath, filename);
      this.saveFile(filePath, content);
    }
  }

  /**
   * 清理本地已不存在的自定义列表页 .vue 文件，并返回下次同步应记录的生成清单。
   *
   * 只删除 `previousFiles` 清单中记录的文件，不扫描目录里的其他 .vue，
   * 避免误删用户自建的 Vue 组件。
   *
   * - viewPageId 不在本次响应中的清单文件删除；
   * - viewPageId 仍在响应中，且本次已为该 viewPageId 生成新文件名时，删除 displayName 变化后的旧文件；
   * - viewPageId 仍在响应中但本次未生成 vue（如 customViewSetting 为空或解析失败）时保留旧文件，并继续记录到清单。
   *
   * @param formFolderPath 表单目录路径
   * @param previousFiles 上次记录的自定义列表页文件（viewPageId -> 文件名）
   * @param presentViewPageIds 本次列表响应中出现的全部自定义列表页 viewPageId
   * @param currentFiles 本次成功生成的自定义列表页文件（viewPageId -> 文件名）
   * @returns 被删除的文件名列表，以及下次同步应保存的生成清单
   */
  deleteStaleCustomListViewFiles(
    formFolderPath: string,
    previousFiles: Record<string, string> | undefined,
    presentViewPageIds: string[],
    currentFiles: Record<string, string>
  ): { removed: string[]; remaining: Record<string, string> } {
    const presentIds = new Set(presentViewPageIds.map((viewPageId) => viewPageId.toLowerCase()));
    const currentFileById = new Map<string, string>();
    for (const [viewPageId, fileName] of Object.entries(currentFiles)) {
      currentFileById.set(viewPageId.toLowerCase(), fileName);
    }

    // 计算下次同步要保留的清单：本次生成的新文件优先；
    // 页面仍在响应但本次未生成 vue 时，沿用上次清单中的文件。
    const remaining: Record<string, string> = {};
    for (const viewPageId of presentViewPageIds) {
      const key = viewPageId.toLowerCase();
      const currentFileName = currentFileById.get(key);
      if (currentFileName) {
        remaining[viewPageId] = currentFileName;
        continue;
      }
      const previousEntry = previousFiles
        ? Object.entries(previousFiles).find(([previousId]) => previousId.toLowerCase() === key)
        : undefined;
      if (previousEntry && previousEntry[1] && path.basename(previousEntry[1]) === previousEntry[1]) {
        remaining[viewPageId] = previousEntry[1];
      }
    }

    const removed: string[] = [];
    if (!previousFiles || !folderExists(formFolderPath)) {
      return { removed, remaining };
    }

    for (const [previousId, previousFileName] of Object.entries(previousFiles)) {
      if (!previousFileName || path.basename(previousFileName) !== previousFileName) {
        continue;
      }
      // 防御被手工改写的 cmax.json：只删除文件名后缀与清单 key 匹配的文件。
      if (!isCustomListViewFileNameFor(previousFileName, previousId)) {
        continue;
      }

      const key = previousId.toLowerCase();
      const currentFileName = currentFileById.get(key);
      const wasRemoved = !presentIds.has(key);
      // Windows 文件名大小写不敏感：只改大小写时写在同一个物理文件上，不能当旧文件删除。
      const wasRenamed = !!currentFileName
        && currentFileName.toLowerCase() !== previousFileName.toLowerCase();
      if (!wasRemoved && !wasRenamed) {
        continue;
      }

      const localPath = path.join(formFolderPath, previousFileName);
      if (!this.fileExists(localPath)) {
        continue;
      }
      try {
        this.deleteFileIfExists(localPath);
        removed.push(previousFileName);
      } catch (error) {
        // 清理旧文件是附带动作，单个文件删除失败不应让整个表单同步失败。
        console.warn(`删除旧自定义列表页文件失败: ${previousFileName}`, error);
      }
    }
    return { removed, remaining };
  }

  /**
   * 删除文件(如果存在)
   * @param filePath 文件完整路径
   */
  deleteFileIfExists(filePath: string): void {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  }

  /**
   * 删除文件夹(如果存在)
   * @param folderPath 文件夹完整路径
   */
  deleteFolderIfExists(folderPath: string): void {
    if (fs.existsSync(folderPath)) {
      fs.rmSync(folderPath, { recursive: true, force: true });
    }
  }

  /**
   * 使用同一个目录后缀重命名文件夹
   * @param currentFolderPath 当前文件夹路径
   * @param newName 新显示名称
   * @param suffix 目录后缀
   * @returns 重命名后的文件夹路径
   */
  renameFolderWithSuffix(currentFolderPath: string, newName: string, suffix: string): string {
    const parentPath = path.dirname(currentFolderPath);
    const targetFolderPath = path.join(parentPath, buildFolderName(newName, suffix));

    if (currentFolderPath === targetFolderPath) {
      return currentFolderPath;
    }

    if (!fs.existsSync(currentFolderPath)) {
      throw new Error(`待重命名文件夹不存在: ${currentFolderPath}`);
    }

    if (fs.existsSync(targetFolderPath)) {
      throw new Error(`目标文件夹已存在: ${targetFolderPath}`);
    }

    fs.renameSync(currentFolderPath, targetFolderPath);
    return targetFolderPath;
  }

  /**
   * 保存节点获取失败报告
   * @param codeFolderPath 氚云代码目录路径
   * @param appName 应用名称
   * @param failures 失败节点列表
   */
  saveFailedNodesReport(
    codeFolderPath: string,
    appName: string,
    failures: Array<{ code: string; name: string; error: string }>
  ): void {
    const reportPath = path.join(codeFolderPath, `failed-nodes(${sanitizeFolderName(appName)}).md`);

    if (failures.length === 0) {
      if (fs.existsSync(reportPath)) {
        fs.unlinkSync(reportPath);
      }
      return;
    }

    let content = '# 节点获取失败报告\n\n';
    content += `生成时间: ${new Date().toISOString()}\n\n`;
    content += '以下节点在判断是否为表单时发生请求级别失败,未参与本次构建或同步。\n\n';

    failures.forEach((failure, index) => {
      content += `## ${index + 1}. ${failure.name}\n\n`;
      content += `- 节点编码: ${failure.code}\n`;
      content += `- 失败原因: ${failure.error}\n\n`;
    });

    this.saveFile(reportPath, content);
  }

  /**
   * 更新氚云代码目录下的 cmax.json 中的应用配置
   * @param codeFolderPath 氚云代码目录路径
   * @param appSuffixKey 应用配置 key
   * @param appCode 应用编码
   * @param engineCode 企业引擎编码
   * @param appName 应用名称
   * @param forms 表单配置记录, key 为编码后缀
   * @param h3yunApiVersion 氚云接口版本
   */
  createCmaxConfig(
    codeFolderPath: string,
    appSuffixKey: string,
    appCode: string,
    engineCode: string,
    appName: string,
    forms: Record<string, CmaxFormEntry>,
    h3yunApiVersion: H3YunApiVersion = DEFAULT_H3YUN_API_VERSION,
    systemUserId?: string
  ): void {
    const workspaceConfig = this.readWorkspaceConfig(codeFolderPath);
    // 每次写入都用当前安装的插件版本覆盖；极端情况下取不到版本时沿用原值。
    const cmaxVersion = getInstalledCmaxVersion() ?? workspaceConfig.apps[appSuffixKey]?.cmaxVersion;
    const config: CmaxConfig = {
      appCode,
      appName,
      lastSyncTime: new Date().toISOString(),
      ...(cmaxVersion ? { cmaxVersion } : {}),
      forms,
    };

    workspaceConfig.engineCode = engineCode;
    workspaceConfig.h3yunApiVersion = h3yunApiVersion;
    if (systemUserId) {
      workspaceConfig.systemUserId = systemUserId;
    }
    workspaceConfig.apps[appSuffixKey] = config;
    this.saveWorkspaceConfig(codeFolderPath, workspaceConfig);
  }

  /**
   * 更新氚云代码目录下 cmax.json 中的企业名称。
   * 企业名称只用于标识这批代码所属客户,查询失败时保留原值,不覆盖为空。
   * @param codeFolderPath 氚云代码目录路径
   * @param companyName 企业名称
   */
  setCompanyName(codeFolderPath: string, companyName: string | undefined): void {
    const normalizedName = typeof companyName === 'string' ? companyName.trim() : '';
    if (!normalizedName) {
      return;
    }

    const workspaceConfig = this.readWorkspaceConfig(codeFolderPath);
    if (workspaceConfig.companyName === normalizedName) {
      return;
    }

    workspaceConfig.companyName = normalizedName;
    this.saveWorkspaceConfig(codeFolderPath, workspaceConfig);
  }

  /**
   * 保存氚云认证 Token
   * @param codeFolderPath 氚云代码根目录路径
   * @param token 氚云认证 Token
   */
  saveToken(codeFolderPath: string, token: string): void {
    const tokenPath = path.join(codeFolderPath, H3_TOKEN_FILENAME);
    this.saveFile(tokenPath, `${token.trim()}\n`);
  }

  /**
   * 读取氚云认证 Token
   * @param codeFolderPath 氚云代码根目录路径
   * @returns 氚云认证 Token
   */
  readToken(codeFolderPath: string): string {
    const tokenPath = path.join(codeFolderPath, H3_TOKEN_FILENAME);

    if (!fs.existsSync(tokenPath)) {
      throw new Error(`缺少 ${H3_TOKEN_FILENAME},请重新构建项目或重新输入 Token`);
    }

    const token = this.readFile(tokenPath).trim();

    if (!token) {
      throw new Error(`${H3_TOKEN_FILENAME} 内容为空`);
    }

    return token;
  }
  /**
   * 创建或更新 .gitignore,写入需要忽略的本地文件
   * @param codeFolderPath 氚云代码根目录路径
   */
  ensureGitIgnore(codeFolderPath: string): void {
    const gitIgnorePath = path.join(codeFolderPath, GITIGNORE_FILENAME);
    const existingContent = fs.existsSync(gitIgnorePath)
      ? fs.readFileSync(gitIgnorePath, 'utf-8')
      : '';
    const entries = existingContent
      .split(/\r?\n/)
      .map((line) => line.trim());
    const missingEntries = GITIGNORE_ENTRIES.filter((entry) => !entries.includes(entry));

    if (missingEntries.length === 0) {
      return;
    }

    const prefix = existingContent && !existingContent.endsWith('\n') ? '\n' : '';
    this.saveFile(gitIgnorePath, `${existingContent}${prefix}${missingEntries.join('\n')}\n`);
  }

  /**
   * 读取氚云代码目录下指定应用的 cmax.json 配置
   * @param codeFolderPath 氚云代码目录路径
   * @param appSuffix 应用后缀
   * @returns 配置对象
   */
  readCmaxConfig(codeFolderPath: string, appSuffix: string): CmaxConfig {
    const config = this.readWorkspaceConfig(codeFolderPath).apps[appSuffix];
    if (!config) {
      throw new Error(`氚云代码配置中不存在应用后缀: ${appSuffix}`);
    }
    return config;
  }

  /**
   * 读取氚云代码目录级 cmax.json。
   */
  readWorkspaceConfig(codeFolderPath: string): CmaxWorkspaceConfig {
    const configPath = path.join(codeFolderPath, CMAX_CONFIG_FILENAME);
    if (!fs.existsSync(configPath)) {
      return { version: 2, h3yunApiVersion: DEFAULT_H3YUN_API_VERSION, apps: {} };
    }

    const config = this.readJsonFile<Partial<CmaxWorkspaceConfig>>(configPath);
    const apps = Object.fromEntries(
      Object.entries(config.apps || {}).map(([appSuffix, appConfig]) => {
        const normalizedConfig = { ...(appConfig as CmaxConfig & { appSuffix?: string }) };
        delete normalizedConfig.appSuffix;
        // 兼容旧配置:groupPath 曾为数组,现改为单个分组名称字符串。
        normalizedConfig.forms = Object.fromEntries(
          Object.entries(normalizedConfig.forms || {}).map(([formSuffix, entry]) => {
            if (!entry || typeof entry !== 'object') {
              return [formSuffix, entry as CmaxFormEntry];
            }
            const { groupPath, ...rest } =
              entry as CmaxFormEntry & { groupPath?: string | string[] };
            const normalizedGroupPath = Array.isArray(groupPath)
              ? groupPath.filter(Boolean).join(' / ')
              : groupPath;
            return [
              formSuffix,
              {
                ...rest,
                ...(normalizedGroupPath ? { groupPath: normalizedGroupPath } : {})
              }
            ];
          })
        );
        return [appSuffix, normalizedConfig];
      })
    );
    return {
      version: 2,
      engineCode: config.engineCode,
      companyName: config.companyName,
      h3yunApiVersion: config.h3yunApiVersion === 'legacy' ? 'legacy' : DEFAULT_H3YUN_API_VERSION,
      systemUserId: config.systemUserId,
      apps
    };
  }

  /**
   * 保存氚云代码目录级 cmax.json。
   */
  saveWorkspaceConfig(codeFolderPath: string, config: CmaxWorkspaceConfig): void {
    const orderedConfig: CmaxWorkspaceConfig = {
      version: 2,
      ...(config.engineCode ? { engineCode: config.engineCode } : {}),
      ...(config.companyName ? { companyName: config.companyName } : {}),
      ...(config.h3yunApiVersion ? { h3yunApiVersion: config.h3yunApiVersion } : {}),
      ...(config.systemUserId ? { systemUserId: config.systemUserId } : {}),
      apps: config.apps
    };
    this.saveFile(path.join(codeFolderPath, CMAX_CONFIG_FILENAME), JSON.stringify(orderedConfig, null, 2));
  }

  /**
   * 检查文件是否存在
   * @param filePath 文件完整路径
   * @returns 文件是否存在
   */
  fileExists(filePath: string): boolean {
    return fs.existsSync(filePath);
  }

  /**
   * 检查氚云代码目录是否包含 cmax.json
   * @param codeFolderPath 氚云代码目录路径
   * @returns 是否包含配置文件
   */
  hasCmaxConfig(codeFolderPath: string): boolean {
    return fs.existsSync(path.join(codeFolderPath, CMAX_CONFIG_FILENAME));
  }

  /**
   * 根据根配置查找项目目录下的所有氚云应用文件夹
   * @param projectFolderPath 氚云代码目录路径
   * @returns 已登记且实际存在的应用文件夹路径
   */
  findAppFolders(projectFolderPath: string): string[] {
    if (!fs.existsSync(projectFolderPath) || !fs.statSync(projectFolderPath).isDirectory()) {
      return [];
    }

    const workspaceConfig = this.readWorkspaceConfig(projectFolderPath);
    return Object.entries(workspaceConfig.apps)
      .map(([appSuffix, config]) => path.join(projectFolderPath, buildFolderName(config.appName, appSuffix)))
      .filter((folderPath) => folderExists(folderPath))
      .sort((left, right) => left.localeCompare(right));
  }

  /**
   * 更新 cmax.json 的最后同步时间
   * @param codeFolderPath 氚云代码目录路径
   */
  updateLastSyncTime(codeFolderPath: string, appSuffix: string): void {
    try {
      const config = this.readCmaxConfig(codeFolderPath, appSuffix);
      // 每次同步都用当前安装的插件版本覆盖；极端情况下取不到版本时保留原值。
      const cmaxVersion = getInstalledCmaxVersion() ?? config.cmaxVersion;
      // 重建对象,确保 cmaxVersion 紧跟在 lastSyncTime 之后写入。
      const updatedConfig: CmaxConfig = {
        appCode: config.appCode,
        appName: config.appName,
        lastSyncTime: new Date().toISOString(),
        ...(cmaxVersion ? { cmaxVersion } : {}),
        forms: config.forms
      };
      // 保留 CmaxConfig 之外的扩展字段,避免同步时静默丢失手工补充或未来版本写入的配置。
      for (const [key, value] of Object.entries(config)) {
        if (!(key in updatedConfig)) {
          (updatedConfig as unknown as Record<string, unknown>)[key] = value;
        }
      }
      const workspaceConfig = this.readWorkspaceConfig(codeFolderPath);
      workspaceConfig.apps[appSuffix] = updatedConfig;
      this.saveWorkspaceConfig(codeFolderPath, workspaceConfig);
    } catch (error) {
      console.warn('更新同步时间失败:', error);
    }
  }
}

// 导出单例实例
export const fileService = new FileService();
