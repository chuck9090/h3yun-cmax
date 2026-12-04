import * as vscode from 'vscode';
import * as path from 'path';
import { fileService } from '../services/fileService';
import { CODE_FOLDER_NAME, folderExists } from '../utils/folderUtils';
import { handleSyncProject, SyncCancelledError } from './syncProject';
import { showSyncAllAppsForm, SyncAllAppsResult, SyncAllAppsRunContext } from '../ui/syncAllAppsForm';

/**
 * 是否有批量同步任务正在执行。
 * 页面保持打开但空闲时允许再次打开“从氚云批量同步”页面;
 * 只有真正开始同步后才占用锁,避免两个面板同时写同一个项目。
 */
let batchLocked = false;

function acquireBatchLock(): boolean {
  if (batchLocked) {
    return false;
  }
  batchLocked = true;
  return true;
}

function releaseBatchLock(): void {
  batchLocked = false;
}

/**
 * 定位“氚云代码”目录。
 * 优先使用选中资源所属的工作区,避免多根工作区中同步到其他项目;
 * 没有选中资源时(命令面板)才遍历全部工作区,存在多个候选时让用户选择。
 */
interface CodeFolderResolution {
  codeFolderPath?: string;
  cancelled?: boolean;
}

async function resolveCodeFolderPath(uri?: vscode.Uri): Promise<CodeFolderResolution> {
  const selectedPath = uri?.fsPath;
  if (selectedPath) {
    if (path.basename(selectedPath) === CODE_FOLDER_NAME && folderExists(selectedPath)) {
      return { codeFolderPath: selectedPath };
    }

    const parentPath = path.dirname(selectedPath);
    if (path.basename(parentPath) === CODE_FOLDER_NAME && folderExists(parentPath)) {
      return { codeFolderPath: parentPath };
    }
  }

  const workspaceFolders = uri
    ? [vscode.workspace.getWorkspaceFolder(uri)].filter(
        (folder): folder is vscode.WorkspaceFolder => !!folder
      )
    : (vscode.workspace.workspaceFolders || []);

  const candidates: string[] = [];
  for (const workspaceFolder of workspaceFolders) {
    const workspacePath = workspaceFolder.uri.fsPath;
    const candidate = path.basename(workspacePath) === CODE_FOLDER_NAME
      ? workspacePath
      : path.join(workspacePath, CODE_FOLDER_NAME);

    if (folderExists(candidate) && fileService.hasCmaxConfig(candidate) && !candidates.includes(candidate)) {
      candidates.push(candidate);
    }
  }

  if (candidates.length <= 1) {
    return { codeFolderPath: candidates[0] };
  }

  const picked = await vscode.window.showQuickPick(
    candidates.map((candidate) => ({ label: candidate })),
    { placeHolder: '当前存在多个“氚云代码”目录,请选择要同步的目录' }
  );
  return picked?.label ? { codeFolderPath: picked.label } : { cancelled: true };
}

/**
 * 按用户勾选的顺序逐个同步应用。
 * 单个应用内部仍沿用现有同步流程与并发控制,不改变接口请求策略。
 */
async function runSelectedApps(
  codeFolderPath: string,
  suffixes: string[],
  context: SyncAllAppsRunContext
): Promise<SyncAllAppsResult> {
  let successCount = 0;
  let failedCount = 0;
  let partialCount = 0;
  let cancelledCount = 0;
  let cancelled = false;

  for (let index = 0; index < suffixes.length; index++) {
    const suffix = suffixes[index];
    if (context.isCancelled()) {
      cancelled = true;
      cancelledCount += suffixes.length - index;
      break;
    }

    context.postStatus(suffix, 'running');
    let appHadWarning = false;

    try {
      await handleSyncProject(undefined, 'all', {
        codeFolderPath,
        appSuffix: suffix,
        isCancelled: context.isCancelled,
        onProgress: (message) => context.postProgress(suffix, message),
        onInfo: (message) => context.postLog(suffix, 'info', message),
        onWarning: (message) => {
          appHadWarning = true;
          context.postLog(suffix, 'warning', message);
        }
      });

      if (appHadWarning) {
        // 有表单失败、代码获取失败或非致命警告时标记为部分完成。
        context.postStatus(suffix, 'partial');
        partialCount++;
      } else {
        context.postStatus(suffix, 'success');
        successCount++;
      }
    } catch (error) {
      if (context.isCancelled()) {
        context.postStatus(suffix, 'cancelled', '批次已停止');
        cancelled = true;
        cancelledCount += suffixes.length - index;
        break;
      }

      if (error instanceof SyncCancelledError) {
        // Token/引擎编码等批次共享前置条件取消时中止整批;
        // 关闭冲突对话框等应用内取消只跳过当前应用。
        if (error.stopBatch) {
          context.postStatus(suffix, 'cancelled', '批次已停止');
          cancelled = true;
          cancelledCount += suffixes.length - index;
          break;
        }
        context.postStatus(suffix, 'cancelled', '已跳过当前应用');
        cancelledCount++;
        continue;
      }

      const message = error instanceof Error ? error.message : String(error);
      context.postStatus(suffix, 'failed', message);
      context.postLog(suffix, 'warning', `同步失败: ${message}`);
      failedCount++;
    }
  }

  return { cancelled, successCount, failedCount, partialCount, cancelledCount };
}

/**
 * “从氚云批量同步”命令处理器。
 * 读取 cmax.json 中的应用列表,在 Webview 中勾选后逐个执行完整同步。
 */
export async function handleSyncAllApps(uri?: vscode.Uri): Promise<void> {
  const resolution = await resolveCodeFolderPath(uri);
  if (resolution.cancelled) {
    return;
  }

  const codeFolderPath = resolution.codeFolderPath;
  if (!codeFolderPath) {
    vscode.window.showErrorMessage('请在“氚云代码”目录或其下的应用文件夹上执行同步,或先在当前工作区构建项目');
    return;
  }

  if (!fileService.hasCmaxConfig(codeFolderPath)) {
    vscode.window.showErrorMessage('所选氚云代码目录缺少 cmax.json');
    return;
  }

  const workspaceConfig = fileService.readWorkspaceConfig(codeFolderPath);
  const apps = Object.entries(workspaceConfig.apps).map(([suffix, config]) => ({
    suffix,
    name: typeof config.appName === 'string' ? config.appName : ''
  }));

  if (apps.length === 0) {
    vscode.window.showInformationMessage('cmax.json 中暂无已构建的应用,请先执行“从氚云构建项目”');
    return;
  }

  await showSyncAllAppsForm({
    apps,
    acquireBatchLock,
    releaseBatchLock,
    run: (suffixes, context) => runSelectedApps(codeFolderPath, suffixes, context)
  });
}
