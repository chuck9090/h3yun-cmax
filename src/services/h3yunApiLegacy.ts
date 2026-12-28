import * as fs from 'fs';
import * as path from 'path';
import { get, post, parseJsonResponse } from '../utils/httpUtils';
import {
  H3Application,
  H3Form,
  BusinessRule,
  CodeFileKey,
  FileContentMap,
  FormCodesResult,
  SyncScope
} from '../types';
import {
  parseApplication,
  parseApplications,
  parseApplicationsFromMessages,
  FunctionNodeAppListResponse,
  InternalMessageListResponse
} from '../parsers/appListParser';
import { parseFunctionNodes, FunctionNodeChildrenResponse } from '../parsers/functionNodeChildrenParser';
import {
  hasFormSchema,
  parseSchemaJSON,
  SheetDesignerLoadFormResponse
} from '../parsers/sheetDesignerParser';
import { H3FunctionNode } from '../parsers/functionNodeTypes';
import { mapWithConcurrency } from '../utils/promiseUtils';
import { FORM_REQUEST_CONCURRENCY } from '../constants/concurrency';
import {
  FormCustomCode,
  LoadCustomCodeResponse,
  parseFormCustomCode
} from '../parsers/customCodeParser';
import {
  AutomaticTriggersResponse,
  parseAutomations
} from '../parsers/automationParser';
import {
  FormulaEventHandlersResponse,
  parseBusinessRules
} from '../parsers/businessRuleParser';
import {
  WorkflowDesignerResponse,
  WorkflowMenuInfoResponse,
  getWorkflowMenuInfoError,
  isWorkflowDisabled,
  isWorkflowNeverStarted,
  parseWorkflowDesignerResponse
} from '../parsers/workflowParser';
import { FormWorkflow } from '../types';
import { FieldLabelIndex } from './fieldLabelService';
import {
  ListViewCode,
  ListViewDesignerLoadResponse,
  parseListViewCode
} from '../parsers/listViewDesignerParser';

/**
 * 统一应用编码比较：接口返回的编码可能带空格或换行，比较前全部去掉。
 */
function normalizeAppCodeForCompare(appCode: string): string {
  return String(appCode ?? '').replace(/\s+/g, '');
}

/**
 * 氚云老版本 API 基础配置
 */
const API_BASE_URL = 'https://www.h3yun.com';
const SQL_PREVIEW_API_PATH = '/rx-report/integrate/data-source/v1/customsql/previewSql';

/**
 * 全局认证信息存储
 */
let globalToken: string = '';
let globalEngineCode: string = '';
const loadFormCache = new Map<string, SheetDesignerLoadFormResponse>();
const customCodeCache = new Map<string, FormCustomCode>();
const listViewCodeCache = new Map<string, ListViewCode>();
const loadFormFailures: Array<{ code: string; name: string; error: string }> = [];
const codeFailures: Array<{ formCode: string; formName?: string; part: 'form' | 'list' | 'customList'; error: string }> = [];

/**
 * 表单结构接口错误。
 * 与“接口成功但没有表单结构（可能是报表）”区分，供 getForms 决定是否记录失败。
 */
export class H3YunLoadFormError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'H3YunLoadFormError';
  }
}

function isReportNode(node: H3FunctionNode): boolean {
  return /报表/.test(node.displayName);
}

function readDefaultCode(filename: CodeFileKey): string {
  const defaultCodePath = path.resolve(__dirname, '..', 'default-code', filename);

  if (!fs.existsSync(defaultCodePath)) {
    return '';
  }

  return fs.readFileSync(defaultCodePath, 'utf-8');
}

function useDefaultCodeIfEmpty(
  filename: CodeFileKey,
  content: string,
  formCode: string
): string {
  if (content.trim().length > 0) {
    return content;
  }

  const defaultCode = readDefaultCode(filename);

  if (filename === 'form-backend.cs' || filename === 'list-backend.cs') {
    return defaultCode.replace(/\{SchemaCode\}/g, formCode);
  }

  return defaultCode;
}

/**
 * 设置认证信息
 * @param token h3_token
 * @param engineCode 企业引擎编码
 */
export function setToken(token: string, engineCode: string): void {
  globalToken = token;
  globalEngineCode = engineCode;
  loadFormCache.clear();
  customCodeCache.clear();
  listViewCodeCache.clear();
  loadFormFailures.length = 0;
  codeFailures.length = 0;
}

/**
 * 获取请求头(包含认证信息)
 */
export function getAuthHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    'Accept': 'application/json',
    'Content-Type': 'application/json;charset=UTF-8'
  };

  // 如果设置了 Token,添加到请求头
  if (globalToken) {
    headers['Authorization'] = `Bearer ${globalToken}`;
    // 或者根据实际需求使用 Cookie 方式
    // headers['Cookie'] = `h3_token=${globalToken}`;
  }

  if (globalEngineCode) {
    headers['enginecode'] = globalEngineCode;
  }

  return headers;
}

/**
 * 构建完整的 API URL
 * @param endpoint API 端点路径
 * @returns 完整的 URL
 */
