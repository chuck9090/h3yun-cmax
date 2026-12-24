import * as vscode from 'vscode';
import { DiffReport } from '../utils/diffUtils';
import { ConflictResolution } from './conflictDialog';

/**
 * 差异比对临时文档使用的 URI scheme。
 * 用虚拟文档而不是临时文件,既不会在磁盘留下副本,也不需要手动清理。
 */
const DIFF_SCHEME = 'h3yun-cmax-diff';

/** 差异视图标题栏的"使用本地版本"命令 */
const COMMAND_USE_LOCAL = 'h3yun-cmax.diffUseLocal';
/** 差异视图标题栏的"使用氚云版本"命令 */
const COMMAND_USE_REMOTE = 'h3yun-cmax.diffUseRemote';
/** 差异视图标题栏的"放弃后续确认"命令 */
const COMMAND_SKIP = 'h3yun-cmax.diffSkip';

export interface DiffPreviewOptions {
  formName: string;
  filename: string;
  localContent: string;
  remoteContent: string;
  diffReport: DiffReport;
}

/** 一次等待用户决策的比对会话 */
interface PendingDiff {
  resolve: (value: ConflictResolution | null) => void;
  resolved: boolean;
  localUri: vscode.Uri;
  remoteUri: vscode.Uri;
  statusBar: vscode.StatusBarItem;
}

/** 等待决策的会话,key 为 URI 中携带的会话标识 */
const pendingDiffs = new Map<string, PendingDiff>();
/** 虚拟文档内容,key 为 URI 字符串 */
const virtualContents = new Map<string, string>();
/** 会话标识序号,保证同一文件多次比对时 URI 不重复 */
let diffSequence = 0;
/** provider 与命令是否已注册 */
let registered = false;
/** 是否已提示过标题栏按钮的位置 */
let hintShown = false;
/**
 * 比对会话串行队列。同一时刻只允许一个待确认的差异视图,
 * 避免并发同步时互相关闭对方的视图或误用彼此的决策。
 */
let previewChain: Promise<ConflictResolution | null> = Promise.resolve(null);

class DiffContentProvider implements vscode.TextDocumentContentProvider {
  provideTextDocumentContent(uri: vscode.Uri): string {
    return virtualContents.get(uri.toString()) ?? '';
  }
}

/**
 * 生成 virtual 文档 URI。
 * path 末段保留扩展名,VS Code 会据此推断语言,让差异视图带上语法高亮。
 */
function createVirtualUri(token: string, side: 'local' | 'remote', filename: string): vscode.Uri {
  // 只保留安全字符,避免换行、斜杠等改变 URI 的段结构;扩展名会被保留
  let safeName = filename.replace(/[^\w.\-]/g, '_');
  if (!safeName || safeName === '.' || safeName === '..') {
    safeName = 'code.txt';
  }

  return vscode.Uri.from({
    scheme: DIFF_SCHEME,
    path: `/${token}/${side}/${safeName}`
  });
}

/**
 * 从 URI 的 path 中取出会话标识;不是本插件的虚拟文档时返回 undefined
 */
function parseToken(uri: vscode.Uri): string | undefined {
  if (uri.scheme !== DIFF_SCHEME) {
    return undefined;
  }

  const segments = uri.path.split('/').filter(Boolean);
  if (segments.length < 3) {
    return undefined;
  }

  if (segments[1] !== 'local' && segments[1] !== 'remote') {
    return undefined;
  }

  return segments[0];
}

/**
 * 取出标签页对应的比对会话标识;与比对无关的标签页返回 undefined
 */
function getTabToken(tab: vscode.Tab): string | undefined {
  const input = tab.input;
  if (input instanceof vscode.TabInputTextDiff) {
    return parseToken(input.original) ?? parseToken(input.modified);
  }
  if (input instanceof vscode.TabInputText) {
    return parseToken(input.uri);
  }
  return undefined;
}

