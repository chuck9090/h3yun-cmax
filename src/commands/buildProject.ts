import * as vscode from 'vscode';
import * as path from 'path';
import { createHash } from 'crypto';
import { h3yunApi } from '../services/h3yunApi';
import { fileService } from '../services/fileService';
import { gitService } from '../services/gitService';
import { saveProjectReadme } from '../services/projectReadme';
import { ensureCompanyName } from '../services/companyNameService';
import { buildSingleApp, BuildAppResult } from '../services/appBuildService';
import { showBuildWizard, BuildWizardApp, BuildWizardRunContext } from '../ui/buildWizardForm';
import { CmaxConfig } from '../types';
import { CODE_FOLDER_NAME, createFolder, getCodeFolderPath } from '../utils/folderUtils';
import { readEngineCodeFromToken } from '../utils/tokenUtils';

/**
 * 单个应用的构建结果,供最终汇总和 Git 提交使用。
 */
interface AppBuildOutcome {
  appCode: string;
  appName: string;
  success: boolean;
  hasWarning: boolean;
  message?: string;
  appFolderPath?: string;
  result?: BuildAppResult;
}

/**
 * 根据 cmax.json 中的已有配置,把应用列表标记为“新应用/已构建”。
 */
function toWizardApps(
  applications: Array<{ appCode: string; appName: string }>,
  existingApps: Record<string, CmaxConfig>
): BuildWizardApp[] {
  const configByAppCode = new Map(
    Object.values(existingApps).map((config) => [config.appCode, config])
  );

  return applications.map((application) => {
    const existing = configByAppCode.get(application.appCode);
    if (!existing) {
      return {
        appCode: application.appCode,
        appName: application.appName,
        state: 'new' as const
      };
    }
    return {
      appCode: application.appCode,
      appName: application.appName,
      state: 'existing' as const,
      formCount: Object.keys(existing.forms || {}).length
    };
  });
}

/**
 * 判断错误是否表示 Token 失效。
 * 只匹配明确的认证失败特征,避免“授权/认证”这类宽泛词误伤业务错误。
 */
function isTokenErrorMessage(message: string): boolean {
  return /Token 已失效|\b401\b|\b403\b|未登录|登录已过期|登录过期|invalid[_ ]?token|无效的\s*token/i.test(message);
}

/**
 * 把错误信息转换成可读提示。
 * Token 失效时明确引导用户重新查询,而不是原样暴露接口报文。
 */
function describeBuildError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (isTokenErrorMessage(message)) {
    return `Token 已失效或无效，请重新查询应用后重试（${message}）`;
  }
  return message;
}

/**
 * “从氚云构建项目”命令处理器。
 *
 * 流程:填写 engineCode + h3_token → 查询企业下全部应用 → 多选 → 逐个构建。
 * 多个应用复用批量同步的进度展示方式,构建完成后统一提交一次 Git。
 */
