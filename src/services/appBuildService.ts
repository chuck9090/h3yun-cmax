import * as path from 'path';
import { h3yunApi } from './h3yunApi';
import { fileService } from './fileService';
import { CmaxFormEntry, H3Application } from '../types';
import { buildFolderName } from '../utils/folderUtils';
import { mapWithConcurrency } from '../utils/promiseUtils';
import { FORM_REQUEST_CONCURRENCY } from '../constants/concurrency';
import { collectAllFieldLabels } from './fieldLabelService';
import { writeAutomationFiles } from './automationSync';
import { writeWorkflowFiles } from './workflowSync';
import { FormWorkflow } from '../types';
/**
 * 单个应用的构建进度、提示回调与取消信号。
 */
export interface BuildAppReporter {
  /** 阶段进度文案,如“正在处理表单 3/12”。 */
  progress?: (message: string) => void;
  /** 非致命警告,例如单个表单处理失败。 */
  warning?: (message: string) => void;
  /** 是否已请求取消;关闭向导后应尽快停止剩余表单的请求。 */
  isCancelled?: () => boolean;
}

/**
 * 单个应用的构建结果。
 */
export interface BuildAppResult {
  appFolderPath: string;
  /** 本次成功写入配置的表单数。 */
  builtFormCount: number;
  /** 氚云侧表单总数。 */
  totalFormCount: number;
  automationCount: number;
  /** 已开启流程的表单数。 */
  workflowCount: number;
  /** 未开启流程、写入“未开启”的 workflow.md 数量。 */
  workflowEmptyCount: number;
  /** 流程设计获取失败的表单数（本地旧文件保留）。 */
  workflowFailureCount: number;
  /** 本次是否出现过警告(例如部分表单处理失败)。 */
  hasWarning: boolean;
}

/**
 * 从氚云构建单个应用:创建/复用目录、拉取表单与代码、写入自动化,并登记到根 cmax.json。
 *
 * 调用前必须已通过 h3yunApi.setToken() 设置本次请求的 Token 与引擎编码,
 * 并通过 setApiVersion() 设置接口版本。
 *
 * 单个应用构建失败时直接抛出,由调用方决定是否继续下一个应用;
 * 单个表单失败只记录警告,保留既有表单配置。
 *
 * @param codeFolderPath 氚云代码目录路径
 * @param engineCode 企业引擎编码
 * @param application 应用信息
 * @param systemUserId System 用户 ObjectId,首次构建时查询一次后复用
 * @param reporter 进度与警告回调
 */
