import { buildCustomListViewFileName, normalizeViewPageId } from '../utils/folderUtils';

export interface ListViewDesignerLoadResponse {
  Successful?: boolean;
  ErrorMessage?: string | null;
  ReturnData?: {
    ListViewSetting?: {
      Javascript?: string | null;
      NewJsCode?: string | null;
      BehindCode?: string | null;
    };
  };
}

/**
 * 新版列表设计器返回的单个列表页配置。
 * returnData 第一项是普通列表页，之后是自定义列表页。
 */
export interface NewListViewDesignerItem {
  viewPageId?: string | null;
  displayName?: string | null;
  customViewSetting?: string | null;
  javascript?: string | null;
  behindCode?: string | null;
  isMain?: boolean;
  [key: string]: unknown;
}

export interface NewListViewDesignerResponse {
  successful?: boolean;
  errorMessage?: string | null;
  returnData?: NewListViewDesignerItem[] | null;
}

/**
 * 自定义列表页：一个视图对应一个 Vue 单文件组件。
 */
export interface CustomListViewCode {
  /** 同步到表单目录的文件名，格式为「显示名称(v + viewPageId 的 MD5 前缀).vue」。 */
  fileName: string;
  /** 自定义列表页在氚云设计器中的显示名称。 */
  displayName: string;
  /** 列表页视图 ID，用于避免同名页面互相覆盖。 */
  viewPageId: string;
  /** customViewSetting.templates[].template 中保存的 Vue 单文件组件源码。 */
  content: string;
}

export interface ListViewCode {
  listFrontendCode: string;
  listBackendCode: string;
  /** 从新版接口 returnData 第 2 项开始解析出的自定义列表页。 */
  customViews: CustomListViewCode[];
  /**
   * 新版接口 returnData 第 2 项起的全部 viewPageId（含 customViewSetting 为空或解析失败的页面）。
   * 用于判断哪些本地旧 .vue 文件需要保留或清理；老版接口没有该能力，值为 undefined。
   */
  viewPageIds?: string[];
  /** 自定义列表页解析失败信息，供上层记录并提示。 */
  warnings: string[];
}

interface CustomViewTemplateCandidate {
  type?: number;
  title?: string;
  isDefault: boolean;
  template: string;
}

interface CustomViewTemplatePickResult {
  candidate?: CustomViewTemplateCandidate;
  warnings: string[];
}

/**
 * 解析列表设计器 Load 接口响应（老版本）。
 */
export function parseListViewCode(response: ListViewDesignerLoadResponse): ListViewCode {
  if (response.Successful === false) {
    throw new Error(`获取列表代码失败: ${response.ErrorMessage || '未知错误'}`);
  }

  const listViewSetting = response.ReturnData?.ListViewSetting || {};

  return {
    listFrontendCode: listViewSetting.NewJsCode || listViewSetting.Javascript || '',
    listBackendCode: listViewSetting.BehindCode || '',
    customViews: [],
    warnings: []
  };
}

/**
 * 解析新版列表设计器 Load 接口响应。
 * returnData[0] 是普通列表页的前后端代码，原本的查询逻辑保持不变；
 * 从第 2 项开始，customViewSetting 中保存着自定义列表页的 Vue 单文件组件模板，
 * 每个列表页生成一个 .vue 文件。
 */