/**
 * 某个会话是否还有可见的标签页(包括被拆分成普通编辑器的情形)
 */
function hasOpenTabForToken(token: string): boolean {
  for (const group of vscode.window.tabGroups.all) {
    for (const tab of group.tabs) {
      if (getTabToken(tab) === token) {
        return true;
      }
    }
  }
  return false;
}

/**
 * 关闭某个会话对应的差异视图标签页
 */
async function closeDiffTabs(token: string): Promise<void> {
  const tabs: vscode.Tab[] = [];

  for (const group of vscode.window.tabGroups.all) {
    for (const tab of group.tabs) {
      if (getTabToken(tab) === token) {
        tabs.push(tab);
      }
    }
  }

  if (tabs.length > 0) {
    await vscode.window.tabGroups.close(tabs);
  }
}

/**
 * 结束一个比对会话并回传用户的决定。
 * resolution 为 null 表示用户没有做选择(关闭了差异视图),按保留本地处理。
 */
async function settle(token: string, resolution: ConflictResolution | null): Promise<void> {
  const pending = pendingDiffs.get(token);
  if (!pending || pending.resolved) {
    return;
  }

  pending.resolved = true;
  pendingDiffs.delete(token);

  try {
    pending.statusBar.dispose();
    await closeDiffTabs(token);
  } catch (error) {
    console.error('关闭代码差异视图失败:', error);
  } finally {
    virtualContents.delete(pending.localUri.toString());
    virtualContents.delete(pending.remoteUri.toString());
    // 无论关闭视图是否成功都必须恢复等待方,否则同步流程会永久挂起
    pending.resolve(resolution);
  }
}

/**
 * 结束所有未决会话。扩展停用时调用,避免状态栏残留和等待方悬空。
 */
export function disposeAllDiffPreviews(): void {
  for (const token of Array.from(pendingDiffs.keys())) {
    const pending = pendingDiffs.get(token);
    if (!pending || pending.resolved) {
      continue;
    }

    pending.resolved = true;
    pendingDiffs.delete(token);
    pending.statusBar.dispose();
    pending.resolve(null);
  }

  virtualContents.clear();
}

/**
 * 确定当前操作针对哪个比对会话。
 * 标题栏命令会带上资源 URI;命令面板触发时回退到当前活动编辑器;
 * 只剩一个待确认会话时直接使用它,避免拆开的差异视图找不到来源。
 */
function resolveToken(uri?: vscode.Uri): string | undefined {
  const fromUri = uri ? parseToken(uri) : undefined;
  if (fromUri) {
    return fromUri;
  }

  const activeEditor = vscode.window.activeTextEditor;
  const fromActive = activeEditor ? parseToken(activeEditor.document.uri) : undefined;
  if (fromActive) {
    return fromActive;
  }

  if (pendingDiffs.size === 1) {
    return Array.from(pendingDiffs.keys())[0];
  }

  return undefined;
}

function registerResolutionCommand(command: string, resolution: ConflictResolution): vscode.Disposable {
  return vscode.commands.registerCommand(command, async (uri?: vscode.Uri) => {
    const token = resolveToken(uri);
    if (!token) {
      vscode.window.showWarningMessage('没有找到正在等待确认的代码差异。');
      return;
    }

    await settle(token, resolution);
  });
}

/**
 * 注册差异视图所需的虚拟文档 provider、标题栏命令和标签页监听。
 * 需在扩展激活时调用一次。
 */