export async function handleBuildProject(): Promise<void> {
  const workspaceFolders = vscode.workspace.workspaceFolders;
  if (!workspaceFolders || workspaceFolders.length === 0) {
    vscode.window.showErrorMessage('请先打开一个工作区文件夹');
    return;
  }

  const workspaceRoot = workspaceFolders[0].uri.fsPath;
  const codeFolderPath = getCodeFolderPath(workspaceRoot);
  createFolder(codeFolderPath);

  // 仅当工作区本身就是“氚云代码”目录且已有根配置时,预填 engineCode 与 Token。
  let presetEngineCode: string | undefined;
  let presetToken: string | undefined;
  if (path.basename(workspaceRoot) === CODE_FOLDER_NAME && fileService.hasCmaxConfig(codeFolderPath)) {
    try {
      const workspaceConfig = fileService.readWorkspaceConfig(codeFolderPath);
      const engineCode = workspaceConfig.engineCode?.trim();
      if (Object.keys(workspaceConfig.apps).length > 0 && engineCode) {
        presetEngineCode = engineCode;
      }
    } catch {
      // 根配置无法读取时继续使用空白表单。
    }
    try {
      presetToken = fileService.readToken(codeFolderPath);
    } catch {
      // Token 不存在时由用户输入。
    }
  }

  // 每次构建独立统计结果:同一向导内可能重复构建,避免跨批次累积导致提交信息重复。
  let outcomes: AppBuildOutcome[] = [];
  // 保存第一步查询到的应用列表,构建时直接复用,避免二次请求走到兜底列表导致误判。
  let queriedApps: Array<{ appCode: string; appName: string }> = [];

  const outcome = await showBuildWizard({
    engineCode: presetEngineCode,
    engineCodeReadonly: !!presetEngineCode,
    h3Token: presetToken,

    async listApps(engineCode, h3Token) {
      console.log(`构建查询应用: token指纹=${tokenFingerprint(h3Token)}, engineCode=${engineCode}`);
      // Token 可能来自其他企业（例如从其他项目的 .h3token 复制而来）。
      // 提前比对 JWT 中的 enginecode，避免把其他企业的应用构建进当前项目。
      const tokenEngineCode = readEngineCodeFromToken(h3Token);
      if (tokenEngineCode && tokenEngineCode !== engineCode.trim()) {
        throw new Error('当前 Token 属于其他企业，与填写的企业引擎编码不一致，请重新输入本项目的 h3_token');
      }
      const workspaceConfig = fileService.readWorkspaceConfig(codeFolderPath);
      h3yunApi.setApiVersion(workspaceConfig.h3yunApiVersion);
      h3yunApi.setToken(h3Token, engineCode);

      const { applications, source } = await h3yunApi.getApplicationsWithSource();
      console.log(`构建查询应用列表: 来源=${source}, 数量=${applications.length}`);
      console.log('构建应用列表编码:', applications.map((application) => application.appCode).join(', '));
      queriedApps = applications.map((application) => ({
        appCode: application.appCode,
        appName: application.appName
      }));
      return {
        apps: toWizardApps(applications, fileService.readWorkspaceConfig(codeFolderPath).apps),
        // 站内消息兜底只覆盖产生过消息的应用,此时列表不可作为编码校验依据。
        complete: source === 'list'
      };
    },

    async run(engineCode, h3Token, appCodes, context) {
      console.log(`构建开始: token指纹=${tokenFingerprint(h3Token)}, engineCode=${engineCode}, 应用数=${appCodes.length}`);
      console.log('构建开始收到的应用编码:', JSON.stringify(appCodes));
      // 开始构建前再校验一次，避免绕过应用列表查询直接开始构建时用错企业的 Token。
      const tokenEngineCode = readEngineCodeFromToken(h3Token);
      if (tokenEngineCode && tokenEngineCode !== engineCode.trim()) {
        throw new Error('当前 Token 属于其他企业，与填写的企业引擎编码不一致，请重新输入本项目的 h3_token');
      }
      // 重新设置一次认证信息,保证使用本次查询时的 Token 与引擎编码。
      const workspaceConfig = fileService.readWorkspaceConfig(codeFolderPath);
      h3yunApi.setApiVersion(workspaceConfig.h3yunApiVersion);
      h3yunApi.setToken(h3Token, engineCode);

      // 本次批次的结果单独收集,再次构建时不会与上一批混淆。
      outcomes = [];

      // 首次构建时查询一次 System 用户 ID,后续应用复用。
      let systemUserId = workspaceConfig.systemUserId;
      if (!systemUserId) {
        systemUserId = await h3yunApi.getSystemUserId();
        if (!systemUserId) {
          context.postLog(appCodes[0], 'warning', '无法获取 System 用户 ID，cmax.json 中将不包含 systemUserId 字段。');
        }
      }

      // 企业名称注册后基本不变：已有值时直接复用，只有缺失才查询接口。
      await ensureCompanyName(codeFolderPath);

      let tokenFailed = false;
      try {
        const result = await buildSelectedApps(
          codeFolderPath,
          engineCode,
          systemUserId,
          appCodes,
          queriedApps,
          context,
          outcomes
        );
        tokenFailed = result.tokenFailed;
        return result;
      } finally {
        // Token 失效时不要把无效 Token 写回 .h3token,否则会影响后续同步。
        if (!tokenFailed) {
          fileService.saveToken(codeFolderPath, h3Token);
        }
        fileService.ensureGitIgnore(codeFolderPath);
        saveProjectReadme(codeFolderPath);
      }
    }
  });

  if (!outcome.started) {
    return;
  }

  await offerCommit(codeFolderPath, outcomes);
}

/**
 * 规范化应用编码:去掉所有空白与零宽字符。
 * 接口返回或用户粘贴的编码可能带空格、换行、零宽空格等不可见字符,
 * 前端校验、后端匹配、接口请求都必须使用同一口径,否则会出现"编码没填错却匹配不上"。
 */
function normalizeAppCode(value: string | undefined | null): string {
  return String(value ?? '').replace(/[\s\u200b-\u200d\ufeff]+/g, '');
}

/**
 * 生成 Token 的短指纹用于日志排查，不暴露 Token 本身。
 */
function tokenFingerprint(token: string): string {
  return createHash('sha256').update(token).digest('hex').slice(0, 8);
}

