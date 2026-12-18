import {
  FormWorkflow,
  WorkflowActivity,
  WorkflowActivityKind,
  WorkflowRule
} from '../types';
import { FieldLabelIndex } from './fieldLabelService';

export const WORKFLOW_FILENAME = 'workflow.md';

/**
 * 节点类别对应到中文名称。
 */
const ACTIVITY_KIND_LABELS: Record<WorkflowActivityKind, string> = {
  start: '开始',
  end: '结束',
  fill: '经办节点',
  approve: '审批节点',
  connection: '汇合点',
  subProcess: '子流程',
  circulate: '抄送节点'
};

/**
 * 转义表格单元格里的竖线和换行，避免破坏 Markdown 表格。
 */
function escapeCell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\r\n|\r|\n/g, '<br>');
}

/**
 * 子流程节点的目标表单显示文本。
 * 目标表单编码是另一张表单的流程编码，本地 fields.md 里查不到名称，
 * 只在能查到名称时附加，避免把编码重复展示成名称。
 */
function formatSubProcessTarget(activity: WorkflowActivity, labels?: FieldLabelIndex): string {
  const code = activity.subProcessSchemaCode;
  if (!code) {
    return '未设置目标流程表单';
  }
  const name = labels?.formNames.get(code);
  return name ? `${name}（\`${code}\`）` : `\`${code}\``;
}

/**
 * 找出流程的发起节点（开始节点的直接下游）。
 *
 * 为什么不用 `isFirstActivity`：实测 46 个真实流程该字段全部为 false 甚至缺失，
 * `FirstActivityCode` 也是空串，接口没有提供可靠标记。设计器的约定是
 * “开始 → 发起节点”，因此按连线拓扑取开始节点的下游节点。
 *
 * 可能有多个开始节点（多入口流程），全部收集；也允许存在并联的多个发起节点。
 */
function findFirstActivityCodes(workflow: FormWorkflow): Set<string> {
  const startCodes = new Set(
    workflow.activities
      .filter((item) => item.kind === 'start')
      .map((item) => item.activityCode)
  );
  const result = new Set<string>();
  if (startCodes.size === 0) {
    return result;
  }
  for (const rule of workflow.rules) {
    if (startCodes.has(rule.preActivityCode) && rule.postActivityCode) {
      result.add(rule.postActivityCode);
    }
  }
  return result;
}

/**
 * 渲染节点一览表，作为流程走向图的补充。
 *
 * 走向图负责结构与流转条件，这张表负责把图中没有的配置集中列出：
 * 节点编码、参与人、操作，以及审批出口、通知发起人、处理时限。
 * 这些字段只存在于接口原始数据里，图里看不到。
 */