export function buildUrl(endpoint: string): string {
  return `${API_BASE_URL}${endpoint}`;
}

export function ensureSuccessfulStatus(statusCode: number, action: string): void {
  if (statusCode >= 200 && statusCode < 300) {
    return;
  }

  throw new Error(`${action}失败: HTTP ${statusCode}`);
}

/**
 * 氚云老版本 API 服务类
 */
export class H3YunLegacyApiService {
  /**
   * 设置认证信息
   * @param token h3_token
   * @param engineCode 企业引擎编码
   */
  setToken(token: string, engineCode: string): void {
    globalToken = token;
    globalEngineCode = engineCode;
    loadFormCache.clear();
    customCodeCache.clear();
    listViewCodeCache.clear();
    loadFormFailures.length = 0;
    codeFailures.length = 0;
  }

  /**
   * 清空所有缓存
   */
  clearCaches(): void {
    loadFormCache.clear();
    customCodeCache.clear();
    listViewCodeCache.clear();
    codeFailures.length = 0;
  }

  /**
   * 获取并清空 LoadForm 请求失败节点
   */
  consumeLoadFormFailures(): Array<{ code: string; name: string; error: string }> {
    const failures = [...loadFormFailures];
    loadFormFailures.length = 0;
    return failures;
  }

  /**
   * 获取并清空代码请求失败记录。
   * 代码接口失败时不写入默认模板，调用方据此保留本地旧文件并提示用户。
   */
  consumeCodeFailures(): Array<{ formCode: string; formName?: string; part: 'form' | 'list' | 'customList'; error: string }> {
    const failures = [...codeFailures];
    codeFailures.length = 0;
    return failures;
  }

