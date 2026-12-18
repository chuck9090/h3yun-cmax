import * as vscode from 'vscode';
import { handleSyncProject } from './syncProject';

/**
 * 同步流程设计命令处理器。
 * 逐个表单拉取流程设计配置，按表单写入 workflow.md。
 * @param uri 选中的文件夹 URI（从右键菜单传入）
 */
export async function handleSyncWorkflow(uri?: vscode.Uri): Promise<void> {
  await handleSyncProject(uri, 'workflow');
}
