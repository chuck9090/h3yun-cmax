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
      return path.resolve(stdout.trim()) === path.resolve(repositoryPath) ? 'own' : 'parent';
    } catch {
      return 'none';
    }
  }

  async hasRepository(repositoryPath: string): Promise<boolean> {
    return (await this.getRepositoryState(repositoryPath)) === 'own';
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
   * 根目录的 .gitignore、cmax.json、README.md 会一并纳入,但不暂存其他应用目录。
   * @param repositoryPath 仓库根目录
   * @param commitMessage 提交信息
   * @param targetFolderPaths 本次要提交的应用目录
   */
  async commitPaths(
    repositoryPath: string,
    commitMessage: string,
    targetFolderPaths: string[]
  ): Promise<void> {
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
        `检测到其他路径已有暂存变更,为避免误提交已停止本次 Git 提交:\n${unrelatedPaths.join('\n')}\n`
        + '可先执行 git restore --staged <路径> 取消暂存后重试。'
      );
    }

    // README.md 等文件由插件生成,写入失败时不应阻塞 Git 提交。
    const addPaths = Array.from(allowedPaths).filter((item) => (
      item !== '.' && fs.existsSync(path.join(repositoryPath, item))
    ));
    if (addPaths.length === 0) {
      return;
    }
    await this.runGit(['add', '--', ...addPaths], repositoryPath);
    await this.runGit(['commit', '-m', commitMessage], repositoryPath);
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