/**
 * 按用户勾选的顺序逐个构建应用,把进度写回向导。
 */
async function buildSelectedApps(
  codeFolderPath: string,
  engineCode: string,
  systemUserId: string | undefined,
  appCodes: string[],
  applications: Array<{ appCode: string; appName: string }>,
  context: BuildWizardRunContext,
  outcomes: AppBuildOutcome[]
): Promise<{ successCount: number; failedCount: number; partialCount: number; cancelled: boolean; tokenFailed: boolean }> {
  // key 使用规范化后的编码,与前端传入保持一致。
  const appByCode = new Map(
    applications.map((application) => [normalizeAppCode(application.appCode), application])
  );

  let successCount = 0;
  let failedCount = 0;
  let partialCount = 0;
  let cancelled = false;
  let tokenFailed = false;

  for (const appCode of appCodes) {
    // 窗口已关闭时停止后续应用,剩余应用会在下方统一标记为未开始。
    if (context.isCancelled()) {
      cancelled = true;
      break;
    }

    // 用规范化后的编码匹配,与前端传入的编码口径保持一致。
    const normalizedCode = normalizeAppCode(appCode);
    const application = appByCode.get(normalizedCode);
    if (!application) {
      // 列表里没有的编码:用功能节点接口按编码单独确认,列表走兜底时也能构建合法编码。
      const resolved = await h3yunApi.resolveApplication(normalizedCode);
      console.log(`构建按编码解析应用 ${normalizedCode}: ${resolved?.status ?? 'undefined'}`);

      if (resolved?.status === 'resolved') {
        appByCode.set(normalizedCode, resolved.application);
      }

      // 编码无效,或编码有效但拿不到应用名称(无法确定目录名),都按失败处理。
      // 应用名称始终以氚云接口返回的最新名称为准，不使用本地 cmax.json 中的旧名称兜底。
      if (!appByCode.has(normalizedCode)) {
        const message = !resolved
          ? '未找到该应用编码，请检查是否正确'
          : '该应用编码有效，但未能获取应用名称，无法确定应用目录名，请在应用列表恢复后再构建';
        context.postStatus(appCode, 'failed', message);
        context.postLog(appCode, 'warning', message + '，已跳过');
        outcomes.push({
          appCode,
          appName: appCode,
          success: false,
          hasWarning: false,
          message
        });
        failedCount++;
        continue;
      }
    }

    const targetApp = appByCode.get(normalizedCode)!;
    // 把解析到的应用名称回传前端,进度区显示名称而不是编码。
    if (targetApp.appName && targetApp.appName !== appCode) {
      context.postAppName?.(appCode, targetApp.appName);
    }
    context.postStatus(appCode, 'running');

    try {
      const result = await buildSingleApp(
        codeFolderPath,
        engineCode,
        targetApp,
        systemUserId,
        {
          progress: (message) => context.postProgress(appCode, message),
          warning: (message) => context.postLog(appCode, 'warning', message),
          isCancelled: context.isCancelled
        }
      );

      outcomes.push({
        appCode,
        appName: targetApp.appName,
        success: true,
        hasWarning: result.hasWarning,
        appFolderPath: result.appFolderPath,
        result
      });

      const workflowFailureText = result.workflowFailureCount > 0
        ? `，流程获取失败 ${result.workflowFailureCount} 个`
        : '';
      const formInfo = `表单 ${result.builtFormCount}/${result.totalFormCount} 个，自动化 ${result.automationCount} 个，流程 ${result.workflowCount} 个${workflowFailureText}`;
      if (result.hasWarning) {
        context.postStatus(appCode, 'partial');
        context.postLog(appCode, 'info', `构建完成（部分表单失败），${formInfo}`);
        partialCount++;
      } else {
        context.postStatus(appCode, 'success');
        context.postLog(appCode, 'info', `构建完成，${formInfo}`);
        successCount++;
      }
    } catch (error) {
      const message = describeBuildError(error);
      // 完整错误同时打到扩展调试控制台和 Webview 日志,方便定位失败原因。
      console.error(`构建应用 "${targetApp.appName}" 失败:`, error);
      outcomes.push({
        appCode,
        appName: targetApp.appName,
        success: false,
        hasWarning: false,
        message
      });
      context.postStatus(appCode, 'failed', message);
      context.postLog(appCode, 'warning', `构建失败: ${message}`);
      failedCount++;

      // Token 失效时后续应用必然同样失败,直接停止本批次。
      if (isTokenErrorMessage(message)) {
        cancelled = true;
        tokenFailed = true;
        break;
      }
    }
  }

  if (cancelled) {
    // 未开始的应用都标记为已跳过,不论面板是否已关闭,避免一直停留在“等待中”。
    const builtCodes = new Set(outcomes.map((item) => item.appCode));
    for (const appCode of appCodes) {
      if (builtCodes.has(appCode)) {
        continue;
      }
      context.postStatus(appCode, 'skipped', '未开始构建');
    }
  }

  return { successCount, failedCount, partialCount, cancelled, tokenFailed };
}

