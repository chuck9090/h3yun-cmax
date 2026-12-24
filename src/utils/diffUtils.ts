import * as crypto from 'crypto';

/**
 * 计算字符串的 MD5 哈希值
 * @param content 字符串内容
 * @returns MD5 哈希值
 */
export function calculateMD5(content: string): string {
  return crypto.createHash('md5').update(content, 'utf-8').digest('hex');
}

/**
 * 统一换行符,避免本地 CRLF 与远程 LF 被误判为代码改动
 */
function normalizeNewlines(content: string): string {
  return content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

/**
 * 比较两个字符串是否相同
 * @param content1 第一个字符串
 * @param content2 第二个字符串
 * @returns 是否相同
 */
export function isContentDifferent(content1: string, content2: string): boolean {
  // 统一换行符并去除首尾空白后比较
  const normalized1 = normalizeNewlines(content1).trim();
  const normalized2 = normalizeNewlines(content2).trim();

  return normalized1 !== normalized2;
}

/**
 * 比较两个文件的差异
 * @param localContent 本地文件内容
 * @param remoteContent 远程文件内容
 * @returns 是否有差异
 */
export function hasFileConflict(localContent: string, remoteContent: string): boolean {
  return isContentDifferent(localContent, remoteContent);
}

/**
 * 计算两个数组的 LCS（最长公共子序列）长度。
 * 只保留上一行和当前行,内存占用与较短数组的长度成正比。
 */
function computeLcsLength(a: string[], b: string[]): number {
  const rowLength = b.length;
  let previous = new Array<number>(rowLength + 1).fill(0);
  let current = new Array<number>(rowLength + 1).fill(0);

  for (let i = 1; i <= a.length; i++) {
    current[0] = 0;
    for (let j = 1; j <= rowLength; j++) {
      if (a[i - 1] === b[j - 1]) {
        current[j] = previous[j - 1] + 1;
      } else {
        current[j] = Math.max(previous[j], current[j - 1]);
      }
    }

    const swap = previous;
    previous = current;
    current = swap;
  }

  return previous[rowLength];
}

/**
 * 允许建立 LCS 表的最大格子数。
 * 超过后改用行频次估算,避免几千行的代码文件把内存和 CPU 拖垮。
 */
const MAX_DP_CELLS = 4_000_000;

/**
 * 大文件兜底:按行出现次数配对估算新增/删除行数。
 * 结果不是严格 LCS,但足以反映改动规模,时间和内存都是线性的。
 */
function estimateDiffCounts(
  localLines: string[],
  remoteLines: string[]
): { added: number; removed: number } {
  const counter = new Map<string, number>();
  for (const line of localLines) {
    counter.set(line, (counter.get(line) ?? 0) + 1);
  }

  let matched = 0;
  for (const line of remoteLines) {
    const remaining = counter.get(line) ?? 0;
    if (remaining > 0) {
      counter.set(line, remaining - 1);
      matched++;
    }
  }

  return {
    added: remoteLines.length - matched,
    removed: localLines.length - matched
  };
}

/**
 * 基于 LCS 计算实际的新增行数和删除行数
 * @param localLines 本地行数组
 * @param remoteLines 远程行数组
 * @returns { added: 远程新增行数, removed: 本地删除行数 }
 */
function diffLines(localLines: string[], remoteLines: string[]): { added: number; removed: number } {
  // 先掐掉公共前缀和后缀。真实改动通常只集中在少数几行,
  // 这一步能把绝大多数文件压到很小的规模,避免为整份相同代码建表。
  let head = 0;
  while (
    head < localLines.length &&
    head < remoteLines.length &&
    localLines[head] === remoteLines[head]
  ) {
    head++;
  }

  let localTail = localLines.length;
  let remoteTail = remoteLines.length;
  while (
    localTail > head &&
    remoteTail > head &&
    localLines[localTail - 1] === remoteLines[remoteTail - 1]
  ) {
    localTail--;
    remoteTail--;
  }

  const localMiddle = localLines.slice(head, localTail);
  const remoteMiddle = remoteLines.slice(head, remoteTail);

  if (localMiddle.length === 0 || remoteMiddle.length === 0) {
    return { added: remoteMiddle.length, removed: localMiddle.length };
  }

  if (localMiddle.length * remoteMiddle.length > MAX_DP_CELLS) {
    return estimateDiffCounts(localMiddle, remoteMiddle);
  }

  const lcsLength = computeLcsLength(localMiddle, remoteMiddle);

  return {
    added: remoteMiddle.length - lcsLength,
    removed: localMiddle.length - lcsLength
  };
}

/**
 * 生成差异报告
 * @param localContent 本地内容
 * @param remoteContent 远程内容
 * @param filename 文件名
 * @returns 差异报告
 */
export function generateDiffReport(
  localContent: string,
  remoteContent: string,
  filename: string
): DiffReport {
  const localLines = normalizeNewlines(localContent).split('\n');
  const remoteLines = normalizeNewlines(remoteContent).split('\n');

  const { added, removed } = diffLines(localLines, remoteLines);

  return {
    filename,
    hasConflict: hasFileConflict(localContent, remoteContent),
    localSize: localContent.length,
    remoteSize: remoteContent.length,
    localLines: localLines.length,
    remoteLines: remoteLines.length,
    addedLines: added,
    removedLines: removed,
    localMD5: calculateMD5(localContent),
    remoteMD5: calculateMD5(remoteContent)
  };
}

/**
 * 差异报告
 */
export interface DiffReport {
  filename: string;
  hasConflict: boolean;
  localSize: number;
  remoteSize: number;
  localLines: number;
  remoteLines: number;
  addedLines: number;
  removedLines: number;
  localMD5: string;
  remoteMD5: string;
}
