export type H3YunApiVersion = 'legacy' | 'new';

/**
 * 氚云应用信息
 */
export interface H3Application {
  appCode: string;      // 应用编码
  appName: string;      // 应用名称
  description?: string; // 应用描述
}

/**
 * 氚云表单信息
 */
export interface H3Form {
  formCode: string;       // 表单编码
  formName: string;       // 表单名称
  description?: string;   // 表单描述
  groupPath?: string;     // 表单在应用中的分组名称,为空表示直接位于应用顶层
}

/**
 * 表单字段信息
 */
export interface H3FormField {
  fieldCode: string;    // 字段编码
  fieldName: string;    // 字段名称
  fieldType: string;    // 字段类型
  required?: boolean;   // 是否必填
  defaultValue?: unknown; // 默认值
}

/**
 * CMax 配置文件结构
 */
export interface CmaxConfig {
  appCode: string;                      // 应用编码
  appName: string;                      // 应用名称
  forms: Record<string, CmaxFormEntry>; // 表单配置, key 为编码后缀 (f+MD5前缀)
  lastSyncTime?: string;                // 最后同步时间
  cmaxVersion?: string;                 // 同步时的 CMax 插件版本号
}

/**
 * 氚云代码目录级配置文件结构。
 */
export interface CmaxWorkspaceConfig {
  version: 2;
  engineCode?: string;                  // 企业引擎编码
  companyName?: string;                 // 企业名称,用于说明文档标识所属客户
  h3yunApiVersion?: H3YunApiVersion;    // 氚云接口版本,缺省使用新版本
  systemUserId?: string;                // System 用户的 ObjectId,用于 MCP 执行 SQL 查询
  apps: Record<string, CmaxConfig>;
}

/**
 * CMax 表单配置条目
 */
export interface CmaxFormEntry {
  formCode: string;      // 表单编码
  formName: string;      // 表单名称
  groupPath?: string;    // 表单在应用中的分组名称,为空表示直接位于应用顶层
  /**
   * 已同步的自定义列表页文件：viewPageId -> 本地文件名。
   * 仅用于后续同步时清理插件自己生成的文件，避免误删用户自建的 .vue。
   */
  customListViewFiles?: Record<string, string>;
}

/**
 * API 响应基础结构
 */
export interface ApiResponse<T = unknown> {
  success: boolean;   // 请求是否成功
  data?: T;           // 响应数据
  errorCode?: string; // 错误码
  errorMessage?: string; // 错误消息
}

/**
 * 进度回调函数类型
 */
export type ProgressCallback = (message: string, progress: number) => void;

/**
 * 同步生成的固定代码文件名
 */
export type CodeFileKey =
  | 'form-frontend.js'
  | 'form-backend.cs'
  | 'list-frontend.js'
  | 'list-backend.cs';

/**
 * 文件内容映射
 * 键为表单目录下的文件名。除固定文件外，还包含自定义列表页的 .vue 文件。
 */
export type FileContentMap = Record<string, string> & {
  'fields.md': string;
} & Record<CodeFileKey, string>;

/**
 * 一次表单代码拉取的结果。
 */
export interface FormCodesResult {
  /** 本次需要写入或覆盖的文件内容，键为文件名。 */
  files: Partial<FileContentMap>;
  /**
   * 本次列表接口响应中出现的自定义列表页 viewPageId（含未生成 vue 的页面）。
   * 列表代码未获取（例如只同步表单设计或列表接口失败）时为 undefined，
   * 调用方据此决定是否清理本地已不存在的自定义列表页文件。
   */
  customListViewPageIds?: string[];
  /** 本次成功生成的自定义列表页文件：viewPageId -> 文件名。 */
  customListViewFiles?: Record<string, string>;
}