/**
 * 构建完成后询问并统一提交一次 Git。
 */
async function offerCommit(codeFolderPath: string, outcomes: AppBuildOutcome[]): Promise<void> {
  const succeeded = outcomes.filter((item) => item.success);
  if (succeeded.length === 0) {
    const failedCount = outcomes.filter((item) => !item.success).length;
    if (failedCount > 0) {
      vscode.window.showErrorMessage(`构建失败: ${failedCount} 个应用均未成功，未执行 Git 提交`);
    }
    return;
  }

  const appNames = succeeded.map((item) => item.appName);
  // 应用较多或名字较长时截断提交标题,避免 commit message 过长。
  const appNameList = appNames.length > 5
    ? `${appNames.slice(0, 5).join('、')} 等 ${appNames.length} 个`
    : appNames.join('、');
  const formTotal = succeeded.reduce((sum, item) => sum + (item.result?.builtFormCount || 0), 0);
  const automationTotal = succeeded.reduce((sum, item) => sum + (item.result?.automationCount || 0), 0);
  const workflowTotal = succeeded.reduce((sum, item) => sum + (item.result?.workflowCount || 0), 0);
  const partialCount = succeeded.filter((item) => item.hasWarning).length;
  const failedCount = outcomes.filter((item) => !item.success).length;

  const summaryParts = [
    `项目构建完成! 应用: ${succeeded.length} 个，表单: ${formTotal} 个，自动化: ${automationTotal} 个，流程: ${workflowTotal} 个`
  ];
  if (partialCount > 0) {
    summaryParts.push(`部分完成 ${partialCount} 个`);
  }
  if (failedCount > 0) {
    summaryParts.push(`失败 ${failedCount} 个`);
  }
  const summary = summaryParts.join('，');
  const commitMessage = `添加${appNameList}应用`;
  const failedDetail = failedCount > 0
    ? outcomes
      .filter((item) => !item.success)
      .map((item) => `${item.appName}: ${item.message || '未知错误'}`)
      .join('\n')
    : '';

  // 本机没有可用的 Git 命令时提交必然失败，只汇报构建结果，不再弹出提交确认。
  if (!(await gitService.isGitAvailable())) {
    const noGitMessage = failedDetail
      ? `${summary}\n\n以下应用构建失败，其目录不会提交:\n${failedDetail}\n\n未检测到 Git，已跳过自动提交。`
      : `${summary}\n\n未检测到 Git，已跳过自动提交。`;
    if (failedCount > 0) {
      vscode.window.showWarningMessage(noGitMessage);
    } else {
      vscode.window.showInformationMessage(noGitMessage);
    }
    return;
  }

  if (failedCount > 0) {
    const action = await vscode.window.showWarningMessage(
      `${summary}\n\n以下应用构建失败，其目录不会提交:\n${failedDetail}`,
      { modal: true },
      '提交',
      '跳过'
    );
    if (action !== '提交') {
      vscode.window.showInformationMessage(summary);
      return;
    }
  } else {
    const action = await vscode.window.showInformationMessage(
      `${summary}\n\n是否提交本次构建的 ${succeeded.length} 个应用?`,
      { modal: true },
      '提交',
      '跳过'
    );
    if (action !== '提交') {
      vscode.window.showInformationMessage(summary);
      return;
    }
  }

  const appFolderPaths = succeeded
    .map((item) => item.appFolderPath)
    .filter((folderPath): folderPath is string => !!folderPath);

  try {
    const committed = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: '正在提交构建文件',
        cancellable: false
      },
      async (progress) => {
        progress.report({ message: '正在执行 git add 和 git commit...' });
        return gitService.commitPaths(codeFolderPath, commitMessage, appFolderPaths);
      }
    );

    if (committed) {
      vscode.window.showInformationMessage(`${summary}\n应用文件已提交，提交信息：${commitMessage}`);
    } else {
      vscode.window.showInformationMessage(`${summary}\n本次构建没有产生新的文件变更，无需提交。`);
    }
  } catch (error) {
    vscode.window.showWarningMessage(
      `${summary}\nGit 初始化或提交失败: ${error instanceof Error ? error.message : String(error)}`,
      { modal: true }
    );
  }
}