export async function buildSingleApp(
  codeFolderPath: string,
  engineCode: string,
  application: H3Application,
  systemUserId: string | undefined,
  reporter: BuildAppReporter = {}
): Promise<BuildAppResult> {
  const workspaceConfig = fileService.readWorkspaceConfig(codeFolderPath);
  let hasWarning = false;
  const reportWarning = (message: string): void => {
    hasWarning = true;
    reporter.warning?.(message);
  };

  reporter.progress?.(`正在创建应用文件夹: ${application.appName}...`);
  // 清理上一个应用遗留的代码失败记录,避免跨应用串台。
  h3yunApi.consumeCodeFailures();
  const { folderPath: appFolderPath, suffix: appSuffix } = fileService.createAppFolder(
    codeFolderPath,
    application.appName,
    application.appCode
  );

  // 获取表单列表。已知表单的 LoadForm 失败必须中断,否则会把这次没同步到的表单当成已删除。
  reporter.progress?.('正在获取表单列表...');
  const existingConfig = fileService.readWorkspaceConfig(codeFolderPath).apps[appSuffix];
  const knownFormCodes = new Set(
    Object.values(existingConfig?.forms || {}).map((form) => form.formCode)
  );
  const forms = await h3yunApi.getForms(application.appCode, knownFormCodes);
  const loadFormFailures = h3yunApi.consumeLoadFormFailures();
  if (loadFormFailures.length > 0) {
    const failureNames = loadFormFailures.map((failure) => failure.name).join('、');
    fileService.saveFailedNodesReport(codeFolderPath, application.appName, loadFormFailures);
    throw new Error(`无法确认以下表单的最新结构: ${failureNames},已取消本次构建`);
  }

  // 应用改名后清理旧名称的失败报告,再删除本次已不存在的表单目录。
  if (existingConfig) {
    if (existingConfig.appName !== application.appName) {
      fileService.saveFailedNodesReport(codeFolderPath, existingConfig.appName, []);
    }
    const currentFormCodes = new Set(forms.map((form) => form.formCode));
    for (const [suffix, form] of Object.entries(existingConfig.forms || {})) {
      if (currentFormCodes.has(form.formCode)) continue;
      fileService.deleteFolderIfExists(path.join(appFolderPath, buildFolderName(form.formName, suffix)));
    }
  }

  if (forms.length === 0) {
    // “没有表单”是正常情况,不算警告,避免被统计成“部分完成”。
    reporter.progress?.('该应用下没有表单');
    fileService.createCmaxConfig(
      codeFolderPath, appSuffix, application.appCode, engineCode, application.appName, {},
      workspaceConfig.h3yunApiVersion, systemUserId
    );
    fileService.saveFailedNodesReport(codeFolderPath, application.appName, []);
    return {
      appFolderPath,
      builtFormCount: 0,
      totalFormCount: 0,
      automationCount: 0,
      workflowCount: 0,
      workflowEmptyCount: 0,
      workflowFailureCount: 0,
      hasWarning
    };
  }

  const formsRecord: Record<string, CmaxFormEntry> = {};
  let existingFormConfig: Record<string, CmaxFormEntry> = {};
  try {
    existingFormConfig = fileService.readCmaxConfig(codeFolderPath, appSuffix).forms || {};
  } catch {
    // 新应用没有既有配置时从空映射开始。
  }
  const usedFormMappings = new Map(
    Object.entries(existingFormConfig)
      .map(([suffix, entry]) => [suffix, entry.formCode] as [string, string])
  );
  const totalForms = forms.length;

  await mapWithConcurrency(forms, FORM_REQUEST_CONCURRENCY, async (form, i) => {
    // 关闭向导后不再发起新的表单请求,避免“点了取消还在跑”。
    if (reporter.isCancelled?.()) {
      return;
    }
    reporter.progress?.(`正在处理表单 ${i + 1}/${totalForms}: ${form.formName}...`);

    try {
      const codesResult = await h3yunApi.getFormAllCodes(form.formCode, form.formName);
      const codes = codesResult.files;
      const previousFormEntry = Object.values(existingFormConfig)
        .find((entry) => entry.formCode === form.formCode);
      const { folderPath: formFolderPath, suffix: formSuffix } = fileService.createFormFolder(
        appFolderPath,
        form.formName,
        form.formCode,
        usedFormMappings
      );
      fileService.saveFormCodes(formFolderPath, codes);
      // 与同步保持一致：仅清理上次清单中记录的自定义列表页 .vue。
      let nextCustomListViewFiles = previousFormEntry?.customListViewFiles;
      if (codesResult.customListViewPageIds && codesResult.customListViewFiles) {
        const cleanupResult = fileService.deleteStaleCustomListViewFiles(
          formFolderPath,
          previousFormEntry?.customListViewFiles,
          codesResult.customListViewPageIds,
          codesResult.customListViewFiles
        );
        nextCustomListViewFiles = Object.keys(cleanupResult.remaining).length > 0
          ? cleanupResult.remaining
          : undefined;
      }

      formsRecord[formSuffix] = {
        formCode: form.formCode,
        formName: form.formName,
        ...(form.groupPath ? { groupPath: form.groupPath } : {}),
        ...(nextCustomListViewFiles ? { customListViewFiles: nextCustomListViewFiles } : {})
      };
    } catch (error) {
      console.error(`处理表单 "${form.formName}" 失败:`, error);
      const existingEntry = Object.entries(existingFormConfig)
        .find(([, entry]) => entry.formCode === form.formCode);
      if (existingEntry) {
        formsRecord[existingEntry[0]] = existingEntry[1];
      }
      reportWarning(
        `表单 "${form.formName}" 处理失败: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  });

  // 按氚云应用菜单顺序重排表单记录,避免并发写入导致 cmax.json 与 README 中的顺序随机。
  const suffixByFormCode = new Map(
    Object.entries(formsRecord).map(([suffix, entry]) => [entry.formCode, suffix])
  );
  const orderedFormsRecord: Record<string, CmaxFormEntry> = {};
  for (const form of forms) {
    const suffix = suffixByFormCode.get(form.formCode);
    if (suffix) {
      orderedFormsRecord[suffix] = formsRecord[suffix];
    }
  }
  for (const [suffix, entry] of Object.entries(formsRecord)) {
    if (!orderedFormsRecord[suffix]) {
      orderedFormsRecord[suffix] = entry;
    }
  }

  // 自动化按应用一次性获取,直接覆盖写入各表单目录,不参与代码冲突处理。
  // 放在写 cmax.json 之前:自动化失败时不应把该应用登记进配置,否则会留下“配置里有、目录没提交”的不一致。
  // 字段索引在自动化与流程设计之间复用,只扫描一次 fields.md。
  // 新应用首次构建时 cmax.json 还没写入本应用，只按配置扫描会漏掉当前表单目录，
  // 因此把刚建好的表单目录一并传入，否则字段名与子流程目标表单只能显示编码。
  reporter.progress?.('正在获取自动化配置...');
  const builtFormFolders = Object.entries(orderedFormsRecord).map(([suffix, entry]) => ({
    folderPath: path.join(appFolderPath, buildFolderName(entry.formName, suffix)),
    formCode: entry.formCode
  }));
  const fieldLabels = collectAllFieldLabels(codeFolderPath, builtFormFolders);
  const automationResult = await h3yunApi.getAutomations(
    application.appCode,
    fieldLabels
  );
  const automationSummary = writeAutomationFiles(
    appFolderPath,
    orderedFormsRecord,
    automationResult.formAutomations
  );

  // 流程设计按表单逐个获取,写入 workflow.md。
  // 与自动化一样放在写 cmax.json 之前;单个表单失败只降级为该表单不写文件。
  // 复用同一份字段索引,避免和自动化各自扫描一遍全部应用的 fields.md。
  reporter.progress?.('正在获取流程设计...');
  const workflowsByFormCode = new Map<string, FormWorkflow | null>();
  const workflowFailures: string[] = [];
  // 与表单代码同步使用同一并发上限,表单多时不会退化成串行拖慢构建。
  await mapWithConcurrency(forms, FORM_REQUEST_CONCURRENCY, async (form) => {
    if (reporter.isCancelled?.()) {
      return;
    }
    try {
      const workflow = await h3yunApi.getWorkflow(form.formCode, form.formName, fieldLabels);
      workflowsByFormCode.set(form.formCode, workflow);
    } catch (error) {
      workflowFailures.push(form.formName);
      console.warn(`获取表单 "${form.formName}" 流程设计失败:`, error);
    }
  });

  // 流程拉取失败属于可降级的警告:本地对应 workflow.md 保持原样,但要计入警告让用户知道。
  if (workflowFailures.length > 0) {
    reportWarning(`以下表单的流程设计获取失败，本地 workflow.md 保持原样: ${workflowFailures.join('、')}`);
  }

  const workflows = Array.from(workflowsByFormCode.values())
    .filter((workflow): workflow is FormWorkflow => !!workflow);
  const workflowCount = workflows.filter((workflow) => workflow.activities.length > 0).length;
  const workflowSummary = writeWorkflowFiles(appFolderPath, orderedFormsRecord, workflowsByFormCode, fieldLabels);

  reporter.progress?.('正在生成配置文件...');
  fileService.createCmaxConfig(
    codeFolderPath, appSuffix, application.appCode, engineCode, application.appName,
    orderedFormsRecord,
    workspaceConfig.h3yunApiVersion, systemUserId
  );

  fileService.saveFailedNodesReport(codeFolderPath, application.appName, []);

  // 本应用的代码失败记录已用完,清空避免累积到下一个应用。
  // 固定代码文件的失败已由 getFormAllCodes 抛出并在表单级提示；
  // 这里只补充自定义列表页解析失败，避免构建时静默漏掉 .vue 文件。
  const codeFailures = h3yunApi.consumeCodeFailures();
  const customListFailureForms = Array.from(new Set(
    codeFailures
      .filter((failure) => failure.part === 'customList')
      .map((failure) => failure.formName || failure.formCode)
  ));
  if (customListFailureForms.length > 0) {
    reportWarning(`以下表单的自定义列表页存在解析告警，请检查对应 .vue 文件: ${customListFailureForms.join('、')}`);
  }

  return {
    appFolderPath,
    builtFormCount: Object.keys(orderedFormsRecord).length,
    totalFormCount: totalForms,
    automationCount: automationSummary.automationCount,
    workflowCount,
    workflowEmptyCount: workflowSummary.emptyCount,
    workflowFailureCount: workflowFailures.length,
    hasWarning
  };
}