function renderNodeTable(workflow: FormWorkflow, labels?: FieldLabelIndex): string[] {
  const lines: string[] = [];
  // 按流程顺序输出：从发起节点开始沿连线做广度优先，保证表格里的顺序与走向图一致。
  // 只按节点类型分组会把分支节点全挤在一起，反而看不出先后。
  const ordered: WorkflowActivity[] = [];
  const visited = new Set<string>();
  const activityByCode = new Map(workflow.activities.map((item) => [item.activityCode, item]));
  const rulesByPre = new Map<string, WorkflowRule[]>();
  for (const rule of workflow.rules) {
    const list = rulesByPre.get(rule.preActivityCode) || [];
    list.push(rule);
    rulesByPre.set(rule.preActivityCode, list);
  }

  const enqueue = (code: string, queue: string[]): void => {
    if (!code || visited.has(code)) {
      return;
    }
    visited.add(code);
    queue.push(code);
  };

  const firstActivityCodes = findFirstActivityCodes(workflow);
  const starts = workflow.activities.filter((item) => item.isFirstActivity).map((item) => item.activityCode);
  // 优先用拓扑识别出的发起节点，接口的 isFirstActivity 实测不可用（全为 false）。
  const fallbackStarts = workflow.activities
    .filter((item) => item.kind === 'start')
    .map((item) => item.activityCode);
  const startCodes = Array.from(firstActivityCodes).length > 0
    ? Array.from(firstActivityCodes)
    : (starts.length > 0
      ? starts
      : (fallbackStarts.length > 0
        ? fallbackStarts
        : Array.from(new Set(workflow.rules.map((rule) => rule.preActivityCode)))));

  const queue: string[] = [];
  for (const code of startCodes) {
    enqueue(code, queue);
  }
  for (let index = 0; index < queue.length; index += 1) {
    const activity = activityByCode.get(queue[index]);
    if (activity) {
      ordered.push(activity);
    }
    for (const rule of rulesByPre.get(queue[index]) || []) {
      enqueue(rule.postActivityCode, queue);
    }
  }
  // 连线没覆盖到的孤立节点放在最后，避免它们从文档里消失。
  // 开始节点通常只在“开始 → 发起节点”这条连线上，从发起节点出发遍历时够不到它，
  // 单独提到最前面更符合阅读顺序。
  const startActivities = workflow.activities.filter((item) => item.kind === 'start');
  const startActivityCodes = new Set(startActivities.map((item) => item.activityCode));
  const orderedFinal = [
    ...startActivities,
    ...ordered.filter((item) => !startActivityCodes.has(item.activityCode))
  ];
  for (const activity of workflow.activities) {
    if (!visited.has(activity.activityCode) && !startActivityCodes.has(activity.activityCode)) {
      orderedFinal.push(activity);
    }
  }

  if (orderedFinal.length === 0) {
    return lines;
  }

  lines.push('## 节点一览');
  lines.push('');
  lines.push('| 节点编码 | 节点名称 | 节点类型 | 参与人 | 操作 | 出口与通知 |');
  lines.push('| --- | --- | --- | --- | --- | --- |');
  for (const activity of orderedFinal) {
    const participants = activity.participants.length > 0
      ? activity.participants.map((item) => escapeCell(item.display)).join('、')
      : '';
    // 子流程节点的“参与人”是子流程发起人，目标表单才是这一行的关键信息，
    // 直接并到参与人列，免得表里看不出它调用了哪张表单。
    const subProcessText = activity.kind === 'subProcess'
      ? escapeCell(`目标表单 ${formatSubProcessTarget(activity, labels)}${formatSubProcessSync(activity)}`)
      : '';
    const participantsCell = [subProcessText, participants].filter(Boolean).join('<br>');
    const displayName = activity.displayName || activity.activityCode;
    // 发起节点补上类型标识：开始节点的下游就是发起节点，但设计器允许改名字
    // （实测有一个流程叫“待申请”），补标识既统一又保留原名。
    // 名称本身已是“发起节点”时不再重复追加，避免出现“发起节点（发起节点）”。
    const nameCell = firstActivityCodes.has(activity.activityCode) && displayName !== '发起节点'
      ? escapeCell(`${displayName}（发起节点）`)
      : escapeCell(displayName);
    // 只有经办与审批节点有操作按钮；接口会给开始/结束等节点带上模板默认操作
    // （实测结束节点返回“提交”），不过滤会输出设计器里不存在的按钮。
    const actionsCell = activity.kind === 'fill' || activity.kind === 'approve'
      ? escapeCell(activity.actions.join('、'))
      : '';
    lines.push(
      `| ${escapeCell(activity.activityCode)} | ${nameCell} | ${ACTIVITY_KIND_LABELS[activity.kind]} | ${participantsCell} | ${actionsCell} | ${escapeCell(formatActivityExits(activity, activityByCode))} |`
    );
  }
  lines.push('');
  return lines;
}

/**
 * 不同意（拒绝）后的节点设置文案。
 *
 * 接口既可能返回枚举名（Start / Previous / Any / Cancel），也可能返回序号：
 * 设计器模板接口实测返回数字，1 对应设计器里的“驳回到前一个经办节点”，
 * 因此同时兼容名称与 0～3 的序号。
 */
const DISAPPROVE_EXIT_TYPE_LABELS: Record<string, string> = {
  start: '驳回到第一个经办节点',
  '0': '驳回到第一个经办节点',
  previous: '驳回到前一个经办节点',
  '1': '驳回到前一个经办节点',
  any: '驳回到指定节点',
  '2': '驳回到指定节点',
  cancel: '直接否决流程且不再流转',
  '3': '直接否决流程且不再流转'
};

/**
 * 把出口条件转成设计器「节点流转规则」的文案。
 *
 * 接口约定出口条件是人数、百分比（实测有 100%、50%）或数据项名称，
 * 例如 2 表示为“有 2 人同意时”，50% 表示为“有 50% 同意时”。
 */
