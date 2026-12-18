import * as path from 'path';
import { CmaxFormEntry, FormWorkflow } from '../types';
import { fileService } from './fileService';
import {
  WORKFLOW_FILENAME,
  buildEmptyWorkflowMarkdown,
  buildWorkflowMarkdown
} from './workflowReport';
import { FieldLabelIndex } from './fieldLabelService';
import { listSubfolders } from '../utils/folderUtils';

export interface WorkflowWriteSummary {
  writtenCount: number;
  emptyCount: number;
  skippedCount: number;
  activityCount: number;
  ruleCount: number;
}

/**
 * 把流程设计配置直接覆盖写入本地各表单目录。
 * 流程文件不参与代码冲突确认；没有流程设计的本地表单也会写成只包含“未开启”的文件。
 *
 * 只处理 workflowsByFormCode 中出现的表单：请求失败的表单不传入，其本地旧文件保持不变，
 * 避免接口异常时把已有流程配置清空。
 *
 * @param labels 字段/表单名称索引，用于把子流程节点引用的目标表单编码翻译成名称
 */
export function writeWorkflowFiles(
  appFolderPath: string,
  forms: Record<string, CmaxFormEntry>,
  workflowsByFormCode: Map<string, FormWorkflow | null>,
  labels?: FieldLabelIndex
): WorkflowWriteSummary {
  const entryByFormCode = new Map<string, { suffix: string; entry: CmaxFormEntry }>();
  for (const [suffix, entry] of Object.entries(forms)) {
    entryByFormCode.set(entry.formCode, { suffix, entry });
  }

  const folderNameBySuffix = new Map<string, string>();
  for (const folderName of listSubfolders(appFolderPath)) {
    const suffixMatch = folderName.match(/\((f[0-9a-z]{5,32})\)$/);
    if (suffixMatch && !folderNameBySuffix.has(suffixMatch[1])) {
      folderNameBySuffix.set(suffixMatch[1], folderName);
    }
  }

  let writtenCount = 0;
  let emptyCount = 0;
  let skippedCount = 0;
  let activityCount = 0;
  let ruleCount = 0;

  for (const [formCode, workflow] of workflowsByFormCode) {
    const target = entryByFormCode.get(formCode);
    const folderName = target ? folderNameBySuffix.get(target.suffix) : undefined;

    if (!target || !folderName) {
      console.log(`同步流程设计跳过本地不存在的表单目录: ${formCode}`);
      skippedCount++;
      continue;
    }

    // 单个表单的渲染或写盘失败不能中断其余表单：拉取阶段已经保证
    // “一个表单失败不影响其它表单”，写入阶段也要保持同样的隔离粒度，
    // 否则后面的表单会全部漏写，形成更难排查的部分结果。
    try {
      const content = workflow
        ? buildWorkflowMarkdown(workflow, labels)
        : buildEmptyWorkflowMarkdown(target.entry.formName, formCode);

      fileService.saveFile(path.join(appFolderPath, folderName, WORKFLOW_FILENAME), content);
      writtenCount++;
      if (workflow) {
        activityCount += workflow.activities.length;
        ruleCount += workflow.rules.length;
      }
      if (!workflow || workflow.activities.length === 0) {
        emptyCount++;
      }
    } catch (error) {
      console.warn(`写入表单 "${target.entry.formName}" 的 workflow.md 失败:`, error);
      skippedCount++;
    }
  }

  return { writtenCount, emptyCount, skippedCount, activityCount, ruleCount };
}