  /**
   * 获取应用信息
   * @param appCode 应用编码
   * @returns 应用信息
   */
  async getApplication(appCode: string): Promise<H3Application> {
    try {
      return await this.getApplicationFromAnySource(appCode);
    } catch (error) {
      throw new Error(`获取应用信息失败: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * 从任一可用来源获取应用信息。
   * 应用节点列表接口可能不包含部分应用(例如自定义应用只出现在站内消息里)，
   * 列表查不到时再按编码到站内消息列表里匹配名称，两者都没有时才抛错。
   */
  private async getApplicationFromAnySource(appCode: string): Promise<H3Application> {
    const normalized = normalizeAppCodeForCompare(appCode);
    try {
      return await this.getApplicationFromList(appCode);
    } catch (listError) {
      try {
        const applications = await this.getApplicationsFromMessages();
        const matched = applications.find((item) => (
          normalizeAppCodeForCompare(item.appCode) === normalized
        ));
        if (matched) {
          return matched;
        }
      } catch (messageError) {
        // 站内消息兜底也失败时保留列表接口的原始错误，便于定位 401 等问题。
        console.warn(`站内消息兜底获取应用信息失败: ${messageError instanceof Error ? messageError.message : String(messageError)}`);
      }
      throw listError;
    }
  }

  /**
   * 按应用编码确认应用是否存在。
   *
   * 先查应用列表(列表缺失时用站内消息补齐名称)取名称；仍查不到时,继续用功能节点接口
   * (/v1/functionnode/children, parentCode=appCode)验证。
   * 实测该接口对任意编码都返回成功,因此只有返回非空节点时才认为编码有效。
   *
   * @param appCode 应用编码
   * @returns resolved 应用信息;existNoName 编码有效但拿不到应用名称;undefined 编码无效或接口请求失败
   */
  async resolveApplication(
    appCode: string
  ): Promise<{ status: 'resolved'; application: H3Application } | { status: 'existNoName' } | undefined> {
    const code = typeof appCode === 'string' ? appCode.trim() : '';
    if (!code) {
      return undefined;
    }

    try {
      const application = await this.getApplicationFromAnySource(code);
      return { status: 'resolved', application };
    } catch (error) {
      // 应用列表和站内消息里都没有该应用时继续用功能节点接口验证,不直接判为不存在。
      console.warn(`应用列表未匹配编码 ${code}: ${error instanceof Error ? error.message : String(error)}`);
    }

    try {
      // 功能节点接口按 parentCode=应用编码查询。实测该接口对任意编码都返回成功，
      // 空节点列表不能证明编码对应有效应用，只有返回节点时才认为编码有效。
      const nodes = await this.getFunctionNodes(code);
      if (nodes.length === 0) {
        console.warn(`功能节点接口未返回节点，按无效编码处理: ${code}`);
        return undefined;
      }
      console.warn(`编码不在应用列表中，功能节点接口返回 ${nodes.length} 个节点，按有效编码处理: ${code}`);
      // 该接口不返回应用名称,不能拿编码冒充名称写入目录。
      return { status: 'existNoName' };
    } catch (error) {
      console.warn(`验证应用编码失败: ${code} - ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  }

  /**
   * 获取企业下的全部应用列表,用于构建项目时让用户多选。
   *
   * 优先调用应用节点列表接口;该接口失败或返回空时,
   * 回退到站内消息列表接口,按消息中的 appCode/appName 去重提取应用。
   * @returns 应用列表
   */
  async getApplications(): Promise<H3Application[]> {
    return (await this.getApplicationsWithSource()).applications;
  }

  /**
   * 获取应用列表,并告知列表来源。
   * 站内消息兜底只能覆盖产生过消息的应用,调用方据此判断列表是否完整。
   */
  async getApplicationsWithSource(): Promise<{
    applications: H3Application[];
    /** list 为应用节点接口(完整),message 为站内消息兜底(可能不完整)。 */
    source: 'list' | 'message';
  }> {
    let primaryError: string | undefined;
    try {
      const url = buildUrl('/v1/functionnode/app/list');
      const headers = getAuthHeaders();
      const response = await get(url, headers);

      ensureSuccessfulStatus(response.statusCode, '获取应用列表');
      const apiResponse = parseJsonResponse<FunctionNodeAppListResponse>(response);
      const applications = parseApplications(apiResponse);
      if (applications.length > 0) {
        return { applications, source: 'list' };
      }
    } catch (error) {
      primaryError = error instanceof Error ? error.message : String(error);
      console.warn(`应用列表接口不可用,尝试从站内消息提取应用: ${primaryError}`);
    }

    try {
      return { applications: await this.getApplicationsFromMessages(), source: 'message' };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // 兜底也失败时把首次错误一并抛出,避免丢掉 401/403 这类真正原因。
      throw new Error(primaryError ? `${message}（应用列表接口: ${primaryError}）` : message);
    }
  }

  /**
   * 通过站内消息列表接口提取应用。
   * 该接口按消息返回,只能看到产生过消息的应用,因此仅作为兜底方案。
   */
  private async getApplicationsFromMessages(): Promise<H3Application[]> {
    const url = buildUrl('/v1/toolkit/internalmessage/list');
    const headers = {
      ...getAuthHeaders(),
      'Content-Type': 'application/json;charset=UTF-8'
    };
    // 未读消息优先;pageSize 取较大值,尽量覆盖企业下的应用。
    const body = JSON.stringify({
      pageIndex: 0,
      pageSize: 100,
      status: 0,
      categories: [0, 1, 2, 3]
    });
    const response = await post(url, body, headers);

    ensureSuccessfulStatus(response.statusCode, '获取应用列表');
    const apiResponse = parseJsonResponse<InternalMessageListResponse>(response);
    return parseApplicationsFromMessages(apiResponse);
  }

  /**
   * 获取应用下的所有表单,按氚云应用菜单顺序返回。
   * 应用菜单中的分组节点不会作为表单返回,其名称记录在表单的 groupPath 中。
   * @param appCode 应用编码
   * @returns 表单列表
   */
  async getForms(appCode: string, knownFormCodes?: Set<string>): Promise<H3Form[]> {
    try {
      const nodes = await this.getFunctionNodes(appCode);
      const formEntries = await mapWithConcurrency(
        this.resolveFormNodes(appCode, nodes),
        FORM_REQUEST_CONCURRENCY,
        async ({ node, groupPath }) => {
          let loadFormResponse: SheetDesignerLoadFormResponse;

          try {
            loadFormResponse = await this.loadFormDesign(node.code);
          } catch (error) {
            // 已知表单(编码已记录在 cmax.json)的 LoadForm 失败必须记入失败并中断同步,
            // 氚云不存在表单转报表逻辑,失败说明本次没有同步到,不能当作已删除。
            // 接口层错误（HTTP、返回体为空、successful=false）统一抛 H3YunLoadFormError，
            // 未知表单也要记录，避免新版接口异常时静默少表单。
            const isKnownForm = knownFormCodes?.has(node.code) ?? false;
            const isApiError = error instanceof H3YunLoadFormError;
            // 报表等非表单节点继续按原逻辑跳过；接口错误只在非报表节点或已知表单上记录。
            if (isKnownForm || (!isReportNode(node) && (isApiError || !knownFormCodes))) {
              loadFormFailures.push({
                code: node.code,
                name: node.displayName,
                error: error instanceof Error ? error.message : String(error)
              });
            }
            return null;
          }

          if (!hasFormSchema(loadFormResponse)) {
            // 已知表单必须返回表单结构;没有结构说明本次没同步到,记入失败以中断同步。
            // 未同步过的节点可能是报表等非表单节点,直接跳过。
            if (knownFormCodes?.has(node.code)) {
              loadFormFailures.push({
                code: node.code,
                name: node.displayName,
                error: 'LoadForm 未返回表单结构'
              });
            }
            return null;
          }

          return {
            formCode: node.code,
            formName: node.displayName,
            description: node.summary || undefined,
            ...(groupPath ? { groupPath } : {})
          } as H3Form;
        }
      );

      return formEntries.filter((entry): entry is H3Form => entry !== null);
    } catch (error) {
      throw new Error(`获取表单列表失败: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * 从应用节点列表中区分分组节点和表单节点,并解析表单的分组名称。
   * 氚云应用菜单只有一个层级的分组,分组编码会作为其下表单的 parentCode 出现,
   * 因此“被其他节点作为 parentCode 引用”的节点即分组节点,不依赖 NodeType。
   * 先按 parentCode 还原菜单树,再按接口返回的节点顺序深度优先展开,
   * 保证同一分组的表单连续输出,且整体顺序与氚云应用菜单一致。
   * @param appCode 应用编码
   * @param nodes 应用下的节点列表
   */
  private resolveFormNodes(
    appCode: string,
    nodes: H3FunctionNode[]
  ): Array<{ node: H3FunctionNode; groupPath?: string }> {
    const nodeByCode = new Map(
      nodes.filter((node) => !!node.code).map((node) => [node.code, node])
    );

    // 按 parentCode 归并子节点,子节点列表保持接口返回顺序。
    const childNodesByParent = new Map<string, H3FunctionNode[]>();
    for (const node of nodes) {
      if (!node.code) continue;
      const parentCode = node.parentCode || appCode;
      const siblings = childNodesByParent.get(parentCode);
      if (siblings) {
        siblings.push(node);
      } else {
        childNodesByParent.set(parentCode, [node]);
      }
    }

    // 被其他节点作为 parentCode 引用、且自身也在节点列表中的节点即分组节点。
    const groupCodes = new Set<string>();
    for (const parentCode of childNodesByParent.keys()) {
      if (parentCode !== appCode && nodeByCode.has(parentCode)) {
        groupCodes.add(parentCode);
      }
    }

    const formNodes: Array<{ node: H3FunctionNode; groupPath?: string }> = [];
    const emittedCodes = new Set<string>();

    const visit = (parentCode: string, groupPath?: string): void => {
      for (const node of childNodesByParent.get(parentCode) || []) {
        if (emittedCodes.has(node.code)) continue;
        emittedCodes.add(node.code);

        if (groupCodes.has(node.code)) {
          visit(node.code, node.displayName);
        } else {
          formNodes.push({ node, groupPath });
        }
      }
    };

    visit(appCode);

    // 兜底:分组编码不在节点列表内导致未挂上树的节点,按返回顺序补到顶层。
    for (const node of nodes) {
      if (!node.code || emittedCodes.has(node.code) || groupCodes.has(node.code)) continue;
      emittedCodes.add(node.code);
      formNodes.push({ node });
    }

    return formNodes;
  }

  private async getFunctionNodes(parentCode: string): Promise<H3FunctionNode[]> {
    const url = buildUrl('/v1/functionnode/children');
    const headers = getAuthHeaders();
    const body = JSON.stringify({
      parentCode,
      checkHasChild: false
    });

    const response = await post(url, body, headers);
    ensureSuccessfulStatus(response.statusCode, '获取应用节点');
    const apiResponse = parseJsonResponse<FunctionNodeChildrenResponse>(response);
    return parseFunctionNodes(apiResponse);
  }

  private async getApplicationFromList(appCode: string): Promise<H3Application> {
    const url = buildUrl('/v1/functionnode/app/list');
    const headers = getAuthHeaders();
    const response = await get(url, headers);

    ensureSuccessfulStatus(response.statusCode, '获取应用列表');
    const apiResponse = parseJsonResponse<FunctionNodeAppListResponse>(response);
    return parseApplication(apiResponse, appCode);
  }

  /**
   * 获取表单字段表
   * @param formCode 表单编码
   * @returns 字段表文本
   */
  async getFormFields(formCode: string, formName?: string): Promise<string> {
    try {
      const apiResponse = await this.loadFormDesign(formCode);
      return parseSchemaJSON(apiResponse, formCode, formName);
    } catch (error) {
      if (error instanceof H3YunLoadFormError) {
        throw error;
      }
      throw new Error(`获取表单字段失败: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  protected async loadFormDesign(formCode: string): Promise<SheetDesignerLoadFormResponse> {
    const cachedResponse = loadFormCache.get(formCode);

    if (cachedResponse) {
      return cachedResponse;
    }

    const url = buildUrl('/Console/SheetDesigner/OnAction');
    const headers = {
      ...getAuthHeaders(),
      'Accept': 'application/json, text/plain, */*',
      'Content-Type': 'application/x-www-form-urlencoded'
    };
    const postData = JSON.stringify({
      ActionName: 'LoadForm',
      id: formCode
    });
    const body = `PostData=${encodeURIComponent(postData)}`;
    const response = await post(url, body, headers);

    let apiResponse: SheetDesignerLoadFormResponse;
    try {
      ensureSuccessfulStatus(response.statusCode, '获取表单字段');
      apiResponse = parseJsonResponse<SheetDesignerLoadFormResponse>(response);
    } catch (error) {
      throw new H3YunLoadFormError(error instanceof Error ? error.message : String(error));
    }

    const errorMessage = apiResponse.ErrorMessage
      || (apiResponse as { errorMessage?: string | null }).errorMessage
      || '接口返回失败';
    if (apiResponse.Successful === false || apiResponse.successful === false) {
      throw new H3YunLoadFormError(errorMessage);
    }
    if (!apiResponse.ReturnData && !apiResponse.returnData) {
      throw new H3YunLoadFormError('表单设计接口返回数据为空');
    }

    loadFormCache.set(formCode, apiResponse);
    return apiResponse;
  }

  /**
   * 获取表单前端代码
   * @param formCode 表单编码
   * @returns 前端代码内容
   */
  async getFormFrontendCode(formCode: string): Promise<string> {
    try {
      const customCode = await this.loadCustomCode(formCode);
      return customCode.formFrontendCode;
    } catch (error) {
      console.warn(`获取表单前端代码失败: ${error instanceof Error ? error.message : String(error)}`);
      return '';
    }
  }

  /**
   * 获取表单后端代码
   * @param formCode 表单编码
   * @returns 后端代码内容
   */
  async getFormBackendCode(formCode: string): Promise<string> {
    try {
      const customCode = await this.loadCustomCode(formCode);
      return customCode.formBackendCode;
    } catch (error) {
      console.warn(`获取表单后端代码失败: ${error instanceof Error ? error.message : String(error)}`);
      return '';
    }
  }

  /**
   * 获取列表前端代码
   * @param formCode 表单编码
   * @returns 列表前端代码内容
   */
  async getListFrontendCode(formCode: string): Promise<string> {
    try {
      const listViewCode = await this.loadListViewCode(formCode);
      return listViewCode.listFrontendCode;
    } catch (error) {
      console.warn(`获取列表前端代码失败: ${error instanceof Error ? error.message : String(error)}`);
      return '';
    }
  }

  protected async loadCustomCode(formCode: string): Promise<FormCustomCode> {
    const cachedCode = customCodeCache.get(formCode);

    if (cachedCode) {
      return cachedCode;
    }

    const url = buildUrl('/Console/SheetDesigner/OnAction');
    const headers = {
      ...getAuthHeaders(),
      'Accept': 'application/json, text/plain, */*',
      'Content-Type': 'application/x-www-form-urlencoded',
      'SchemaCode': formCode
    };
    const postData = JSON.stringify({
      ActionName: 'LoadCustomCode',
      SchemaCode: formCode
    });
    const body = `PostData=${encodeURIComponent(postData)}`;
    const response = await post(url, body, headers);

    ensureSuccessfulStatus(response.statusCode, '获取表单自定义代码');
    const apiResponse = parseJsonResponse<LoadCustomCodeResponse>(response);
    const customCode = parseFormCustomCode(apiResponse);
    customCodeCache.set(formCode, customCode);

    return customCode;
  }

  /**
   * 获取列表后端代码
   * @param formCode 表单编码
   * @returns 列表后端代码内容
   */
  async getListBackendCode(formCode: string): Promise<string> {
    try {
      const listViewCode = await this.loadListViewCode(formCode);
      return listViewCode.listBackendCode;
    } catch (error) {
      console.warn(`获取列表后端代码失败: ${error instanceof Error ? error.message : String(error)}`);
      return '';
    }
  }

  protected async loadListViewCode(formCode: string): Promise<ListViewCode> {
    const cachedCode = listViewCodeCache.get(formCode);

    if (cachedCode) {
      return cachedCode;
    }

    const url = buildUrl('/ListViewDesigner/OnAction');
    const headers = {
      ...getAuthHeaders(),
      'Accept': 'application/json, text/plain, */*',
      'Content-Type': 'application/x-www-form-urlencoded'
    };
    const postData = JSON.stringify({
      ActionName: 'Load',
      id: formCode
    });
    const body = `PostData=${encodeURIComponent(postData)}`;
    const response = await post(url, body, headers);

    ensureSuccessfulStatus(response.statusCode, '获取列表代码');
    const apiResponse = parseJsonResponse<ListViewDesignerLoadResponse>(response);
    const listViewCode = parseListViewCode(apiResponse);
    listViewCodeCache.set(formCode, listViewCode);

    return listViewCode;
  }

  /**
   * 查询当前企业引擎对应的企业名称。
   * 同步产物只保留应用和表单信息,企业名称需要单独从系统集成接口获取,
   * 用于在 cmax.json 和 README.md 中标识这批代码属于哪个客户。
   * @returns 企业名称,查询失败返回空字符串
   */
  async getCompanyName(): Promise<string> {
    try {
      const url = buildUrl('/Console/Systemintergration/OnAction');
      const headers = {
        ...getAuthHeaders(),
        'Accept': 'application/json, text/plain, */*',
        'Content-Type': 'application/x-www-form-urlencoded'
      };
      const postData = JSON.stringify({
        ActionName: 'GetCompanyDevelopmentInfo'
      });
      const body = `PostData=${encodeURIComponent(postData)}`;
      const response = await post(url, body, headers);

      ensureSuccessfulStatus(response.statusCode, '获取企业名称');
      const result = parseJsonResponse<{
        Successful?: boolean;
        successful?: boolean;
        ErrorMessage?: string | null;
        errorMessage?: string | null;
        ReturnData?: { CompanyName?: string | null; companyName?: string | null };
        returnData?: { CompanyName?: string | null; companyName?: string | null };
      }>(response);

      if (result.Successful === false || result.successful === false) {
        console.warn(`获取企业名称失败: ${result.ErrorMessage || result.errorMessage || '接口返回失败'}`);
        return '';
      }

      const returnData = result.ReturnData || result.returnData;
      const companyName = returnData?.CompanyName || returnData?.companyName || '';
      return typeof companyName === 'string' ? companyName.trim() : '';
    } catch (error) {
      console.warn(`获取企业名称失败: ${error instanceof Error ? error.message : String(error)}`);
      return '';
    }
  }

  /**
   * 查询 System 用户的 ObjectId,用于 MCP 执行 SQL 查询
   * @returns System 用户 ObjectId,查询失败返回空字符串
   */
  async getSystemUserId(): Promise<string> {
    try {
      const SYSTEM_USER_SQL = "select ObjectId from h_user where name='System'";
      const url = buildUrl('/Console/Reporting/OnAction');
      const headers = {
        ...getAuthHeaders(),
        'Accept': 'application/json, text/javascript, */*; q=0.01',
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8'
      };
      const postData = JSON.stringify({
        ActionName: 'CheckSQL',
        Sql: SYSTEM_USER_SQL,
        Columns: '[]'
      });
      const body = `PostData=${encodeURIComponent(postData)}`;
      const response = await post(url, body, headers);
      const result = parseJsonResponse<{
        Successful?: boolean;
        success?: boolean;
        ReturnData?: { rows?: Array<{ objectid?: string; ObjectId?: string }> };
      }>(response);
      const rows = result?.ReturnData?.rows;
      const systemUserId = Array.isArray(rows) && rows.length > 0
        ? (rows[0]?.objectid || rows[0]?.ObjectId || '')
        : '';

      return systemUserId;
    } catch (error) {
      console.warn(`查询 System 用户 ID 失败: ${error instanceof Error ? error.message : String(error)}`);
      return '';
    }
  }

  /**
   * 按指定范围获取表单的设计与代码内容。
   * 只请求范围内需要的接口,避免“仅同步表单设计”时额外拉取代码。
   * 表单代码、列表代码各请求一次,避免前后端并行调用导致同一接口重复请求。
   * 返回值按 FileContentMap 的固定键顺序构造,保证冲突预览和写入顺序稳定。
   * @param formCode 表单编码
   * @param scope 同步范围
   * @param formName 表单名称,用于 fields.md 标题兜底
   * @returns 本次范围内需要写入的文件内容，以及列表响应中出现的自定义列表页 viewPageId
   */
  async getFormCodes(
    formCode: string,
    scope: SyncScope = 'all',
    formName?: string
  ): Promise<FormCodesResult> {
    const fieldsTask = (scope === 'formDesign' || scope === 'all')
      ? this.getFormFields(formCode, formName)
      : Promise.resolve(undefined);

    const codeTask = (scope === 'code' || scope === 'all')
      ? Promise.all([
        this.loadCustomCodeSafely(formCode, formName),
        this.loadListViewCodeSafely(formCode, formName)
      ])
      : Promise.resolve(undefined);

    const [fields, codeResults] = await Promise.all([fieldsTask, codeTask]);

    // 按固定顺序输出,范围外的键不写入,由调用方跳过。
    const codes: Partial<FileContentMap> = {};
    let customListViewPageIds: string[] | undefined;
    let customListViewFiles: Record<string, string> | undefined;

    if (fields !== undefined) {
      codes['fields.md'] = fields;
    }

    if (codeResults) {
      const [customCode, listViewCode] = codeResults;
      if (customCode) {
        codes['form-frontend.js'] = useDefaultCodeIfEmpty('form-frontend.js', customCode.formFrontendCode, formCode);
        codes['form-backend.cs'] = useDefaultCodeIfEmpty('form-backend.cs', customCode.formBackendCode, formCode);
      }
      if (listViewCode) {
        codes['list-frontend.js'] = useDefaultCodeIfEmpty('list-frontend.js', listViewCode.listFrontendCode, formCode);
        codes['list-backend.cs'] = useDefaultCodeIfEmpty('list-backend.cs', listViewCode.listBackendCode, formCode);
        // 普通列表页仍写入 list-frontend.js / list-backend.cs；
        // 第 2 项起的自定义列表页按「显示名称(v1a2b3c).vue」单独落盘，后缀由 viewPageId 的 MD5 生成。
        for (const customView of listViewCode.customViews) {
          codes[customView.fileName] = customView.content;
        }
        // 老版接口或列表响应结构不完整时，viewPageIds 为 undefined，不触发本地清理。
        if (listViewCode.viewPageIds) {
          customListViewPageIds = listViewCode.viewPageIds;
          customListViewFiles = {};
          for (const customView of listViewCode.customViews) {
            customListViewFiles[customView.viewPageId] = customView.fileName;
          }
        }
      }
    }

    if (Object.keys(codes).length === 0) {
      if (scope === 'code' || scope === 'all') {
        throw new Error('获取表单代码失败: 表单代码和列表代码均未返回');
      }
      throw new Error(`未知的同步范围: ${scope}`);
    }

    return { files: codes, customListViewPageIds, customListViewFiles };
  }

  /**
   * 拉取表单前后端代码；失败时记录并返回 undefined，不写默认模板。
   */
  private async loadCustomCodeSafely(formCode: string, formName?: string): Promise<FormCustomCode | undefined> {
    try {
      return await this.loadCustomCode(formCode);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`获取表单 "${formName || formCode}" 表单代码失败: ${message}`);
      codeFailures.push({ formCode, formName, part: 'form', error: message });
      return undefined;
    }
  }

  /**
   * 拉取列表前后端代码；失败时记录并返回 undefined，不写默认模板。
   */
  private async loadListViewCodeSafely(formCode: string, formName?: string): Promise<ListViewCode | undefined> {
    try {
      const listViewCode = await this.loadListViewCode(formCode);
      // 自定义列表页解析失败不影响普通列表代码，但要记录失败，
      // 让同步结果提示用户哪些自定义页面本次没有生成 vue 文件。
      for (const warning of listViewCode.warnings) {
        codeFailures.push({ formCode, formName, part: 'customList', error: warning });
      }
      return listViewCode;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`获取表单 "${formName || formCode}" 列表代码失败: ${message}`);
      codeFailures.push({ formCode, formName, part: 'list', error: message });
      return undefined;
    }
  }

  /**
   * 获取表单的所有代码内容
   * @param formCode 表单编码
   * @returns 所有代码内容的映射及自定义列表页 viewPageId 列表
   */
  async getFormAllCodes(
    formCode: string,
    formName?: string
  ): Promise<FormCodesResult & { files: FileContentMap }> {
    const result = await this.getFormCodes(formCode, 'all', formName);
    const codes = result.files;

    // 只校验键是否补齐,允许内容为空字符串(远端确实可能没有代码)。
    if (codes['fields.md'] === undefined
      || codes['form-frontend.js'] === undefined
      || codes['form-backend.cs'] === undefined
      || codes['list-frontend.js'] === undefined
      || codes['list-backend.cs'] === undefined) {
      const failures = codeFailures.filter((failure) => failure.formCode === formCode);
      const detail = failures.length > 0
        ? `: ${failures.map((failure) => `${failure.part === 'form'
          ? '表单代码'
          : (failure.part === 'list' ? '列表代码' : '自定义列表页代码')} - ${failure.error}`).join('；')}`
        : '';
      throw new Error(`获取表单 ${formCode} 的完整代码失败${detail}`);
    }

    return {
      files: codes as FileContentMap,
      customListViewPageIds: result.customListViewPageIds,
      customListViewFiles: result.customListViewFiles
    };
  }

  /**
   * 获取应用下全部表单的自动化配置。
   * 接口按表单分组返回,分组内是该表单的全部自动化。
   * @param appCode 应用编码
   * @param fieldLabelMap 字段与表单名称索引,用于把编码翻译为可读名称
   */
  async getAutomations(appCode: string, fieldLabelMap?: FieldLabelIndex) {
    const url = buildUrl('/Automatic/OnAction');
    const headers = {
      ...getAuthHeaders(),
      'Accept': 'application/json, text/plain, */*',
      'Content-Type': 'application/x-www-form-urlencoded'
    };
    const postData = JSON.stringify({
      ActionName: 'LoadTriggersByAppCode',
      AppCode: appCode
    });
    const body = `PostData=${encodeURIComponent(postData)}`;
    const response = await post(url, body, headers);

    ensureSuccessfulStatus(response.statusCode, '获取自动化配置');
    const apiResponse = parseJsonResponse<AutomaticTriggersResponse>(response);
    return parseAutomations(
      apiResponse,
      fieldLabelMap || {
        labels: new Map(),
        childrenOf: new Map(),
        childNames: new Map(),
        formNames: new Map()
      }
    );
  }

  /**
   * 获取单个表单的业务规则。
   * 接口按表单返回,同步时需要为每个表单单独请求一次。
   * @param formCode 表单编码
   */
  async getBusinessRules(formCode: string): Promise<BusinessRule[]> {
    const url = buildUrl('/Console/FormulaEventHandler/OnAction');
    const headers = {
      ...getAuthHeaders(),
      'Accept': 'application/json, text/plain, */*',
      'Content-Type': 'application/x-www-form-urlencoded',
      'SchemaCode': formCode
    };
    const postData = JSON.stringify({
      ActionName: 'LoadFormulaEventHandlers',
      SchemaCode: formCode
    });
    const body = `PostData=${encodeURIComponent(postData)}`;
    const response = await post(url, body, headers);

    ensureSuccessfulStatus(response.statusCode, '获取业务规则');
    const apiResponse = parseJsonResponse<FormulaEventHandlersResponse>(response);
    return parseBusinessRules(apiResponse);
  }

  /**
   * 获取单个表单的流程设计配置。
   *
   * 先请求 GetMenuInfo 确认流程是否开启：
   * - 从未配置过流程的表单返回 `Successful=false` + “流程节点不存在”，按无流程处理；
   * - 已关闭流程的表单返回 `IsNeedStartWF=true`，同样按无流程处理。
   * 这两种情况都直接返回 null，不再请求 Init；后者若不拦截，Init 仍会返回
   * 关闭前的完整模板，把旧流程写进 workflow.md。
   *
   * @param formCode 表单编码
   * @param formName 表单名称，用于文档标题兜底
   * @param fieldLabelMap 字段与表单名称索引，用于把参与人字段引用翻译为名称
   */
  async getWorkflow(
    formCode: string,
    formName?: string,
    fieldLabelMap?: FieldLabelIndex
  ): Promise<FormWorkflow | null> {
    const url = buildUrl('/Console/WorkflowDesigner/OnAction');
    const headers = {
      ...getAuthHeaders(),
      'Accept': 'application/json, text/plain, */*',
      'Content-Type': 'application/x-www-form-urlencoded'
    };

    const menuInfoBody = `PostData=${encodeURIComponent(JSON.stringify({
      ActionName: 'GetMenuInfo',
      WorkflowCode: formCode,
      time: Date.now()
    }))}`;
    const menuInfoResponse = await post(url, menuInfoBody, headers);
    ensureSuccessfulStatus(menuInfoResponse.statusCode, '获取流程菜单信息');
    const menuInfo = parseJsonResponse<WorkflowMenuInfoResponse>(menuInfoResponse);
    // 从未开启过流程：接口返回“流程节点不存在”，是正常业务语义，按无流程处理。
    if (isWorkflowNeverStarted(menuInfo)) {
      return null;
    }
    // 明确失败时抛错，交给同步层保留本地旧文件；不能拿过期的 ReturnData 下结论。
    const menuInfoError = getWorkflowMenuInfoError(menuInfo);
    if (menuInfoError) {
      throw new Error(`获取流程菜单信息失败: ${menuInfoError}`);
    }
    if (isWorkflowDisabled(menuInfo)) {
      return null;
    }

    const postData = JSON.stringify({
      ActionName: 'Init',
      WorkflowCode: formCode,
      time: Date.now()
    });
    const body = `PostData=${encodeURIComponent(postData)}`;
    const response = await post(url, body, headers);

    ensureSuccessfulStatus(response.statusCode, '获取流程设计');
    const apiResponse = parseJsonResponse<WorkflowDesignerResponse>(response);
    return parseWorkflowDesignerResponse(apiResponse, formCode, formName || '', fieldLabelMap);
  }

  /**
   * 根据主表或子表编码查询所属表单名称。
   */
  async queryFormNames(formCode: string, systemUserId?: string): Promise<Array<{
    formCode: string;
    childSchemas: string;
    formName: string;
  }>> {
    if (!systemUserId) {
      throw new Error('无法获取执行 SQL 所需的 System 用户 ID');
    }
    const executionUserId = systemUserId;

    const sql = [
      'SELECT SchemaCode AS `主表编码`, ChildSchemas AS `子表编码`,',
      "extractvalue(Content,'/BizObjectSchema/DisplayName') AS `主表名称`",
      'FROM H_PublishedBizObjectSchema',
      `WHERE SchemaCode = '${formCode}' OR ChildSchemas LIKE '%${formCode}%'`
    ].join(' ');
    const response = await post(
      buildUrl(SQL_PREVIEW_API_PATH),
      JSON.stringify({
        sql,
        corpId: globalEngineCode,
        config: {
          userId: executionUserId,
          extra: { icon: 'icon-cgfk' }
        }
      }),
      {
        ...getAuthHeaders(),
        'Accept': 'application/json, text/plain, */*',
        'Origin': API_BASE_URL
      }
    );
    ensureSuccessfulStatus(response.statusCode, '查询表单名称');

    const result = parseJsonResponse<{
      Successful?: boolean;
      success?: boolean;
      Errors?: unknown[];
      ReturnData?: { rows?: Array<Record<string, unknown>> };
      data?: { data?: Array<Record<string, unknown>> };
    }>(response);
    if (result.Successful === false || result.success === false || (result.Errors && result.Errors.length > 0)) {
      throw new Error(`氚云平台返回查询失败: ${JSON.stringify(result.Errors || result)}`);
    }

    const rows = result.data?.data || result.ReturnData?.rows || [];
    return rows.map((row) => ({
      formCode: String(row['主表编码'] || row.SchemaCode || ''),
      childSchemas: String(row['子表编码'] || row.ChildSchemas || ''),
      formName: String(row['主表名称'] || row.DisplayName || '')
    }));
  }
}

// 导出老版本 API 单例实例
export const h3yunLegacyApi = new H3YunLegacyApiService();
