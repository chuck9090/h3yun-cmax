import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { getPanelIconPath } from './panelIcon';

/**
 * 构建向导中每个应用的状态。
 * - new：cmax.json 中还没有该应用，本次将首次构建；
 * - existing：本地已存在同名/同编码应用，本次相当于重新构建。
 */
export type BuildWizardAppState = 'new' | 'existing';

/**
 * 构建向导中展示的应用。
 */
export interface BuildWizardApp {
  appCode: string;
  appName: string;
  state: BuildWizardAppState;
  /** 已构建应用当前记录的表单数量，用于提示覆盖范围。 */
  formCount?: number;
}

/**
 * 单个应用的构建状态。
 */
export type BuildWizardAppStatus = 'pending' | 'running' | 'success' | 'partial' | 'failed' | 'skipped';

/**
 * 批量构建结果。
 */
export interface BuildWizardResult {
  successCount: number;
  failedCount: number;
  partialCount: number;
  /** 用户中途关闭窗口时为 true。 */
  cancelled: boolean;
}

/**
 * 交给执行逻辑的上下文,用于把进度和提示回传到 Webview。
 */
export interface BuildWizardRunContext {
  /** Webview 是否已关闭,关闭后应尽快停止后续应用。 */
  isCancelled: () => boolean;
  /** 更新单个应用的状态。 */
  postStatus: (appCode: string, status: BuildWizardAppStatus, message?: string) => void;
  /** 更新单个应用的当前步骤文案。 */
  postProgress: (appCode: string, message: string) => void;
  /** 向对应应用的日志区域追加一条提示。 */
  postLog: (appCode: string, level: 'info' | 'warning', message: string) => void;
  /** 告知前端某个编码对应的应用名称,进度区据此显示名称而不是编码。 */
  postAppName?: (appCode: string, appName: string) => void;
}

/**
 * 应用列表查询结果。
 */
export interface BuildWizardAppListResult {
  /** 应用列表。 */
  apps: BuildWizardApp[];
  /**
   * 列表是否完整。
   * 应用列表接口不可用、回退到站内消息时只包含产生过消息的应用,
   * 此时不能用列表强制校验手工填写的编码,否则会把合法编码误判为不存在。
   */
  complete: boolean;
}

export interface BuildWizardFormOptions {
  title?: string;
  description?: string;
  /** 预填企业引擎编码。 */
  engineCode?: string;
  /** 企业引擎编码是否只读（项目已有应用时沿用根配置）。 */
  engineCodeReadonly?: boolean;
  /** 预填 Token。 */
  h3Token?: string;
  /** 查询应用列表并返回应用信息；token/引擎编码无效时抛出异常。 */
  listApps: (engineCode: string, h3Token: string) => Promise<BuildWizardAppListResult>;
  /** 按用户勾选顺序逐个构建应用。 */
  run: (engineCode: string, h3Token: string, appCodes: string[], context: BuildWizardRunContext) => Promise<BuildWizardResult>;
  /** 应用名称出现重名时强制改为“填写应用编码”模式。 */
  forceManualOnDuplicate?: boolean;
  /** 应用数量超过该值时强制改为“填写应用编码”模式。 */
  maxMultiSelectApps?: number;
}

/** 默认的应用数量上限:超过后改为手工填写应用编码。 */
const DEFAULT_MAX_MULTI_SELECT_APPS = 20;

/**
 * 构建向导的最终结果：用户在窗口内完成或取消。
 */
export interface BuildWizardOutcome {
  /** 用户是否至少开始过一次构建。 */
  started: boolean;
}

/**
 * 显示“从氚云构建项目”两步式向导。
 *
 * 第一步填写 engineCode 与 h3_token 并查询应用列表；第二步勾选应用开始构建,
 * 同一窗口内展示每个应用的进度与日志。关闭窗口会通过 isCancelled 停止后续应用。
 */