function formatExitCondition(action: string, exit: string): string {
  const value = exit.trim();
  if (/^\d+$/.test(value)) {
    return `有 ${value} 人${action}时`;
  }
  if (/^\d+(?:\.\d+)?%$/.test(value) || /^%\d+(?:\.\d+)?$/.test(value)) {
    return `有 ${value.replace(/^%/, '').replace(/%$/, '')}% ${action}时`;
  }
  return `${action}条件为 ${value} 时`;
}

/**
 * 不同意后的节点去向。
 */
function formatDisapproveTarget(
  activity: WorkflowActivity,
  activityByCode: Map<string, WorkflowActivity>
): string {
  const rawType = activity.disapproveExitType.trim();
  if (!rawType) {
    return '（否决后节点设置接口未返回）';
  }
  const label = DISAPPROVE_EXIT_TYPE_LABELS[rawType.toLowerCase()];
  if (label === DISAPPROVE_EXIT_TYPE_LABELS.any) {
    const code = activity.disapproveExitActivityCode.trim();
    const name = code ? (activityByCode.get(code)?.displayName || code) : '';
    return name ? `${label} ${name}` : label;
  }
  return label || `否决策略 ${rawType}`;
}

/**
 * 汇总节点的出口与通知配置。
 *
 * 这些字段（提交/同意/不同意出口、通知发起人、处理时限）
 * 只存在于接口的原始数据里，流程图中无法体现，因此集中在节点一览的最后一列。
 * 出口按节点类型取值：审批节点看同意/不同意出口，经办与子流程节点看完成出口；
 * 接口会给所有节点带上一组默认出口（例如经办节点也有 ApproveExit=100%），
 * 不过滤会输出与设计器不符的“提交时…；100% 同意时…”。
 */
function formatActivityExits(
  activity: WorkflowActivity,
  activityByCode: Map<string, WorkflowActivity>
): string {
  const parts: string[] = [];
  if (activity.kind === 'approve') {
    if (activity.approveExit) {
      parts.push(`${formatExitCondition('同意', activity.approveExit)}进入下一节点`);
    }
    if (activity.disapproveExit) {
      parts.push(`${formatExitCondition('不同意', activity.disapproveExit)}${formatDisapproveTarget(activity, activityByCode)}`);
    }
  } else if (activity.kind === 'fill' || activity.kind === 'subProcess') {
    if (activity.finishExit) {
      // 经办节点用“提交”，子流程用“完成”，与设计器里的按钮一致。
      const action = activity.kind === 'fill' ? '提交' : '完成';
      parts.push(`${formatExitCondition(action, activity.finishExit)}进入下一节点`);
    }
  }
  if (activity.notifyOriginator) {
    parts.push('通知发起人');
  }
  if (activity.allowedTime) {
    parts.push(`时限 ${activity.allowedTime}`);
  }
  return parts.join('；');
}

/**
 * 子流程节点的流转方式后缀，用于节点一览的参与人列。
 */
function formatSubProcessSync(activity: WorkflowActivity): string {
  if (activity.subProcessSync === null) {
    return '；流转方式接口未返回';
  }
  return activity.subProcessSync ? '；子流程结束后才继续' : '；发起后立即继续';
}

/**
 * Mermaid 节点形状：按节点类型区分，便于一眼看出节点作用。
 * 标签始终是 quoted label，内部字符已在 escapeMermaidLabel 中转义。
 */
const MERMAID_NODE_SHAPES: Record<WorkflowActivityKind, (label: string) => string> = {
  start: (label) => `(["${label}"])`,
  fill: (label) => `["${label}"]`,
  approve: (label) => `{"${label}"}`,
  circulate: (label) => `[/"${label}"/]`,
  subProcess: (label) => `[["${label}"]]`,
  connection: (label) => `>"${label}"]`,
  end: (label) => `{{"${label}"}}`
};

/**
 * 转义 Mermaid 标签。
 *
 * Mermaid 的 quoted label 仍会按 HTML 渲染，因此 `&`、`<`、`>` 必须转义；
 * `"` 会提前结束引号、`|` 会提前结束连线标签、换行会截断语句，
 * 这几种字符在流转公式里都可能出现（例如 `{F0000001} != ""`）。
 */
function escapeMermaidLabel(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, "'")
    .replace(/\|/g, '/')
    .replace(/\r\n|\r|\n/g, ' ')
    .trim();
}

/**
 * 生成连线标签：有分支名称和条件时合并显示。
 */
