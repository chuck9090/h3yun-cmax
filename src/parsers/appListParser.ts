import { H3Application } from '../types';
import { H3FunctionNode } from './functionNodeTypes';

export interface FunctionNodeAppListResponse {
  returnData?: H3FunctionNode[];
  ReturnData?: H3FunctionNode[];
  successful?: boolean;
  Successful?: boolean;
  errorMessage?: string | null;
  ErrorMessage?: string | null;
}

function isFailed(response: { successful?: boolean; Successful?: boolean }): boolean {
  return response.successful === false || response.Successful === false;
}

function readNodes(response: FunctionNodeAppListResponse): H3FunctionNode[] {
  return response.returnData || response.ReturnData || [];
}

/**
 * 解析应用列表接口响应,返回企业下的全部应用。
 * 同一应用编码只保留一条,避免接口返回重复节点。
 */
export function parseApplications(response: FunctionNodeAppListResponse): H3Application[] {
  if (isFailed(response)) {
    throw new Error(`获取应用列表失败: ${response.errorMessage || response.ErrorMessage || '未知错误'}`);
  }

  const applications: H3Application[] = [];
  const seenCodes = new Set<string>();

  for (const item of readNodes(response)) {
    // 统一去掉编码中的空白字符,后续前端校验、后端匹配和接口请求都使用干净编码。
    const appCode = String(item.appCode || item.code || '').replace(/\s+/g, '');
    if (!appCode || seenCodes.has(appCode)) {
      continue;
    }
    seenCodes.add(appCode);
    applications.push({
      appCode,
      appName: String(item.displayName ?? '').trim() || appCode,
      description: item.summary || undefined
    });
  }

  return applications;
}

/**
 * 站内消息列表响应。
 * 消息的 appCode / appName 是页面上能看到的唯一应用来源,作为应用列表接口不可用时的兜底。
 */
export interface InternalMessageListResponse {
  returnData?: {
    unReadCount?: number;
    data?: Array<{
      appCode?: string;
      appName?: string;
      [key: string]: unknown;
    }>;
  };
  ReturnData?: {
    unReadCount?: number;
    data?: Array<{
      appCode?: string;
      appName?: string;
      [key: string]: unknown;
    }>;
  };
  successful?: boolean;
  Successful?: boolean;
  errorMessage?: string | null;
  ErrorMessage?: string | null;
}

/**
 * 从站内消息列表中去重提取应用。
 * 同一应用会有多条消息,按 appCode 只保留第一条。
 */
export function parseApplicationsFromMessages(response: InternalMessageListResponse): H3Application[] {
  if (isFailed(response)) {
    throw new Error(`获取消息列表失败: ${response.errorMessage || response.ErrorMessage || '未知错误'}`);
  }

  const messages = (response.returnData || response.ReturnData || {}).data || [];
  const applications: H3Application[] = [];
  const seenCodes = new Set<string>();

  for (const message of messages) {
    const appCode = typeof message.appCode === 'string' ? message.appCode.trim() : '';
    if (!appCode || seenCodes.has(appCode)) {
      continue;
    }
    seenCodes.add(appCode);
    const appName = typeof message.appName === 'string' ? message.appName.trim() : '';
    applications.push({
      appCode,
      appName: appName || appCode
    });
  }

  return applications;
}

/**
 * 解析应用列表接口响应,并按应用编码匹配应用信息。
 * 匹配时忽略编码中的空白字符,避免接口返回的编码带空格/换行时匹配失败。
 */
export function parseApplication(response: FunctionNodeAppListResponse, appCode: string): H3Application {
  if (isFailed(response)) {
    throw new Error(`获取应用列表失败: ${response.errorMessage || response.ErrorMessage || '未知错误'}`);
  }

  const normalizedCode = String(appCode ?? '').replace(/\s+/g, '');
  const application = readNodes(response).find((item) => (
    String(item.appCode ?? '').replace(/\s+/g, '') === normalizedCode
    || String(item.code ?? '').replace(/\s+/g, '') === normalizedCode
  ));

  if (!application) {
    throw new Error(`未找到应用编码: ${appCode}`);
  }

  // 返回干净编码,避免把接口里的空白字符写进 cmax.json 或用于后续请求。
  // 应用名缺失时与 parseApplications 保持一致，回退为应用编码，避免目录名无法生成。
  const cleanCode = String(application.appCode || application.code || '').replace(/\s+/g, '');
  return {
    appCode: cleanCode,
    appName: String(application.displayName ?? '').trim() || cleanCode,
    description: application.summary || undefined
  };
}