export function parseNewListViewCode(response: NewListViewDesignerResponse): ListViewCode {
  if (response.successful === false) {
    throw new Error(`获取列表代码失败: ${response.errorMessage || '接口返回失败'}`);
  }

  const warnings: string[] = [];
  const rawReturnData = response.returnData;
  // 只有确认整个 returnData 结构完整时才允许清理本地旧 .vue。
  // 结构异常时缺失的 viewPageId 不能等同于页面已删除。
  let cleanupSafe = true;
  if (rawReturnData !== undefined && rawReturnData !== null && !Array.isArray(rawReturnData)) {
    warnings.push('列表接口 returnData 不是数组，跳过自定义列表页清理');
    cleanupSafe = false;
  }

  const views = Array.isArray(rawReturnData) ? rawReturnData : [];
  if (views.length === 0) {
    cleanupSafe = false;
  }
  const mainView = views[0];
  if (views.length > 0 && (!mainView || typeof mainView !== 'object')) {
    warnings.push('列表接口 returnData 第一项不是有效对象，跳过自定义列表页清理');
    cleanupSafe = false;
  }

  const customViews: CustomListViewCode[] = [];
  const viewPageIds: string[] = [];
  const usedSuffixes = new Map<string, string>();
  const usedFileNames = new Set<string>();

  for (let index = 1; index < views.length; index++) {
    const view = views[index];
    if (!view || typeof view !== 'object') {
      warnings.push(`列表接口 returnData 第 ${index + 1} 项不是有效对象，跳过自定义列表页清理`);
      cleanupSafe = false;
      continue;
    }

    const rawViewPageId = normalizeText(view.viewPageId);
    const viewPageId = normalizeViewPageId(rawViewPageId);
    if (!viewPageId) {
      warnings.push(rawViewPageId
        ? `自定义列表页第 ${index + 1} 项的 viewPageId 包含非法文件名字符，跳过自定义列表页清理`
        : `自定义列表页第 ${index + 1} 项缺少 viewPageId，跳过自定义列表页清理`);
      cleanupSafe = false;
      continue;
    }
    if (!viewPageIds.includes(viewPageId)) {
      viewPageIds.push(viewPageId);
    }

    const displayName = normalizeText(view.displayName);
    const viewLabel = displayName || viewPageId || `第 ${index + 1} 个列表页`;
    const setting = view.customViewSetting;
    if (setting === null || setting === undefined || (typeof setting === 'string' && !setting.trim())) {
      continue;
    }
    if (typeof setting !== 'string') {
      warnings.push(`自定义列表页「${viewLabel}」的 customViewSetting 不是字符串，已跳过`);
      continue;
    }

    let pickResult: CustomViewTemplatePickResult;
    try {
      pickResult = pickCustomViewTemplate(JSON.parse(setting));
    } catch (error) {
      warnings.push(
        `自定义列表页「${viewLabel}」的 customViewSetting 解析失败: ${error instanceof Error ? error.message : String(error)}`
      );
      continue;
    }
    for (const warning of pickResult.warnings) {
      warnings.push(`自定义列表页「${viewLabel}」：${warning}`);
    }

    const pickedTemplate = pickResult.candidate;
    if (!pickedTemplate) {
      // customViewSetting 有值但没有可用的 template：页面可能尚未设计，不生成 vue 文件。
      continue;
    }

    const fileName = buildCustomListViewFileName(
      displayName || pickedTemplate.title || '自定义列表页',
      viewPageId,
      usedSuffixes
    );
    if (usedFileNames.has(fileName)) {
      warnings.push(`自定义列表页「${viewLabel}」生成的文件名重复: ${fileName}`);
      continue;
    }
    usedFileNames.add(fileName);
    customViews.push({
      fileName,
      displayName: displayName || pickedTemplate.title || '自定义列表页',
      viewPageId,
      content: pickedTemplate.template
    });
  }

  return {
    listFrontendCode: typeof mainView?.javascript === 'string' ? mainView.javascript : '',
    listBackendCode: typeof mainView?.behindCode === 'string' ? mainView.behindCode : '',
    customViews,
    viewPageIds: cleanupSafe ? viewPageIds : undefined,
    warnings
  };
}

/**
 * 从 customViewSetting 中挑选实际展示用的 Vue 模板。
 * 产品用 type=1 表示自定义列表页，其他 type 可能是默认空模板；
 * 同一 type 下优先 isDefault，其次取第一个 template 非空的模板。
 */
function pickCustomViewTemplate(value: unknown): CustomViewTemplatePickResult {
  const warnings: string[] = [];
  if (!Array.isArray(value) && (!value || typeof value !== 'object')) {
    return { warnings: ['customViewSetting 不是有效的视图配置'] };
  }
  const groups = Array.isArray(value) ? value : [value];
  const candidates: CustomViewTemplateCandidate[] = [];

  for (const group of groups) {
    if (!group || typeof group !== 'object') {
      warnings.push('customViewSetting 中存在无效的视图配置项，已跳过');
      continue;
    }
    const groupRecord = group as Record<string, unknown>;
    if (!Array.isArray(groupRecord.templates)) {
      warnings.push('customViewSetting 的 templates 不是数组，已跳过该组');
      continue;
    }
    const typeValue = Number(groupRecord.type);
    const type = Number.isFinite(typeValue) ? typeValue : undefined;

    for (const template of groupRecord.templates) {
      if (!template || typeof template !== 'object') {
        warnings.push('customViewSetting 的 templates 中存在无效模板，已跳过');
        continue;
      }
      const templateRecord = template as Record<string, unknown>;
      const content = templateRecord.template;
      if (content === null || content === undefined) {
        continue;
      }
      if (typeof content !== 'string') {
        warnings.push('customViewSetting 的 template 不是字符串，已跳过');
        continue;
      }
      if (!content.trim()) {
        continue;
      }
      candidates.push({
        type,
        title: typeof templateRecord.title === 'string' ? templateRecord.title.trim() : undefined,
        isDefault: templateRecord.isDefault === true,
        template: content
      });
    }
  }

  if (candidates.length === 0) {
    return { warnings };
  }

  // 优先 type=1，避免取到其它类型的默认空模板；没有 type=1 时退回第一个有内容的模板。
  const customListCandidates = candidates.filter((candidate) => candidate.type === 1);
  const pool = customListCandidates.length > 0 ? customListCandidates : candidates;
  return {
    candidate: pool.find((candidate) => candidate.isDefault) ?? pool[0],
    warnings
  };
}

function normalizeText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}
