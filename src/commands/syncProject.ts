import * as vscode from 'vscode';
import * as path from 'path';
import { h3yunApi } from '../services/h3yunApi';
import { fileService } from '../services/fileService';
import { saveProjectReadme } from '../services/projectReadme';
import { CmaxConfig, CmaxFormEntry, CmaxWorkspaceConfig, FormCodesResult, SyncScope, BusinessRule, FormWorkflow } from '../types';
import { collectAllFieldLabels } from '../services/fieldLabelService';
import { writeAutomationFiles } from '../services/automationSync';
import { writeBusinessRuleFiles } from '../services/businessRuleSync';
import { writeWorkflowFiles } from '../services/workflowSync';
import { ensureCompanyName } from '../services/companyNameService';
import { buildFolderName, CODE_FOLDER_NAME, folderExists, listSubfolders } from '../utils/folderUtils';
import { mapWithConcurrency } from '../utils/promiseUtils';
import { FORM_REQUEST_CONCURRENCY, BUSINESS_RULE_REQUEST_BATCH_SIZE } from '../constants/concurrency';
import { hasFileConflict, generateDiffReport } from '../utils/diffUtils';
import { readEngineCodeFromToken } from '../utils/tokenUtils';
import { showDiffPreview } from '../ui/diffPreview';
import { promptForUpdateGuide } from '../ui/updateGuide';
import { 
  showBatchConflictDialog, 
  ConflictResolution, 
  BatchConflictResolution,
  ConflictSession,
  createConflictSession,
  FileConflict 
} from '../ui/conflictDialog';

/**
 * 外部取消同步时抛出的异常,用于和真正的同步失败区分。
 */
export class SyncCancelledError extends Error {
  /**
   * @param message 错误信息
   * @param stopBatch 是否应中止整个批量同步批次。
   *   Token/引擎编码等批次共享前置条件取消时为 true;
   *   关闭冲突对话框等单个应用内的取消为 false。
   */
  constructor(message = '同步已取消', public readonly stopBatch = false) {
    super(message);
    this.name = 'SyncCancelledError';
  }
}

/**
 * 同步执行选项。
 * 批量同步时通过 codeFolderPath/appSuffix 直接指定应用,
 * 并通过回调把进度和提示展示在 Webview 中,不再使用右下角通知。
 */
export interface SyncProjectRunOptions {
  codeFolderPath?: string;
  appSuffix?: string;
  /** 应用内进度文案。提供后不再显示右下角通知进度。 */
  onProgress?: (message: string) => void;
  /** 外部取消信号,例如关闭批量同步 Webview。 */
  isCancelled?: () => boolean;
  /** 信息类提示。提供后不再弹右下角通知。 */
  onInfo?: (message: string) => void;
  /** 警告类提示。提供后不再弹右下角通知。 */
  onWarning?: (message: string) => void;
}

/**
 * 提示用户重新输入 h3_token。
 * Token 失效时不需要重新输入应用编码和引擎编码,直接用原生输入框更轻量。
 */
async function promptForTokenWithProjectInfo(message: string): Promise<string | undefined> {
  const token = await vscode.window.showInputBox({
    title: '重新输入 h3_token',
    prompt: message,
    placeHolder: '从浏览器 Cookie 中复制的 h3_token 值',
    password: true,
    ignoreFocusOut: true,
    validateInput: (value) => value.trim() ? null : 'Token 不能为空'
  });

  return token?.trim() || undefined;
}

/**
 * 提示用户输入企业引擎编码
 */
async function promptForEngineCode(message: string): Promise<string | undefined> {
  const result = await vscode.window.showWarningMessage(
    message,
    { modal: true },
    '输入企业引擎编码'
  );

  if (result === '输入企业引擎编码') {
    const engineCode = await vscode.window.showInputBox({
      prompt: '请输入氚云企业引擎编码 enginecode',
      placeHolder: '系统管理 > 系统集成中的企业引擎编码',
      validateInput: (value) => {
        if (!value || value.trim().length === 0) {
          return '企业引擎编码不能为空';
        }
        return null;
      },
      ignoreFocusOut: true
    });

    return engineCode?.trim();
  }

  return undefined;
}

async function ensureEngineCode(workspaceConfig: CmaxWorkspaceConfig, codeFolderPath: string): Promise<string | undefined> {
  if (workspaceConfig.engineCode && workspaceConfig.engineCode.trim()) {
    return workspaceConfig.engineCode.trim();
  }

  const engineCode = await promptForEngineCode('当前项目缺少企业引擎编码 enginecode,请补充后继续同步。');
  if (!engineCode) {
    return undefined;
  }

  workspaceConfig.engineCode = engineCode;
  fileService.saveWorkspaceConfig(codeFolderPath, workspaceConfig);

  return engineCode;
}

type AutomationFetchResult = Awaited<ReturnType<typeof h3yunApi.getAutomations>>;

interface FormRef {
  formCode: string;
  formName: string;
}

interface BusinessRuleFetchResult {
  rulesByFormCode: Map<string, BusinessRule[]>;
  failures: Array<{ formCode: string; formName: string; error: string }>;
}

interface WorkflowFetchResult {
  workflowsByFormCode: Map<string, FormWorkflow | null>;
  failures: Array<{ formCode: string; formName: string; error: string }>;
}

/**
 * 统计实际启用了流程的表单数量（未开启流程的表单在映射中为 null）。
 */
function countEnabledWorkflows(workflows: Map<string, FormWorkflow | null>): number {
  let count = 0;
  for (const workflow of workflows.values()) {
    if (workflow && workflow.activities.length > 0) {
      count++;
    }
  }
  return count;
}

/**
 * 判断错误信息是否表示 Token 失效。
 * 除 401 外,氚云还可能返回“未登录 / 登录已过期 / 会话超时 / 授权失败”等文案。
 */
function isTokenErrorMessage(message: string): boolean {
  return /401|认证|授权|未登录|登录|过期|token/i.test(message);
}

/**
 * 从 cmax.json 中筛选出本地已有表单目录的表单。
 * 业务规则按表单逐个请求,只为真实存在的目录发请求,避免目录缺失时产生无谓的接口调用;
 * 目录是否存在按后缀判断,不依赖可能已变更的目录名称。
 */
function toLocalFormRefs(
  appFolderPath: string,
  forms: Record<string, CmaxFormEntry>
): FormRef[] {
  const existingSuffixes = new Set<string>();
  for (const folderName of listSubfolders(appFolderPath)) {
    const suffixMatch = folderName.match(/\((f[0-9a-z]{5,32})\)$/);
    if (suffixMatch) {
      existingSuffixes.add(suffixMatch[1]);
    }
  }

  return Object.entries(forms)
    .filter(([suffix]) => existingSuffixes.has(suffix))
    .map(([, entry]) => ({
      formCode: entry.formCode,
      formName: entry.formName
    }));
}

/**
 * 逐个表单获取业务规则。
 * 业务规则接口按表单返回,单个表单失败不影响其它表单:失败表单不返回规则,
 * 写入阶段会跳过它并保留本地旧文件。
 *
 * 请求按批发送:每批最多 `BUSINESS_RULE_REQUEST_BATCH_SIZE`(10) 个,
 * 一批全部完成后才发下一批,保证同时进行的请求数不超过 10。
 */
