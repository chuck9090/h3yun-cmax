import { FieldLabelIndex } from '../services/fieldLabelService';
import { FormWorkflow, WorkflowActivity, WorkflowParticipant, WorkflowRule } from '../types';

/**
 * 流程设计器接口响应结构（POST /Console/WorkflowDesigner/OnAction，ActionName = Init）。
 * 只声明同步用到的字段，其余字段忽略。
 */
export interface WorkflowDesignerResponse {
  Successful?: boolean | string;
  successful?: boolean | string;
  ErrorMessage?: string | null;
  ReturnData?: {
    Data?: {
      WorkflowCode?: string | null;
      SchemaCode?: string | null;
      ClauseName?: string | null;
      WorkflowTemplate?: RawWorkflowTemplate | null;
      [key: string]: unknown;
    } | null;
  } | null;
}

/**
 * 流程菜单信息响应结构（同接口，ActionName = GetMenuInfo）。
 *
 * 这是判断“流程是否已开启”的唯一可靠来源：
 * 设计器关闭流程后，Init 仍会返回上一次保存的完整 WorkflowTemplate，
 * 只有 GetMenuInfo 的 IsNeedStartWF 会变成 true。
 *
 * 氚云不同接口会返回 `ReturnData` 或小写 `returnData`，这里两者都声明，
 * 避免某一版接口改大小写后“关闭流程检测”静默失效。
 */
export interface WorkflowMenuInfoResponse {
  Successful?: boolean | string;
  successful?: boolean | string;
  ErrorMessage?: string | null;
  errorMessage?: string | null;
  ReturnData?: {
    IsNeedStartWF?: boolean | string | null;
    isNeedStartWF?: boolean | string | null;
    LastProcessTemplateInfo?: unknown;
    [key: string]: unknown;
  } | null;
  returnData?: {
    IsNeedStartWF?: boolean | string | null;
    isNeedStartWF?: boolean | string | null;
    LastProcessTemplateInfo?: unknown;
    [key: string]: unknown;
  } | null;
}

interface RawWorkflowActivity {
  ActivityType?: number | string | null;
  IsActivity?: boolean | string | null;
  IsRule?: boolean | string | null;
  IsEnd?: boolean | string | null;
  IsApproveActivity?: boolean | string | null;
  IsFirstActivity?: boolean | string | null;
  ActivityCode?: string | null;
  DisplayName?: string | null;
  ToolTipText?: string | null;
  Participants?: string | null;
  ParticipateType?: number | string | null;
  ParticipateMethod?: number | string | null;
  EntryCondition?: number | string | null;
  ApproveExit?: string | null;
  DisapproveExit?: string | null;
  DisapproveExitType?: number | string | null;
  DisapproveExitActivityCode?: string | null;
  FinishExit?: string | null;
  NotifyOriginator?: boolean | string | null;
  AllowedTime?: string | null;
  TimeoutMode?: number | string | null;
  TimeOutSetting?: unknown;
  TimeoutRemindContent?: string | null;
  // 子流程节点专用：SchemaCode 是调用的目标流程表单编码，
  // Sync 表示是否等子流程结束后才继续流转。
  SchemaCode?: string | null;
  Sync?: boolean | string | null;
  Actions?: Array<{
    Name?: string | null;
    IsActive?: boolean | string | null;
    SortKey?: number | string | null;
  }> | null;
  [key: string]: unknown;
}

interface RawWorkflowRule {
  Id?: number | string | null;
  DisplayName?: string | null;
  IsActivity?: boolean | string | null;
  IsRule?: boolean | string | null;
  PreActivityCode?: string | null;
  PostActivityCode?: string | null;
  Exclusive?: boolean | string | null;
  FixedPoint?: boolean | string | null;
  IsSpecialRule?: boolean | string | null;
  Formula?: string | null;
  FormulaText?: string | null;
  [key: string]: unknown;
}

