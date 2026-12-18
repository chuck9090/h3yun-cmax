import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

/**
 * 返回 Webview 标签页使用的插件图标路径（assets/icon.png）。
 *
 * 扩展运行时 dist/extension.js 位于 dist 目录,assets 与 dist 同级,
 * 因此通过 __dirname 的上级目录定位图标。图标不存在时返回 undefined,
 * 面板仍可正常打开,只是没有自定义标签页图标。
 */
export function getPanelIconPath(): vscode.Uri | undefined {
  const iconPath = path.join(__dirname, '..', 'assets', 'icon.png');
  if (!fs.existsSync(iconPath)) {
    return undefined;
  }
  return vscode.Uri.file(iconPath);
}