async function fetchBusinessRules(
  forms: FormRef[],
  onProgress?: (done: number, total: number) => void
): Promise<BusinessRuleFetchResult> {
  const rulesByFormCode = new Map<string, BusinessRule[]>();
  const failures: BusinessRuleFetchResult['failures'] = [];
  let processedCount = 0;
  // 硬性约束:即使常量被调大,单批同时发出的请求也不超过 10 个。
  const batchSize = Math.max(1, Math.min(BUSINESS_RULE_REQUEST_BATCH_SIZE, 10));

  for (let start = 0; start < forms.length; start += batchSize) {
    const batch = forms.slice(start, start + batchSize);

    await Promise.all(batch.map(async (form) => {
      try {
        const rules = await h3yunApi.getBusinessRules(form.formCode);
        rulesByFormCode.set(form.formCode, rules);
      } catch (error) {
        failures.push({
          formCode: form.formCode,
          formName: form.formName,
          error: error instanceof Error ? error.message : String(error)
        });
      }
    }));

    processedCount += batch.length;
    onProgress?.(processedCount, forms.length);
  }

  return { rulesByFormCode, failures };
}

/**
 * 获取业务规则,Token 失效时重新输入后只重试失败的表单。
 */
async function fetchBusinessRulesWithTokenRetry(
  config: CmaxConfig,
  workspaceConfig: CmaxWorkspaceConfig,
  engineCode: string,
  codeFolderPath: string,
  forms: FormRef[],
  reportProgress: (message: string, increment?: number) => void,
  isCancelled?: () => boolean
): Promise<BusinessRuleFetchResult> {
  const result = await fetchBusinessRules(forms, (done, total) => {
    reportProgress(`正在获取业务规则 ${done}/${total}...`);
  });
  const tokenFailures = result.failures.filter((failure) => isTokenErrorMessage(failure.error));

  if (tokenFailures.length === 0) {
    return result;
  }

  if (isCancelled?.()) {
    throw new SyncCancelledError('已取消同步', true);
  }
  const newToken = await promptForTokenWithProjectInfo(
    'Token 已失效,请重新输入 h3_token 后继续同步业务规则'
  );
  if (!newToken) {
    throw new SyncCancelledError('已取消同步', true);
  }

  h3yunApi.setToken(newToken, engineCode);
  fileService.saveToken(codeFolderPath, newToken);
  fileService.ensureGitIgnore(codeFolderPath);
  reportProgress('正在使用新 Token 重新获取业务规则...', 10);

  const retryFormCodes = new Set(tokenFailures.map((failure) => failure.formCode));
  const retried = await fetchBusinessRules(
    forms.filter((form) => retryFormCodes.has(form.formCode)),
    (done, total) => reportProgress(`正在重新获取业务规则 ${done}/${total}...`)
  );

  for (const [formCode, rules] of retried.rulesByFormCode) {
    result.rulesByFormCode.set(formCode, rules);
  }
  result.failures = [
    ...result.failures.filter((failure) => !retryFormCodes.has(failure.formCode)),
    ...retried.failures
  ];

  return result;
}

/**
 * 逐个表单获取流程设计配置。
 * 流程设计接口按表单返回,单个表单失败不影响其它表单:失败表单不返回配置,
 * 写入阶段会跳过它并保留本地旧文件。
 *
 * 请求按批发送:每批最多 `BUSINESS_RULE_REQUEST_BATCH_SIZE`(10) 个表单。
 * 注意每个表单会先后发两次请求(GetMenuInfo + Init),因此单批在途请求最多 20 个,
 * 这里控制的是并发表单数而不是并发 HTTP 请求数。
 */
async function fetchWorkflows(
  forms: FormRef[],
  fieldLabelMap: ReturnType<typeof collectAllFieldLabels>,
  onProgress?: (done: number, total: number) => void
): Promise<WorkflowFetchResult> {
  const workflowsByFormCode = new Map<string, FormWorkflow | null>();
  const failures: WorkflowFetchResult['failures'] = [];
  let processedCount = 0;
  const batchSize = Math.max(1, Math.min(BUSINESS_RULE_REQUEST_BATCH_SIZE, 10));

  for (let start = 0; start < forms.length; start += batchSize) {
    const batch = forms.slice(start, start + batchSize);

    await Promise.all(batch.map(async (form) => {
      try {
        const workflow = await h3yunApi.getWorkflow(form.formCode, form.formName, fieldLabelMap);
        workflowsByFormCode.set(form.formCode, workflow);
      } catch (error) {
        failures.push({
          formCode: form.formCode,
          formName: form.formName,
          error: error instanceof Error ? error.message : String(error)
        });
      }
    }));

    processedCount += batch.length;
    onProgress?.(processedCount, forms.length);
  }

  return { workflowsByFormCode, failures };
}

/**
 * 获取流程设计配置,Token 失效时重新输入后只重试失败的表单。
 */
async function fetchWorkflowsWithTokenRetry(
  config: CmaxConfig,
  workspaceConfig: CmaxWorkspaceConfig,
  engineCode: string,
  codeFolderPath: string,
  forms: FormRef[],
  reportProgress: (message: string, increment?: number) => void,
  isCancelled?: () => boolean,
  fieldLabels?: ReturnType<typeof collectAllFieldLabels>
): Promise<WorkflowFetchResult> {
  // 整体同步会先为自动化扫描一次字段索引,这里优先复用,避免重复扫盘。
  const labels = fieldLabels || collectAllFieldLabels(codeFolderPath);
  const result = await fetchWorkflows(forms, labels, (done, total) => {
    reportProgress(`正在获取流程设计 ${done}/${total}...`);
  });
  const tokenFailures = result.failures.filter((failure) => isTokenErrorMessage(failure.error));

  if (tokenFailures.length === 0) {
    return result;
  }

  if (isCancelled?.()) {
    throw new SyncCancelledError('已取消同步', true);
  }
  const newToken = await promptForTokenWithProjectInfo(
    'Token 已失效,请重新输入 h3_token 后继续同步流程设计'
  );
  if (!newToken) {
    throw new SyncCancelledError('已取消同步', true);
  }

  h3yunApi.setToken(newToken, engineCode);
  fileService.saveToken(codeFolderPath, newToken);
  fileService.ensureGitIgnore(codeFolderPath);
  reportProgress('正在使用新 Token 重新获取流程设计...', 10);

  const retryFormCodes = new Set(tokenFailures.map((failure) => failure.formCode));
  const retried = await fetchWorkflows(
    forms.filter((form) => retryFormCodes.has(form.formCode)),
    labels,
    (done, total) => reportProgress(`正在重新获取流程设计 ${done}/${total}...`)
  );

  for (const [formCode, workflow] of retried.workflowsByFormCode) {
    result.workflowsByFormCode.set(formCode, workflow);
  }
  result.failures = [
    ...result.failures.filter((failure) => !retryFormCodes.has(failure.formCode)),
    ...retried.failures
  ];

  return result;
}

/**
 * 获取应用自动化配置,Token 失效时重新输入后重试。
 * 整体同步在写入表单文件前调用,避免自动化失败后留下部分同步结果。
 */