interface RawWorkflowTemplate {
  WorkflowVersion?: number | string | null;
  WorkflowName?: string | null;
  ClauseName?: string | null;
  Description?: string | null;
  SchemaCode?: string | null;
  StartActivityCode?: string | null;
  EndActivityCode?: string | null;
  StartActivity?: RawWorkflowActivity | null;
  EndActivity?: RawWorkflowActivity | null;
  Activities?: RawWorkflowActivity[] | null;
  Rules?: RawWorkflowRule[] | null;
  [key: string]: unknown;
}

function toText(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim();
  }
  // 编码类字段偶有以数字返回的情况，直接判字符串会把它丢成空串。
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return '';
}

/**
 * 判断一条 Rules 记录是否“明确不是连线”。
 *
 * 设计器的 Rules 数组里混着节点占位（IsActivity=true）和停用项（IsRule=false），
 * 需要剔除。但字段缺失不等于 false：若某版接口不返回 IsRule，
 * 用 `toBool(rule.IsRule)` 会把整个数组过滤成空，导致文档丢失全部流转关系。
 * 因此这里只在字段“显式”为假时才剔除。
 */
function isExplicitlyNotRule(rule: RawWorkflowRule): boolean {
  if (rule.IsActivity !== undefined && rule.IsActivity !== null && toBool(rule.IsActivity)) {
    return true;
  }
  if (rule.IsRule === undefined || rule.IsRule === null) {
    return false;
  }
  return !toBool(rule.IsRule);
}

/**
 * 把接口里的布尔值归一为 boolean。
 * 氚云同一字段可能返回 boolean、数字 0/1 或字符串 "true"/"false"/"0"/"1"，
 * `Boolean("0")` 会得到 true，因此必须显式判断字符串与数字，
 * 未知值保守按 false 处理，避免把停用项或普通连线误判为启用/else 分支。
 */
function toBool(value: unknown): boolean {
  if (value === undefined || value === null) {
    return false;
  }
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number') {
    return value !== 0;
  }
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1') {
      return true;
    }
    if (normalized === 'false' || normalized === '0' || normalized === '') {
      return false;
    }
  }
  return false;
}

function toNumber(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return fallback;
}

/**
 * 把流程响应中的节点类型转换为内部节点类别。
 * ToolTipText 比 ActivityType 更稳定，优先使用它：
 * Start 开始、End 结束、FillSheet 经办节点、Approve 审批节点、
 * Connection 汇合点、SubInstance 子流程、Circulate 抄送节点。
 */
function resolveActivityKind(raw: RawWorkflowActivity): WorkflowActivity['kind'] {
  const tip = toText(raw.ToolTipText);
  switch (tip) {
    case 'Start':
      return 'start';
    case 'End':
      return 'end';
    case 'FillSheet':
      return 'fill';
    case 'Approve':
      return 'approve';
    case 'Connection':
      return 'connection';
    case 'SubInstance':
      return 'subProcess';
    case 'Circulate':
      return 'circulate';
    default:
      break;
  }
  const type = toNumber(raw.ActivityType, -1);
  switch (type) {
    case 0:
      return 'start';
    case 1:
      return 'end';
    case 2:
      return 'connection';
    case 3:
      return 'fill';
    case 4:
      return 'approve';
    case 9:
      return 'subProcess';
    case 25:
      return 'circulate';
    default:
      break;
  }
  if (toBool(raw.IsEnd)) {
    return 'end';
  }
  if (toBool(raw.IsApproveActivity)) {
    return 'approve';
  }
  return 'fill';
}

/**
 * 参与人表达式中的函数名到中文说明的映射。
 * 取自设计器「审批人 → 通过函数查找」：经理函数、逐层经理函数、
 * 角色查找函数，以及按层级取经理（部分版本提供）。
 */
const PARTICIPANT_FUNCTIONS: Record<string, { label: string; args: string[] }> = {
  MANAGEROF: { label: '经理函数', args: ['对象'] },
  RECURSIVEMANAGERSOF: { label: '逐层经理函数', args: ['对象', '层级'] },
  SEARCHROLE: { label: '角色查找函数', args: ['对象', '角色'] },
  MANAGERBYLEVEL: { label: '按层级取经理', args: ['对象', '层级'] }
};

