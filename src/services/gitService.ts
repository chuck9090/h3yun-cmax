import { execFile } from 'child_process';
import { promisify } from 'util';
import * as fs from 'fs';
import * as path from 'path';

const execFileAsync = promisify(execFile);

/**
 * Git 操作服务类
 */
export class GitService {
  /**
   * 判断目标目录是否已经是 Git 仓库根目录。
   * @returns 'own' 自身是仓库根；'parent' 位于其他仓库内；'none' 不在任何仓库内。
   */
  async getRepositoryState(repositoryPath: string): Promise<'own' | 'parent' | 'none'> {
    try {
      const { stdout } = await execFileAsync('git', ['rev-parse', '--show-toplevel'], {
        cwd: repositoryPath,
        maxBuffer: 1024 * 1024
      });
      const topLevel = stdout.trim();
      const isOwn = this.normalizePathForCompare(topLevel) === this.normalizePathForCompare(repositoryPath);
      if (!isOwn) {
        console.warn(`Git 仓库根与目标目录不一致: toplevel=${topLevel}, repositoryPath=${repositoryPath}`);
      }
      return isOwn ? 'own' : 'parent';
    } catch {
      return 'none';
    }
  }

  /**
   * 规范化用于比较的本地路径：展开符号链接/8.3 短路径，Windows 下忽略大小写。
   * git 返回的仓库根路径可能使用与 VS Code 工作区不同的大小写、盘符或斜杠形式。
   */
  private normalizePathForCompare(targetPath: string): string {
    let resolved = path.resolve(targetPath);
    try {
      resolved = fs.realpathSync.native(resolved);
    } catch {
      // 路径不存在时使用 resolve 结果。
    }
    // Windows 与 macOS 默认文件系统不区分大小写，比较时统一小写。
    return process.platform === 'win32' || process.platform === 'darwin'
      ? resolved.toLowerCase()
      : resolved;
  }

  async hasRepository(repositoryPath: string): Promise<boolean> {
    return (await this.getRepositoryState(repositoryPath)) === 'own';
  }

  /**
   * 检测本机是否安装并可直接调用 Git 命令。
   * 未安装 Git 时构建不应再弹出提交确认，避免用户点了提交才看到失败。
   */
  async isGitAvailable(): Promise<boolean> {
    try {
      await execFileAsync('git', ['--version'], { maxBuffer: 1024 * 1024 });
      return true;
    } catch {
      return false;
    }
  }

  private getRelativePath(repositoryPath: string, targetFolderPath?: string): string {
    const target = targetFolderPath
      ? path.relative(repositoryPath, targetFolderPath) || '.'
      : '.';
    return target.replace(/\\/g, '/');
  }

  private async ensureNoUnrelatedStagedChanges(
    repositoryPath: string,
    targetFolderPath?: string
  ): Promise<void> {
    const target = this.getRelativePath(repositoryPath, targetFolderPath);
    const allowedPaths = target === '.'
      ? new Set(['.gitignore', 'cmax.json', 'README.md'])
      : new Set([target, '.gitignore', 'cmax.json', 'README.md']);
    const { stdout } = await execFileAsync(
      'git',
      ['diff', '--cached', '--name-only'],
      { cwd: repositoryPath, maxBuffer: 1024 * 1024 * 10 }
    );
    const unrelatedPaths = stdout
      .split(/\r?\n/)
      .map((item) => item.trim())
      .filter(Boolean)
      .filter((item) => {
        const normalized = item.replace(/\\/g, '/');
        return !Array.from(allowedPaths).some((allowed) => (
          normalized === allowed || (allowed !== '.gitignore' && normalized.startsWith(`${allowed}/`))
        ));
      });

    if (unrelatedPaths.length > 0) {
      throw new Error(
        `检测到其他路径已有暂存变更,为避免误提交已停止本次 Git 提交:\n${unrelatedPaths.join('\n')}`
      );
    }
  }

  private async runGit(args: string[], cwd: string): Promise<void> {
    try {
      await execFileAsync('git', args, {
        cwd,
        maxBuffer: 1024 * 1024 * 10
      });
    } catch (error: unknown) {
      const errorDetails = error as { stderr?: string; stdout?: string; message?: string };
      const details = [errorDetails.stderr, errorDetails.stdout, errorDetails.message]
        .filter(Boolean)
        .join('\n')
        .trim();
      throw new Error(details || `Git 命令执行失败: git ${args.join(' ')}`);
    }
  }