/**
 * 同步范围。
 * - all：表单设计、代码、自动化与流程设计
 * - formDesign：仅同步表单设计（字段表 fields.md）
 * - code：仅同步表单与列表的前后端代码
 * - automation：仅同步自动化配置（automation.md）
 * - businessRule：仅同步业务规则（business-rule.md）
 * - workflow：仅同步流程设计配置（workflow.md）
 */
export type SyncScope = 'all' | 'formDesign' | 'code' | 'automation' | 'businessRule' | 'workflow';

/**
 * 自动化条件：组内为“且”，组间为“或”。
 */
export interface AutomationCondition {
  propertyName: string;   // 字段编码
  propertyLabel: string;  // 字段显示名称
  operator: string;       // 操作符原始值，如 Equal
  operatorLabel: string;  // 操作符中文说明
  valueType: string;      // 值类型原始值，如 Fixed、PropertyName
  value: string;          // 比较值（已尽量翻译为可读文本）
}

/**
 * 自动化动作中的字段赋值关系。
 */
export interface AutomationFieldMapping {
  targetField: string;    // 目标字段编码
  targetLabel: string;    // 目标字段名称
  source: string;         // 取值来源（字段引用或固定值）
  sourceType: string;     // 取值方式的中文说明
}

/**
 * 自动化执行动作。
 */
export interface AutomationAction {
  pluginCode: string;                 // 接口原始动作编码,如 insertdata
  type: string;                       // 动作名称,如“新增数据”
  summary: string;                    // 与设计器一致的语义摘要,如“在【X】中查找符合条件的数据”
  targetFormCode?: string;            // 目标表单编码
  targetFormName?: string;            // 目标表单名称
  targetChildSchemaCode?: string;     // 目标子表编码,仅当动作针对子表时有值
  targetChildSchemaName?: string;     // 目标子表名称,取自 fields.md
  dataSource?: string;                // 数据来源节点的说明,如“第 1 步「查找数据」的结果”
  updateMappings: AutomationFieldMapping[]; // 更新已有数据时的字段赋值
  insertMappings: AutomationFieldMapping[]; // 新增数据时的字段赋值
  displayName?: string;               // 动作在设计器中显示的自定义名称
  details: Array<[string, string]>;   // 其余可读属性,如接收人、消息内容
  parentConditions: AutomationCondition[][]; // 主表筛选条件
  childConditions: AutomationCondition[][];  // 子表筛选条件
  executionConditions: AutomationCondition[][]; // 动作自身的执行条件
  triggerDataMode?: 'all' | 'conditional'; // 触发节点数据：全部数据/满足条件的数据
  hasAnyCondition: boolean;           // 是否存在任一筛选条件
  children: AutomationAction[];       // 子动作(子表动作)
}

/**
 * 自动化参数（自定义触发）。
 */
export interface AutomationParameter {
  name: string;         // 参数编码
  displayName: string;  // 参数名称
  typeLabel: string;    // 参数类型说明
}

/**
 * 单个自动化配置。
 */
export interface Automation {
  objectId: string;
  displayName: string;
  enabled: boolean;
  sortKey: number;              // 在氚云自动化列表中的排序值
  triggerCode: number;          // 触发类型原始值
  triggerType: string;          // 触发类型名称,如“数据生效时”
  triggerDescription: string;   // 触发类型说明
  schedule?: string;            // 定时触发的周期说明,非定时触发时为空
  parameters: AutomationParameter[]; // 自定义触发的自动化参数
  developerMode: boolean;       // 是否开启开发者模式
  automationCode?: string;      // 自定义触发的自动化编码
  conditionGroups: AutomationCondition[][]; // 条件组,组间“或”、组内“且”
  conditionText: string;        // 条件的可读文本,无条件时为空
  updatedFields: string[];      // 数据更新时触发的限定字段,为空表示不限定
  actions: AutomationAction[];
  modifiedName?: string;
  modifiedTime?: string;
}

/**
 * 一个表单下的自动化集合。
 */
export interface FormAutomations {
  schemaCode: string;
  formName: string;
  automations: Automation[];
}