function formatMermaidEdgeLabel(rule: WorkflowRule): string {
  if (rule.isElseBranch) {
    return 'else 分支';
  }
  const parts: string[] = [];
  if (rule.displayName) {
    parts.push(rule.displayName);
  }
  if (rule.formulaText) {
    parts.push(rule.formulaText);
  } else if (rule.formula) {
    parts.push(rule.formula);
  }
  return escapeMermaidLabel(parts.join('：'));
}

/**
 * 渲染流程走向图（Mermaid flowchart）。
 *
 * 表格看不出分支与汇合结构，因此走向用 Mermaid 表达，表格只作补充：
 * - 节点形状按类型区分，节点内两行分别是名称与类型；
 * - 连线标签是分支名称与流转条件，else 分支用虚线区分；
 * - 汇合由 Mermaid 自动按连线绘制，不需要手工标注“见上”。
 *
 * 只输出连线与节点，不做深度遍历，天然不会有循环或重复展开的问题。
 */
function renderFlowChart(workflow: FormWorkflow): string[] {
  const lines: string[] = [];
  lines.push('## 流程走向');
  lines.push('');

  if (workflow.activities.length === 0) {
    lines.push('该表单未开启流程。');
    lines.push('');
    return lines;
  }
  if (workflow.rules.length === 0) {
    lines.push('流程没有配置连线，无法绘制走向图。');
    lines.push('');
    return lines;
  }

  const activityByCode = new Map(workflow.activities.map((item) => [item.activityCode, item]));
  const idByCode = new Map<string, string>();
  const nodeLines: string[] = [];
  // 开始节点的下游是发起节点。接口的 IsFirstActivity 实测全为 false，
  // 只能按连线拓扑识别；图中把它的类型文字显示为“发起节点”，
  // 避免出现“发起节点 / 经办节点”这种看起来重复的标签。
  const firstActivityCodes = findFirstActivityCodes(workflow);

  // 节点 ID 用 n0、n1 这类短标识：节点编码里可能带特殊字符，直接当 ID 会破坏语法。
  const ensureNode = (code: string): string => {
    const existing = idByCode.get(code);
    if (existing) {
      return existing;
    }
    const id = `n${idByCode.size}`;
    idByCode.set(code, id);

    const activity = activityByCode.get(code);
    const name = activity?.displayName || code || '未命名节点';
    // 发起节点单独用“发起节点”作为类型文字：设计器里的经办节点（FillSheet）
    // 既包含发起节点也包含中途手工节点，直接用“经办节点”会和节点名重复。
    const kindText = !activity
      ? ''
      : (firstActivityCodes.has(activity.activityCode) ? '发起节点' : ACTIVITY_KIND_LABELS[activity.kind]);
    // 节点内带上节点编码，让流程图与「节点一览」能精确对应：
    // 重名节点（实测有 3 个都叫“审批节点”）在图中完全同形，只有编码能区分；
    // 读文档的 AI 也需要编码才能在两张表之间建立映射，不必靠名称猜。
    const labelParts: string[] = [name];
    if (activity && activity.activityCode && activity.activityCode !== name) {
      labelParts.push(activity.activityCode);
    }
    // 类型文字与名称同名时只显示一次，避免“开始/开始”这类重复。
    if (kindText && kindText !== name) {
      labelParts.push(kindText);
    }
    const label = labelParts.map(escapeMermaidLabel).join('<br/>');
    const shape = (activity ? MERMAID_NODE_SHAPES[activity.kind] : MERMAID_NODE_SHAPES.fill)(label);
    nodeLines.push(`    ${id}${shape}`);
    return id;
  };

  const edgeLines: string[] = [];
  let hasElseBranch = false;
  for (const rule of workflow.rules) {
    // 指向不存在节点的连线也要画出来，用原始编码当节点名，暴露数据问题而不是静默丢弃。
    const from = ensureNode(rule.preActivityCode);
    const to = ensureNode(rule.postActivityCode);
    const edgeLabel = formatMermaidEdgeLabel(rule);

    // 氚云设计器里带条件的流转线（自定义条件与 else 条件）都画虚线，
    // 这里保持一致的视觉约定：无条件实线、有条件虚线。
    if (rule.isElseBranch) {
      hasElseBranch = true;
    }
    if (rule.isConditional) {
      edgeLines.push(`    ${from} -.->${edgeLabel ? `|"${edgeLabel}"|` : ''} ${to}`);
      continue;
    }
    edgeLines.push(`    ${from} -->${edgeLabel ? `|"${edgeLabel}"|` : ''} ${to}`);
  }

  lines.push('```mermaid');
  lines.push('flowchart TD');
  lines.push(...nodeLines);
  lines.push(...edgeLines);
  lines.push('```');
  lines.push('');
  lines.push('> 图中方框为经办节点、菱形为审批节点、圆角为开始、六边形为结束、双框为子流程、斜角为抄送、旗形为汇合点；实线为无条件流转，虚线为带条件的流转。节点内依次为名称、节点编码、节点类型，编码与「节点一览」一一对应。');
  if (hasElseBranch) {
    lines.push('>');
    lines.push('> else 分支表示“不满足同级其它条件时进入”，不是排他。');
  }
  lines.push('');

  return lines;
}