async function fetchAutomationsWithTokenRetry(
  config: CmaxConfig,
  workspaceConfig: CmaxWorkspaceConfig,
  engineCode: string,
  codeFolderPath: string,
  reportProgress: (message: string, increment?: number) => void,
  isCancelled?: () => boolean,
  fieldLabels?: ReturnType<typeof collectAllFieldLabels>
): Promise<AutomationFetchResult> {
  // 字段索引扫描成本随应用数量增长,允许调用方传入已扫好的索引复用。
  const labels = fieldLabels || collectAllFieldLabels(codeFolderPath);
  const fetchAutomations = () => h3yunApi.getAutomations(config.appCode, labels);

  try {
    return await fetchAutomations();
  } catch (apiError) {
    const errorMsg = apiError instanceof Error ? apiError.message : String(apiError);
    if (!/401|认证|token/i.test(errorMsg)) {
      throw apiError;
    }

    if (isCancelled?.()) {
      throw new SyncCancelledError('已取消同步', true);
    }
    const newToken = await promptForTokenWithProjectInfo(
      'Token 已失效,请重新输入 h3_token 后继续同步'
    );
    if (!newToken) {
      throw new SyncCancelledError('已取消同步', true);
    }

    h3yunApi.setToken(newToken, engineCode);
    fileService.saveToken(codeFolderPath, newToken);
    fileService.ensureGitIgnore(codeFolderPath);
    reportProgress('正在使用新 Token 重新获取自动化配置...', 10);
    return await fetchAutomations();
  }
}

/**
 * 处理单个文件的冲突
 * @param localPath 本地文件路径
 * @param remoteContent 远程内容
 * @param formName 表单名称
 * @param filename 文件名
 * @param batchResolution 批量解决方案(如果有)
 * @param session 跨文件的冲突处理状态,用于支持“跳过后续所有差异确认”
 * @returns 最终使用的内容,null 表示跳过
 */
async function handleFileConflict(
  localPath: string,
  remoteContent: string,
  formName: string,
  filename: string,
  batchResolution: BatchConflictResolution | null,
  session: ConflictSession
): Promise<string | null> {
  // 读取本地文件
  let localContent: string;
  try {
    localContent = fileService.readFile(localPath);
  } catch {
    // 文件不存在,直接使用远程版本
    return remoteContent;
  }

  // 检查是否有差异
  if (!hasFileConflict(localContent, remoteContent)) {
    // 没有差异,无需处理
    return null; // null 表示不需要更新
  }

  // 用户此前点过“跳过”:后续差异一律保留本地版本且不再弹窗
  if (session.skipRemaining) {
    session.skippedBySession++;
    return null;
  }

  // 有冲突,根据批量策略处理
  if (batchResolution === BatchConflictResolution.USE_LOCAL_ALL) {
    return null; // 使用本地版本,不更新
  }

  if (batchResolution === BatchConflictResolution.USE_REMOTE_ALL) {
    return remoteContent; // 使用远程版本
  }

  // 逐个询问
  const diffReport = generateDiffReport(localContent, remoteContent, filename);
  const conflict: FileConflict = {
    formName,
    filename,
    localPath,
    diffReport
  };

  const resolution = await showDiffPreview({
    ...conflict,
    localContent,
    remoteContent
  });

  if (resolution === ConflictResolution.USE_REMOTE) {
    return remoteContent; // 使用远程版本
  }

  if (resolution === ConflictResolution.SKIP) {
    // 用户放弃本次逐项确认：当前文件保留本地版本,并让本次同步剩余差异全部跳过。
    // 当前文件本身也算被跳过的差异,一并计数。
    session.skipRemaining = true;
    session.skippedBySession++;
    return null;
  }

  return null; // 使用本地版本或直接关闭面板
}

/**
 * 在表单记录中根据 formCode 查找条目
 */
function findFormByCode(
  forms: Record<string, CmaxFormEntry>,
  formCode: string
): { suffix: string; entry: CmaxFormEntry } | undefined {
  for (const [suffix, entry] of Object.entries(forms)) {
    if (entry.formCode === formCode) {
      return { suffix, entry };
    }
  }
  return undefined;
}

async function syncAppFolderName(
  appFolderPath: string,
  codeFolderPath: string,
  appSuffix: string,
  config: CmaxConfig,
  workspaceConfig: CmaxWorkspaceConfig
): Promise<string> {
  const latestApplication = await h3yunApi.getApplication(config.appCode);

  if (latestApplication.appName !== config.appName) {
    fileService.saveFailedNodesReport(codeFolderPath, config.appName, []);
    const renamedFolderPath = fileService.renameFolderWithSuffix(appFolderPath, latestApplication.appName, appSuffix);
    config.appName = latestApplication.appName;
    fileService.createCmaxConfig(
      codeFolderPath,
      appSuffix,
      config.appCode,
      workspaceConfig.engineCode || '',
      config.appName,
      config.forms,
       workspaceConfig.h3yunApiVersion,
       workspaceConfig.systemUserId
    );
    return renamedFolderPath;
  }

  config.appName = latestApplication.appName;
  return appFolderPath;
}

/**
 * 各同步范围在提示文案中的名称
 */
const SYNC_SCOPE_LABELS: Record<SyncScope, string> = {
  all: '表单设计、代码、自动化与流程设计',
  formDesign: '表单设计',
  code: '代码',
  automation: '自动化',
  businessRule: '业务规则',
  workflow: '流程设计'
};

/**
 * 获取同步范围的中文名称
 */
function getScopeLabel(scope: SyncScope): string {
  return SYNC_SCOPE_LABELS[scope];
}

/**
 * 在“氚云代码”目录下按应用后缀查找实际存在的应用目录。
 * 应用在氚云改名后本地目录名可能与 cmax.json 中的名称不一致,
 * 因此批量同步必须按后缀定位,避免按名称拼路径时找错目录。
 */
function findAppFolderBySuffix(codeFolderPath: string, suffix: string): string | undefined {
  const folderName = listSubfolders(codeFolderPath).find((name) => {
    const suffixMatch = name.match(/\((a[0-9a-z]{5,32})\)$/);
    return suffixMatch?.[1] === suffix;
  });
  return folderName ? path.join(codeFolderPath, folderName) : undefined;
}

/**
 * 在应用目录下按表单后缀查找实际存在的表单目录。
 * 同步代码时不重命名目录,目录名可能与 cmax.json 中的表单名称不一致,
 * 因此必须按后缀定位真实目录,避免按名称拼路径时写出重复目录。
 */
function findFormFolderBySuffix(appFolderPath: string, suffix: string): string | undefined {
  const suffixPattern = `(${suffix})`;
  const folderName = listSubfolders(appFolderPath).find((name) => name.endsWith(suffixPattern));
  return folderName ? path.join(appFolderPath, folderName) : undefined;
}

/**
 * 同步项目命令处理器
 * @param uri 选中的文件夹 URI(从右键菜单传入)
 * @param scope 同步范围,默认同步表单设计、代码与自动化
 * @param options 批量同步选项;提供 codeFolderPath 和 appSuffix 时直接同步指定应用
 */