/**
 * 把参与人表达式按顶层 `+` 拆分。
 * 氚云用 `+` 表示“并集”，但函数参数里也可能出现 `+`（极少），
 * 因此这里按括号深度和引号状态拆分，避免截断函数。
 */
function splitParticipants(expression: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = '';
  let current = '';

  for (const char of expression) {
    if (quote) {
      current += char;
      if (char === quote) {
        quote = '';
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
      continue;
    }
    if (char === '(') {
      depth++;
      current += char;
      continue;
    }
    if (char === ')') {
      depth = Math.max(0, depth - 1);
      current += char;
      continue;
    }
    if (char === '+' && depth === 0) {
      parts.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }

  if (current.trim()) {
    parts.push(current.trim());
  }

  return parts.filter((item) => item.length > 0);
}

/**
 * 把顶层表达式拆成“函数名 + 参数列表 + 后缀”。
 * 例如 `RECURSIVEMANAGERSOF(u(xxx),2)` → name=RECURSIVEMANAGERSOF, args=['u(xxx)','2']。
 */
function parseFunctionCall(expression: string): { name: string; args: string[]; suffix: string } | null {
  const match = /^([A-Z_][A-Z0-9_]*)\s*\(/.exec(expression);
  if (!match) {
    return null;
  }
  const name = match[1];
  const startIndex = match[0].length - 1;
  let depth = 0;
  let quote = '';
  let endIndex = -1;

  for (let i = startIndex; i < expression.length; i++) {
    const char = expression[i];
    if (quote) {
      if (char === quote) {
        quote = '';
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === '(') {
      depth++;
      continue;
    }
    if (char === ')') {
      depth--;
      if (depth === 0) {
        endIndex = i;
        break;
      }
    }
  }

  if (endIndex < 0) {
    return null;
  }

  const argsText = expression.slice(startIndex + 1, endIndex);
  const args: string[] = [];
  let argDepth = 0;
  let argQuote = '';
  let argCurrent = '';

  for (const char of argsText) {
    if (argQuote) {
      argCurrent += char;
      if (char === argQuote) {
        argQuote = '';
      }
      continue;
    }
    if (char === '"' || char === "'") {
      argQuote = char;
      argCurrent += char;
      continue;
    }
    if (char === '(') {
      argDepth++;
      argCurrent += char;
      continue;
    }
    if (char === ')') {
      argDepth = Math.max(0, argDepth - 1);
      argCurrent += char;
      continue;
    }
    if (char === ',' && argDepth === 0) {
      args.push(argCurrent.trim());
      argCurrent = '';
      continue;
    }
    argCurrent += char;
  }
  if (argCurrent.trim()) {
    args.push(argCurrent.trim());
  }

  return { name, args, suffix: expression.slice(endIndex + 1).trim() };
}

/**
 * 把 `u(uuid)`、`d(uuid)`、`o(uuid)` 这类固定对象翻译为可读文本。
 */
function resolveFixedUnit(item: string): WorkflowParticipant | null {
  const match = /^(u|d|o|r)\(([^)]+)\)$/.exec(item);
  if (!match) {
    return null;
  }
  const prefix = match[1];
  const id = match[2].trim();

  if (prefix === 'u') {
    return { raw: item, kind: 'user', label: '人员', id, display: `人员 ${id}` };
  }
  if (prefix === 'd') {
    return { raw: item, kind: 'department', label: '部门', id, display: `部门 ${id}` };
  }
  if (prefix === 'o') {
    return { raw: item, kind: 'organization', label: '组织', id, display: `组织 ${id}` };
  }
  return { raw: item, kind: 'role', label: '角色', id, display: `角色 ${id}` };
}

/**
 * 把单个字段引用 `{字段编码}` 翻译为可读文本。
 * 表单主表字段查本地 fields.md；系统字段 `OwnerId`、`OwnerDeptId`、`CreatedBy` 等按内置名称显示。
 */
const SYSTEM_FIELD_LABELS: Record<string, string> = {
  Originator: '发起人',
  OwnerId: '拥有者',
  OwnerDeptId: '所属部门',
  CreatedBy: '创建人',
  CreatedTime: '创建时间',
  ModifiedBy: '修改人',
  ModifiedTime: '修改时间',
  Status: '数据状态',
  ObjectId: '数据 Id',
  Name: '数据标题'
};

function resolveFieldParticipant(item: string, labels: FieldLabelIndex | undefined, schemaCode: string): WorkflowParticipant {
  const inner = item.slice(1, -1).trim();
  // 子表字段写作 `子表编码.字段编码`
  const [schemaPart, fieldPart] = inner.includes('.')
    ? [inner.split('.')[0], inner.split('.').slice(1).join('.')]
    : ['', inner];
  const fieldCode = fieldPart || inner;
  const systemLabel = SYSTEM_FIELD_LABELS[fieldCode];
  const fieldName = labels?.labels.get(schemaPart || schemaCode)?.get(fieldCode);

  let display: string;
  if (systemLabel) {
    display = systemLabel;
  } else if (fieldName) {
    display = `${fieldName}（${fieldCode}）`;
  } else {
    display = `字段 ${fieldCode}`;
  }

  return {
    raw: item,
    kind: 'field',
    label: '字段',
    id: fieldCode,
    display
  };
}

/**
 * 递归解析参与人表达式的单个片段。
 * - `{F0000001}`：表单字段
 * - `u(uuid)`：固定人员
 * - `MANAGEROF(x)`：函数，参数递归解析
 * - 字符串/数字（如层级 `2`）：作为参数值保留
 */
function resolveParticipantItem(
  item: string,
  labels: FieldLabelIndex | undefined,
  schemaCode: string
): WorkflowParticipant {
  const text = item.trim();

  if (text.startsWith('{') && text.endsWith('}')) {
    return resolveFieldParticipant(text, labels, schemaCode);
  }

  const fixed = resolveFixedUnit(text);
  if (fixed) {
    return fixed;
  }

  const func = parseFunctionCall(text);
  if (func) {
    const meta = PARTICIPANT_FUNCTIONS[func.name];
    const args = func.args.map((arg) => resolveParticipantItem(arg, labels, schemaCode));
    const label = meta ? meta.label : func.name;
    const argsText = args.map((arg) => arg.display).join('，');
    return {
      raw: text,
      kind: 'function',
      label,
      id: func.name,
      display: `${label}（${argsText}）`,
      functionName: func.name,
      args,
      suffix: func.suffix || undefined
    };
  }

  // 纯数字/字符串等常量参数
  if (/^\d+$/.test(text)) {
    return { raw: text, kind: 'value', label: '层级', id: text, display: `层级 ${text}` };
  }

  return { raw: text, kind: 'expression', label: '表达式', id: text, display: text };
}

/**
 * 解析审批人/经办人/抄送人的配置表达式。
 * 顶层用 `+` 表示并集；每段再递归解析函数，得到可读列表。
 */
export function parseParticipants(
  rawParticipants: string | null | undefined,
  labels?: FieldLabelIndex,
  schemaCode = ''
): WorkflowParticipant[] {
  const text = toText(rawParticipants);
  if (!text) {
    return [];
  }
  return splitParticipants(text).map((item) => resolveParticipantItem(item, labels, schemaCode));
}

function toWorkflowActivity(
  raw: RawWorkflowActivity,
  labels: FieldLabelIndex | undefined,
  schemaCode: string
): WorkflowActivity {
  const kind = resolveActivityKind(raw);
  const actions = (raw.Actions || [])
    .filter((action) => action && toBool(action.IsActive !== undefined ? action.IsActive : true))
    .map((action) => toText(action.Name))
    .filter((name) => name.length > 0);

  const rawParticipants = toText(raw.Participants);
  const participants = parseParticipants(rawParticipants, labels, schemaCode);

  return {
    activityCode: toText(raw.ActivityCode),
    displayName: toText(raw.DisplayName),
    kind,
    isFirstActivity: toBool(raw.IsFirstActivity),
    participants,
    actions,
    approveExit: toText(raw.ApproveExit),
    disapproveExit: toText(raw.DisapproveExit),
    disapproveExitType: toText(raw.DisapproveExitType),
    disapproveExitActivityCode: toText(raw.DisapproveExitActivityCode),
    finishExit: toText(raw.FinishExit),
    notifyOriginator: toBool(raw.NotifyOriginator),
    allowedTime: toText(raw.AllowedTime),
    // 子流程节点把目标表单编码放在 SchemaCode，是否等子流程结束放在 Sync。
    // 其它节点没有这两个字段，取到空值即可。
    // Sync 缺失时记为 null 而不是 false：`false` 是“明确不等子流程”，
    // 缺失是“接口没给”。混为一谈会让文档对未知状态做出确定性断言。
    subProcessSchemaCode: kind === 'subProcess' ? toText(raw.SchemaCode) : '',
    subProcessSync: kind === 'subProcess' && raw.Sync !== undefined && raw.Sync !== null
      ? toBool(raw.Sync)
      : (kind === 'subProcess' ? null : false)
  };
}

function toWorkflowRule(raw: RawWorkflowRule): WorkflowRule {
  const formula = toText(raw.Formula);
  const exclusive = toBool(raw.Exclusive);
  const isElseBranch = exclusive && !formula;
  return {
    id: toNumber(raw.Id, 0),
    displayName: toText(raw.DisplayName),
    preActivityCode: toText(raw.PreActivityCode),
    postActivityCode: toText(raw.PostActivityCode),
    // 设计器中「节点流转条件 → 使用else条件」会保存为 Exclusive=true 且不带公式，
    // 它不代表“排他”，而是“不满足同级其它条件时走这条”。
    isElseBranch,
    // 氚云设计器对带条件的流转线统一画虚线（自定义条件与 else 条件都是），
    // 因此这里把两者合并成一个标记，供渲染层决定线型。
    isConditional: isElseBranch || formula.length > 0,
    exclusive,
    fixedPoint: toBool(raw.FixedPoint),
    isSpecialRule: toBool(raw.IsSpecialRule),
    formula,
    formulaText: toText(raw.FormulaText)
  };
}

/**
 * 判断流程是否未开启。
 *
 * 实测：设计器点“关闭流程”后，Init 接口仍然返回关闭前的完整
 * WorkflowTemplate（节点、连线都在），只有 GetMenuInfo 的
 * IsNeedStartWF 会变成 true。如果只看 WorkflowTemplate 是否为 null，
 * 已关闭流程的表单会被误判成“有流程”，把旧流程写进 workflow.md。
 *
 * 因此这里的规则是：IsNeedStartWF 为 true 时一律按“无流程”处理；
 * 其余情况再交给 Init 的 WorkflowTemplate 判断。
 *
 * 兼容性：不同接口版本可能返回 `ReturnData` 或 `returnData`，
 * 字段也可能是 `IsNeedStartWF` 或 `isNeedStartWF`；只认一种大小写会让
 * 关闭检测静默失效，且因为 Init 仍有模板而完全没有报错。
 */
export function isWorkflowDisabled(menuInfo?: WorkflowMenuInfoResponse | null): boolean {
  if (!menuInfo || typeof menuInfo !== 'object') {
    return false;
  }
  const data = menuInfo.ReturnData ?? menuInfo.returnData;
  if (!data || typeof data !== 'object') {
    return false;
  }
  return toBool(data.IsNeedStartWF ?? data.isNeedStartWF);
}

/**
 * 检查 GetMenuInfo 是否表示“该表单从未开启过流程”。
 *
 * 实测：从未配置过流程的表单，`GetMenuInfo` 返回
 * `Successful=false` + `ErrorMessage="流程节点不存在"`，`ReturnData` 为空对象。
 * 这是正常的业务语义（流程从未创建），不是接口故障，不能计入失败。
 * 已开启流程的表单返回 `Successful=true` + `ReturnData.IsNeedStartWF`（true=已关闭）。
 *
 * 判定必须同时满足两个条件，避免把其它真失败误判成“未开启”：
 * 1. `Successful` 显式为假；
 * 2. `ErrorMessage` 命中“流程节点不存在”这类文案。
 * 只要带其它错误文案（如 Token 失效、用户未登陆），仍按接口失败处理。
 */
export function isWorkflowNeverStarted(menuInfo?: WorkflowMenuInfoResponse | null): boolean {
  if (!menuInfo || typeof menuInfo !== 'object') {
    return false;
  }
  const successful = menuInfo.Successful ?? menuInfo.successful;
  const failed = successful !== undefined && successful !== null && !toBool(successful);
  if (!failed) {
    return false;
  }
  const message = toText(menuInfo.ErrorMessage ?? menuInfo.errorMessage);
  if (!message) {
    return false;
  }
  // 接口对“未创建流程”只返回这一种文案；用包含匹配兼容前后可能出现的空格或标点。
  return message.includes('流程节点不存在');
}

/**
 * 检查 GetMenuInfo 是否明确返回失败。
 *
 * 返回错误文案表示明确失败；返回 null 表示成功或无法判定（缺字段）。
 * 与 `parseWorkflowDesignerResponse` 保持一致：`Successful` 可能是 boolean、
 * 0/1 或字符串，`undefined` 不能当作失败。
 *
 * 为什么要单独校验：如果接口明确失败却带着过期的 `ReturnData`，
 * 直接读 `IsNeedStartWF` 会得到错误结论，而 `Init` 仍能返回模板，
 * 结果是错误的流程被写进 workflow.md。
 *
 * 注意：`Successful=false` + “流程节点不存在” 表示该表单从未开启流程，
 * 属于正常业务语义，由 `isWorkflowNeverStarted` 单独识别，这里返回 null 放行。
 */
export function getWorkflowMenuInfoError(menuInfo?: WorkflowMenuInfoResponse | null): string | null {
  if (!menuInfo || typeof menuInfo !== 'object') {
    return null;
  }
  const successful = menuInfo.Successful ?? menuInfo.successful;
  if (successful === undefined || successful === null || toBool(successful)) {
    return null;
  }
  if (isWorkflowNeverStarted(menuInfo)) {
    return null;
  }
  return menuInfo.ErrorMessage || menuInfo.errorMessage || '氚云返回失败';
}

/**
 * 解析流程设计接口响应。
 *
 * 接口对“该表单没有流程设计（未启用流程）”的表单返回 Successful=true、
 * WorkflowTemplate=null。这种响应按“无流程”处理，返回 null，而不是报错。
 * 其他无法确认的结构一律抛错，交由同步层保留本地旧文件。
 */
export function parseWorkflowDesignerResponse(
  response: WorkflowDesignerResponse,
  formCode: string,
  formName: string,
  labels?: FieldLabelIndex
): FormWorkflow | null {
  // Successful 可能是 boolean、0/1 或 "true"/"false"/"False" 等字符串；
  // undefined 不能当作失败，否则无该字段的成功响应会被误判。
  const successful = response.Successful ?? response.successful;
  if (successful !== undefined && successful !== null && !toBool(successful)) {
    throw new Error(`获取流程设计失败: ${response.ErrorMessage || '氚云返回失败'}`);
  }

  const data = response.ReturnData?.Data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('获取流程设计失败: 返回数据为空');
  }

  const template = data.WorkflowTemplate;
  // 接口对“未开启流程”的表单明确返回 null，这时才算无流程。
  // 字段缺失、空对象、数组或字符串都表示响应结构异常：必须抛错让上层保留本地
  // 旧文件，绝不能静默当成“无流程”去覆盖本地已有的 workflow.md。
  if (template === null) {
    return null;
  }
  if (!template || typeof template !== 'object' || Array.isArray(template)) {
    throw new Error('获取流程设计失败: WorkflowTemplate 结构无法识别');
  }

  // 空对象（或既无节点也无连线）说明响应结构异常，不是“未开启流程”的合法形态。
  // 继续按无流程写入会覆盖本地已有的 workflow.md，因此此处抛错交由上层保留旧文件。
  // 正常启用流程的表单至少包含开始/发起/结束节点，不会出现这种形态。
  const hasActivities = Array.isArray(template.Activities) && template.Activities.length > 0;
  const hasRules = Array.isArray(template.Rules) && template.Rules.length > 0;
  const hasStandaloneActivity = Boolean(
    (template.StartActivity && typeof template.StartActivity === 'object' && Object.keys(template.StartActivity).length > 0)
    || (template.EndActivity && typeof template.EndActivity === 'object' && Object.keys(template.EndActivity).length > 0)
  );
  if (!hasActivities && !hasRules && !hasStandaloneActivity) {
    throw new Error('获取流程设计失败: WorkflowTemplate 缺少节点与连线');
  }

  const schemaCode = toText(template.SchemaCode) || toText(data.SchemaCode) || formCode;
  const workflowName = toText(template.WorkflowName) || toText(data.ClauseName) || formName || formCode;

  // 接口数组里可能夹带 null（例如布局占位），直接 map 会抛 TypeError。
  // 没有节点编码的项同样要剔除：它会让“节点数量”虚增，
  // 也会在 activityByCode 里留下 '' 键，走向图与节点表都会出现空编码行。
  const rawActivities = (Array.isArray(template.Activities) ? template.Activities : [])
    .filter((item): item is RawWorkflowActivity => !!item && typeof item === 'object')
    .filter((item) => toText(item.ActivityCode).length > 0);

  // StartActivity/EndActivity 是模板上的独立节点对象，正常情况下已包含在 Activities 中。
  // 只有在编码非空且未被 Activities 覆盖时才补入，并把类型固定为开始/结束，
  // 避免空对象被插入成“经办节点”或在节点列表里出现空编码行。
  const startCode = toText(template.StartActivityCode) || toText(template.StartActivity?.ActivityCode);
  const endCode = toText(template.EndActivityCode) || toText(template.EndActivity?.ActivityCode);

  // 上面只判断了“独立节点对象非空”。若 Activities 过滤后为空、
  // StartActivity 存在但取不出编码，仍会一路走到最后生成“未开启”并覆盖本地文件。
  // 因此这里再确认至少能提取出一个有效节点编码。
  if (rawActivities.length === 0 && !startCode && !endCode) {
    throw new Error('获取流程设计失败: 节点缺少可用编码');
  }

  const activities = rawActivities.map((item) => toWorkflowActivity(item, labels, schemaCode));

  if (template.StartActivity && typeof template.StartActivity === 'object' && startCode) {
    if (!activities.some((item) => item.activityCode === startCode)) {
      activities.unshift({ ...toWorkflowActivity(template.StartActivity, labels, schemaCode), kind: 'start' });
    }
  }
  if (template.EndActivity && typeof template.EndActivity === 'object' && endCode) {
    if (!activities.some((item) => item.activityCode === endCode)) {
      activities.push({ ...toWorkflowActivity(template.EndActivity, labels, schemaCode), kind: 'end' });
    }
  }

  const rules = (Array.isArray(template.Rules) ? template.Rules : [])
    .filter((rule): rule is RawWorkflowRule => !!rule && typeof rule === 'object')
    // 只剔除“明确标记为不是连线”的项。IsRule 缺失时不能当作 false：
    // toBool(undefined) === false，一旦某版接口不返回 IsRule，
    // 这里会把全部连线丢掉，最终生成“有节点、零连线”的文档并覆盖本地文件。
    .filter((rule) => !isExplicitlyNotRule(rule))
    .map(toWorkflowRule);

  return {
    schemaCode,
    formName,
    workflowName,
    workflowVersion: toNumber(template.WorkflowVersion, 0),
    description: toText(template.Description),
    startActivityCode: startCode,
    endActivityCode: endCode,
    activities,
    rules
  };
}