export function showBuildWizard(options: BuildWizardFormOptions): Promise<BuildWizardOutcome> {
  let parameterGuideHtml = '';
  try {
    const guidePath = path.join(__dirname, '..', 'assets', 'token-guide.html');
    parameterGuideHtml = fs.readFileSync(guidePath, 'utf-8');
  } catch (error) {
    console.error('Failed to read parameter guide HTML:', error);
  }

  return new Promise((resolve) => {
    const panel = vscode.window.createWebviewPanel(
      'h3yunBuildWizard',
      options.title || '从氚云构建项目',
      vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true
      }
    );

    panel.iconPath = getPanelIconPath();

    let isDisposed = false;
    let isQuerying = false;
    let isRunning = false;
    let isResolved = false;
    let started = false;
    let runningPromise: Promise<void> | undefined;

    const finishIfIdle = (): void => {
      if (!isResolved && isDisposed && !runningPromise) {
        isResolved = true;
        resolve({ started });
      }
    };

    // 构建完成且用户点“完成”后主动结束向导(不必关闭标签页)。
    const finishNow = (): void => {
      if (!isResolved && !runningPromise) {
        isResolved = true;
        resolve({ started });
        panel.dispose();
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

    let apps: BuildWizardApp[] = [];

    const context: BuildWizardRunContext = {
      isCancelled: () => isDisposed,
      postStatus: (appCode, status, message) => {
        postMessage({ command: 'appStatus', appCode, status, message });
      },
      postProgress: (appCode, message) => {
        postMessage({ command: 'appProgress', appCode, message });
      },
      postLog: (appCode, level, message) => {
        postMessage({ command: 'appLog', appCode, level, message });
      },
      postAppName: (appCode, appName) => {
        postMessage({ command: 'appName', appCode, appName });
      }
    };

    panel.webview.html = getWebviewContent(options);

    panel.webview.onDidReceiveMessage(async (message) => {
      switch (message.command) {
        case 'queryApps': {
          if (isQuerying || isRunning || isDisposed) {
            return;
          }

          const engineCode = typeof message.engineCode === 'string' ? message.engineCode.trim() : '';
          const h3Token = typeof message.h3Token === 'string' ? message.h3Token.trim() : '';
          if (!engineCode) {
            postMessage({ command: 'queryError', field: 'engineCode', message: '企业引擎编码不能为空' });
            return;
          }
          if (!h3Token) {
            postMessage({ command: 'queryError', field: 'h3Token', message: 'Token 不能为空' });
            return;
          }

          isQuerying = true;
          postMessage({ command: 'querying' });
          try {
            const result = await options.listApps(engineCode, h3Token);
            apps = result.apps;
            if (isDisposed) {
              return;
            }
            const duplicateNames = findDuplicateAppNames(apps);
            const maxApps = options.maxMultiSelectApps ?? DEFAULT_MAX_MULTI_SELECT_APPS;
            postMessage({
              command: 'appsLoaded',
              apps,
              // 列表不完整时(站内消息兜底)不能强制要求编码命中列表。
              listComplete: result.complete,
              // 重名或应用过多时不让用户多选,改为填写应用编码,避免选错应用或一次同步过多。
              requireManual: (options.forceManualOnDuplicate !== false && duplicateNames.length > 0)
                || apps.length > maxApps,
              duplicateNames,
              maxApps
            });
          } catch (error) {
            postMessage({
              command: 'queryError',
              message: error instanceof Error ? error.message : String(error)
            });
          } finally {
            isQuerying = false;
          }
          break;
        }

        case 'start': {
          if (isRunning || isDisposed) {
            return;
          }

          const engineCode = typeof message.engineCode === 'string' ? message.engineCode.trim() : '';
          const h3Token = typeof message.h3Token === 'string' ? message.h3Token.trim() : '';
          const requested: unknown[] = Array.isArray(message.appCodes) ? message.appCodes : [];
          const rawRequested: unknown[] = Array.isArray(message.rawAppCodes) ? message.rawAppCodes : requested;
          console.log('向导收到应用编码（Webview 输入框原文）:', JSON.stringify(rawRequested));
          console.log('向导收到应用编码（发送后的值）:', JSON.stringify(requested));
          const appCodes = Array.from(new Set(
            requested
              .filter((code): code is string => typeof code === 'string')
              .map((code) => code.trim())
              .filter(Boolean)
          ));

          if (!engineCode || !h3Token) {
            postMessage({ command: 'error', message: '企业引擎编码和 Token 不能为空' });
            return;
          }
          if (appCodes.length === 0) {
            postMessage({ command: 'error', message: '请至少指定一个应用' });
            return;
          }

          isRunning = true;
          started = true;
          postMessage({ command: 'buildStarted', total: appCodes.length });

          runningPromise = (async () => {
            try {
              const result = await options.run(engineCode, h3Token, appCodes, context);
              postMessage({ command: 'buildFinished', ...result });
            } catch (error) {
              postMessage({
                command: 'buildFinished',
                cancelled: isDisposed,
                successCount: 0,
                failedCount: 0,
                partialCount: 0,
                error: error instanceof Error ? error.message : String(error)
              });
            } finally {
              isRunning = false;
              runningPromise = undefined;
              finishIfIdle();
            }
          })();
          break;
        }

        case 'backToParams': {
          // 构建结束后允许回到参数页重新查询/重新构建。
          if (isRunning || isDisposed) {
            return;
          }
          apps = [];
          postMessage({ command: 'resetParams' });
          break;
        }

        case 'openParameterGuide': {
          const guidePanel = vscode.window.createWebviewPanel(
            'parameterGuide',
            '如何获取构建参数',
            vscode.ViewColumn.Beside,
            { enableScripts: true }
          );
          guidePanel.iconPath = getPanelIconPath();
          guidePanel.webview.html = parameterGuideHtml;
          break;
        }

        case 'finish':
          if (isRunning || isDisposed) {
            return;
          }
          finishNow();
          break;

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
 * 找出重名的应用名称。
 * 氚云允许不同应用使用相同名称,重名时多选列表无法区分,必须改为按编码指定。
 */
function findDuplicateAppNames(apps: BuildWizardApp[]): string[] {
  const counts = new Map<string, number>();
  for (const app of apps) {
    const name = (app.appName || app.appCode).trim();
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  return Array.from(counts.entries())
    .filter(([, count]) => count > 1)
    .map(([name]) => name);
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

function escapeAttribute(value: string | undefined): string {
  return escapeHtml(value || '');
}

function getWebviewContent(options: BuildWizardFormOptions): string {
  const title = escapeAttribute(options.title || '从氚云构建项目');
  const description = escapeAttribute(options.description || '填写企业引擎编码和 Token 后查询应用，勾选需要构建的应用即可批量构建。');
  const engineCode = escapeAttribute(options.engineCode);
  const h3Token = escapeAttribute(options.h3Token);
  const engineCodeReadonly = options.engineCodeReadonly ? 'readonly' : '';

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${title}</title>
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
            max-width: 640px;
            margin: 0 auto;
            background: var(--vscode-sideBar-background, var(--vscode-editor-background));
            border: 1px solid var(--vscode-panel-border, transparent);
            border-radius: 12px;
            box-shadow: 0 2px 8px var(--vscode-widget-shadow, rgba(0, 0, 0, 0.18));
            padding: 30px;
        }

        .form-header {
            text-align: center;
            margin-bottom: 26px;
        }

        .form-header h1 {
            font-size: 24px;
            color: var(--vscode-foreground);
            margin-bottom: 10px;
        }

        .form-header p {
            color: var(--vscode-descriptionForeground);
            font-size: 14px;
            line-height: 1.5;
        }

        .step-tip {
            display: flex;
            align-items: center;
            gap: 8px;
            margin-bottom: 16px;
            font-size: 13px;
            color: var(--vscode-descriptionForeground);
        }

        .step-badge {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            width: 20px;
            height: 20px;
            border-radius: 50%;
            font-size: 12px;
            font-weight: 600;
            background: var(--vscode-button-background);
            color: var(--vscode-button-foreground);
            flex: none;
        }

        .form-group {
            margin-bottom: 18px;
        }

        .form-label {
            display: block;
            margin-bottom: 8px;
            color: var(--vscode-foreground);
            font-weight: 500;
            font-size: 14px;
        }

        .form-label .required {
            color: var(--vscode-inputValidation-errorBorder, #f44336);
            margin-left: 4px;
        }

        .form-input {
            width: 100%;
            padding: 12px;
            color: var(--vscode-input-foreground);
            background: var(--vscode-input-background);
            border: 2px solid var(--vscode-input-border, transparent);
            border-radius: 6px;
            font-family: var(--vscode-font-family);
            font-size: var(--vscode-font-size, 14px);
            transition: all 0.3s;
        }

        .form-input::placeholder {
            color: var(--vscode-input-placeholderForeground);
        }

        .form-input:focus {
            outline: none;
            border-color: var(--vscode-focusBorder);
            box-shadow: 0 0 0 3px color-mix(in srgb, var(--vscode-focusBorder) 22%, transparent);
        }

        .form-input.error {
            border-color: var(--vscode-inputValidation-errorBorder, #f44336);
        }

        .form-input[readonly] {
            color: var(--vscode-disabledForeground);
            background: var(--vscode-input-background);
            opacity: 0.75;
            cursor: not-allowed;
        }

        .error-message {
            color: var(--vscode-inputValidation-errorForeground, #f44336);
            font-size: 12px;
            margin-top: 6px;
            display: none;
        }

        .error-message.show {
            display: block;
        }

        .help-link {
            color: var(--vscode-textLink-foreground);
            font-size: 12px;
            cursor: pointer;
            text-decoration: none;
            margin-top: 6px;
            display: inline-block;
        }

        .help-link:hover {
            text-decoration: underline;
        }

        .divider {
            height: 1px;
            margin: 24px 0;
            background: var(--vscode-panel-border, rgba(127, 127, 127, 0.3));
        }

        .apps-section {
            display: none;
        }

        .apps-section.show {
            display: block;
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
            max-height: 340px;
            overflow-y: auto;
            border: 1px solid var(--vscode-panel-border, var(--vscode-input-border, transparent));
            border-radius: 8px;
            background: var(--vscode-input-background);
        }

        .app-list:empty {
            display: none;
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

        .app-badge {
            flex: none;
            padding: 1px 6px;
            border-radius: 4px;
            font-size: 11px;
            line-height: 1.6;
            color: var(--vscode-descriptionForeground);
            border: 1px solid var(--vscode-panel-border, rgba(127, 127, 127, 0.4));
        }

        .app-badge.existing {
            color: var(--vscode-editorWarning-foreground, #e2a03f);
            border-color: currentColor;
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

        .app-status.partial,
        .app-status.skipped {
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

        .progress-section {
            margin-top: 20px;
            display: none;
        }

        .progress-section.show {
            display: block;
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

        .form-actions {
            display: flex;
            gap: 10px;
            margin-top: 26px;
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

        .loading-overlay {
            display: none;
        }

        .inline-tip {
            display: none;
            margin-top: 8px;
            font-size: 12px;
            color: var(--vscode-descriptionForeground);
        }

        .inline-tip.show {
            display: block;
        }

        .mode-tip {
            display: none;
            margin-bottom: 14px;
            padding: 10px 12px;
            border-radius: 6px;
            font-size: 13px;
            line-height: 1.6;
            color: var(--vscode-inputValidation-warningForeground, var(--vscode-foreground));
            background: var(--vscode-inputValidation-warningBackground, rgba(226, 160, 63, 0.12));
            border: 1px solid var(--vscode-inputValidation-warningBorder, rgba(226, 160, 63, 0.5));
        }

        .mode-tip.show {
            display: block;
        }

        .manual-hint {
            margin-bottom: 10px;
            font-size: 13px;
            line-height: 1.6;
            color: var(--vscode-descriptionForeground);
        }

        .manual-input {
            min-height: 160px;
            font-family: var(--vscode-editor-font-family, monospace);
            line-height: 1.6;
            resize: vertical;
        }

        .manual-row {
            display: flex;
            align-items: center;
            gap: 8px;
            margin-bottom: 8px;
        }

        .manual-row-index {
            flex: none;
            min-width: 22px;
            text-align: right;
            font-size: 13px;
            font-family: var(--vscode-editor-font-family, monospace);
            color: var(--vscode-descriptionForeground);
        }

        .manual-row .form-input {
            flex: 1;
            min-width: 0;
            font-family: var(--vscode-editor-font-family, monospace);
        }

        .manual-row .form-input.unmatched {
            border-color: var(--vscode-inputValidation-warningBorder, rgba(226, 160, 63, 0.8));
        }

        .manual-row-btn {
            flex: none;
            width: 32px;
            height: 32px;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            border: 1px solid var(--vscode-panel-border, rgba(127, 127, 127, 0.4));
            border-radius: 6px;
            background: var(--vscode-button-secondaryBackground, transparent);
            color: var(--vscode-button-secondaryForeground, var(--vscode-foreground));
            font-size: 16px;
            line-height: 1;
            cursor: pointer;
        }

        .manual-row-btn:hover {
            background: var(--vscode-button-secondaryHoverBackground, rgba(127, 127, 127, 0.18));
        }

        .manual-row-btn:disabled {
            opacity: 0.4;
            cursor: not-allowed;
        }

        .manual-actions {
            margin-bottom: 6px;
        }

        .manual-add {
            padding: 6px 10px;
            border: 1px dashed var(--vscode-panel-border, rgba(127, 127, 127, 0.5));
            border-radius: 6px;
            background: transparent;
            color: var(--vscode-textLink-foreground);
            font-size: 13px;
            font-family: var(--vscode-font-family);
            cursor: pointer;
        }

        .manual-add:hover {
            background: var(--vscode-list-hoverBackground, rgba(127, 127, 127, 0.12));
        }

        .manual-row-tip {
            flex: none;
            font-size: 12px;
            color: var(--vscode-editorWarning-foreground, #e2a03f);
        }

        .manual-count {
            margin-top: 8px;
            font-size: 12px;
            color: var(--vscode-descriptionForeground);
        }

        .query-error {
            display: none;
            margin-bottom: 14px;
            padding: 10px 12px;
            border-radius: 6px;
            font-size: 13px;
            line-height: 1.6;
            color: var(--vscode-inputValidation-errorForeground, var(--vscode-errorForeground, #f44336));
            background: var(--vscode-inputValidation-errorBackground, rgba(244, 67, 54, 0.12));
            border: 1px solid var(--vscode-inputValidation-errorBorder, rgba(244, 67, 54, 0.5));
        }

        .query-error.show {
            display: block;
        }

        .result-wrap {
            display: none;
            margin-top: 4px;
        }

        .result-wrap.show {
            display: block;
        }

        .result-title {
            margin-bottom: 8px;
            font-size: 13px;
            color: var(--vscode-descriptionForeground);
        }
    </style>
</head>
<body>
    <div class="form-container">
        <div class="form-header">
            <h1>🚀 ${title}</h1>
            <p>${description}</p>
        </div>

        <div id="paramSection">
            <div class="step-tip">
                <span class="step-badge">1</span>
                <span>填写认证信息并查询应用</span>
            </div>

            <div class="form-group">
                <label class="form-label" for="engineCode">
                    企业引擎编码 enginecode <span class="required">*</span>
                </label>
                <input
                    type="text"
                    id="engineCode"
                    class="form-input"
                    placeholder="系统管理 > 系统集成中的企业引擎编码"
                    value="${engineCode}"
                    ${engineCodeReadonly}
                    autocomplete="off"
                />
                <div class="error-message" id="engineCodeError"></div>
            </div>

            <div class="form-group">
                <label class="form-label" for="h3Token">
                    h3_token <span class="required">*</span>
                </label>
                <input
                    type="password"
                    id="h3Token"
                    class="form-input"
                    placeholder="从浏览器 Cookie 中复制的 h3_token 值"
                    value="${h3Token}"
                    autocomplete="off"
                />
                <div class="error-message" id="h3TokenError"></div>
            </div>

            <a class="help-link" id="parameterHelpLink">📖 如何获取 enginecode 和 h3_token?</a>

            <div class="form-actions">
                <button type="button" class="btn btn-secondary" id="cancelBtn">取消</button>
                <button type="button" class="btn btn-primary" id="queryBtn">查询应用</button>
            </div>
        </div>

        <div class="divider" id="divider" style="display: none;"></div>

        <!-- 查询错误放在选择区之外,保证查询失败时也能看到原因 -->
        <div class="query-error" id="queryError"></div>

        <div class="apps-section" id="appsSection">
            <div class="step-tip">
                <span class="step-badge">2</span>
                <span id="step2Tip">勾选需要构建的应用</span>
            </div>

            <div class="mode-tip" id="modeTip"></div>

            <!-- 多选模式:应用数量不多且没有重名时使用 -->
            <div id="multiMode">
                <div class="toolbar">
                    <label class="select-all">
                        <input type="checkbox" id="selectAll" />
                        全选
                    </label>
                    <span id="selectionText">已选择 0 个应用</span>
                </div>

                <div class="app-list" id="appList"></div>
            </div>

            <!-- 手工模式:应用重名或数量过多时使用,每行一个应用编码,可增删 -->
            <div id="manualMode" style="display: none;">
                <div class="manual-hint" id="manualHint"></div>
                <div id="manualRows"></div>
                <div class="manual-actions">
                    <button type="button" class="manual-add" id="addCodeBtn">+ 添加一个应用编码</button>
                </div>
                <div class="error-message" id="manualCodesError"></div>
                <div class="manual-count" id="manualCount"></div>
            </div>

            <!-- 构建结果:独立于选择区,两种模式下都能看到进度和日志 -->
            <div class="result-wrap" id="resultWrap">
                <div class="result-title">构建进度</div>
                <div class="app-list" id="resultList"></div>
            </div>

            <div class="progress-section" id="progressSection">
                <div class="progress-track">
                    <div class="progress-fill" id="progressFill"></div>
                </div>
                <div class="progress-text" id="progressText">等待开始构建</div>
            </div>

            <div class="form-actions" id="selectActions">
                <button type="button" class="btn btn-primary" id="startBtn">构建勾选应用</button>
            </div>
            <div class="running-tip" id="runningTip">构建进行中，等待本次构建结束。</div>
        </div>

        <!-- 构建开始后只保留关闭按钮,方便随时退出 -->
        <div class="form-actions" id="closeActions" style="display: none;">
            <button type="button" class="btn btn-secondary" id="closeBtn">关闭</button>
        </div>
    </div>

    <script>
        const vscode = acquireVsCodeApi();

        const engineCodeInput = document.getElementById('engineCode');
        const h3TokenInput = document.getElementById('h3Token');
        const queryBtn = document.getElementById('queryBtn');
        const closeBtn = document.getElementById('closeBtn');
        const cancelBtn = document.getElementById('cancelBtn');
        const paramSection = document.getElementById('paramSection');
        const selectActions = document.getElementById('selectActions');
        const closeActions = document.getElementById('closeActions');
        const startBtn = document.getElementById('startBtn');
        const selectAll = document.getElementById('selectAll');
        const selectionText = document.getElementById('selectionText');
        const appList = document.getElementById('appList');
        const divider = document.getElementById('divider');
        const appsSection = document.getElementById('appsSection');
        const progressSection = document.getElementById('progressSection');
        const progressFill = document.getElementById('progressFill');
        const progressText = document.getElementById('progressText');
        const runningTip = document.getElementById('runningTip');
        const parameterHelpLink = document.getElementById('parameterHelpLink');
        const step2Tip = document.getElementById('step2Tip');
        const modeTip = document.getElementById('modeTip');
        const queryError = document.getElementById('queryError');
        const multiMode = document.getElementById('multiMode');
        const manualMode = document.getElementById('manualMode');
        const manualRows = document.getElementById('manualRows');
        const addCodeBtn = document.getElementById('addCodeBtn');
        const manualCount = document.getElementById('manualCount');
        const manualHint = document.getElementById('manualHint');
        const resultWrap = document.getElementById('resultWrap');
        const resultList = document.getElementById('resultList');

        let running = false;
        let querying = false;
        let total = 0;
        let completed = 0;
        let currentCodes = [];
        let hasResult = false;
        // 是否处于“填写应用编码”模式。重名或应用过多时为 true。
        let manualEntry = false;

        function checkboxes() {
            return Array.from(document.querySelectorAll('.app-checkbox'));
        }

        function selectedCodes() {
            return checkboxes().filter((checkbox) => checkbox.checked).map((checkbox) => checkbox.value);
        }

        // 注意：这里是拼进 Webview 的模板字符串，正则里的反斜杠必须双写，否则反斜杠加 s 会被模板字符串解释成字母 s。
        function normalizeCode(value) {
            return String(value || '').replace(/[\\s\\u200b-\\u200d\\ufeff]+/g, '');
        }

        // 读取所有手工输入行的值(按出现顺序、去空、去重)。
        function manualCodesValue() {
            const seen = new Set();
            const codes = [];
            manualRows.querySelectorAll('.manual-code-input').forEach((input) => {
                const code = normalizeCode(input.value);
                if (!code || seen.has(code)) {
                    return;
                }
                seen.add(code);
                codes.push(code);
            });
            return codes;
        }

        // 已查询到的合法编码集合,用于即时校验手工输入。
        let knownCodes = new Set();
        // 编码 → 应用名称,用于构建进度区展示名称而不是编码。
        let appNameByCode = new Map();
        // 应用列表是否完整(站内消息兜底时不完整,不能作为编码校验依据)。
        let listComplete = true;

        // 新增一行应用编码输入框。
        function addManualRow(value) {
            const row = document.createElement('div');
            row.className = 'manual-row';

            const index = document.createElement('span');
            index.className = 'manual-row-index';

            const input = document.createElement('input');
            input.type = 'text';
            input.className = 'form-input manual-code-input';
            input.placeholder = '填写应用编码，例如 APP_CODE';
            input.spellcheck = false;
            input.autocomplete = 'off';
            input.value = value || '';
            input.addEventListener('input', updateManualRows);
            input.addEventListener('keydown', (event) => {
                // 在输入框里按回车相当于点“+”,方便连续录入。
                if (event.key === 'Enter') {
                    event.preventDefault();
                    addManualRow('');
                }
            });

            const tip = document.createElement('span');
            tip.className = 'manual-row-tip';

            const removeBtn = document.createElement('button');
            removeBtn.type = 'button';
            removeBtn.className = 'manual-row-btn';
            removeBtn.textContent = '−';
            removeBtn.title = '移除这一行';
            removeBtn.addEventListener('click', () => {
                if (running) {
                    return;
                }
                row.remove();
                renumberManualRows();
                // 允许删到零行;提示用户可点“+”重新添加,避免强制留一个空行导致必填校验卡住。
                if (manualRows.children.length === 0) {
                    manualHint.textContent = '已移除全部编码行。请点击下方“+ 添加一个应用编码”继续填写。';
                }
                updateManualRows();
            });

            row.appendChild(index);
            row.appendChild(input);
            row.appendChild(removeBtn);
            row.appendChild(tip);
            manualRows.appendChild(row);
            renumberManualRows();
            updateManualRows();
            return input;
        }

        // 按当前行的实际顺序重排序号,删除中间行后编号依然连续。
        function renumberManualRows() {
            manualRows.querySelectorAll('.manual-row').forEach((row, i) => {
                const index = row.querySelector('.manual-row-index');
                if (index) {
                    index.textContent = String(i + 1) + '.';
                }
            });
        }

        // 校验每行编码:是否在第一步查询到的列表里,并同步错误样式与提示。
        function updateManualRows() {
            const seen = new Set();
            let duplicate = 0;
            let unmatched = 0;

            // 用户改动编码后清掉上一次的提交错误,避免一直显示旧提示。
            const errorDiv = document.getElementById('manualCodesError');
            if (errorDiv) {
                errorDiv.textContent = '';
                errorDiv.classList.remove('show');
            }

            manualRows.querySelectorAll('.manual-row').forEach((row) => {
                const input = row.querySelector('.manual-code-input');
                const tip = row.querySelector('.manual-row-tip');
                // 输入框内容统一去掉空白后再校验,避免空格/换行导致误判。
                const code = normalizeCode(input.value);

                input.classList.remove('unmatched');
                tip.textContent = '';

                if (!code) {
                    // 空行不在这里标红,提交时会统一提示第几行为空。
                    return;
                }
                if (seen.has(code)) {
                    duplicate++;
                    input.classList.add('unmatched');
                    tip.textContent = '重复';
                    return;
                }
                seen.add(code);

                // 列表不完整时(站内消息兜底)不标红,交由后端按编码确认,避免误伤合法编码。
                if (listComplete && knownCodes.size > 0 && !knownCodes.has(code)) {
                    unmatched++;
                    input.classList.add('unmatched');
                    tip.textContent = '未在应用列表中找到';
                }
            });

            if (manualCount) {
                const parts = ['已填写 ' + seen.size + ' 个应用编码'];
                if (duplicate > 0) {
                    parts.push('重复 ' + duplicate + ' 个');
                }
                if (unmatched > 0) {
                    parts.push('未匹配 ' + unmatched + ' 个');
                }
                manualCount.textContent = parts.join('，');
            }

            if (!running) {
                startBtn.disabled = seen.size === 0;
            }
        }

        function updateSelection() {
            if (manualEntry) {
                updateManualRows();
                return;
            }

            const items = checkboxes();
            const selected = selectedCodes();
            selectionText.textContent = '已选择 ' + selected.length + ' 个应用';
            selectAll.checked = items.length > 0 && selected.length === items.length;
            selectAll.indeterminate = selected.length > 0 && selected.length < items.length;
            if (!running) {
                startBtn.disabled = selected.length === 0;
            }
        }

        // 切换多选模式与手工填写模式。
        function setMode(requireManual, duplicateNames, maxApps, appCount) {
            manualEntry = !!requireManual;
            multiMode.style.display = manualEntry ? 'none' : '';
            manualMode.style.display = manualEntry ? '' : 'none';
            step2Tip.textContent = manualEntry ? '填写要构建的应用编码' : '勾选需要构建的应用';
            startBtn.textContent = manualEntry ? '构建指定应用' : '构建勾选应用';
            runningTip.textContent = '构建进行中,关闭此窗口会停止后续应用的构建。';

            const tips = [];
            if (manualEntry) {
                if (Array.isArray(duplicateNames) && duplicateNames.length > 0) {
                    tips.push('检测到应用名称重名：' + duplicateNames.join('、') + '。名称无法唯一确定应用，因此改为填写应用编码。');
                }
                if (typeof maxApps === 'number' && appCount > maxApps) {
                    tips.push('检测到共 ' + appCount + ' 个应用，超过 ' + maxApps + ' 个。为避免一次构建过多应用，改为填写应用编码。');
                }
                if (tips.length === 0) {
                    tips.push('当前为填写应用编码模式。');
                }
            }
            modeTip.textContent = tips.join(' ');
            modeTip.classList.toggle('show', tips.length > 0);

            if (manualEntry) {
                manualHint.textContent = '逐个填写需要构建的应用编码，只构建这里列出的应用。编码需与上一步查询到的应用一致，粘贴时带的空格和换行会自动忽略。';
                // 进入手工模式时先给一行,避免界面空旷。
                if (manualRows.children.length === 0) {
                    addManualRow('');
                }
            } else {
                // 回到多选模式时清空上一轮手工输入,避免旧值残留在下次切换到手工模式时被误用。
                manualRows.innerHTML = '';
                document.getElementById('manualCodesError').classList.remove('show');
            }
            updateSelection();
        }

        function clearErrors() {
            document.querySelectorAll('.form-input').forEach((input) => input.classList.remove('error'));
            document.querySelectorAll('.error-message').forEach((error) => {
                error.textContent = '';
                error.classList.remove('show');
            });
            hideQueryError();
        }

        function showQueryError(message) {
            queryError.textContent = message;
            queryError.classList.add('show');
        }

        function hideQueryError() {
            queryError.textContent = '';
            queryError.classList.remove('show');
        }

        function showError(field, message) {
            if (!field) {
                // 查询阶段的通用错误(接口异常、Token 失效)显示在参数区,不依赖构建进度区。
                showQueryError(message);
                return;
            }
            // 手工编码模式的错误统一显示在编码区域下方。
            if (field === 'manualCodes') {
                const errorDiv = document.getElementById('manualCodesError');
                if (errorDiv) {
                    errorDiv.textContent = message;
                    errorDiv.classList.add('show');
                }
                return;
            }

            const input = document.getElementById(field);
            const errorDiv = document.getElementById(field + 'Error');
            if (input && errorDiv) {
                input.classList.add('error');
                errorDiv.textContent = message;
                errorDiv.classList.add('show');
            } else {
                showQueryError(message);
            }
        }

        function setStatus(appCode, status, message) {
            const statusElement = document.getElementById('status-' + appCode);
            const detailElement = document.getElementById('detail-' + appCode);
            if (!statusElement) {
                return;
            }

            const labels = {
                pending: '等待中',
                running: '构建中',
                success: '完成',
                partial: '部分完成',
                failed: '失败',
                skipped: '已跳过'
            };
            statusElement.textContent = labels[status] || status;
            statusElement.className = 'app-status ' + status;

            if (status === 'running') {
                if (detailElement) {
                    detailElement.textContent = '正在准备构建...';
                }
            } else if (status === 'failed') {
                // 失败原因直接显示在状态下方,不能只藏在日志里,否则用户不知道哪里出错。
                if (detailElement) {
                    detailElement.textContent = message || '构建失败（未返回错误信息）';
                }
            } else if (status === 'skipped') {
                if (detailElement) {
                    detailElement.textContent = message || '已跳过';
                }
            } else if (status === 'success' || status === 'partial') {
                // 成功/部分完成的详细结果已经写进下方日志,不再重复说明行。
                if (detailElement) {
                    detailElement.textContent = '';
                }
            }
        }

        function setDetail(appCode, message) {
            const detailElement = document.getElementById('detail-' + appCode);
            if (detailElement) {
                detailElement.textContent = message;
            }
        }

        // 按 data-code 查找结果条目,避免把编码拼进选择器导致非法字符报错。
        function findResultItem(appCode) {
            return Array.from(resultList.children).find((item) => item.getAttribute('data-code') === appCode);
        }

        function scrollToApp(appCode) {
            const item = findResultItem(appCode);
            if (item && typeof item.scrollIntoView === 'function') {
                item.scrollIntoView({ block: 'nearest' });
            }
        }

        function updateProgress() {
            const percent = total > 0 ? Math.round((completed / total) * 100) : 0;
            progressFill.style.width = percent + '%';
            progressText.textContent = total > 0
                ? '进度 ' + completed + '/' + total + ' (' + percent + '%)'
                : '等待开始构建';
        }

        function appendAppLog(appCode, message, level) {
            const container = document.getElementById('log-' + appCode);
            if (!container) {
                return;
            }
            const entry = document.createElement('div');
            entry.className = 'app-log-entry' + (level === 'warning' ? ' warning' : '');
            entry.textContent = message;
            container.appendChild(entry);
            container.scrollTop = container.scrollHeight;
        }

        // 渲染选择列表(仅多选模式)。结果条目单独放在 resultList,避免切换模式时被隐藏。
        function renderApps(apps) {
            appList.innerHTML = '';
            apps.forEach((app) => {
                const item = document.createElement('div');
                item.className = 'app-item';
                item.setAttribute('data-code', app.appCode);

                const label = document.createElement('label');
                label.className = 'app-line';

                const checkbox = document.createElement('input');
                checkbox.type = 'checkbox';
                checkbox.className = 'app-checkbox';
                checkbox.value = app.appCode;
                // 默认不勾选,由用户逐个确认要构建的应用,避免误同步整个企业的应用。
                checkbox.checked = false;
                checkbox.addEventListener('change', updateSelection);

                const name = document.createElement('span');
                name.className = 'app-name';
                name.textContent = app.appName || app.appCode;

                const badge = document.createElement('span');
                badge.className = 'app-badge' + (app.state === 'existing' ? ' existing' : '');
                badge.textContent = app.state === 'existing'
                    ? ('已构建' + (typeof app.formCount === 'number' ? ' · ' + app.formCount + ' 个表单' : '') + ' · 将重新构建')
                    : '新应用';

                label.appendChild(checkbox);
                label.appendChild(name);
                label.appendChild(badge);
                item.appendChild(label);
                appList.appendChild(item);
            });

            appsSection.classList.add('show');
            divider.style.display = '';
            updateSelection();
        }

        // 准备结果条目:按本次要构建的应用生成,重复构建时先清空旧结果。
        function resetResultItems(appCodes) {
            resultList.innerHTML = '';
            resultWrap.classList.add('show');
            appCodes.forEach((appCode) => ensureResultItem(appCode));
        }

        function ensureResultItem(appCode) {
            let item = findResultItem(appCode);
            if (item) {
                return item;
            }

            item = document.createElement('div');
            item.className = 'app-item';
            item.setAttribute('data-code', appCode);

            const line = document.createElement('div');
            line.className = 'app-line';

            const name = document.createElement('span');
            name.className = 'app-name';
            // 进度区展示应用名称;名称未知时用占位文案,不把应用编码当名称展示。
            const resolvedName = appNameByCode.get(appCode);
            name.textContent = resolvedName || '（应用名称未知）';
            name.title = resolvedName ? appCode : '未能获取应用名称';

            const status = document.createElement('span');
            status.className = 'app-status';
            status.id = 'status-' + appCode;
            status.textContent = '等待中';

            line.appendChild(name);
            line.appendChild(status);

            const detail = document.createElement('div');
            detail.className = 'app-detail';
            detail.id = 'detail-' + appCode;

            const log = document.createElement('div');
            log.className = 'app-log';
            log.id = 'log-' + appCode;

            item.appendChild(line);
            item.appendChild(detail);
            item.appendChild(log);
            resultList.appendChild(item);
            return item;
        }

        // 进入构建后收起第一步(认证信息与查询),只保留构建进度和关闭按钮。
        function enterRunningLayout() {
            paramSection.style.display = 'none';
            selectActions.style.display = 'none';
            closeActions.style.display = '';
        }

        // 回到第一步:重新显示认证信息与查询按钮。
        function exitRunningLayout() {
            paramSection.style.display = '';
            selectActions.style.display = '';
            closeActions.style.display = 'none';
        }

        function setRunningUi(value) {
            running = value;
            checkboxes().forEach((checkbox) => {
                checkbox.disabled = value;
            });
            selectAll.disabled = value;
            manualRows.querySelectorAll('.manual-code-input').forEach((input) => {
                input.disabled = value;
            });
            addCodeBtn.disabled = value;
            startBtn.disabled = value || (manualEntry ? manualCodesValue().length === 0 : selectedCodes().length === 0);
            if (value) {
                startBtn.textContent = '构建中...';
                enterRunningLayout();
            } else {
                startBtn.textContent = manualEntry ? '构建指定应用' : '构建勾选应用';
            }
            queryBtn.disabled = value;
            engineCodeInput.disabled = value;
            h3TokenInput.disabled = value;
            runningTip.classList.toggle('show', value);
        }

        // 批次结束时把本次选中但未完成的应用标记为已跳过,避免一直停留在“等待中”。
        function finalizePendingApps() {
            let skipped = 0;
            currentCodes.forEach((appCode) => {
                const statusElement = document.getElementById('status-' + appCode);
                if (!statusElement) {
                    return;
                }
                if (!statusElement.classList.contains('success')
                    && !statusElement.classList.contains('partial')
                    && !statusElement.classList.contains('failed')
                    && !statusElement.classList.contains('skipped')) {
                    setStatus(appCode, 'skipped', '未开始构建');
                    skipped++;
                }
            });
            // 补标为“已跳过”的应用也要计入完成数,避免进度条停在中间。
            completed = Math.min(total, completed + skipped);
            updateProgress();
        }

        queryBtn.addEventListener('click', () => {
            if (running || querying) {
                return;
            }
            clearErrors();
            const engineCode = engineCodeInput.value.trim();
            const h3Token = h3TokenInput.value.trim();
            if (!engineCode) {
                showError('engineCode', '企业引擎编码不能为空');
                return;
            }
            if (!h3Token) {
                showError('h3Token', 'Token 不能为空');
                return;
            }
            querying = true;
            queryBtn.disabled = true;
            queryBtn.textContent = '查询中...';
            vscode.postMessage({ command: 'queryApps', engineCode, h3Token });
        });

        if (parameterHelpLink) {
            parameterHelpLink.addEventListener('click', () => {
                vscode.postMessage({ command: 'openParameterGuide' });
            });
        }

        // 构建结束后关闭按钮等同于“完成”:关闭向导并进入提交确认。
        closeBtn.addEventListener('click', () => {
            vscode.postMessage({ command: hasResult ? 'finish' : 'close' });
        });

        cancelBtn.addEventListener('click', () => {
            if (running) {
                return;
            }
            vscode.postMessage({ command: 'close' });
        });

        selectAll.addEventListener('change', () => {
            checkboxes().forEach((checkbox) => {
                checkbox.checked = selectAll.checked;
            });
            updateSelection();
        });

        addCodeBtn.addEventListener('click', () => {
            if (running) {
                return;
            }
            const input = addManualRow('');
            if (typeof input.focus === 'function') {
                input.focus();
            }
        });

        startBtn.addEventListener('click', () => {
            if (running) {
                return;
            }

            let appCodes;
            if (manualEntry) {
                // 手工模式下每一行都必须填写,避免用户加了空行却以为该应用会被构建。
                const emptyRows = [];
                manualRows.querySelectorAll('.manual-row').forEach((row, index) => {
                    const input = row.querySelector('.manual-code-input');
                    if (!normalizeCode(input.value)) {
                        emptyRows.push(index + 1);
                    }
                });
                if (emptyRows.length > 0) {
                    showError(
                        'manualCodes',
                        '第 ' + emptyRows.join('、') + ' 行的应用编码为空，请填写或点击右侧“−”移除该行'
                    );
                    return;
                }
                appCodes = manualCodesValue();
            } else {
                appCodes = selectedCodes();
            }

            if (appCodes.length === 0) {
                if (manualEntry) {
                    showError('manualCodes', '请至少填写一个应用编码');
                }
                return;
            }
            // 保留输入框原文，仅用于日志排查编码字符差异（normalizeCode 会去掉空白和零宽字符）。
            const rawAppCodes = manualEntry
                ? Array.from(manualRows.querySelectorAll('.manual-code-input')).map((input) => input.value)
                : appCodes;
            // 手工模式下编码必须来自第一步查询到的列表,避免填错后才发现。
            // 但列表走站内消息兜底时不完整,不能用它硬性拦截,交给后端按编码确认。
            if (manualEntry && listComplete && knownCodes.size > 0) {
                const unmatched = appCodes.filter((code) => !knownCodes.has(code));
                if (unmatched.length > 0) {
                    showError(
                        'manualCodes',
                        '以下编码不在查询到的应用列表中，请检查：' + unmatched.join(' / ')
                    );
                    return;
                }
            }

            total = appCodes.length;
            completed = 0;
            currentCodes = appCodes;
            hasResult = false;
            hideQueryError();
            progressSection.classList.add('show');
            progressFill.style.width = '0%';
            // 结果区独立于选择区,两种模式都能看到进度;重建一次避免上次结果残留。
            resetResultItems(appCodes);
            appCodes.forEach((appCode) => {
                setStatus(appCode, 'pending');
                setDetail(appCode, '');
                const logContainer = document.getElementById('log-' + appCode);
                if (logContainer) {
                    logContainer.innerHTML = '';
                }
            });
            setRunningUi(true);
            updateProgress();
            vscode.postMessage({
                command: 'start',
                engineCode: engineCodeInput.value.trim(),
                h3Token: h3TokenInput.value.trim(),
                appCodes,
                rawAppCodes
            });
        });

        window.addEventListener('message', (event) => {
            const message = event.data;
            switch (message.command) {
                case 'querying':
                    break;

                case 'appsLoaded': {
                    querying = false;
                    queryBtn.disabled = false;
                    queryBtn.textContent = '重新查询应用';
                    hideQueryError();
                    const apps = Array.isArray(message.apps) ? message.apps : [];
                    // 记录第一步查询到的合法编码与名称,手工输入时据此即时校验、进度区展示名称。
                    knownCodes = new Set(apps.map((app) => normalizeCode(app.appCode)));
                    appNameByCode = new Map(
                        apps.map((app) => [normalizeCode(app.appCode), app.appName || app.appCode])
                    );
                    listComplete = message.listComplete !== false;
                    renderApps(apps);
                    // 重名或应用过多时改为填写应用编码,避免选错应用或一次构建过多。
                    // 列表为空时无法多选,直接进入手工填写模式,让用户按编码构建。
                    const requireManual = !!message.requireManual || apps.length === 0;
                    setMode(requireManual, message.duplicateNames, message.maxApps, apps.length);
                    if (apps.length === 0) {
                        showQueryError('未查询到应用列表。可直接在下方填写应用编码，插件会按编码逐个确认。');
                    } else if (message.listComplete === false) {
                        // 应用列表接口失败时会退回站内消息兜底，列表可能很小或不完整，明确提示便于排查 Token/接口问题。
                        modeTip.textContent = (modeTip.textContent ? modeTip.textContent + ' ' : '')
                            + '应用列表来自站内消息兜底（共 ' + apps.length + ' 个，可能不完整）。';
                        modeTip.classList.add('show');
                    }
                    break;
                }

                case 'queryError':
                    querying = false;
                    queryBtn.disabled = false;
                    queryBtn.textContent = hasResult ? '重新查询应用' : '查询应用';
                    showError(message.field, message.message);
                    break;

                case 'resetParams':
                    hasResult = false;
                    appList.innerHTML = '';
                    resultList.innerHTML = '';
                    resultWrap.classList.remove('show');
                    appsSection.classList.remove('show');
                    progressSection.classList.remove('show');
                    divider.style.display = 'none';
                    modeTip.classList.remove('show');
                    hideQueryError();
                    exitRunningLayout();
                    queryBtn.textContent = '查询应用';
                    queryBtn.disabled = false;
                    break;

                case 'buildStarted':
                    hasResult = true;
                    total = message.total || total;
                    completed = 0;
                    updateProgress();
                    break;

                case 'appStatus':
                    setStatus(message.appCode, message.status, message.message);
                    if (message.status === 'running') {
                        scrollToApp(message.appCode);
                    }
                    if (message.status === 'success'
                        || message.status === 'partial'
                        || message.status === 'failed'
                        || message.status === 'skipped') {
                        completed++;
                        updateProgress();
                    }
                    break;

                case 'appProgress':
                    setDetail(message.appCode, message.message);
                    break;

                case 'appName':
                    // 后端解析出应用名称后更新进度区与映射,保证不显示编码。
                    if (message.appCode && message.appName) {
                        appNameByCode.set(message.appCode, message.appName);
                        const item = findResultItem(message.appCode);
                        const nameElement = item ? item.querySelector('.app-name') : null;
                        if (nameElement) {
                            nameElement.textContent = message.appName;
                        }
                    }
                    break;

                case 'appLog':
                    appendAppLog(message.appCode, message.message, message.level);
                    break;

                case 'error':
                    setRunningUi(false);
                    progressText.textContent = message.message;
                    break;

                case 'buildFinished': {
                    setRunningUi(false);
                    finalizePendingApps();
                    const summaryParts = [];
                    if (message.cancelled) {
                        summaryParts.push('构建已停止');
                    } else if (message.error) {
                        summaryParts.push('构建异常: ' + message.error);
                    } else {
                        summaryParts.push('构建结束');
                    }
                    summaryParts.push('成功 ' + (message.successCount || 0) + ' 个');
                    if (message.partialCount) {
                        summaryParts.push('部分完成 ' + message.partialCount + ' 个');
                    }
                    if (message.failedCount) {
                        summaryParts.push('失败 ' + message.failedCount + ' 个');
                    }
                    progressText.textContent = summaryParts.join(', ');
                    // 构建结束:第一步保持收起;正常结束只留“关闭”,异常结束额外给“重新查询”。
                    // 构建结束后只保留关闭按钮,第一步保持收起。
                    closeActions.style.display = '';
                    break;
                }
            }
        });

        updateSelection();
    </script>
</body>
</html>`;
}
