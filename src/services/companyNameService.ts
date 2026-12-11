import { fileService } from './fileService';
import { h3yunApi } from './h3yunApi';

/**
 * 确保“氚云代码”目录的根 cmax.json 记录企业名称。
 *
 * 同步产物只保留应用、表单和代码,企业名称无法从这些文件反推,
 * 因此构建或同步时通过系统集成接口补查一次并写回。
 * 已有值时不重复请求;查询失败或接口不可用时返回 undefined,不写入空值。
 *
 * 调用前必须先通过 h3yunApi.setToken() 设置当次请求的 Token 与引擎编码。
 * @param codeFolderPath 氚云代码目录路径
 * @returns 当前企业名称
 */
export async function ensureCompanyName(codeFolderPath: string): Promise<string | undefined> {
  try {
    const workspaceConfig = fileService.readWorkspaceConfig(codeFolderPath);
    const existingName = workspaceConfig.companyName?.trim();
    if (existingName) {
      return existingName;
    }

    const companyName = await h3yunApi.getCompanyName();
    if (!companyName) {
      return undefined;
    }

    fileService.setCompanyName(codeFolderPath, companyName);
    return companyName;
  } catch (error) {
    console.warn(`补查企业名称失败: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
}