export function registerDiffPreviewSupport(): vscode.Disposable[] {
  if (registered) {
    return [];
  }

  const disposables: vscode.Disposable[] = [
    vscode.workspace.registerTextDocumentContentProvider(DIFF_SCHEME, new DiffContentProvider()),
    registerResolutionCommand(COMMAND_USE_LOCAL, ConflictResolution.USE_LOCAL),
    registerResolutionCommand(COMMAND_USE_REMOTE, ConflictResolution.USE_REMOTE),
    registerResolutionCommand(COMMAND_SKIP, ConflictResolution.SKIP),
    // 以标签页关闭作为结算条件比 onDidCloseTextDocument 可靠:
    // 后者在切换语言模式时也会触发,且官方不保证标签页关闭时一定触发。
    vscode.window.tabGroups.onDidChangeTabs((event) => {
      for (const closedTab of event.closed) {
        const token = getTabToken(closedTab);
        if (!token) {
          continue;
        }

        const pending = pendingDiffs.get(token);
        if (!pending || pending.resolved) {
          continue;
        }

        // 拆分出来的标签页要全部关闭才算用户放弃了这次确认
        if (!hasOpenTabForToken(token)) {
          void settle(token, null);
        }
      }
    }),
    vscode.workspace.onDidCloseTextDocument((document) => {
      // 切换语言模式会触发 close 事件,但文档实际没有关闭,不能清空内容
      if (!document.isClosed) {
        return;
      }

      virtualContents.delete(document.uri.toString());
    })
  ];

  registered = true;
  return disposables;
}

/**
 * 打开一个比对会话并等待用户决策
 */
async function openDiffPreview(options: DiffPreviewOptions): Promise<ConflictResolution | null> {
  const token = String(++diffSequence);
  const localUri = createVirtualUri(token, 'local', options.filename);
  const remoteUri = createVirtualUri(token, 'remote', options.filename);
  virtualContents.set(localUri.toString(), options.localContent);
  virtualContents.set(remoteUri.toString(), options.remoteContent);

  const changeSummary =
    options.diffReport.addedLines === 0 && options.diffReport.removedLines === 0
      ? '内容有差异'
      : `+${options.diffReport.addedLines} / -${options.diffReport.removedLines}`;
  const title = `${options.formName} / ${options.filename} (${changeSummary})`;

  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 1000);
  statusBar.text = `$(git-compare) ${options.filename} ${changeSummary}`;
  statusBar.tooltip = [
    `${options.formName} / ${options.filename}`,
    `本地版本: ${options.diffReport.localLines} 行 / 氚云版本: ${options.diffReport.remoteLines} 行`,
    `变化: +${options.diffReport.addedLines} 行, -${options.diffReport.removedLines} 行`,
    '在差异视图右上角选择处理方式;点击此处可保留本地版本并继续'
  ].join('\n');
  // 状态栏同时作为兜底入口:即使差异视图被拆开或按钮不可见,也能结束会话
  statusBar.command = COMMAND_USE_LOCAL;
  statusBar.show();

  if (!hintShown) {
    hintShown = true;
    void vscode.window.showInformationMessage(
      '已用 VS Code 差异视图打开本地代码与氚云代码。请在编辑器右上角选择「使用本地版本 / 使用氚云版本 / 放弃后续确认」。'
    );
  }

  return new Promise<ConflictResolution | null>((resolve) => {
    pendingDiffs.set(token, {
      resolve,
      resolved: false,
      localUri,
      remoteUri,
      statusBar
    });

    vscode.commands
      .executeCommand('vscode.diff', localUri, remoteUri, title, { preview: false })
      .then(undefined, (error: unknown) => {
        console.error('打开代码差异视图失败:', error);
        void vscode.window.showWarningMessage(
          `打开代码差异视图失败: ${error instanceof Error ? error.message : String(error)}`
        );
        void settle(token, null);
      });
  });
}

/**
 * 用 VS Code 原生差异视图展示本地代码与氚云代码。
 * 用户通过差异视图标题栏的按钮做出选择,直接关闭视图等同于保留本地版本。
 */
export function showDiffPreview(options: DiffPreviewOptions): Promise<ConflictResolution | null> {
  // 串行化整个会话,避免并发同步时两个差异视图互相覆盖或误用决策
  const run = previewChain.then(() => openDiffPreview(options));
  // 队列本身不能因某次比对失败而中断
  previewChain = run.catch(() => null);
  return run;
}