/**
 * 生成表单对应的 workflow.md 内容。
 * @param workflow 表单流程配置
 * @param labels 字段/表单名称索引，用于解析子流程目标表单名称
 */
export function buildWorkflowMarkdown(workflow: FormWorkflow, labels?: FieldLabelIndex): string {
  if (!workflow.activities || workflow.activities.length === 0) {
    return '未开启\n';
  }

  const lines: string[] = [];
  lines.push(`# 流程设计：${workflow.formName || '未命名表单'}`);
  lines.push('');
  lines.push(`> 表单编码：\`${workflow.schemaCode}\`　流程版本：${workflow.workflowVersion || '-'}　节点数量：${workflow.activities.length}`);
  lines.push('');
  lines.push('阅读约定：');
  lines.push('');
  lines.push('- 本文档由插件从氚云流程设计接口同步生成，包含“流程走向”流程图与“节点一览”表格两部分。');
  lines.push('- “流程走向”用 Mermaid 流程图表达流程结构，节点形状区分类型，节点内依次为名称、节点编码、节点类型，连线标签是分支名称与流转条件。');
  lines.push('- 节点类型分为：开始、结束、经办节点（发起/手工节点）、审批节点、抄送节点、汇合点、子流程。');
  lines.push('- 参与人按设计器“审批人”配置类型呈现：部门、人员、角色、人员部门控件（表单字段）以及通过函数查找（经理函数 / 逐层经理函数 / 角色查找函数）。');
  lines.push('- 参与人表达式用 `+` 连接表示同时生效，例如 `u(uuid)` 为指定人员、`{F0000001}` 为表单字段、`MANAGEROF(...)` 为经理函数。');
  lines.push('- 连线实线为无条件流转，虚线为带条件的流转；“使用 else 条件”表示不满足同级其它条件时进入，不是排他。');
  lines.push('- 开始节点的下游节点为发起节点，名称后标注“（发起节点）”，名称本身保留设计器里的原始命名。');
  lines.push('- “节点一览”补充图中看不到的配置：节点编码、参与人、操作，以及节点流转规则（有 N 人提交或同意时进入下一节点、有 N 人不同意时的去向；纯数字表示按人数，带 % 表示按百分比，同一节点的同意与不同意可以分别采用不同方式）、通知发起人、处理时限。');
  lines.push('- 子流程节点会标明所调用的目标流程表单，以及“子流程发起后立即继续”还是“子流程结束后才继续”。');
  lines.push('- 字段名称取自本地 `fields.md`；如果显示为纯编码，请先对本应用执行一次“同步表单设计”。');
  lines.push('');
  lines.push('> 本文件由同步命令生成，手工修改会在下次同步时被整份覆盖；需要保留改动请另存副本或使用 Git 分支。');
  lines.push('');

  // 流程图是主线，节点一览只补充图中看不到的配置（节点编码、参与人、操作、出口与通知）。
  // 流程概览、节点详情、流转条件与分支、连线清单的内容均已包含在这两节里，
  // 继续输出只会重复同样信息并拉长篇幅，因此不再生成。
  lines.push(...renderFlowChart(workflow));
  lines.push(...renderNodeTable(workflow, labels));

  return lines.join('\n');
}

/**
 * 为没有流程设计的表单生成内容。
 */
export function buildEmptyWorkflowMarkdown(formName: string, schemaCode: string): string {
  return buildWorkflowMarkdown({
    schemaCode,
    formName,
    workflowName: formName || schemaCode,
    workflowVersion: 0,
    description: '',
    startActivityCode: '',
    endActivityCode: '',
    activities: [],
    rules: []
  });
}
