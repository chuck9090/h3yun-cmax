/**
 * 从 h3_token（JWT）负载中读取所属企业引擎编码。
 *
 * 仅用于在请求前发现 Token 与项目配置的企业引擎编码不一致（例如把其他项目的
 * `.h3token` 复制到了当前项目），不校验签名；Token 是否有效仍以接口返回为准。
 * 非 JWT 或解析失败时返回 undefined，不阻塞原有流程。
 */
export function readEngineCodeFromToken(token: string): string | undefined {
  const parts = String(token ?? '').trim().split('.');
  if (parts.length < 2) {
    return undefined;
  }

  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const payload = JSON.parse(Buffer.from(padded, 'base64').toString('utf8')) as Record<string, unknown>;
    const engineCode = payload.enginecode ?? payload.engineCode;
    return typeof engineCode === 'string' && engineCode.trim() ? engineCode.trim() : undefined;
  } catch {
    return undefined;
  }
}