export async function handleSyncProject(
  uri?: vscode.Uri,
  scope: SyncScope = 'all',
  options: SyncProjectRunOptions = {}
): Promise<void> {
  let appFolderPath = '';
  let codeFolderPath: string;
  let appSuffix: string;

  if (options.codeFolderPath && options.appSuffix) {
    // 批量同步入口:直接按配置中的应用后缀定位,不依赖右键选中的目录。
    codeFolderPath = options.codeFolderPath;
    appSuffix = options.appSuffix;
  } else {
    // 获取应用文件夹路径
    if (uri) {
      appFolderPath = uri.fsPath;
    } else {
      // 如果没有传入 URI,尝试从活动编辑器或工作区推断
      const activeEditor = vscode.window.activeTextEditor;
      if (activeEditor) {
        appFolderPath = activeEditor.document.uri.fsPath;
      } else {
        vscode.window.showErrorMessage('请右键点击应用文件夹执行同步操作');
        return;
      }
    }

    // 检查是否包含 cmax.json
    if (path.basename(path.dirname(appFolderPath)) !== CODE_FOLDER_NAME) {
      vscode.window.showErrorMessage('所选文件夹不是有效的氚云应用文件夹(不在氚云代码目录下)');
      return;
    }

    codeFolderPath = path.dirname(appFolderPath);
    const appSuffixMatch = path.basename(appFolderPath).match(/\((a[0-9a-z]{5,32})\)$/);
    if (!appSuffixMatch) {
      vscode.window.showErrorMessage('所选文件夹不是有效的氚云应用文件夹(缺少应用后缀)');
      return;
    }
    appSuffix = appSuffixMatch[1];
  }

  if (!fileService.hasCmaxConfig(codeFolderPath)) {
    if (options.codeFolderPath) {
      throw new Error('氚云代码目录缺少 cmax.json');
    }
    vscode.window.showErrorMessage('所选氚云代码目录缺少 cmax.json');
    return;
  }

  const reportInfo = (message: string): void => {
    if (options.onInfo) {
      options.onInfo(message);
    } else {
      void vscode.window.showInformationMessage(message);
    }
  };
  const reportWarning = (message: string): void => {
    if (options.onWarning) {
      options.onWarning(message);
    } else {
      void vscode.window.showWarningMessage(message);
    }
  };
  const throwIfCancelled = (): void => {
    if (options.isCancelled?.()) {
      throw new SyncCancelledError();
    }
  };

  // 读取配置
  let config: CmaxConfig;
  let workspaceConfig: CmaxWorkspaceConfig;
  try {
    workspaceConfig = fileService.readWorkspaceConfig(codeFolderPath);
    config = fileService.readCmaxConfig(codeFolderPath, appSuffix);
  } catch (error) {
    const message = `读取配置文件失败: ${error instanceof Error ? error.message : String(error)}`;
    if (options.codeFolderPath) {
      throw new Error(message);
    }
    vscode.window.showErrorMessage(message);
    return;
  }

  if (!appFolderPath) {
    appFolderPath = findAppFolderBySuffix(codeFolderPath, appSuffix) ?? '';
  }
  if (!appFolderPath || !folderExists(appFolderPath)) {
    throw new Error(`应用目录不存在: ${config.appName}(${appSuffix}),请重新构建项目`);
  }

  fileService.ensureGitIgnore(codeFolderPath);

  // 每次同步开始时清理上一次同步留下的失败报告,本次如有异常会重新生成。
  fileService.saveFailedNodesReport(codeFolderPath, config.appName, []);

  throwIfCancelled();
  const engineCode = await ensureEngineCode(workspaceConfig, codeFolderPath);
  if (!engineCode) {
    reportInfo('已取消同步');
    if (options.codeFolderPath) {
      throw new SyncCancelledError('已取消同步', true);
    }
    return;
  }
  let h3Token: string;
  try {
    h3Token = fileService.readToken(codeFolderPath);
  } catch (error) {
    throwIfCancelled();
    await promptForUpdateGuide(
      '“氚云代码”目录下没有可用的 .h3token 文件，可能仍在使用旧版目录方案。请查看更新指南，并重新构建一次项目。'
    );
    const token = await promptForTokenWithProjectInfo(
      `当前项目缺少可用的 .h3token 文件,请重新输入 Token。\n\n${error instanceof Error ? error.message : String(error)}`
    );

    if (!token) {
      reportInfo('已取消同步');
      if (options.codeFolderPath) {
        throw new SyncCancelledError('已取消同步', true);
      }
      return;
    }

    fileService.saveToken(codeFolderPath, token);
    fileService.ensureGitIgnore(codeFolderPath);
    h3Token = token;
  }

  // Token 可能来自其他企业（例如从其他项目的“氚云代码”目录复制了 .h3token）。
  // 提前解码 JWT 中的 enginecode 比对，避免用其他企业的 Token 继续同步；
  // 否则接口会返回其他企业的空应用/空表单，可能被误判为“应用下没有表单”。
  const tokenEngineCode = readEngineCodeFromToken(h3Token);
  if (tokenEngineCode && engineCode && tokenEngineCode !== engineCode) {
    throwIfCancelled();
    const newToken = await promptForTokenWithProjectInfo(
      '当前 .h3token 属于其他企业，与项目 cmax.json 中的企业引擎编码不一致。\n'
      + '请重新输入本项目的 h3_token（需属于当前企业），避免按其他企业的数据同步或清理本地文件。'
    );
    if (!newToken) {
      reportInfo('已取消同步');
      if (options.codeFolderPath) {
        throw new SyncCancelledError('已取消同步', true);
      }
      return;
    }
    const newTokenEngineCode = readEngineCodeFromToken(newToken);
    if (newTokenEngineCode && newTokenEngineCode !== engineCode) {
      throw new Error('新输入的 Token 仍属于其他企业，与当前项目的企业引擎编码不一致，已停止同步');
    }
    fileService.saveToken(codeFolderPath, newToken);
    fileService.ensureGitIgnore(codeFolderPath);
    h3Token = newToken;
  }

  // 设置认证信息
  throwIfCancelled();
  h3yunApi.setApiVersion(workspaceConfig.h3yunApiVersion);
  h3yunApi.setToken(h3Token, engineCode);

  // 企业名称注册后基本不变：根配置已有值时直接复用，只有缺失才查询接口。
  // 同步时根 cmax.json 已存在，补查不会产生额外配置；查询失败保持缺失，不影响同步。
  await ensureCompanyName(codeFolderPath);

  // 应用名称更新失败不应中断同步：名称只影响目录名，接口暂时查不到时保留本地名称并提示一次。
  let appNameWarningShown = false;
  const updateAppFolderName = async (): Promise<void> => {
    try {
      appFolderPath = await syncAppFolderName(appFolderPath, codeFolderPath, appSuffix, config, workspaceConfig);
    } catch (error) {
      if (!appNameWarningShown) {
        appNameWarningShown = true;
        reportWarning(`获取或更新应用名称失败: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  };
  await updateAppFolderName();

  // 显示进度条。整体同步保持原有标题,分项同步在标题中标明范围。
  const scopeLabel = getScopeLabel(scope);
  // 用于“获取表单××失败”这类拼接文案,避免出现“表单表单设计”这类重复。
  // 控制台沿用改前文案(all 下为“代码”),抛错文案保持改前的“表单代码”。
  const contentLabel = scope === 'automation'
    ? '自动化'
    : (scope === 'formDesign' ? '表单设计' : '代码');
  const fetchLabel = scope === 'formDesign' ? '表单设计' : '表单代码';
  // 只有整体同步和“同步表单设计”按氚云最新表单列表处理应用下表单的增减:
  // 新增表单建目录、重命名变更名称的表单、清理已删除的表单。
  // “同步代码”“同步自动化”“同步业务规则”“同步流程设计”只处理本地已有表单目录,不新增、不重命名、不删除任何表单目录。
  const handlesStructure = scope !== 'code' && scope !== 'automation' && scope !== 'businessRule' && scope !== 'workflow';
  const progressTitle = scope === 'all'
    ? `正在同步应用: ${config.appName}`
    : `正在同步${scopeLabel}: ${config.appName}`;

  const runSync = async (
    progress: vscode.Progress<{ message?: string; increment?: number }>
  ): Promise<void> => {
      try {
        throwIfCancelled();
        progress.report({ message: '正在验证 Token 并获取最新数据...', increment: 5 });

        // 同步自动化只需要自动化配置本身，不需要表单列表与表单结构。
        // 必须放在 getForms 之前：getForms 会为应用下每个表单各发一次 LoadForm 请求（并发 10），
        // 表单多的应用会瞬间产生几十个并发请求，而写 automation.md 完全用不到这些数据。
        // 放在这里后，同步自动化对每个应用只发 1 次请求，并发压力最小。
        if (scope === 'automation') {
          throwIfCancelled();
          progress.report({ message: '正在获取自动化配置...', increment: 20 });
          const result = await fetchAutomationsWithTokenRetry(
            config,
            workspaceConfig,
            engineCode,
            codeFolderPath,
            (message, increment) => progress.report({ message, increment }),
            options.isCancelled
          );

          const { formAutomations } = result;
          throwIfCancelled();
          progress.report({ message: '正在写入 automation.md...', increment: 50 });

           const automationSummary = writeAutomationFiles(appFolderPath, config.forms, formAutomations);

           fileService.updateLastSyncTime(codeFolderPath, appSuffix);

           const skippedSummary = automationSummary.skippedCount > 0
             ? `, 跳过本地未同步的表单: ${automationSummary.skippedCount}`
             : '';
           const summary = `【${config.appName}】自动化同步完成! 表单: ${automationSummary.writtenCount}, 自动化: ${automationSummary.automationCount}, 无自动化表单: ${automationSummary.emptyCount}${skippedSummary}`;
           reportInfo(summary);
          return;
        }

        // 业务规则是老版本氚云的功能(新版已禁用),因此只在“从氚云分项同步”中提供,
        // 不纳入“从氚云构建”和“从氚云同步”。与同步自动化一样放在 getForms 之前:
        // 写 business-rule.md 只需要 config.forms 中的表单编码,不需要表单列表与 LoadForm。
        if (scope === 'businessRule') {
          throwIfCancelled();
          const targets = toLocalFormRefs(appFolderPath, config.forms);
          if (targets.length === 0) {
            fileService.updateLastSyncTime(codeFolderPath, appSuffix);
            reportInfo(`【${config.appName}】该应用下没有已同步到本地的表单，无需同步业务规则。`);
            return;
          }

          progress.report({ message: '正在获取业务规则...', increment: 20 });
          const result = await fetchBusinessRulesWithTokenRetry(
            config,
            workspaceConfig,
            engineCode,
            codeFolderPath,
            targets,
            (message, increment) => progress.report({ message, increment }),
            options.isCancelled
          );

          throwIfCancelled();
          progress.report({ message: '正在写入 business-rule.md...', increment: 60 });
          const summary = writeBusinessRuleFiles(appFolderPath, config.forms, result.rulesByFormCode);

          progress.report({ message: '完成!', increment: 100 });
          fileService.updateLastSyncTime(codeFolderPath, appSuffix);

          const skippedSummary = summary.skippedCount > 0
            ? `, 跳过本地未同步的表单: ${summary.skippedCount}`
            : '';
          const failedSummary = result.failures.length > 0
            ? `, 失败: ${result.failures.length}`
            : '';
          const message = `【${config.appName}】业务规则同步完成! 表单: ${summary.writtenCount}, 规则: ${summary.ruleCount}, 无规则表单: ${summary.emptyCount}${skippedSummary}${failedSummary}`;

          if (result.failures.length > 0) {
            const failureNames = result.failures.map((failure) => failure.formName).join('、');
            reportWarning(
              `${message}\n\n以下表单的业务规则获取失败，本地 business-rule.md 保持原样: ${failureNames}`
            );
          } else {
            reportInfo(message);
          }
          return;
        }

        if (scope === 'workflow') {
          throwIfCancelled();
          const targets = toLocalFormRefs(appFolderPath, config.forms);
          if (targets.length === 0) {
            fileService.updateLastSyncTime(codeFolderPath, appSuffix);
            reportInfo(`【${config.appName}】该应用下没有已同步到本地的表单，无需同步流程设计。`);
            return;
          }

          progress.report({ message: '正在获取流程设计...', increment: 20 });
          // 字段索引只扫描一次：拉取阶段用它翻译参与人字段引用，
          // 写入阶段用它翻译子流程的目标表单，两处共用同一份。
          const workflowFieldLabels = collectAllFieldLabels(codeFolderPath);
          const result = await fetchWorkflowsWithTokenRetry(
            config,
            workspaceConfig,
            engineCode,
            codeFolderPath,
            targets,
            (message, increment) => progress.report({ message, increment }),
            options.isCancelled,
            workflowFieldLabels
          );

          throwIfCancelled();
          progress.report({ message: '正在写入 workflow.md...', increment: 60 });
          const summary = writeWorkflowFiles(
            appFolderPath,
            config.forms,
            result.workflowsByFormCode,
            workflowFieldLabels
          );

          progress.report({ message: '完成!', increment: 100 });
          fileService.updateLastSyncTime(codeFolderPath, appSuffix);

          const skippedSummary = summary.skippedCount > 0
            ? `, 跳过本地未同步的表单: ${summary.skippedCount}`
            : '';
          const failedSummary = result.failures.length > 0
            ? `, 失败: ${result.failures.length}`
            : '';
          const message = `【${config.appName}】流程设计同步完成! 表单: ${summary.writtenCount}, 节点: ${summary.activityCount}, 连线: ${summary.ruleCount}${skippedSummary}${failedSummary}`;

          if (result.failures.length > 0) {
            const failureNames = result.failures.map((failure) => failure.formName).join('、');
            reportWarning(
              `${message}\n\n以下表单的流程设计获取失败，本地 workflow.md 保持原样: ${failureNames}`
            );
          } else {
            reportInfo(message);
          }
          return;
        }

        // Step 1: 获取最新的表单列表
        throwIfCancelled();
        let forms;
        const knownFormCodes = new Set(
          Object.values(config.forms).map((form) => form.formCode)
        );
        try {
          forms = await h3yunApi.getForms(config.appCode, knownFormCodes);
        } catch (apiError) {
          const errorMsg = apiError instanceof Error ? apiError.message : String(apiError);
          
          // 检查是否是 Token 失效
          if (errorMsg.includes('401') || errorMsg.includes('认证') || errorMsg.includes('token') || errorMsg.includes('Token')) {
            throwIfCancelled();
            // 提示用户重新输入 Token
            const newToken = await promptForTokenWithProjectInfo('Token 已失效,请重新输入 h3_token 后继续同步');
            
            if (!newToken) {
              throw new SyncCancelledError('已取消同步', true);
            }

            // 更新 Token 并重试
            h3yunApi.setToken(newToken, engineCode);
            fileService.saveToken(codeFolderPath, newToken);
            fileService.ensureGitIgnore(codeFolderPath);
            
            progress.report({ message: '正在使用新 Token 重新获取数据...', increment: 5 });
            forms = await h3yunApi.getForms(config.appCode, knownFormCodes);
          } else {
            throw apiError;
          }
        }

        await updateAppFolderName();
        throwIfCancelled();
        const loadFormFailures = h3yunApi.consumeLoadFormFailures();

        if (loadFormFailures.length > 0) {
          const failureNames = loadFormFailures.map((failure) => failure.name).join('、');
          fileService.saveFailedNodesReport(codeFolderPath, config.appName, loadFormFailures);
          const loadFailureMessage = `本次同步无法确认以下表单的最新结构: ${failureNames}\n请重试同步,本次不会删除任何表单文件夹。`;
          if (options.codeFolderPath) {
            reportWarning(loadFailureMessage);
          } else {
            await vscode.window.showWarningMessage(loadFailureMessage, { modal: true });
          }
          throw new Error('表单列表获取异常,已取消本次同步');
        }

        // 整体同步先确认自动化接口可用,再进行目录、配置和表单代码写入。
        // 这样自动化请求失败时不会留下“代码已更新、自动化未更新”的部分结果。
        let automationResult: AutomationFetchResult | undefined;
        let automationSummary: ReturnType<typeof writeAutomationFiles> | undefined;
        let workflowFetchResult: WorkflowFetchResult | undefined;
        let workflowSummary: ReturnType<typeof writeWorkflowFiles> | undefined;
        // 自动化与流程设计共用同一份字段索引,只扫描一次 fields.md。
        let fieldLabels: ReturnType<typeof collectAllFieldLabels> | undefined;
        if (scope === 'all') {
          progress.report({ message: '正在获取自动化配置...', increment: 10 });
          fieldLabels = collectAllFieldLabels(codeFolderPath);
          automationResult = await fetchAutomationsWithTokenRetry(
            config,
            workspaceConfig,
            engineCode,
            codeFolderPath,
            (message, increment) => progress.report({ message, increment }),
            options.isCancelled,
            fieldLabels
          );

          // 流程设计与自动化一样按应用整体拉取,放在写入表单文件之前,
          // 避免留下“表单已更新、流程未更新”的部分结果。
          // 没有表单时无需拉取流程(写入阶段也会因为目录不存在而空转)。
          if (forms.length > 0) {
            throwIfCancelled();
            progress.report({ message: '正在获取流程设计...', increment: 5 });
            workflowFetchResult = await fetchWorkflowsWithTokenRetry(
              config,
              workspaceConfig,
              engineCode,
              codeFolderPath,
              forms.map((form) => ({ formCode: form.formCode, formName: form.formName })),
              (message, increment) => progress.report({ message, increment }),
              options.isCancelled,
              fieldLabels
            );
          }
        }

        if (forms.length === 0) {
          throwIfCancelled();
          reportWarning(`【${config.appName}】该应用下没有表单`);

          if (scope === 'all' && automationResult) {
            // 远端没有表单时先清理旧表单的自动化文件,随后按整体同步规则删除旧目录。
            automationSummary = writeAutomationFiles(appFolderPath, config.forms, automationResult.formAutomations);
          }

          // 同步代码不处理表单增减,遇到空列表时保留本地全部表单目录和配置。
          if (!handlesStructure) {
            fileService.updateLastSyncTime(codeFolderPath, appSuffix);
            return;
          }

          for (const suffix of Object.keys(config.forms || {})) {
            const formFolderPath = path.join(appFolderPath, buildFolderName(config.forms[suffix].formName, suffix));
            fileService.deleteFolderIfExists(formFolderPath);
          }
          fileService.createCmaxConfig(
            codeFolderPath,
            appSuffix,
            config.appCode,
            workspaceConfig.engineCode || '',
            config.appName,
            {},
            workspaceConfig.h3yunApiVersion,
            workspaceConfig.systemUserId
          );
          fileService.updateLastSyncTime(codeFolderPath, appSuffix);
          fileService.saveFailedNodesReport(codeFolderPath, config.appName, loadFormFailures);
          saveProjectReadme(codeFolderPath);
          return;
        }

        // Step 2: 预先检测所有冲突
        throwIfCancelled();
        progress.report({ message: '正在检测文件差异...', increment: 10 });

        // 表单重命名属于结构变更,只有处理结构的范围才执行。
        const structureForms = handlesStructure ? forms : [];
        for (const form of structureForms) {
          const existingEntry = findFormByCode(config.forms, form.formCode);
          if (!existingEntry || existingEntry.entry.formName === form.formName) continue;

          const currentFormFolderPath = path.join(
            appFolderPath,
            buildFolderName(existingEntry.entry.formName, existingEntry.suffix)
          );
          fileService.renameFolderWithSuffix(currentFormFolderPath, form.formName, existingEntry.suffix);
          existingEntry.entry.formName = form.formName;
          fileService.createCmaxConfig(
            codeFolderPath,
            appSuffix,
            config.appCode,
            workspaceConfig.engineCode || '',
            config.appName,
            config.forms,
            workspaceConfig.h3yunApiVersion,
            workspaceConfig.systemUserId
          );
        }
        
        // 首先获取本次同步范围内的表单内容,用于检测冲突。
        // 同步代码只为本地已有表单目录拉取内容,跳过的表单不发请求。
        const targetForms = handlesStructure ? forms : forms.filter((form) => {
          const entry = findFormByCode(config.forms, form.formCode);
          return !!entry && !!findFormFolderBySuffix(appFolderPath, entry.suffix);
        });

        const formCodesMap = new Map<string, FormCodesResult>();
        await mapWithConcurrency(targetForms, FORM_REQUEST_CONCURRENCY, async (form) => {
          try {
            throwIfCancelled();
            const codesResult = await h3yunApi.getFormCodes(form.formCode, scope, form.formName);
            formCodesMap.set(form.formCode, codesResult);
          } catch (error) {
            if (error instanceof SyncCancelledError) {
              throw error;
            }
            console.error(`获取表单 "${form.formName}" ${contentLabel}失败:`, error);
          }
        });

        // 检测冲突数量
        let conflictCount = 0;
        for (const form of targetForms) {
          const existingEntry = findFormByCode(config.forms, form.formCode);
          if (!existingEntry) continue;

          const formFolderPath = handlesStructure
            ? path.join(appFolderPath, buildFolderName(existingEntry.entry.formName, existingEntry.suffix))
            : findFormFolderBySuffix(appFolderPath, existingEntry.suffix);
          if (!formFolderPath) continue;

          const codesResult = formCodesMap.get(form.formCode);
          if (!codesResult) continue;

          for (const [filename, remoteContent] of Object.entries(codesResult.files)) {
            // 字段表不参与冲突检测,同步时直接覆盖
            if (filename === 'fields.md' || remoteContent === undefined) continue;

            const localPath = path.join(formFolderPath, filename);
            try {
              const localContent = fileService.readFile(localPath);
              if (hasFileConflict(localContent, remoteContent)) {
                conflictCount++;
              }
            } catch {
              // 文件不存在,不算冲突
            }
          }
        }

        // 如果有冲突,询问用户如何处理
        let batchResolution: BatchConflictResolution | null = null;
        if (conflictCount > 0) {
          throwIfCancelled();
          batchResolution = await showBatchConflictDialog(conflictCount);
          
          if (batchResolution === null) {
            // 用户取消：单应用同步由 runSync 捕获并静默结束，批量模式跳过该应用。
            throw new SyncCancelledError();
          }
        }

        // 逐个询问时,允许用户在某个文件上选择“跳过后续所有差异确认”,之后不再弹窗
        const conflictSession = createConflictSession();

        // Step 3: 循环处理每个表单
        const updatedFormsRecord: Record<string, CmaxFormEntry> = {};
        const usedFormMappings = new Map(
          Object.entries(config.forms).map(([suffix, entry]) => [suffix, entry.formCode] as [string, string])
        );
        const totalForms = forms.length;
        let successCount = 0;
        let failCount = 0;
        let skippedCount = 0;
        for (let i = 0; i < totalForms; i++) {
          throwIfCancelled();
          const form = forms[i];

          progress.report({
            message: `正在同步表单 ${i + 1}/${totalForms}: ${form.formName}...`,
            increment: undefined
          });

          let createdFormFolderPath: string | undefined;
          const existingEntry = findFormByCode(config.forms, form.formCode);

          // 同步代码只处理本地已有表单目录:
          // 氚云新增的表单、配置有记录但目录已不存在的表单都直接跳过,不新建目录。
          // 目录按后缀定位,避免表单在氚云改名后本地目录名与配置不一致导致写错位置。
          let lockedFormFolderPath: string | undefined;
          if (!handlesStructure) {
            lockedFormFolderPath = existingEntry
              ? findFormFolderBySuffix(appFolderPath, existingEntry.suffix)
              : undefined;

            if (!lockedFormFolderPath) {
              console.log(`同步代码跳过本地不存在的表单目录: ${form.formName}(${form.formCode})`);
              skippedCount++;
              continue;
            }
          }

          try {
            let formFolderPath: string | undefined = lockedFormFolderPath;
            let formSuffix: string | undefined;

            if (existingEntry) {
              formSuffix = existingEntry.suffix;
              formFolderPath = formFolderPath
                || path.join(appFolderPath, buildFolderName(existingEntry.entry.formName, formSuffix));
            }

            const codesResult = formCodesMap.get(form.formCode);
            if (!codesResult) {
              throw new Error(`无法获取${fetchLabel}`);
            }
            const codes = codesResult.files;

            if (!existingEntry) {
              const result = fileService.createFormFolder(
                appFolderPath,
                form.formName,
                form.formCode,
                usedFormMappings
              );
              formFolderPath = result.folderPath;
              formSuffix = result.suffix;
              createdFormFolderPath = formFolderPath;
            }

            if (!formFolderPath || !formSuffix) {
              throw new Error('无法确定表单目录');
            }

            throwIfCancelled();
            for (const [filename, remoteContent] of Object.entries(codes)) {
              if (remoteContent === undefined) continue;

              const localPath = path.join(formFolderPath, filename);

              if (filename === 'fields.md') {
                fileService.deleteFileIfExists(path.join(formFolderPath, 'fields.json'));
                fileService.saveFile(localPath, remoteContent);
              } else {
                const finalContent = await handleFileConflict(
                  localPath,
                  remoteContent,
                  form.formName,
                  filename,
                  batchResolution,
                  conflictSession
                );

                if (finalContent !== null && finalContent !== undefined) {
                  fileService.saveFile(localPath, finalContent);
                } else if (finalContent === null && !fileService.fileExists(localPath)) {
                  fileService.saveFile(localPath, remoteContent);
                }
              }
            }

            // 列表代码成功获取时，仅清理上次清单中记录的自定义列表页 .vue：
            // viewPageId 已不在响应中时删除对应文件；
            // viewPageId 仍在响应且本次成功生成新文件名时，删除 displayName 变化后的旧文件；
            // 仍在响应但本次未生成 vue（无可用模板或解析失败）的页面保留本地旧文件并继续登记到清单。
            let nextCustomListViewFiles = existingEntry?.entry.customListViewFiles;
            if (codesResult.customListViewPageIds && codesResult.customListViewFiles) {
              const cleanupResult = fileService.deleteStaleCustomListViewFiles(
                formFolderPath,
                existingEntry?.entry.customListViewFiles,
                codesResult.customListViewPageIds,
                codesResult.customListViewFiles
              );
              nextCustomListViewFiles = Object.keys(cleanupResult.remaining).length > 0
                ? cleanupResult.remaining
                : undefined;
            }

            // “同步代码”等不处理结构的范围会直接沿用 config.forms 写回 cmax.json，
            // 因此这里同步更新既有条目的自定义列表页清单。
            if (existingEntry) {
              if (nextCustomListViewFiles) {
                existingEntry.entry.customListViewFiles = nextCustomListViewFiles;
              } else {
                delete existingEntry.entry.customListViewFiles;
              }
            }

            updatedFormsRecord[formSuffix] = {
              formCode: form.formCode,
              formName: form.formName,
              ...(form.groupPath ? { groupPath: form.groupPath } : {}),
              ...(nextCustomListViewFiles ? { customListViewFiles: nextCustomListViewFiles } : {})
            };

            successCount++;
          } catch (error) {
            if (error instanceof SyncCancelledError) {
              throw error;
            }
            console.error(`同步表单 "${form.formName}" 失败:`, error);
            if (createdFormFolderPath && !existingEntry) {
              fileService.deleteFolderIfExists(createdFormFolderPath);
            }
            if (existingEntry) {
              // 同步失败时保留既有映射，避免下次同步把该目录当成已删除表单。
              updatedFormsRecord[existingEntry.suffix] = existingEntry.entry;
            }
            failCount++;
            reportWarning(
              `表单 "${form.formName}" 同步失败: ${error instanceof Error ? error.message : String(error)}`
            );
          }
        }

        // 删除旧表单目录前再确认一次,避免关闭 Webview 后继续执行破坏性清理。
        // 删除开始后不再中断,确保随后的 cmax.json 写入与目录清理保持一致。
        throwIfCancelled();
        let deletedFormCount = 0;
        if (handlesStructure && failCount === 0) {
          // 已知表单的 LoadForm 异常会提前终止同步,这里仅清理明确不在节点列表中的旧目录。
          const latestFormCodes = new Set(forms.map((form) => form.formCode));
          const deletedFormSuffixes = new Set(
            Object.entries(config.forms)
              .filter(([, entry]) => !latestFormCodes.has(entry.formCode))
              .map(([suffix]) => suffix)
          );

          for (const folderName of listSubfolders(appFolderPath)) {
            const suffixMatch = folderName.match(/\((f[0-9a-z]{5,32})\)$/);
            if (!suffixMatch || !deletedFormSuffixes.has(suffixMatch[1])) continue;

            fileService.deleteFolderIfExists(path.join(appFolderPath, folderName));
            deletedFormCount++;
          }
        }

        const codeFailures = h3yunApi.consumeCodeFailures();

        // Step 4: 更新 cmax.json 配置文件
        // 同步代码不处理表单增减,保留原有表单映射,避免把已删除或新增的表单误写进配置。
        progress.report({ message: '正在更新配置文件...', increment: 95 });
        fileService.createCmaxConfig(
          codeFolderPath,
          appSuffix,
          config.appCode,
          workspaceConfig.engineCode || '',
          config.appName,
          handlesStructure ? updatedFormsRecord : config.forms,
          workspaceConfig.h3yunApiVersion,
          workspaceConfig.systemUserId
        );

        if (scope === 'all' && automationResult) {
          // 整体同步同时更新自动化,直接覆盖 automation.md,不参与代码冲突确认。
          automationSummary = writeAutomationFiles(
            appFolderPath,
            handlesStructure ? updatedFormsRecord : config.forms,
            automationResult.formAutomations
          );
        }

        if (scope === 'all' && workflowFetchResult) {
          // 流程设计与自动化一样直接覆盖 workflow.md,不参与代码冲突确认。
          // 接住统计结果,避免用“远端拉取数量”冒充“实际写入数量”。
          // 字段索引与自动化共用同一份,只扫描一次 fields.md。
          workflowSummary = writeWorkflowFiles(
            appFolderPath,
            handlesStructure ? updatedFormsRecord : config.forms,
            workflowFetchResult.workflowsByFormCode,
            fieldLabels
          );
        }
        fileService.updateLastSyncTime(codeFolderPath, appSuffix);
        fileService.saveFailedNodesReport(codeFolderPath, config.appName, loadFormFailures);
        saveProjectReadme(codeFolderPath);

        progress.report({ message: '完成!', increment: 100 });

        // 显示同步结果
        const deletedSummary = deletedFormCount > 0 ? `, 删除表单: ${deletedFormCount}` : '';
        const skippedSummary = skippedCount > 0 ? `, 跳过本地未同步的表单: ${skippedCount}` : '';
        const completionPrefix = scope === 'all' ? '同步完成!' : `${scopeLabel}同步完成!`;
        const automationText = automationSummary
          ? `, 自动化: ${automationSummary.automationCount}`
          : '';
        const workflowText = workflowSummary && workflowFetchResult
          ? `, 流程: ${countEnabledWorkflows(workflowFetchResult.workflowsByFormCode)}`
          : '';
        const standardCodeFailures = codeFailures.filter((failure) => failure.part !== 'customList');
        const customListFailures = codeFailures.filter((failure) => failure.part === 'customList');
        const codeFailureFormCount = new Set(standardCodeFailures.map((failure) => failure.formCode)).size;
        const customListFailureFormCount = new Set(customListFailures.map((failure) => failure.formCode)).size;
        const codeFailureSummary = codeFailureFormCount > 0 ? `, 代码获取失败: ${codeFailureFormCount}` : '';
        const customListFailureSummary = customListFailureFormCount > 0
          ? `, 自定义列表页告警: ${customListFailureFormCount}`
          : '';
        const summary = `【${config.appName}】${completionPrefix} 成功: ${successCount}, 失败: ${failCount}, 总计: ${totalForms}${skippedSummary}${deletedSummary}${automationText}${workflowText}${codeFailureSummary}${customListFailureSummary}`;

        // 用户在差异预览里点过“放弃确认”:差异文件全部保留本地版本,需要明确引导重新同步并统一处理
        const conflictSkipCount = conflictSession.skippedBySession;
        if (conflictSkipCount > 0) {
          const skipMessage = `${summary}\n\n已放弃差异确认: 共 ${conflictSkipCount} 个有差异的文件保留了本地版本。\n`
            + '如需统一处理,请重新执行一次同步,并在批量提示中选择“全部使用本地版本”或“全部使用远程版本”。';
          if (options.codeFolderPath) {
            reportWarning(skipMessage);
          } else {
            await vscode.window.showWarningMessage(skipMessage, { modal: true });
          }
          return;
        }

        if (failCount === 0 && codeFailures.length === 0) {
          reportInfo(summary);
        } else {
          const codeFailureGroups = new Map<string, { name: string; parts: Set<string> }>();
          standardCodeFailures.forEach((failure) => {
            const key = failure.formCode;
            const group = codeFailureGroups.get(key) || {
              name: failure.formName || failure.formCode,
              parts: new Set<string>()
            };
            group.parts.add(failure.part === 'form' ? '表单代码' : '列表代码');
            codeFailureGroups.set(key, group);
          });
          const codeFailureDetail = codeFailureGroups.size > 0
            ? `\n\n以下表单的代码获取失败，相关代码文件未更新（新建目录可能尚未生成）:\n${Array.from(codeFailureGroups.values())
              .map((group) => `${group.name}（${Array.from(group.parts).join('、')}）`)
              .join('\n')}`
            : '';
          const customListFailureGroups = new Map<string, { name: string; errors: string[] }>();
          customListFailures.forEach((failure) => {
            const key = failure.formCode;
            const group = customListFailureGroups.get(key) || {
              name: failure.formName || failure.formCode,
              errors: []
            };
            group.errors.push(failure.error);
            customListFailureGroups.set(key, group);
          });
          const customListFailureDetail = customListFailureGroups.size > 0
            ? `\n\n以下表单的自定义列表页存在解析告警，请检查对应 .vue 文件是否正确生成或保留（普通列表代码不受影响）:\n${Array.from(customListFailureGroups.values())
              .map((group) => `${group.name}（${group.errors.join('；')}）`)
              .join('\n')}`
            : '';
          const workflowFailureDetail = workflowFetchResult && workflowFetchResult.failures.length > 0
            ? `\n\n以下表单的流程设计获取失败，本地 workflow.md 保持原样:\n${workflowFetchResult.failures
              .map((failure) => failure.formName || failure.formCode)
              .join('\n')}`
            : '';
          reportWarning(`${summary}${codeFailureDetail}${customListFailureDetail}${workflowFailureDetail}`);
        }
      } catch (error) {
        if (error instanceof SyncCancelledError) {
          if (!options.codeFolderPath) {
            // 单应用同步中用户取消输入或关闭冲突对话框：静默结束。
            reportInfo('已取消同步');
            return;
          }
          throw error;
        }
        const errorMessage = error instanceof Error ? error.message : String(error);
        if (!options.onWarning) {
          vscode.window.showErrorMessage(`【${config.appName}】同步失败: ${errorMessage}`);
        }
        throw error;
      }
  };

  if (options.onProgress) {
    await runSync({
      report: (value: { message?: string }) => {
        if (value.message) {
          options.onProgress?.(value.message);
        }
      }
    });
  } else {
    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: progressTitle,
        cancellable: false
      },
      runSync
    );
  }

  // 同步不再按应用单独提交 Git。整个“氚云代码”目录由系统统一管理 Git,
  // 因此保留本次文件变更,不弹出 commit 信息确认。
}