  /**
   * 初始化 Git 仓库并提交当前项目文件
   * @param projectFolderPath 项目文件夹路径
   * @param commitMessage 提交信息
   */
  async initAndCommit(
    repositoryPath: string,
    commitMessage: string,
    targetFolderPath?: string
  ): Promise<void> {
    const repositoryState = await this.getRepositoryState(repositoryPath);
    // 位于其他 Git 仓库内时不要 git init 出嵌套仓库。
    if (repositoryState === 'parent') {
      throw new Error(
        '“氚云代码”目录位于其他 Git 仓库内，为避免产生嵌套仓库已跳过提交。\n'
        + '请把“氚云代码”目录单独作为一个仓库，或在该上级仓库中手动提交。'
      );
    }
    if (repositoryState === 'none') {
      await this.runGit(['init'], repositoryPath);
    }
    await this.ensureNoUnrelatedStagedChanges(repositoryPath, targetFolderPath);
    const target = this.getRelativePath(repositoryPath, targetFolderPath);
    const candidatePaths = target === '.'
      ? ['.gitignore', '.']
      : ['.gitignore', 'cmax.json', 'README.md', target];
    // README.md 等文件由插件生成,写入失败时不应阻塞 Git 提交。
    const addPaths = candidatePaths.filter((item) => (
      item === '.' || fs.existsSync(path.join(repositoryPath, item))
    ));
    await this.runGit(['add', '--', ...addPaths], repositoryPath);
    await this.runGit(['commit', '-m', commitMessage], repositoryPath);
  }

  /**
   * 初始化 Git 仓库并提交指定路径（可以是多个应用目录）。
   *
   * 与 initAndCommit 的区别是接受多个目标目录,用于“从氚云构建”一次勾选多个应用的场景。
   * 只提交本次构建的应用目录（以及根目录 .gitignore、cmax.json、README.md），
   * 暂存区里其他应用或文件不会被连带提交。
   * @param repositoryPath 仓库根目录
   * @param commitMessage 提交信息
   * @param targetFolderPaths 本次要提交的应用目录
   * @returns 是否实际产生了新的提交；本次路径没有变更时返回 false（不视为失败）
   */
  async commitPaths(
    repositoryPath: string,
    commitMessage: string,
    targetFolderPaths: string[]
  ): Promise<boolean> {
    const repositoryState = await this.getRepositoryState(repositoryPath);
    // 目录位于其他 Git 仓库内时不要凭空 git init 出嵌套仓库,直接提示用户。
    if (repositoryState === 'parent') {
      throw new Error(
        '“氚云代码”目录位于其他 Git 仓库内，为避免产生嵌套仓库已跳过提交。\n'
        + '请把“氚云代码”目录单独作为一个仓库，或在该上级仓库中手动提交。'
      );
    }
    if (repositoryState === 'none') {
      await this.runGit(['init'], repositoryPath);
    }

    const targets = targetFolderPaths
      .map((folderPath) => this.getRelativePath(repositoryPath, folderPath))
      .filter((target) => target && target !== '.');
    const allowedPaths = new Set([
      '.gitignore',
      'cmax.json',
      'README.md',
      ...targets
    ]);

    // README.md 等文件由插件生成,写入失败时不应阻塞 Git 提交。
    const addPaths = Array.from(allowedPaths).filter((item) => (
      item !== '.' && fs.existsSync(path.join(repositoryPath, item))
    ));
    if (addPaths.length === 0) {
      return false;
    }
    await this.runGit(['add', '--', ...addPaths], repositoryPath);

    // 以实际暂存的变更文件作为提交范围：空应用目录不会进入索引，直接传给 git commit 会因 pathspec 不存在导致整次提交失败。
    const changedPaths = await this.getStagedChangedPaths(repositoryPath, addPaths);
    if (changedPaths.length === 0) {
      return false;
    }

    // 限定提交本次构建相关的路径：暂存区里其他应用或文件即使已暂存，也不会被一并提交。
    await this.runGit(['commit', '-m', commitMessage, '--', ...changedPaths], repositoryPath);
    return true;
  }

  /**
   * 获取指定路径在暂存区中的实际变更文件列表。
   * 使用 -z 以 NUL 分隔，避免中文、空格等文件名被转义或拆分；
   * 没有变更时返回空数组，空目录不会出现在结果中。
   */
  private async getStagedChangedPaths(repositoryPath: string, paths: string[]): Promise<string[]> {
    const { stdout } = await execFileAsync(
      'git',
      ['diff', '--cached', '--name-only', '-z', '--', ...paths],
      { cwd: repositoryPath, maxBuffer: 1024 * 1024 * 10 }
    );
    return stdout.split('\0').filter((item) => item.length > 0);
  }

  /**
   * 只检查当前应用目录是否存在代码变更。
   * 根目录 cmax.json 的变化不触发提交询问。
   */
  async hasApplicationChanges(
    repositoryPath: string,
    targetFolderPath?: string
  ): Promise<boolean> {
    const target = this.getRelativePath(repositoryPath, targetFolderPath);
    try {
      const { stdout } = await execFileAsync(
        'git',
        ['status', '--porcelain', '--untracked-files=all', '--', target],
        { cwd: repositoryPath, maxBuffer: 1024 * 1024 * 10 }
      );
      return stdout.trim().length > 0;
    } catch {
      // 尚未初始化 Git 时仍提示用户，以便保留首次提交能力。
      return true;
    }
  }
}

// 导出单例实例
export const gitService = new GitService();
