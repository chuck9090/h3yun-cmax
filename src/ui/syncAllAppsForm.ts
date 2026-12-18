import * as vscode from 'vscode';
import { getPanelIconPath } from './panelIcon';

/**
 * 批量同步 Webview 中展示的应用。
 */
export interface SyncAllAppsApp {
  suffix: string;
  name: string;
}

/**
 * 单个应用的同步状态。
 */
export type SyncAllAppsAppStatus = 'pending' | 'running' | 'success' | 'partial' | 'failed' | 'cancelled';

/**
 * 批量同步执行结果。
 */
export interface SyncAllAppsResult {
  cancelled: boolean;
  successCount: number;
  failedCount: number;
  partialCount: number;
  cancelledCount: number;
}

/**
 * 交给执行逻辑的上下文,用于把进度和提示回传到 Webview。
 */
export interface SyncAllAppsRunContext {
  /** Webview 是否已关闭,关闭后应尽快停止同步。 */
  isCancelled: () => boolean;
  /** 更新单个应用的状态。 */
  postStatus: (suffix: string, status: SyncAllAppsAppStatus, message?: string) => void;
  /** 更新单个应用的当前步骤文案。 */
  postProgress: (suffix: string, message: string) => void;
  /** 向对应应用的日志区域追加一条提示。 */
  postLog: (suffix: string, level: 'info' | 'warning', message: string) => void;
}

export interface SyncAllAppsFormOptions {
  apps: SyncAllAppsApp[];
  /** 开始同步前获取批次锁;返回 false 表示已有批次在运行。 */
  acquireBatchLock?: () => boolean;
  /** 同步结束后释放批次锁。 */
  releaseBatchLock?: () => void;
  /** 按用户勾选的顺序逐个同步应用。 */
  run: (suffixes: string[], context: SyncAllAppsRunContext) => Promise<SyncAllAppsResult>;
}

/**
 * 显示批量同步应用 Webview。
 * Webview 关闭时通过 isCancelled 通知执行逻辑停止后续同步。
 */
export function showSyncAllAppsForm(options: SyncAllAppsFormOptions): Promise<void> {
  return new Promise((resolve) => {
    const panel = vscode.window.createWebviewPanel(
      'h3yunSyncAllApps',
      '从氚云批量同步',
      vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true
      }
    );

    let isDisposed = false;
    let isRunning = false;
    let isResolved = false;
    let runningPromise: Promise<void> | undefined;

    const finishIfIdle = (): void => {
      if (!isResolved && isDisposed && !runningPromise) {
        isResolved = true;
        resolve();
      }
    };

    const postMessage = (message: unknown): void => {
      if (isDisposed) {
        return;
      }
      void panel.webview.postMessage(message).then(undefined, () => {
        // Webview 已销毁时忽略发送失败。
      });
    };

    const context: SyncAllAppsRunContext = {
      isCancelled: () => isDisposed,
      postStatus: (suffix, status, message) => {
        postMessage({ command: 'appStatus', suffix, status, message });
      },
      postProgress: (suffix, message) => {
        postMessage({ command: 'appProgress', suffix, message });
      },
      postLog: (suffix, level, message) => {
        postMessage({ command: 'appLog', suffix, level, message });
      }
    };

    panel.iconPath = getPanelIconPath();
    panel.webview.html = getWebviewContent(options.apps);

    panel.webview.onDidReceiveMessage(async (message) => {
      switch (message.command) {
        case 'start': {
          if (isRunning || isDisposed) {
            return;
          }

          const validSuffixes = new Set(options.apps.map((app) => app.suffix));
          const requestedSuffixes: unknown[] = Array.isArray(message.suffixes) ? message.suffixes : [];
          const suffixes = Array.from(new Set(
            requestedSuffixes.filter((suffix): suffix is string => typeof suffix === 'string')
          )).filter((suffix) => validSuffixes.has(suffix));
          if (suffixes.length === 0) {
            postMessage({ command: 'error', message: '请至少勾选一个应用' });
            return;
          }

          if (options.acquireBatchLock && !options.acquireBatchLock()) {
            postMessage({ command: 'error', message: '已有同步任务正在进行,请等待完成后再试' });
            return;
          }

          isRunning = true;
          postMessage({ command: 'syncStarted', total: suffixes.length });

          runningPromise = (async () => {
            try {
              const result = await options.run(suffixes, context);
              postMessage({ command: 'syncFinished', ...result });
            } catch (error) {
              postMessage({
                command: 'syncFinished',
                cancelled: isDisposed,
                successCount: 0,
                failedCount: 0,
                partialCount: 0,
                cancelledCount: 0,
                error: error instanceof Error ? error.message : String(error)
              });
            } finally {
              isRunning = false;
              runningPromise = undefined;
              options.releaseBatchLock?.();
              finishIfIdle();
            }
          })();
          break;
        }

        case 'close':
          panel.dispose();
          break;
      }
    });

    panel.onDidDispose(() => {
      isDisposed = true;
      finishIfIdle();
    });
  });
}