/**
 * 单条业务规则（氚云设计器「表单设置 → 业务规则」）。
 * 业务规则用于在表单数据生效/作废时对其它表单执行 INSERT、UPDATE、DELETE 等操作。
 */
export interface BusinessRule {
  ruleNo: number;         // 氚云规则编号,可能重复,不代表执行顺序
  description: string;    // 用户填写的规则备注
  ruleStatus: number;     // 规则状态:0 启用,3 停用
  submitCode: string;     // 数据生效时执行的代码
  submitText: string;     // 数据生效时的可读文本
  rollbackCode: string;   // 数据作废时执行的代码
  rollbackText: string;   // 数据作废时的可读文本
}

/**
 * 一个表单下的业务规则集合。
 */
export interface FormBusinessRules {
  schemaCode: string;
  formName: string;
  rules: BusinessRule[];
}

/**
 * 流程设计中的节点类别。
 */
export type WorkflowActivityKind = 'start' | 'end' | 'fill' | 'approve' | 'connection' | 'subProcess' | 'circulate';

/**
 * 流程设计中的参与人：字段引用、固定人员/部门、函数调用等。
 * 函数调用的参数会递归解析，形成嵌套结构。
 */
export interface WorkflowParticipant {
  raw: string;                                  // 原始表达式片段
  kind: 'field' | 'user' | 'department' | 'organization' | 'role' | 'function' | 'value' | 'expression';
  label: string;                                // 类型的中文名称
  id: string;                                   // 字段编码、人员 id、函数名等
  display: string;                              // 可读文本
  functionName?: string;                         // 函数表达式的函数名
  args?: WorkflowParticipant[];                  // 函数参数
  suffix?: string;                               // 函数调用后的后缀（极少使用）
}

/**
 * 流程设计中的单个节点。
 */
export interface WorkflowActivity {
  activityCode: string;          // 节点编码，如 Activity3
  displayName: string;           // 节点名称
  kind: WorkflowActivityKind;    // 节点类别
  isFirstActivity: boolean;      // 是否为发起节点
  participants: WorkflowParticipant[]; // 参与人（审批人/经办人/抄送人）
  actions: string[];             // 启用的操作名称，如“同意”“不同意”
  approveExit: string;           // 审批通过出口
  disapproveExit: string;        // 审批不通过出口
  disapproveExitType: string;    // 不同意后的节点设置（Start/Previous/Any/Cancel）
  disapproveExitActivityCode: string; // 不同意后驳回到指定节点时的目标节点编码
  finishExit: string;            // 完成出口
  notifyOriginator: boolean;     // 是否通知发起人
  allowedTime: string;           // 处理时限
  subProcessSchemaCode: string;  // 子流程节点调用的目标流程表单编码
  subProcessSync: boolean | null; // 子流程节点：是否等子流程结束后才继续；null 表示接口未返回
}

/**
 * 流程设计中的一条连线（流转规则）。
 */
export interface WorkflowRule {
  id: number;                    // 连线编号
  displayName: string;           // 连线名称/分支名称
  preActivityCode: string;       // 起始节点编码
  postActivityCode: string;      // 目标节点编码
  isElseBranch: boolean;         // 是否为“使用else条件”分支
  isConditional: boolean;        // 是否带条件（自定义条件或 else 条件），用于画虚线
  exclusive: boolean;            // 接口原始 Exclusive 标记
  fixedPoint: boolean;           // 是否固定流转
  isSpecialRule: boolean;        // 是否特殊规则
  formula: string;               // 流转条件公式
  formulaText: string;           // 流转条件可读文本
}

/**
 * 单个表单的流程设计配置。
 */
export interface FormWorkflow {
  schemaCode: string;
  formName: string;
  workflowName: string;
  workflowVersion: number;
  description: string;
  startActivityCode: string;
  endActivityCode: string;
  activities: WorkflowActivity[];
  rules: WorkflowRule[];
}