/**
 * 转义 HTML 文本，避免应用名称中的特殊字符破坏页面结构。
 */
function escapeHtml(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * 生成 Webview HTML。样式与构建向导页面风格保持一致。
 */
function getWebviewContent(apps: SyncAllAppsApp[]): string {
  const appItems = apps
    .map((app) => `
                <div class="app-item" data-suffix="${escapeHtml(app.suffix)}">
                    <label class="app-line">
                        <input type="checkbox" class="app-checkbox" value="${escapeHtml(app.suffix)}" checked />
                        <span class="app-name">${escapeHtml(app.name)}</span>
                        <span class="app-suffix">(${escapeHtml(app.suffix)})</span>
                        <span class="app-status" id="status-${escapeHtml(app.suffix)}">等待中</span>
                    </label>
                    <div class="app-detail" id="detail-${escapeHtml(app.suffix)}"></div>
                    <div class="app-log" id="log-${escapeHtml(app.suffix)}"></div>
                </div>`)
    .join('');

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>从氚云批量同步</title>
    <style>
        * {
            margin: 0;
            padding: 0;
            box-sizing: border-box;
        }

        body {
            font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif);
            color: var(--vscode-foreground);
            background: var(--vscode-editor-background);
            padding: 20px;
        }

        .form-container {
            max-width: 600px;
            margin: 0 auto;
            background: var(--vscode-sideBar-background, var(--vscode-editor-background));
            border: 1px solid var(--vscode-panel-border, transparent);
            border-radius: 12px;
            box-shadow: 0 2px 8px var(--vscode-widget-shadow, rgba(0, 0, 0, 0.18));
            padding: 30px;
        }

        .form-header {
            text-align: center;
            margin-bottom: 30px;
        }

        .form-header h1 {
            font-size: 24px;
            color: var(--vscode-foreground);
            margin-bottom: 10px;
        }

        .form-header p {
            color: var(--vscode-descriptionForeground);
            font-size: 14px;
        }

        .toolbar {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
            margin-bottom: 10px;
            color: var(--vscode-descriptionForeground);
            font-size: 13px;
        }

        .select-all {
            display: inline-flex;
            align-items: center;
            gap: 8px;
            cursor: pointer;
            color: var(--vscode-foreground);
            font-size: 13px;
        }

        .app-checkbox,
        .select-all input {
            width: 16px;
            height: 16px;
            accent-color: var(--vscode-button-background);
            cursor: pointer;
        }

        .app-list {
            max-height: 380px;
            overflow-y: auto;
            border: 1px solid var(--vscode-panel-border, var(--vscode-input-border, transparent));
            border-radius: 8px;
            background: var(--vscode-input-background);
        }

        .app-item {
            padding: 10px 14px;
            border-bottom: 1px solid var(--vscode-panel-border, transparent);
        }

        .app-item:last-child {
            border-bottom: none;
        }

        .app-item:hover {
            background: var(--vscode-list-hoverBackground, transparent);
        }

        .app-line {
            display: flex;
            align-items: center;
            gap: 10px;
            cursor: pointer;
        }

        .app-name {
            flex: 1;
            min-width: 0;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
            font-size: 14px;
            color: var(--vscode-foreground);
        }

        .app-suffix {
            flex: none;
            font-size: 12px;
            color: var(--vscode-descriptionForeground);
        }

        .app-status {
            flex: none;
            min-width: 48px;
            text-align: right;
            font-size: 12px;
            color: var(--vscode-descriptionForeground);
        }

        .app-status.running {
            color: var(--vscode-textLink-foreground);
        }

        .app-status.success {
            color: var(--vscode-testing-iconPassed, #3fb950);
        }

        .app-status.failed {
            color: var(--vscode-errorForeground, #f44336);
        }

        .app-status.cancelled {
            color: var(--vscode-editorWarning-foreground, #e2a03f);
        }

        .app-status.partial {
            color: var(--vscode-editorWarning-foreground, #e2a03f);
        }

        .app-detail {
            margin: 6px 0 0 26px;
            font-size: 12px;
            line-height: 1.5;
            color: var(--vscode-descriptionForeground);
            word-break: break-all;
        }

        .app-detail:empty {
            display: none;
        }

        .progress-section {
            margin-top: 20px;
        }

        .progress-track {
            height: 8px;
            border-radius: 999px;
            overflow: hidden;
            background: var(--vscode-progressBar-background, rgba(127, 127, 127, 0.25));
        }

        .progress-fill {
            width: 0;
            height: 100%;
            background: var(--vscode-button-background);
            transition: width 0.25s ease;
        }

        .progress-text {
            margin-top: 8px;
            font-size: 13px;
            color: var(--vscode-descriptionForeground);
            text-align: center;
        }

        .app-log {
            max-height: 140px;
            overflow-y: auto;
            margin: 4px 0 0 26px;
            font-size: 12px;
            line-height: 1.5;
            color: var(--vscode-descriptionForeground);
        }

        .app-log:empty {
            display: none;
        }

        .app-log-entry {
            margin-top: 2px;
            white-space: pre-wrap;
            word-break: break-word;
        }

        .app-log-entry.warning {
            color: var(--vscode-editorWarning-foreground, #e2a03f);
        }

        .form-actions {
            display: flex;
            gap: 10px;
            margin-top: 30px;
        }

        .btn {
            flex: 1;
            padding: 12px 24px;
            border: none;
            border-radius: 6px;
            font-size: 14px;
            font-family: var(--vscode-font-family);
            font-weight: 500;
            cursor: pointer;
            transition: all 0.3s;
        }

        .btn-primary {
            background: var(--vscode-button-background);
            color: var(--vscode-button-foreground);
        }

        .btn-primary:hover {
            transform: translateY(-2px);
            background: var(--vscode-button-hoverBackground);
            box-shadow: 0 4px 12px var(--vscode-widget-shadow, rgba(0, 0, 0, 0.24));
        }

        .btn-primary:disabled {
            opacity: 0.6;
            cursor: not-allowed;
            transform: none;
        }

        .btn-secondary {
            background: var(--vscode-button-secondaryBackground);
            color: var(--vscode-button-secondaryForeground);
            border: 2px solid var(--vscode-button-border, transparent);
        }

        .btn-secondary:hover {
            background: var(--vscode-button-secondaryHoverBackground);
        }

        .running-tip {
            display: none;
            margin-top: 10px;
            text-align: center;
            font-size: 12px;
            color: var(--vscode-editorWarning-foreground, #e2a03f);
        }

        .running-tip.show {
            display: block;
        }
    </style>
</head>
<body>
    <div class="form-container">
        <div class="form-header">
            <h1>🔄 从氚云批量同步</h1>
            <p>勾选需要同步的应用,将按列表顺序逐个执行完整同步(表单设计、代码与自动化)。</p>
        </div>

        <div class="toolbar">
            <label class="select-all">
                <input type="checkbox" id="selectAll" checked />
                全选
            </label>
            <span id="selectionText">已选择 ${apps.length} 个应用</span>
        </div>

        <div class="app-list" id="appList">
            ${appItems}
        </div>

        <div class="progress-section">
            <div class="progress-track">
                <div class="progress-fill" id="progressFill"></div>
            </div>
            <div class="progress-text" id="progressText">等待开始同步</div>
        </div>

        <div class="form-actions">
            <button type="button" class="btn btn-secondary" id="closeBtn">关闭</button>
            <button type="button" class="btn btn-primary" id="startBtn">同步勾选应用</button>
        </div>
        <div class="running-tip" id="runningTip">同步进行中,关闭此窗口会停止后续应用的同步。</div>
    </div>

    <script>
        const vscode = acquireVsCodeApi();

        const selectAll = document.getElementById('selectAll');
        const selectionText = document.getElementById('selectionText');
        const startBtn = document.getElementById('startBtn');
        const closeBtn = document.getElementById('closeBtn');
        const progressFill = document.getElementById('progressFill');
        const progressText = document.getElementById('progressText');
        const runningTip = document.getElementById('runningTip');

        const checkboxes = Array.from(document.querySelectorAll('.app-checkbox'));
        let running = false;
        let total = 0;
        let completed = 0;
        let currentSuffixes = [];

        function selectedSuffixes() {
            return checkboxes.filter((checkbox) => checkbox.checked).map((checkbox) => checkbox.value);
        }

        function updateSelection() {
            const selected = selectedSuffixes();
            selectionText.textContent = '已选择 ' + selected.length + ' 个应用';
            selectAll.checked = selected.length === checkboxes.length;
            selectAll.indeterminate = selected.length > 0 && selected.length < checkboxes.length;
            if (!running) {
                startBtn.disabled = selected.length === 0;
            }
        }

        function setStatus(suffix, status, message) {
            const statusElement = document.getElementById('status-' + suffix);
            const detailElement = document.getElementById('detail-' + suffix);
            if (!statusElement) {
                return;
            }

            const labels = {
                pending: '等待中',
                running: '同步中',
                success: '完成',
                partial: '部分完成',
                failed: '失败',
                cancelled: '已取消'
            };
            statusElement.textContent = labels[status] || status;
            statusElement.className = 'app-status ' + status;

            if (status === 'running') {
                if (detailElement) {
                    detailElement.textContent = '正在准备同步...';
                }
            } else if (status === 'cancelled') {
                if (detailElement) {
                    detailElement.textContent = message || '已取消';
                }
            } else if (status === 'success' || status === 'partial' || status === 'failed') {
                // 下方应用日志已经包含成功/部分完成/失败的详细结果，不再重复说明行
                if (detailElement) {
                    detailElement.textContent = '';
                }
            }
        }

        function setDetail(suffix, message) {
            const detailElement = document.getElementById('detail-' + suffix);
            if (detailElement) {
                detailElement.textContent = message;
            }
        }

        // 当前应用开始同步时，把它滚动到应用列表的可视区域内
        function scrollToApp(suffix) {
            const item = document.querySelector('.app-item[data-suffix="' + suffix + '"]');
            if (item && typeof item.scrollIntoView === 'function') {
                item.scrollIntoView({ block: 'nearest' });
            }
        }

        function updateProgress() {
            const percent = total > 0 ? Math.round((completed / total) * 100) : 0;
            progressFill.style.width = percent + '%';
            progressText.textContent = total > 0
                ? '进度 ' + completed + '/' + total + ' (' + percent + '%)'
                : '等待开始同步';
        }

        function appendAppLog(suffix, message, level) {
            const container = document.getElementById('log-' + suffix);
            if (!container) {
                return;
            }
            const entry = document.createElement('div');
            entry.className = 'app-log-entry' + (level === 'warning' ? ' warning' : '');
            // 日志已经显示在对应应用下方，去掉消息自带的同名应用前缀
            const item = document.querySelector('.app-item[data-suffix="' + suffix + '"]');
            const appNameElement = item ? item.querySelector('.app-name') : null;
            const appName = appNameElement ? (appNameElement.textContent || '') : '';
            const appPrefix = appName ? '【' + appName + '】' : '';
            entry.textContent = appPrefix && message.indexOf(appPrefix) === 0
                ? message.slice(appPrefix.length)
                : message;
            container.appendChild(entry);
            container.scrollTop = container.scrollHeight;
        }

        function setRunningUi(value) {
            running = value;
            checkboxes.forEach((checkbox) => {
                checkbox.disabled = value;
            });
            selectAll.disabled = value;
            startBtn.disabled = value || selectedSuffixes().length === 0;
            startBtn.textContent = value ? '同步中...' : '同步勾选应用';
            runningTip.classList.toggle('show', value);
        }

        // 批次结束时把本次选中但未完成的应用标记为已取消,避免一直停留在“等待中”。
        function finalizePendingApps() {
            currentSuffixes.forEach((suffix) => {
                const statusElement = document.getElementById('status-' + suffix);
                if (!statusElement) {
                    return;
                }
                if (!statusElement.classList.contains('success')
                    && !statusElement.classList.contains('partial')
                    && !statusElement.classList.contains('failed')
                    && !statusElement.classList.contains('cancelled')) {
                    setStatus(suffix, 'cancelled', '未开始同步');
                }
            });
            updateProgress();
        }

        selectAll.addEventListener('change', () => {
            checkboxes.forEach((checkbox) => {
                checkbox.checked = selectAll.checked;
            });
            updateSelection();
        });

        checkboxes.forEach((checkbox) => {
            checkbox.addEventListener('change', updateSelection);
        });

        startBtn.addEventListener('click', () => {
            if (running) {
                return;
            }

            const suffixes = selectedSuffixes();
            if (suffixes.length === 0) {
                return;
            }

            total = suffixes.length;
            completed = 0;
            currentSuffixes = suffixes;
            progressFill.style.width = '0%';
            checkboxes.forEach((checkbox) => {
                if (checkbox.checked) {
                    setStatus(checkbox.value, 'pending');
                    setDetail(checkbox.value, '');
                    const logContainer = document.getElementById('log-' + checkbox.value);
                    if (logContainer) {
                        logContainer.innerHTML = '';
                    }
                }
            });
            startBtn.style.display = '';
            setRunningUi(true);
            updateProgress();
            vscode.postMessage({ command: 'start', suffixes });
        });

        closeBtn.addEventListener('click', () => {
            vscode.postMessage({ command: 'close' });
        });

        window.addEventListener('message', (event) => {
            const message = event.data;
            switch (message.command) {
                case 'syncStarted':
                    total = message.total || total;
                    completed = 0;
                    updateProgress();
                    break;

                case 'appStatus':
                    setStatus(message.suffix, message.status, message.message);
                    if (message.status === 'running') {
                        scrollToApp(message.suffix);
                    }
                    if (message.status === 'success'
                        || message.status === 'partial'
                        || message.status === 'failed'
                        || message.status === 'cancelled') {
                        completed++;
                        updateProgress();
                    }
                    break;

                case 'appProgress':
                    setDetail(message.suffix, message.message);
                    break;

                case 'appLog':
                    appendAppLog(message.suffix, message.message, message.level);
                    break;

                case 'error':
                    setRunningUi(false);
                    startBtn.style.display = '';
                    progressText.textContent = message.message;
                    break;

                case 'syncFinished': {
                    setRunningUi(false);
                    const normalCompletion = !message.cancelled && !message.error;
                    startBtn.style.display = normalCompletion ? 'none' : '';
                    if (normalCompletion) {
                        checkboxes.forEach((checkbox) => {
                            checkbox.disabled = true;
                        });
                        selectAll.disabled = true;
                    }
                    finalizePendingApps();
                    const summaryParts = [];
                    if (message.cancelled) {
                        summaryParts.push('同步已停止');
                    } else if (message.error) {
                        summaryParts.push('同步异常: ' + message.error);
                    } else {
                        summaryParts.push('同步结束');
                    }
                    summaryParts.push('成功 ' + (message.successCount || 0) + ' 个');
                    if (message.partialCount) {
                        summaryParts.push('部分完成 ' + message.partialCount + ' 个');
                    }
                    if (message.failedCount) {
                        summaryParts.push('失败 ' + message.failedCount + ' 个');
                    }
                    if (message.cancelledCount) {
                        summaryParts.push('取消 ' + message.cancelledCount + ' 个');
                    }
                    const summary = summaryParts.join(', ');
                    progressText.textContent = summary;
                    if (message.cancelled) {
                        progressFill.style.width = Math.round((completed / Math.max(total, 1)) * 100) + '%';
                    }
                    break;
                }
            }
        });

        updateSelection();
    </script>
</body>
</html>`;
}
