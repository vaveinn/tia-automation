import { execFileSync, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { BridgeClient } from './bridge';
import { CompileResult, applyCompileResult } from './diagnostics';
import { appendAudit, readAudit, verifyAudit } from './audit';
import { AnalysisFinding } from './analysis/semantic';
import { analyzeWorkspace } from './analysis/semantic';
import { buildDbLayout, DbLayoutResult } from './analysis/dbLayout';
import { compareBlockFiles } from './analysis/diff';
import { buildWorkspaceIndex } from './analysis/index';
import { describeLadBlock, describeLadNetwork } from './analysis/ladText';
import { ReportPanel } from './analysis/panel';
import {
  reportAudit,
  reportBlockDiff,
  reportDbLayout,
  reportIoList,
  reportLadText,
  reportPreflight,
  reportReferenceAnalysis,
} from './analysis/reports';
import { analyzeLibraryCandidates, buildLibraryPackage } from './analysis/library';
import { buildIoList, selectHardware, HardwareRange, IoTag, toCsv } from './ioList';
import { ProjectObjects } from './projectObjects';
import { describePlanFile, PreflightResult, PushPlan, runPreflight } from './preflight';
import { pushWithApproval, readUnsettled, settleUnsettled } from './pushWorkflow';
import { parseBlockXml } from './simaticml/block';
import { parseSdSource } from './simaticml/sd';
import { buildZip, writeXlsx } from './xlsx';
import { blockKey, blockRelPath, kindForBlock, parseBlockFileName, readManifest, writeManifest } from './manifest';
import {
  NetworkConfigFile,
  NetworkEditAction,
  NetworkSnapshot,
  applyEditAction,
  createConfigFromSnapshot,
  diffNetworkConfig,
  digestValue,
  checkNetworkTarget,
  parseConfigText,
} from './network/config';
import { NetworkPanel } from './network/panel';
import {
  buildErrorDocument,
  buildPreviewFromDbSource,
  buildPreviewFromSd,
  buildPreviewFromSource,
  buildPreviewFromXml,
  PreviewDocument,
} from './preview/document';
import { BlockPreviewPanel, PreviewTarget } from './preview/panel';
import { Diagnostic as BlockDiagnostic } from './simaticml/model';
import { validateBlockXml } from './simaticml/validate';
import {
  ListBlocksResponse,
  RemoteBlock,
  RemoteMeta,
  exportSingleBlock,
  fetchRemoteBlock,
  pullBlocks,
  pushBlocks,
} from './sync';
import { BlockElement, TiaTreeProvider } from './tree';

type ConnectionState = 'disconnected' | 'connecting' | 'connected' | 'error';

const DEFAULT_TIA_LOCATION = 'D:\\TIAV21\\Portal V21';

let deactivateHook: (() => Promise<void>) | undefined;

const OPENNESS_ALLOW_LIST_KEY =
  'HKLM:\\SOFTWARE\\Siemens\\Automation\\Openness\\AllowList\\TiaAutomation.Bridge.exe';

function quotePowerShellText(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function buildOpennessWhitelistScript(exePath: string): string {
  return `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = ${quotePowerShellText(OPENNESS_ALLOW_LIST_KEY)}
$pathValue = ${quotePowerShellText(exePath)}
$item = Get-Item -LiteralPath $pathValue
$dateValue = $item.LastWriteTimeUtc.ToString('yyyy/MM/dd HH:mm:ss.fff', [System.Globalization.CultureInfo]::InvariantCulture)
$sha = [System.Security.Cryptography.SHA256]::Create()
$stream = [System.IO.File]::OpenRead($pathValue)
try {
  $hashValue = [Convert]::ToBase64String($sha.ComputeHash($stream))
} finally {
  $stream.Close()
  $sha.Dispose()
}
if (-not (Test-Path $root)) {
  New-Item -Path $root -Force | Out-Null
}
$entries = @(Get-ChildItem $root -ErrorAction SilentlyContinue)
foreach ($entry in $entries) {
  $props = Get-ItemProperty $entry.PSPath
  if ($props.Path -eq $pathValue -and $props.DateModified -eq $dateValue -and $props.FileHash -eq $hashValue) {
    Write-Output ('EXISTS ' + $pathValue)
    exit 0
  }
}
$max = -1
foreach ($entry in $entries) {
  $name = $entry.PSChildName
  if ($name -eq 'Entry') {
    if ($max -lt 0) { $max = 0 }
  } elseif ($name -match '^Entry \\((\\d+)\\)$') {
    $n = [int]$Matches[1]
    if ($n -gt $max) { $max = $n }
  }
}
$newName = 'Entry'
if ($max -ge 0) {
  $newName = 'Entry (' + ($max + 1) + ')'
}
$sub = Join-Path $root $newName
New-Item -Path $sub -Force | Out-Null
New-ItemProperty -Path $sub -Name Path -Value $pathValue -PropertyType String -Force | Out-Null
New-ItemProperty -Path $sub -Name DateModified -Value $dateValue -PropertyType String -Force | Out-Null
New-ItemProperty -Path $sub -Name FileHash -Value $hashValue -PropertyType String -Force | Out-Null
Write-Output ('ADDED ' + $pathValue + ' -> ' + $newName)
`;
}

function ensureOpennessWhitelist(exePath: string): { ok: boolean; message: string } {
  if (!fs.existsSync(exePath)) {
    return { ok: false, message: `文件不存在: ${exePath}` };
  }
  const encoded = Buffer.from(buildOpennessWhitelistScript(exePath), 'utf16le').toString('base64');
  try {
    const stdout = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { encoding: 'utf8', windowsHide: true, timeout: 15000 }
    );
    return { ok: true, message: (stdout || '').trim() };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

function ensureOpennessWhitelistElevated(exePath: string): { ok: boolean; message: string } {
  const initial = ensureOpennessWhitelist(exePath);
  if (initial.ok) {
    return initial;
  }
  const scriptPath = path.join(os.tmpdir(), `tia-automation-openness-${Date.now()}.ps1`);
  try {
    fs.writeFileSync(scriptPath, '\uFEFF' + buildOpennessWhitelistScript(exePath), 'utf8');
    const startProcess = `Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',${quotePowerShellText(scriptPath)})`;
    spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-EncodedCommand',
        Buffer.from(startProcess, 'utf16le').toString('base64'),
      ],
      { windowsHide: true }
    );
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  } finally {
    try {
      fs.unlinkSync(scriptPath);
    } catch {
      // Ignore temp cleanup errors.
    }
  }
  return ensureOpennessWhitelist(exePath);
}

export function activate(context: vscode.ExtensionContext): void {
  const hello = vscode.commands.registerCommand('tia-automation.hello', () => {
    vscode.window.showInformationMessage('Hello from tiaAutomation!');
  });
  context.subscriptions.push(hello);

  const output = vscode.window.createOutputChannel('TIA Automation');
  const diagnostics = vscode.languages.createDiagnosticCollection('tiaAutomation');
  const blockDiagnostics = vscode.languages.createDiagnosticCollection('tiaAutomationBlock');
  const analysisDiagnostics = vscode.languages.createDiagnosticCollection('tiaAutomationAnalysis');
  const previewPanel = new BlockPreviewPanel();
  const networkPanel = new NetworkPanel();
  const reportPanel = new ReportPanel();
  let localPreviewPath: string | undefined;
  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  const treeProvider = new TiaTreeProvider();
  const treeView = vscode.window.createTreeView('tiaAutomation.explorer', {
    treeDataProvider: treeProvider,
    showCollapseAll: true,
  });

  let state: ConnectionState = 'disconnected';
  let selectedPlc = '';
  let availablePlcs: string[] = [];
  let currentProjectPath = '';
  let remoteBlocks: RemoteMeta[] = [];
  let lastError = '';
  let bridge: BridgeClient | undefined;
  let opennessWhitelistChecked = false;
  let projectObjects: ProjectObjects | undefined;
  let networkSnapshot: NetworkSnapshot | undefined;

  const log = (line: string) => output.appendLine(line);
  const formatError = (error: unknown) => (error instanceof Error ? error.message : String(error));

  const updateStatusBar = () => {
    switch (state) {
      case 'connected':
        statusBar.text = `$(check) TIA: 已连接 · ${selectedPlc}`;
        statusBar.tooltip = '点击打开操作菜单（拉取 / 推送 / 同步并编译 / 切换 PLC / 断开）';
        statusBar.command = 'tia-automation.statusBarClick';
        break;
      case 'connecting':
        statusBar.text = '$(sync~spin) TIA: 连接中…';
        statusBar.tooltip = '正在打开 TIA Portal 项目（首次启动可能需要一分钟）';
        statusBar.command = 'tia-automation.statusBarClick';
        break;
      case 'error':
        statusBar.text = '$(error) TIA: 连接失败';
        statusBar.tooltip = `${lastError}\n点击重试连接`;
        statusBar.command = 'tia-automation.connect';
        break;
      default:
        statusBar.text = '$(plug) TIA: 未连接';
        statusBar.tooltip = '点击连接 TIA Portal 项目';
        statusBar.command = 'tia-automation.connect';
        break;
    }
    statusBar.show();
    void vscode.commands.executeCommand('setContext', 'tiaAutomation.state', state);
  };

  const getBridge = (): BridgeClient => {
    if (!bridge) {
      const config = vscode.workspace.getConfiguration('tiaAutomation');
      const tiaLocation = config.get<string>('tiaPortalLocation') || DEFAULT_TIA_LOCATION;
      const exePath = path.join(context.extensionPath, 'bin', 'TiaAutomation.Bridge.exe');
      if (!opennessWhitelistChecked) {
        opennessWhitelistChecked = true;
        const result = ensureOpennessWhitelist(exePath);
        log(
          result.ok
            ? `[openness] ${result.message}`
            : `[openness] 未能自动写入 Openness 白名单（TIA 可能仍会弹出访问确认）: ${result.message}`
        );
      }
      bridge = new BridgeClient(exePath, tiaLocation, output, (message) => {
        if (state === 'connected' || state === 'connecting') {
          const wasConnected = state === 'connected';
          state = 'error';
          lastError = message;
          selectedPlc = '';
          availablePlcs = [];
          remoteBlocks = [];
          updateStatusBar();
          updateTree();
          if (wasConnected && previewPanel.currentTarget?.kind === 'remote') {
            void previewPanel.setNotice('已断开连接，内容可能过期');
          }
        }
      });
    }
    return bridge;
  };

  treeProvider.setDetailLoader(async (request) => {
    if (state !== 'connected') {
      throw new Error('尚未连接 TIA 项目');
    }
    const response = await getBridge().request<{ rows?: Array<Record<string, unknown>> }>('getProjectObjectDetail', {
      category: request.category,
      name: request.name,
      groupPath: request.groupPath,
      unitName: request.unitName,
      safetyUnit: request.safetyUnit ?? false,
      hmiName: request.hmiName,
      hmiKind: request.hmiKind,
    });
    return response.rows ?? [];
  });

  const updateTree = (): void => {
    if (state === 'connected') {
      const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      const manifest = root ? readManifest(root) : { projectPath: '', plc: '', blocks: {} };
      treeProvider.setData(selectedPlc, remoteBlocks, manifest, root ?? '', {
        objects: projectObjects,
        snapshot: networkSnapshot,
      });
    } else {
      treeProvider.setDisconnected();
    }
  };

  const refreshRemoteBlocks = async (): Promise<void> => {
    let catalog: ProjectObjects | undefined;
    try {
      catalog = await getBridge().request<ProjectObjects>('listProjectObjects');
    } catch (error) {
      log(`[tree] 读取工程对象目录失败，回退到程序块列表: ${formatError(error)}`);
    }
    if (catalog) {
      projectObjects = catalog;
      remoteBlocks = catalog.blocks ?? [];
      if (catalog.plc) {
        selectedPlc = catalog.plc;
      }
      try {
        networkSnapshot = await getBridge().request<NetworkSnapshot>('getNetworkConfig');
      } catch (error) {
        log(`[tree] 读取设备/子网摘要失败: ${formatError(error)}`);
      }
      log(
        `[tree] 已读取工程对象：程序块 ${remoteBlocks.length}，数据类型 ${catalog.types?.length ?? 0}，` +
          `变量表 ${catalog.tagTables?.length ?? 0}，监控表 ${catalog.watchTables?.length ?? 0}，` +
          `强制表 ${catalog.forceTables?.length ?? 0}，软件单元 ${catalog.softwareUnits?.length ?? 0}，` +
          `HMI ${catalog.hmi?.length ?? 0}，工艺对象 ${catalog.technologyObjects?.length ?? 0}`
      );
    } else {
      const response = await getBridge().request<ListBlocksResponse>('listBlocks');
      remoteBlocks = response.blocks;
      if (response.plc) {
        selectedPlc = response.plc;
      }
      log(`[tree] 已读取 ${remoteBlocks.length} 个程序块`);
    }
    updateTree();
  };

  const safeRefreshRemoteBlocks = async (): Promise<void> => {
    try {
      await refreshRemoteBlocks();
    } catch (error) {
      log(`[tree] 刷新失败: ${formatError(error)}`);
    }
  };

  const requireWorkspace = (): string | undefined => {
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder) {
      vscode.window.showErrorMessage('请先在 VS Code 中打开一个工作区文件夹');
      return undefined;
    }
    return folder.uri.fsPath;
  };

  const requireConnected = (): boolean => {
    if (state !== 'connected') {
      vscode.window.showWarningMessage('尚未连接 TIA 项目，请先点击底部状态栏连接');
      return false;
    }
    return true;
  };

  const workspaceRoot = (): string | undefined => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;

  const isInBlocksFolder = (fsPath: string): boolean => {
    const root = workspaceRoot();
    if (!root) {
      return false;
    }
    const relative = path.relative(root, fsPath);
    return relative === 'blocks' || relative.startsWith('blocks' + path.sep);
  };

  const isBlockXmlPath = (fsPath: string): boolean =>
    isInBlocksFolder(fsPath) && path.extname(fsPath).toLowerCase() === '.xml';

  const relativePathLabel = (fsPath: string): string => {
    const root = workspaceRoot();
    if (root) {
      const relative = path.relative(root, fsPath);
      if (!relative.startsWith('..') && !path.isAbsolute(relative)) {
        return relative.split(path.sep).join('/');
      }
    }
    return path.basename(fsPath);
  };

  const resolveEditorUri = (arg?: unknown): vscode.Uri | undefined => {
    if (arg && typeof arg === 'object' && 'fsPath' in arg && 'scheme' in arg) {
      return arg as vscode.Uri;
    }
    return vscode.window.activeTextEditor?.document.uri;
  };

  const applyValidationDiagnostics = (uri: vscode.Uri, items: BlockDiagnostic[]): void => {
    const converted = items.map((item) => {
      const line = Math.max(0, item.line - 1);
      const column = Math.max(0, item.column - 1);
      const diagnostic = new vscode.Diagnostic(
        new vscode.Range(line, column, line, column + 1),
        item.message,
        item.severity === 'error'
          ? vscode.DiagnosticSeverity.Error
          : vscode.DiagnosticSeverity.Warning
      );
      diagnostic.source = 'TIA Automation';
      return diagnostic;
    });
    blockDiagnostics.set(uri, converted);
  };

  const applyAnalysisFindings = (findings: AnalysisFinding[]): void => {
    const root = workspaceRoot();
    analysisDiagnostics.clear();
    if (!root) {
      return;
    }
    const grouped = new Map<string, vscode.Diagnostic[]>();
    for (const finding of findings) {
      const abs = finding.absPath ?? path.join(root, ...finding.file.split('/'));
      if (!fs.existsSync(abs)) {
        continue;
      }
      const line = Math.max(0, finding.line - 1);
      const diagnostic = new vscode.Diagnostic(
        new vscode.Range(line, 0, line, Math.max(1, finding.column)),
        `[${finding.rule}] ${finding.message}`,
        finding.severity === 'error'
          ? vscode.DiagnosticSeverity.Error
          : finding.severity === 'warning'
            ? vscode.DiagnosticSeverity.Warning
            : vscode.DiagnosticSeverity.Information
      );
      diagnostic.source = 'TIA Automation';
      const list = grouped.get(abs) ?? [];
      list.push(diagnostic);
      grouped.set(abs, list);
    }
    for (const [abs, items] of grouped) {
      analysisDiagnostics.set(vscode.Uri.file(abs), items);
    }
  };

  const refreshWorkspaceDiagnostics = (): void => {
    const root = workspaceRoot();
    if (!root) {
      return;
    }
    try {
      const index = buildWorkspaceIndex(root);
      if (index.blocks.length === 0 && index.tagTables.length === 0) {
        analysisDiagnostics.clear();
        return;
      }
      const config = vscode.workspace.getConfiguration('tiaAutomation');
      const findings = analyzeWorkspace(index, {
        semanticRules: config.get<boolean>('semanticRules', true),
        lint: true,
      });
      applyAnalysisFindings(findings);
    } catch (error) {
      log(`[analysis] 刷新离线诊断失败: ${formatError(error)}`);
    }
  };

  const validateActiveBlock = async (arg?: unknown): Promise<void> => {
    const uri = resolveEditorUri(arg);
    if (!uri || uri.scheme !== 'file') {
      vscode.window.showWarningMessage('请先打开工作区 blocks/ 下的块 XML 文件');
      return;
    }
    if (!isBlockXmlPath(uri.fsPath)) {
      vscode.window.showWarningMessage('「TIA: 校验块」仅适用于工作区 blocks/ 下的 .xml 块文件');
      return;
    }
    try {
      const activeDocument = vscode.window.activeTextEditor?.document;
      const text =
        activeDocument && activeDocument.uri.fsPath === uri.fsPath
          ? activeDocument.getText()
          : fs.readFileSync(uri.fsPath, 'utf8');
      const items = validateBlockXml(text);
      applyValidationDiagnostics(uri, items);
      const errors = items.filter((item) => item.severity === 'error').length;
      const warnings = items.length - errors;
      if (errors > 0) {
        vscode.window.showErrorMessage(`校验失败：${errors} 个错误，${warnings} 个警告（详见「问题」面板）`);
      } else if (warnings > 0) {
        vscode.window.showWarningMessage(`校验通过，但有 ${warnings} 个警告（详见「问题」面板）`);
      } else {
        vscode.window.showInformationMessage('校验通过：未发现问题');
      }
    } catch (error) {
      vscode.window.showErrorMessage(`校验块失败: ${formatError(error)}`);
    }
  };

  const renderRemoteDocument = (
    meta: RemoteMeta,
    plcName: string,
    block: RemoteBlock,
    notice: string | undefined,
    stale: boolean
  ): PreviewDocument => {
    const pathLabel = [...meta.groupPath, meta.name].join('/');
    const sourceLabel = `PLC ${plcName} · ${pathLabel}${stale ? '（上次导出，可能已过期）' : '（实时导出）'}`;
    if (block.kind === 'scl') {
      return buildPreviewFromSource(block.content ?? '', 'scl', {
        name: block.name,
        sourceLabel,
        notice,
        canRefresh: true,
      });
    }
    if (block.kind === 'sd') {
      return buildPreviewFromSd(block.content ?? '', block.resourceContent, {
        name: block.name,
        sourceLabel,
        notice,
        canRefresh: true,
      });
    }
    if (block.kind === 'db') {
      return buildPreviewFromDbSource(block.content ?? '', {
        name: block.name,
        sourceLabel,
        notice,
        canRefresh: true,
      });
    }
    return buildPreviewFromXml(block.content ?? '', {
      name: block.name,
      sourceLabel,
      notice,
      canRefresh: true,
    });
  };

  const createRemoteTarget = (meta: RemoteMeta): PreviewTarget => {
    const plcName = selectedPlc;
    let cached: RemoteBlock | undefined;
    return {
      kind: 'remote',
      build: async (notice?: string) => {
        if (notice !== undefined && cached) {
          return renderRemoteDocument(meta, plcName, cached, notice, true);
        }
        const block = await fetchRemoteBlock(getBridge(), meta.name, meta.groupPath);
        cached = block;
        return renderRemoteDocument(meta, plcName, block, notice, false);
      },
      refresh: async () => {
        const block = await fetchRemoteBlock(getBridge(), meta.name, meta.groupPath);
        cached = block;
        return renderRemoteDocument(meta, plcName, block, undefined, false);
      },
    };
  };

  const openRemotePreview = async (meta: RemoteMeta, allowCompileRetry: boolean): Promise<void> => {
    const target = createRemoteTarget(meta);
    try {
      output.show(true);
      log(`[browse] 实时导出块 ${meta.name}…`);
      const document = await target.build();
      localPreviewPath = undefined;
      previewPanel.show(target, document);
      log(`[browse] 已渲染块 ${meta.name}`);
    } catch (error) {
      const message = formatError(error);
      log(`[browse] 浏览块 ${meta.name} 失败: ${message}`);
      const sourceLabel = `PLC ${selectedPlc} · ${[...meta.groupPath, meta.name].join('/')}`;
      localPreviewPath = undefined;
      previewPanel.show(
        target,
        buildErrorDocument(meta.name, `浏览块失败：${message}`, { sourceLabel, canRefresh: true })
      );
      if (allowCompileRetry) {
        const choice = await vscode.window.showErrorMessage(
          `浏览块 ${meta.name} 失败: ${message}`,
          '编译后重试'
        );
        if (choice === '编译后重试') {
          const compiled = await compile();
          if (compiled && state === 'connected') {
            await openRemotePreview(meta, false);
          }
        }
      } else {
        vscode.window.showErrorMessage(`浏览块 ${meta.name} 失败: ${message}`);
      }
    }
  };

  const browseBlock = async (element?: BlockElement): Promise<void> => {
    if (!element || element.type !== 'block') {
      return;
    }
    if (!requireConnected()) {
      return;
    }
    await openRemotePreview(element.meta, true);
  };

  const buildLocalDocument = (fsPath: string, notice?: string): PreviewDocument => {
    const text = fs.readFileSync(fsPath, 'utf8');
    const ext = path.extname(fsPath).toLowerCase();
    const parsedName = parseBlockFileName(path.basename(fsPath));
    const name = parsedName ? parsedName.name : path.basename(fsPath, ext);
    const sourceLabel = relativePathLabel(fsPath);
    if (ext === '.scl') {
      return buildPreviewFromSource(text, 'scl', { name, sourceLabel, notice });
    }
    if (ext === '.db') {
      return buildPreviewFromDbSource(text, { name, sourceLabel, notice });
    }
    if (ext === '.s7dcl') {
      const resPath = fsPath.slice(0, -'.s7dcl'.length) + '.s7res';
      const resourceText = fs.existsSync(resPath) ? fs.readFileSync(resPath, 'utf8') : undefined;
      return buildPreviewFromSd(text, resourceText, { name, sourceLabel, notice });
    }
    return buildPreviewFromXml(text, { name, sourceLabel, notice });
  };

  const showLocalPreview = async (fsPath: string): Promise<void> => {
    try {
      const target: PreviewTarget = {
        kind: 'local',
        build: (notice?: string) => buildLocalDocument(fsPath, notice),
      };
      const document = await target.build();
      localPreviewPath = fsPath;
      previewPanel.show(target, document);
    } catch (error) {
      const message = formatError(error);
      log(`[browse] 打开本地块失败 ${fsPath}: ${message}`);
      vscode.window.showErrorMessage(`浏览块失败: ${message}`);
    }
  };

  const browseBlockFile = async (arg?: unknown): Promise<void> => {
    const uri = resolveEditorUri(arg);
    if (!uri || uri.scheme !== 'file') {
      vscode.window.showWarningMessage('请先打开工作区 blocks/ 下的块文件');
      return;
    }
    const fsPath = uri.fsPath;
    if (!isInBlocksFolder(fsPath)) {
      vscode.window.showWarningMessage('「浏览块」仅适用于工作区 blocks/ 目录下的块文件');
      return;
    }
    const ext = path.extname(fsPath).toLowerCase();
    if (ext !== '.xml' && ext !== '.scl' && ext !== '.db' && ext !== '.s7dcl') {
      vscode.window.showWarningMessage('仅支持浏览 .xml / .scl / .db / .s7dcl 块文件');
      return;
    }
    await showLocalPreview(fsPath);
  };

  const findLocalBlockFile = (root: string, name: string): string | undefined => {
    const wanted = name.toLowerCase();
    const manifest = readManifest(root);
    for (const entry of Object.values(manifest.blocks)) {
      if (entry.name.toLowerCase() === wanted) {
        const candidate = path.join(root, ...blockRelPath(entry.groupPath, entry.name, entry.kind).split('/'));
        if (fs.existsSync(candidate)) {
          return candidate;
        }
      }
    }
    const blocksDir = path.join(root, 'blocks');
    if (!fs.existsSync(blocksDir)) {
      return undefined;
    }
    const walk = (dir: string, depth: number): string | undefined => {
      if (depth > 8) {
        return undefined;
      }
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          const found = walk(full, depth + 1);
          if (found) {
            return found;
          }
        } else if (/\.(xml|scl|db|s7dcl)$/i.test(entry.name)) {
          const parsedName = parseBlockFileName(entry.name);
          const fileBlockName = parsedName ? parsedName.name : path.basename(entry.name, path.extname(entry.name));
          if (fileBlockName.toLowerCase() === wanted) {
            return full;
          }
        }
      }
      return undefined;
    };
    return walk(blocksDir, 0);
  };

  const openBlockByName = async (name: string): Promise<void> => {
    const targetName = name.trim();
    if (!targetName) {
      return;
    }
    if (state === 'connected') {
      const meta = remoteBlocks.find((item) => item.name.toLowerCase() === targetName.toLowerCase());
      if (meta) {
        await openRemotePreview(meta, true);
        return;
      }
    }
    const root = workspaceRoot();
    const local = root ? findLocalBlockFile(root, targetName) : undefined;
    if (local) {
      await showLocalPreview(local);
      return;
    }
    vscode.window.showInformationMessage(`未在当前项目或工作区找到块 ${targetName}`);
  };
  previewPanel.onOpenBlock = openBlockByName;

  const connect = async (): Promise<void> => {
    if (state === 'connecting' || state === 'connected') {
      return;
    }

    state = 'connecting';
    lastError = '';
    updateStatusBar();

    try {
      const client = getBridge();
      const processes = await client.request<Array<{ id: number; projectPath?: string }>>('listProcesses');
      if (!processes.length) throw new Error('请先打开博途工程');
      const process = processes.length === 1 ? processes[0] : (await vscode.window.showQuickPick(
        processes.map(p => ({ label: p.projectPath || '未显示工程路径', description: 'PID ' + p.id, process: p })),
        { placeHolder: '选择博途实例' }
      ))?.process;
      if (!process) return await disconnect();
      const projects = await client.request<string[]>('attach', { processId: process.id });
      if (!projects.length) throw new Error('所选博途实例没有打开工程');
      const projectPath = projects.length === 1 ? projects[0] : await vscode.window.showQuickPick(projects, { placeHolder: '选择工程' });
      if (!projectPath) return await disconnect();
      const result = await client.request<{
        projectPath: string;
        plcs: string[];
        selectedPlc: string;
      }>('connect', { projectPath });

      availablePlcs = result.plcs;
      if (result.plcs.length > 1) {
        const plc = await vscode.window.showQuickPick(result.plcs, { placeHolder: '选择 PLC' });
        if (!plc) return await disconnect();
        await client.request('selectPlc', { plcName: plc });
        result.selectedPlc = plc;
      }
      selectedPlc = result.selectedPlc;
      currentProjectPath = result.projectPath;

      const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      if (root) {
        const manifest = readManifest(root);
        if ((manifest.projectPath && manifest.projectPath !== result.projectPath) ||
            (manifest.plc && manifest.plc !== selectedPlc)) {
          manifest.blocks = {};
        }
        manifest.projectPath = result.projectPath;
        manifest.plc = selectedPlc;
        writeManifest(root, manifest);
      }

      const listResponse = await getBridge().request<ListBlocksResponse>('listBlocks');
      remoteBlocks = listResponse.blocks;
      if (listResponse.plc) {
        selectedPlc = listResponse.plc;
      }

      state = 'connected';
      updateStatusBar();
      await safeRefreshRemoteBlocks();
      if (selectedPlc && result.selectedPlc && selectedPlc !== result.selectedPlc) {
        log(`[connect] 当前 PLC: ${selectedPlc}`);
      }
      updateTree();
      refreshWorkspaceDiagnostics();
      output.show(true);
      log(`[connect] 已连接已打开的博途项目: ${result.projectPath}，PLC: ${selectedPlc}，已读取 ${remoteBlocks.length} 个程序块`);
      vscode.window.showInformationMessage(
        `已连接博途项目，PLC: ${selectedPlc}（${remoteBlocks.length} 个程序块）`
      );
    } catch (error) {
      bridge?.stop();
      state = 'error';
      lastError = formatError(error);
      remoteBlocks = [];
      updateStatusBar();
      updateTree();
      log(`[connect] 失败: ${lastError}`);
      vscode.window.showErrorMessage(`连接 TIA 项目失败: ${lastError}`);
    }
  };

  const disconnect = async (): Promise<void> => {
    if (state === 'disconnected') {
      return;
    }
    try {
      if (bridge?.isRunning()) {
        await bridge.request('disconnect');
      }
    } catch (error) {
      log(`[disconnect] ${formatError(error)}`);
    }
    bridge?.stop();
    state = 'disconnected';
    selectedPlc = '';
    availablePlcs = [];
    remoteBlocks = [];
    projectObjects = undefined;
    networkSnapshot = undefined;
    lastError = '';
    diagnostics.clear();
    updateStatusBar();
    updateTree();
    log('[disconnect] 已断开连接');
    if (previewPanel.currentTarget?.kind === 'remote') {
      void previewPanel.setNotice('已断开连接，内容可能过期');
    }
  };

  const selectPlc = async (): Promise<void> => {
    if (!requireConnected()) {
      return;
    }
    if (availablePlcs.length <= 1) {
      vscode.window.showInformationMessage('当前项目只有一个 PLC');
      return;
    }
    const picked = await vscode.window.showQuickPick(
      availablePlcs.map((name) => ({ label: name, picked: name === selectedPlc })),
      { placeHolder: '选择要绑定的 PLC' }
    );
    if (!picked || picked.label === selectedPlc) {
      return;
    }
    try {
      await getBridge().request('selectPlc', { plcName: picked.label });
      selectedPlc = picked.label;
      updateStatusBar();
      const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      if (root) {
        const manifest = readManifest(root);
        manifest.plc = selectedPlc;
        manifest.blocks = {};
        writeManifest(root, manifest);
      }
      await refreshRemoteBlocks();
      vscode.window.showInformationMessage(`已切换到 PLC: ${selectedPlc}`);
    } catch (error) {
      vscode.window.showErrorMessage(`切换 PLC 失败: ${formatError(error)}`);
    }
  };

  const pull = async (): Promise<boolean> => {
    const root = requireWorkspace();
    if (!root || !requireConnected()) {
      return false;
    }
    try {
      output.show(true);
      log('[pull] 开始拉取…');
      const manifest = readManifest(root);
      manifest.projectPath = currentProjectPath;
      manifest.plc = selectedPlc;
      const summary = await pullBlocks(getBridge(), root, manifest, log);
      const message =
        `拉取完成：写入 ${summary.written}，未变化 ${summary.unchanged}，` +
        `冲突 ${summary.conflicts.length}，跳过 ${summary.skipped.length}`;
      log(`[pull] ${message}`);
      summary.conflicts.forEach((item) => log(`[pull] 冲突: ${item}`));
      summary.skipped.forEach((item) => log(`[pull] 跳过: ${item}`));
      updateTree();

      if (summary.skipped.length > 0) {
        void vscode.window
          .showWarningMessage(`${message}（详情见输出面板）`, '编译后重新拉取')
          .then(async (choice) => {
            if (choice === '编译后重新拉取') {
              const compiled = await compile();
              if (compiled && state === 'connected') {
                await pull();
              }
            }
          });
      } else if (summary.conflicts.length > 0) {
        vscode.window.showWarningMessage(`${message}（详情见输出面板）`);
      } else {
        vscode.window.showInformationMessage(message);
      }
      return true;
    } catch (error) {
      log(`[pull] 失败: ${formatError(error)}`);
      vscode.window.showErrorMessage(`拉取失败: ${formatError(error)}`);
      return false;
    }
  };

  const approvePushPlan = async (plan: PushPlan, preflight: PreflightResult): Promise<boolean> => {
    const createCount = plan.files.filter((file) => file.action === 'create').length;
    const overwriteCount = plan.files.length - createCount;
    const lines = [
      `目标项目: ${plan.projectPath || '（未知）'} · PLC: ${plan.plc || selectedPlc}`,
      `计划哈希 (planHash): ${plan.planHash}`,
      `待写入 ${plan.files.length} 个块（新建 ${createCount}，覆盖 ${overwriteCount}）：`,
      ...plan.files.slice(0, 12).map((file) => `  • ${describePlanFile(file)}`),
      plan.files.length > 12 ? `  … 其余 ${plan.files.length - 12} 个文件` : '',
      preflight.warnings > 0 ? `预检警告 ${preflight.warnings} 条（详见输出面板与问题面板）` : '',
      '批准后先复核 TIA 目标状态与本地文件哈希；不一致将返回 PLAN_STALE 并拒绝写入。',
      '写入后读回验证并保存项目；执行过程的审批、开始与结果写入哈希链审计日志。',
    ].filter((line) => line.length > 0);
    const choice = await vscode.window.showWarningMessage(
      '批准将块写入 TIA Portal？',
      { modal: true, detail: lines.join('\n') },
      '批准并推送'
    );
    return choice === '批准并推送';
  };

  const push = async (): Promise<boolean> => {
    const root = requireWorkspace();
    if (!root || !requireConnected()) {
      return false;
    }
    try {
      output.show(true);
      log('[push] 开始推送：预检 → 计划哈希 → 人工批准 → 复核 → 写入 → 读回验证…');
      const manifest = readManifest(root);
      manifest.projectPath = currentProjectPath;
      manifest.plc = selectedPlc;
      const config = vscode.workspace.getConfiguration('tiaAutomation');
      const requireApproval = config.get<boolean>('requirePushApproval', true);
      const result = await pushWithApproval({
        bridge: getBridge(),
        root,
        manifest,
        projectPath: currentProjectPath,
        plc: selectedPlc,
        log,
        semanticRules: config.get<boolean>('semanticRules', true),
        approve: async (plan, preflight) => {
          preflight.findings.forEach((finding) =>
            log(
              `[push] ${finding.severity === 'error' ? '错误' : finding.severity === 'warning' ? '警告' : '提示'} ` +
                `${finding.file}:${finding.line} [${finding.rule}] ${finding.message}`
            )
          );
          if (!requireApproval) {
            log('[push] 已关闭推送审批（tiaAutomation.requirePushApproval=false），跳过人工批准');
            return true;
          }
          return approvePushPlan(plan, preflight);
        },
      });
      if (currentProjectPath !== manifest.projectPath || selectedPlc !== manifest.plc) {
        vscode.window.showWarningMessage('连接目标已变化，未更新同步清单，请核对目标工程');
        return false;
      }
      if (result.status === 'done') writeManifest(root, manifest);
      if (result.plan) {
        log(`[push] planHash=${result.plan.planHash} requestId=${result.requestId ?? '（未派发）'}`);
      }
      if (result.stages) {
        log(
          `[push] 阶段结果：write=${result.stages.write} readback=${result.stages.readback} ` +
            `save=${result.stages.save} compile=${result.stages.compile} download=${result.stages.download}`
        );
      }
      await safeRefreshRemoteBlocks();
      refreshWorkspaceDiagnostics();
      const reasons = result.reasons ?? [];
      if (result.status === 'partial' || result.status === 'failed') {
        const errors = [...result.summary.failed, ...(result.readbackFailed ?? [])];
        if (result.summary.saveError) errors.push('未确认保存：' + result.summary.saveError);
        errors.forEach(reason => log('[push] ' + reason));
        vscode.window.showErrorMessage('推送未完成，未更新同步清单。' + (errors[0] ?? '请检查输出面板'));
        return false;
      }
      switch (result.status) {
        case 'blocked': {
          reasons.forEach((reason) => log(`[push] 预检阻止: ${reason}`));
          if (result.preflight) {
            reportPanel.show(reportPreflight(result.preflight));
          }
          vscode.window.showErrorMessage(`推送被预检阻止：${reasons[0] ?? '存在错误'}（详情见报告面板）`);
          return false;
        }
        case 'rejected':
          vscode.window.showInformationMessage('已取消推送：未写入 TIA，决定已记入审计日志');
          return false;
        case 'stale':
          reasons.forEach((reason) => log(`[push] PLAN_STALE: ${reason}`));
          appendAudit(root, {
            tool: 'push',
            action: 'plan-stale',
            planHash: result.plan?.planHash,
            outcome: 'rejected',
            details: { reasons },
          });
          vscode.window.showWarningMessage(`计划已过期（PLAN_STALE），未写入：${reasons[0] ?? '目标状态已变化'}`);
          return false;
        case 'noop':
          vscode.window.showInformationMessage('没有需要推送的新增或修改块');
          return true;
        case 'unknown':
          vscode.window.showWarningMessage(
            `推送结果未知（请求 ${result.requestId ?? '?'}）。不会自动重试；请使用「TIA Automation: 核对未确认写入」确认 TIA 侧实际状态。`
          );
          return false;
        case 'done':
          vscode.window.showInformationMessage(`项目已保存，已核对 ${result.summary.pushed} 个块的导出内容`);
          return true;
      }
    } catch (error) {
      log(`[push] 失败: ${formatError(error)}`);
      vscode.window.showErrorMessage(`推送失败: ${formatError(error)}`);
      return false;
    }
  };

  const compile = async (): Promise<boolean> => {
    const root = requireWorkspace();
    if (!root || !requireConnected()) {
      return false;
    }
    try {
      output.show(true);
      log('[compile] 开始编译…');
      const result = await getBridge().request<CompileResult>('compile', { projectPath: currentProjectPath, plc: selectedPlc });
      const manifest = readManifest(root);
      applyCompileResult(root, manifest, result, diagnostics, log);
      const message =
        `编译${isSuccess(result) ? '成功' : result.errorCount > 0 ? '失败' : '完成'}：` +
        `${result.state}（错误 ${result.errorCount}，警告 ${result.warningCount}）`;
      log(`[compile] ${message}`);
      if (result.saveError) {
        log(`[compile] 保存项目失败: ${result.saveError}`);
      }
      await safeRefreshRemoteBlocks();

      if (result.saveError) {
        vscode.window.showErrorMessage(message + '，项目保存失败：' + result.saveError);
        return false;
      }
      if (result.errorCount > 0 || /error/i.test(result.state)) {
        vscode.window.showErrorMessage(message);
        return false;
      } else if (result.warningCount > 0 || /warning/i.test(result.state)) {
        vscode.window.showWarningMessage(message);
      } else {
        vscode.window.showInformationMessage(message);
      }
      return true;
    } catch (error) {
      log(`[compile] 失败: ${formatError(error)}`);
      vscode.window.showErrorMessage(`编译失败: ${formatError(error)}`);
      return false;
    }
  };

  const openLocalFile = async (abs: string): Promise<void> => {
    await vscode.window.showTextDocument(vscode.Uri.file(abs), { preview: false });
  };

  const exportBlockAndUpdate = async (
    meta: RemoteMeta,
    openAfterExport: boolean,
    allowCompileRetry: boolean
  ): Promise<boolean> => {
    const root = requireWorkspace();
    if (!root || !requireConnected()) {
      return false;
    }
    try {
      output.show(true);
      const manifest = readManifest(root);
      const outcome = await exportSingleBlock(
        getBridge(),
        root,
        manifest,
        meta.name,
        meta.groupPath,
        log
      );
      if (outcome.status === 'conflict') {
        vscode.window.showWarningMessage(outcome.message);
        return false;
      }
      if (outcome.status === 'error') {
        log(`[pull] 拉取块失败 ${meta.name}: ${outcome.message}`);
        if (allowCompileRetry) {
          const choice = await vscode.window.showErrorMessage(
            `拉取块 ${meta.name} 失败: ${outcome.message}`,
            '编译后重试'
          );
          if (choice === '编译后重试') {
            const compiled = await compile();
            if (compiled && state === 'connected') {
              return exportBlockAndUpdate(meta, openAfterExport, false);
            }
          }
        } else {
          vscode.window.showErrorMessage(`拉取块 ${meta.name} 失败: ${outcome.message}`);
        }
        return false;
      }

      updateTree();
      if (openAfterExport && outcome.abs) {
        await openLocalFile(outcome.abs);
      }
      return true;
    } catch (error) {
      log(`[pull] 拉取块失败: ${formatError(error)}`);
      vscode.window.showErrorMessage(`拉取块失败: ${formatError(error)}`);
      return false;
    }
  };

  const openBlock = async (element?: BlockElement): Promise<void> => {
    if (!element || element.type !== 'block') {
      return;
    }
    const root = requireWorkspace();
    if (!root || !requireConnected()) {
      return;
    }
    const meta = element.meta;
    const manifest = readManifest(root);
    const entryKey = blockKey(meta.groupPath, meta.name);
    const entry = Object.values(manifest.blocks).find(
      (item) => blockKey(item.groupPath, item.name) === entryKey
    );
    const expectedKind = kindForBlock(meta.language, meta.blockType);
    const rel = entry
      ? blockRelPath(entry.groupPath, entry.name, entry.kind)
      : blockRelPath(meta.groupPath, meta.name, expectedKind);
    const abs = path.join(root, ...rel.split('/'));
    if (fs.existsSync(abs)) {
      await openLocalFile(abs);
      return;
    }
    await exportBlockAndUpdate(meta, true, true);
  };

  const pullBlock = async (element?: BlockElement): Promise<void> => {
    if (!element || element.type !== 'block') {
      return;
    }
    if (await exportBlockAndUpdate(element.meta, false, true)) {
      vscode.window.showInformationMessage(`已拉取块: ${element.meta.name}`);
    }
  };

  const refreshTree = async (): Promise<void> => {
    if (state !== 'connected') {
      updateTree();
      return;
    }
    try {
      output.show(true);
      await refreshRemoteBlocks();
    } catch (error) {
      log(`[tree] 刷新失败: ${formatError(error)}`);
      vscode.window.showErrorMessage(`刷新资源树失败: ${formatError(error)}`);
    }
  };

  const syncAndCompile = async (): Promise<void> => {
    const target = currentProjectPath;
    const plc = selectedPlc;
    if (await push() && state === 'connected' && currentProjectPath === target && selectedPlc === plc) {
      await compile();
    }
  };

  const statusBarClick = async (): Promise<void> => {
    if (state !== 'connected') {
      await connect();
      return;
    }

    type Action = 'pull' | 'push' | 'syncAndCompile' | 'selectPlc' | 'disconnect';
    const items: Array<vscode.QuickPickItem & { action: Action }> = [
      { label: '$(cloud-download) 拉取', description: '博途 → 工作区', action: 'pull' },
      { label: '$(cloud-upload) 推送', description: '工作区 → 博途', action: 'push' },
      { label: '$(gear) 同步并编译', description: '推送后编译整个 PLC', action: 'syncAndCompile' },
      { label: '$(list-flat) 切换 PLC', description: selectedPlc, action: 'selectPlc' },
      { label: '$(debug-disconnect) 断开', description: '', action: 'disconnect' },
    ];
    const picked = await vscode.window.showQuickPick(items, {
      placeHolder: `TIA 已连接 · ${selectedPlc}`,
    });
    if (!picked) {
      return;
    }

    switch (picked.action) {
      case 'pull':
        await pull();
        break;
      case 'push':
        await push();
        break;
      case 'syncAndCompile':
        await syncAndCompile();
        break;
      case 'selectPlc':
        await selectPlc();
        break;
      case 'disconnect':
        await disconnect();
        break;
    }
  };

  const NETWORK_CONFIG_RELATIVE = 'network/network.json';

  const networkConfigPath = (root: string): string => path.join(root, ...NETWORK_CONFIG_RELATIVE.split('/'));

  const readLocalNetworkConfig = (root: string): { config?: NetworkConfigFile; error?: string } => {
    const file = networkConfigPath(root);
    if (!fs.existsSync(file)) {
      return { error: '工作区还没有 network/network.json，请先「从博途读取」' };
    }
    try {
      return parseConfigText(fs.readFileSync(file, 'utf8'));
    } catch (error) {
      return { error: `读取 network.json 失败: ${formatError(error)}` };
    }
  };

  const writeLocalNetworkConfig = (root: string, config: NetworkConfigFile): void => {
    const file = networkConfigPath(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\n', 'utf8');
  };

  const fetchNetworkSnapshot = async (): Promise<NetworkSnapshot> => {
    const snapshot = await getBridge().request<NetworkSnapshot>('getNetworkConfig');
    if (!snapshot || !Array.isArray(snapshot.subnets) || !Array.isArray(snapshot.devices)) {
      throw new Error('桥接返回的网络组态数据格式不正确');
    }
    return snapshot;
  };

  const refreshNetworkFromTia = async (root: string, quiet = false): Promise<NetworkConfigFile | undefined> => {
    if (!requireConnected()) {
      return undefined;
    }
    try {
      output.show(true);
      log('[network] 从博途读取设备和网络组态…');
      const snapshot = await fetchNetworkSnapshot();
      const config = createConfigFromSnapshot(snapshot, currentProjectPath || root);
      writeLocalNetworkConfig(root, config);
      log(`[network] 已写入 ${NETWORK_CONFIG_RELATIVE}（子网 ${config.subnets.length}，设备 ${config.devices.length}，IO 系统 ${config.ioSystems.length}，拓扑链路 ${config.portLinks.length}）`);
      if (!quiet) {
        vscode.window.showInformationMessage(
          `已从博途读取网络组态：${config.subnets.length} 个子网，${config.devices.length} 台设备`
        );
      }
      if (networkPanel.isOpen) {
        networkPanel.update(config, {
          notice: `已从博途读取并更新 ${NETWORK_CONFIG_RELATIVE}`,
          warning: undefined,
          busy: undefined,
        });
      }
      return config;
    } catch (error) {
      const message = formatError(error);
      log(`[network] 读取失败: ${message}`);
      vscode.window.showErrorMessage(`读取网络组态失败: ${message}`);
      if (networkPanel.isOpen) {
        const local = readLocalNetworkConfig(root);
        if (local.config) {
          networkPanel.update(local.config, { warning: `读取博途网络组态失败: ${message}` });
        }
      }
      return undefined;
    }
  };

  const ensureNetworkConfig = async (root: string): Promise<NetworkConfigFile | undefined> => {
    const local = readLocalNetworkConfig(root);
    if (local.config) {
      return local.config;
    }
    if (!fs.existsSync(networkConfigPath(root))) {
      if (state !== 'connected') {
        vscode.window.showWarningMessage('请先连接 TIA 项目以读取网络组态');
        return undefined;
      }
      return refreshNetworkFromTia(root, true);
    }
    vscode.window.showErrorMessage(local.error ?? 'network.json 无效');
    return undefined;
  };

  const openNetworkView = async (key?: unknown): Promise<void> => {
    const root = requireWorkspace();
    if (!root) {
      return;
    }
    const target = key === 'topology' || key === 'config' ? key : 'network';
    const config = await ensureNetworkConfig(root);
    if (!config) {
      return;
    }
    if (target === 'config') {
      const file = networkConfigPath(root);
      await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: false });
      return;
    }
    networkPanel.show(config, target, { notice: undefined, warning: undefined, busy: undefined });
  };

  const syncNetworkToTia = async (root: string): Promise<void> => {
    const warn = (warning: string) => {
      log('[network] ' + warning);
      networkPanel.setState({ warning, busy: undefined, notice: undefined });
      vscode.window.showWarningMessage(warning);
    };
    if (state !== 'connected') return warn('请先连接博途，再同步本地组态');
    const local = readLocalNetworkConfig(root);
    const config = local.config;
    if (!config) return warn(local.error ?? 'network.json 无效');
    const projectPath = currentProjectPath;
    const client = getBridge();
    const checkTarget = (current: NetworkSnapshot) => checkNetworkTarget(config, current, projectPath);
    let snapshot: NetworkSnapshot;
    try {
      snapshot = await fetchNetworkSnapshot();
    } catch (error) {
      return warn('读取博途网络组态失败，' + formatError(error));
    }
    const problem = checkTarget(snapshot);
    if (problem) return warn(problem);
    const plan = diffNetworkConfig(config, snapshot);
    if (plan.errors.length) return warn(plan.errors.slice(0, 5).join('，'));
    if (!plan.items.length) {
      const notice = '已与博途同步，没有需要应用的变更';
      networkPanel.setState({ notice, warning: undefined, busy: undefined });
      vscode.window.showInformationMessage(notice);
      return;
    }
    const operations = plan.items.map(item => item.operation);
    const planHash = digestValue({ projectPath, config, operations });
    const detail = plan.items.map((item, index) => `${index + 1}. ${item.description}`).join('\n');
    const choice = await vscode.window.showWarningMessage('将网络组态写入博途并保存工程？', {
      modal: true, detail: [projectPath, detail].join('\n'),
    }, '批准并同步');
    const approved = choice === '批准并同步';
    appendAudit(root, { tool: 'network', action: 'approval', planHash, decision: approved ? 'approved' : 'denied' });
    if (!approved) {
      networkPanel.setState({ notice: '已取消同步，本地改动已保留', busy: undefined });
      return;
    }
    let dispatched = false;
    try {
      const fresh = await fetchNetworkSnapshot();
      const latest = readLocalNetworkConfig(root).config;
      if (client !== bridge || state !== 'connected' || currentProjectPath !== projectPath ||
          checkTarget(fresh) || !latest || digestValue(latest) !== digestValue(config)) {
        throw new Error('工程或组态在确认期间已变化，请检查后重新同步');
      }
      networkPanel.setState({ busy: '正在写入博途…', notice: undefined, warning: undefined });
      appendAudit(root, { tool: 'network', action: 'start', planHash });
      dispatched = true;
      const response = await client.request<{
        results: Array<{ type: string; ok: boolean; error?: string }>;
        saved: boolean;
        saveError?: string;
        snapshot?: NetworkSnapshot;
      }>('applyNetworkPlan', { operations, projectPath });
      const results = response.results ?? [];
      let succeeded = 0;
      results.forEach((result, index) => {
        if (result.ok) {
          succeeded++;
          log(`[network] ✓ ${plan.items[index]?.description ?? result.type}`);
        } else {
          log(`[network] ✗ ${plan.items[index]?.description ?? result.type}: ${result.error ?? '未知错误'}`);
        }
      });
      const failures = results.filter(r => !r.ok).map(r => r.error || r.type);
      const applied = succeeded === operations.length && results.length === operations.length &&
        response.saved && !response.saveError;
      const snapshot = response.snapshot;
      const remaining = snapshot && diffNetworkConfig(config, snapshot);
      const verified = applied && snapshot?.projectPath === projectPath && remaining &&
        !remaining.items.length && !remaining.errors.length;
      const localNow = readLocalNetworkConfig(root).config;
      const unchanged = localNow && digestValue(localNow) === digestValue(config);
      if (verified && snapshot && unchanged) {
        const updated = createConfigFromSnapshot(snapshot, projectPath);
        writeLocalNetworkConfig(root, updated);
        const notice = '已验证并保存 ' + succeeded + ' 项网络变更';
        if (networkPanel.isOpen) networkPanel.update(updated, { notice, busy: undefined, warning: undefined });
        vscode.window.showInformationMessage(notice);
      } else {
        const reason = response.saveError || failures[0] || (!unchanged ? '本地文件已变化' : '保存或回读未通过');
        const warning = reason + '。已保留本地文件，请核对博途组态及保存状态。';
        networkPanel.setState({ busy: undefined, warning });
        vscode.window.showWarningMessage(warning);
      }
      appendAudit(root, { tool: 'network', action: 'end', planHash,
        outcome: verified ? 'succeeded' : 'unverified', details: { saved: response.saved, failures } });
    } catch (error) {
      appendAudit(root, { tool: 'network', action: 'end', planHash, outcome: dispatched ? 'unknown' : 'rejected' });
      warn('网络同步未完成，' + formatError(error));
    }
  };

  let networkTaskQueue: Promise<void> = Promise.resolve();
  const enqueueNetworkTask = (task: () => Promise<void>): Promise<void> => {
    networkTaskQueue = networkTaskQueue
      .then(task)
      .catch((error) => {
        log(`[network] 网络组态队列异常: ${formatError(error)}`);
      });
    return networkTaskQueue;
  };
  const enqueueNetworkSync = (root: string): Promise<void> =>
    enqueueNetworkTask(() => syncNetworkToTia(root));

  networkPanel.onEdit = (action: NetworkEditAction): Promise<void> => {
    const root = workspaceRoot();
    if (!root) {
      return Promise.resolve();
    }
    return enqueueNetworkTask(async () => {
      const current = readLocalNetworkConfig(root).config;
      if (!current) {
        if (networkPanel.isOpen) {
          networkPanel.setState({ warning: '无法读取 network.json，请重新从博途读取' });
        }
        return;
      }
      const result = applyEditAction(current, action);
      if (!result.config) {
        if (networkPanel.isOpen) {
          networkPanel.update(current, { warning: result.error ?? '编辑失败' });
        }
        return;
      }
      writeLocalNetworkConfig(root, result.config);
      if (networkPanel.isOpen) {
        networkPanel.update(result.config, {
          warning: undefined,
          notice: '已更新 network.json，点击“同步到博途”后确认写入',
          busy: undefined,
        });
      }
    });
  };

  networkPanel.onCommand = async (command: string) => {
    const root = workspaceRoot();
    if (!root) {
      return;
    }
    if (command === 'readFromTia') {
      await enqueueNetworkTask(async () => {
        await refreshNetworkFromTia(root);
      });
    } else if (command === 'apply') {
      await enqueueNetworkSync(root);
    } else if (command === 'openConfig') {
      const config = await ensureNetworkConfig(root);
      if (config) {
        await vscode.window.showTextDocument(vscode.Uri.file(networkConfigPath(root)), { preview: false });
      }
    }
  };

  const configureMaterialFileIcons = async (): Promise<void> => {
    const iconTheme = vscode.workspace.getConfiguration('workbench').get<string>('iconTheme');
    if (iconTheme !== 'material-icon-theme' || !vscode.extensions.getExtension('pkief.material-icon-theme')) {
      return;
    }
    const config = vscode.workspace.getConfiguration('material-icon-theme');
    const current: Record<string, string> = {
      ...(config.get<Record<string, string>>('files.associations') ?? {}),
    };
    const wanted: Record<string, string> = {
      '*.s7dcl': 'flow',
      '*.s7res': 'json',
      '*.scl': 'console',
      '*.udt': 'database',
      '*.db': 'database',
    };
    let changed = false;
    for (const [pattern, icon] of Object.entries(wanted)) {
      if (!(pattern in current)) {
        current[pattern] = icon;
        changed = true;
      }
    }
    if (changed) {
      await config.update('files.associations', current, vscode.ConfigurationTarget.Global);
      log('[icons] 已为 Material Icon Theme 添加 TIA 块文件图标关联');
    }
  };

  const openReportFile = async (filePath: string, line: number): Promise<void> => {
    try {
      const document = await vscode.window.showTextDocument(vscode.Uri.file(filePath), { preview: false });
      const position = new vscode.Position(Math.max(0, line - 1), 0);
      document.selection = new vscode.Selection(position, position);
      document.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenter);
    } catch (error) {
      log(`[report] 打开文件失败 ${filePath}:${line}: ${formatError(error)}`);
    }
  };
  reportPanel.onOpenFile = (filePath, line) => {
    void openReportFile(filePath, line);
  };

  const listBlockRelFiles = (root: string): string[] => {
    const blocksDir = path.join(root, 'blocks');
    if (!fs.existsSync(blocksDir)) {
      return [];
    }
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.isFile() && /\.(xml|scl|db|s7dcl)$/i.test(entry.name)) {
          files.push(path.relative(root, full).split(path.sep).join('/'));
        }
      }
    };
    walk(blocksDir);
    return files.sort();
  };

  const runPreflightCommand = async (title = '导入前检查与推送预览'): Promise<void> => {
    const root = requireWorkspace();
    if (!root) {
      return;
    }
    try {
      const manifest = readManifest(root);
      manifest.projectPath = manifest.projectPath || currentProjectPath;
      const offline = state !== 'connected';
      let remoteForCheck: RemoteMeta[] = [];
      if (!offline) {
        const meta = await getBridge().request<ListBlocksResponse>('listBlocks');
        remoteForCheck = meta.blocks;
      }
      const config = vscode.workspace.getConfiguration('tiaAutomation');
      const result = runPreflight({
        root,
        manifest,
        remoteBlocks: remoteForCheck,
        projectPath: currentProjectPath || manifest.projectPath,
        plc: selectedPlc || manifest.plc,
        semanticRules: config.get<boolean>('semanticRules', true),
        lint: true,
        offline,
      });
      applyAnalysisFindings(result.findings);
      reportPanel.show(reportPreflight(result, title));
      const pending = result.items.filter((item) => item.status === 'push' || item.status === 'blocked' || item.status === 'conflict').length;
      log(`[preflight] 待处理 ${pending}，阻止 ${result.blockers.length}，错误 ${result.errors}，警告 ${result.warnings}`);
      if (result.blockers.length > 0) {
        vscode.window.showErrorMessage(`预检发现 ${result.blockers.length} 项阻止推送的问题（详情见报告面板与问题面板）`);
      } else {
        const hash = result.plan ? result.plan.planHash : '—';
        vscode.window.showInformationMessage(
          `预检通过：${pending} 个块待推送，planHash ${hash === '—' ? '—' : hash.slice(0, 12) + '…'}`
        );
      }
    } catch (error) {
      log(`[preflight] 失败: ${formatError(error)}`);
      vscode.window.showErrorMessage(`导入前检查失败: ${formatError(error)}`);
    }
  };

  const pickBlockFromIndex = async (
    index: ReturnType<typeof buildWorkspaceIndex>,
    placeHolder: string
  ): Promise<string | undefined> => {
    if (index.blocks.length === 0) {
      vscode.window.showWarningMessage('工作区 blocks/ 下没有可分析的块导出文件');
      return undefined;
    }
    const picked = await vscode.window.showQuickPick(
      [...index.blocks]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((block) => ({
          label: block.name,
          description: `${block.id} · ${block.blockType} · ${block.language}`,
        })),
      { placeHolder, matchOnDescription: true }
    );
    return picked?.label;
  };

  const runOfflineAnalysisCommand = async (): Promise<void> => {
    const root = requireWorkspace();
    if (!root) {
      return;
    }
    const index = buildWorkspaceIndex(root);
    const actionItems: Array<vscode.QuickPickItem & { action: string }> = [
      { label: '$(list-tree) 块清单', description: '索引中的块、调用与状态机数量', action: 'summary' },
      { label: '$(call-incoming) 调用者', description: '谁调用了指定块', action: 'callers' },
      { label: '$(call-outgoing) 被调用块', description: '指定块调用了谁', action: 'callees' },
      { label: '$(git-branch) 调用路径', description: '从 OB 根到指定块的路径', action: 'callPaths' },
      { label: '$(debug-disconnect) 不可达块', description: '未从 OB 根显式调用到达的 FC/FB', action: 'unreachable' },
      { label: '$(question) 未解析调用', description: '无法匹配到导出块的调用', action: 'unresolved' },
      { label: '$(references) 符号引用', description: '列出符号的全部读写点与网络号', action: 'references' },
      { label: '$(pulse) 信号追踪', description: '按同网络 读→写 逐跳追踪信号来源', action: 'trace' },
      { label: '$(type-hierarchy) 影响面', description: '列出读者及逐级调用者', action: 'impact' },
      { label: '$(circle-slash) 未使用定义', description: 'DB 成员/变量表定义未见引用', action: 'unusedDefinitions' },
      { label: '$(eye) 只读未写', description: '有读取但未见写入的符号', action: 'readOnlyUnwritten' },
      { label: '$(edit) 只写未读', description: '有写入但未见读取的符号', action: 'writeOnly' },
      { label: '$(symbol-event) SCL 状态机', description: '从 CASE 提取状态与转移并生成 Mermaid', action: 'stateMachines' },
    ];
    const picked = await vscode.window.showQuickPick(actionItems, { placeHolder: '选择离线分析操作（不需要连接 TIA）' });
    if (!picked) {
      return;
    }
    let target = '';
    try {
      if (picked.action === 'callers' || picked.action === 'callees' || picked.action === 'callPaths') {
        const block = await pickBlockFromIndex(index, '选择目标块');
        if (!block) {
          return;
        }
        target = block;
      } else if (picked.action === 'references' || picked.action === 'trace' || picked.action === 'impact') {
        const input = await vscode.window.showInputBox({
          prompt: '输入符号路径（支持 "DB".Member、Motor、DB.Member）',
          placeHolder: '例如 "Motor".Run',
          validateInput: (value) => (value.trim().length === 0 ? '请输入符号名' : undefined),
        });
        if (!input) {
          return;
        }
        target = input.trim();
      } else if (picked.action === 'stateMachines') {
        const withMachines = index.blocks.filter((block) => block.stateMachines.length > 0);
        const choices: Array<vscode.QuickPickItem & { id: string }> = [
          { label: '全部块', description: `${withMachines.length} 个状态机`, id: '' },
          ...withMachines.map((block) => ({ label: block.name, description: block.id, id: block.id })),
        ];
        const chosen = await vscode.window.showQuickPick(choices, { placeHolder: '选择要查看状态机的块（可留空查看全部）' });
        if (!chosen) {
          return;
        }
        target = chosen.id;
      }
      reportPanel.show(reportReferenceAnalysis(index, picked.action, target));
    } catch (error) {
      log(`[analysis] ${picked.action} 失败: ${formatError(error)}`);
      vscode.window.showErrorMessage(`离线分析失败: ${formatError(error)}`);
    }
  };

  const runStateMachinesCommand = async (): Promise<void> => {
    const root = requireWorkspace();
    if (!root) {
      return;
    }
    const index = buildWorkspaceIndex(root);
    const withMachines = index.blocks.filter((block) => block.stateMachines.length > 0);
    if (withMachines.length === 0) {
      vscode.window.showInformationMessage('工作区导出中未发现 SCL CASE 状态机');
      return;
    }
    const choices: Array<vscode.QuickPickItem & { id: string }> = [
      { label: '全部块', description: `${withMachines.length} 个状态机`, id: '' },
      ...withMachines.map((block) => ({ label: block.name, description: block.id, id: block.id })),
    ];
    const chosen = await vscode.window.showQuickPick(choices, { placeHolder: '选择要查看状态机的块' });
    if (!chosen) {
      return;
    }
    reportPanel.show(reportReferenceAnalysis(index, 'stateMachines', chosen.id));
  };

  const runDbLayoutCommand = async (): Promise<void> => {
    const root = requireWorkspace();
    if (!root) {
      return;
    }
    try {
      const index = buildWorkspaceIndex(root);
      const dbBlocks = index.blocks.filter(
        (block) => block.kind === 'db' || block.blockType === 'GlobalDB' || block.blockType === 'DB'
      );
      if (dbBlocks.length === 0) {
        vscode.window.showWarningMessage('工作区 blocks/ 下没有全局 DB（.db 或 DB .xml）');
        return;
      }
      const activePath = vscode.window.activeTextEditor?.document.uri.fsPath;
      let block = activePath ? dbBlocks.find((item) => path.resolve(item.absPath) === path.resolve(activePath)) : undefined;
      if (!block) {
        const picked = await vscode.window.showQuickPick(
          dbBlocks.map((item) => ({ label: item.name, description: item.id })),
          { placeHolder: '选择要计算偏移表的全局 DB' }
        );
        if (!picked) {
          return;
        }
        block = dbBlocks.find((item) => item.name === picked.label && item.id === picked.description);
      }
      if (!block) {
        return;
      }
      const result = buildDbLayout(index, block.id);
      const exportDir = path.join(root, '.tia-automation', 'exports');
      fs.mkdirSync(exportDir, { recursive: true });
      const baseName = block.name.replace(/[<>:"/\\|?*]/g, '_');
      const csvPath = path.join(exportDir, `${baseName}.db-layout.csv`);
      const xlsxPath = path.join(exportDir, `${baseName}.db-layout.xlsx`);
      const columns = ['SymbolPath', 'S7Address', 'ByteOffset', 'BitOffset', 'SizeBits', 'DataType', 'StartValue', 'Comment'];
      fs.writeFileSync(
        csvPath,
        toCsv(columns, result.rows.map((row) => ({
          SymbolPath: row.symbolPath,
          S7Address: row.s7Address,
          ByteOffset: row.byteOffset,
          BitOffset: row.bitOffset,
          SizeBits: row.sizeBits,
          DataType: row.dataType,
          StartValue: row.startValue,
          Comment: row.comment,
        }))),
        'utf8'
      );
      writeXlsx(xlsxPath, [
        {
          name: 'DB Layout',
          rows: [columns, ...result.rows.map((row) => [
            row.symbolPath,
            row.s7Address,
            row.byteOffset,
            row.bitOffset,
            row.sizeBits,
            row.dataType,
            row.startValue,
            row.comment,
          ])],
        },
      ]);
      const report = reportDbLayout(block.name, result, block.absPath);
      report.blocks.unshift({
        kind: 'paragraph',
        tone: 'info',
        text: `已导出：${path.relative(root, csvPath)}、${path.relative(root, xlsxPath)}`,
      });
      reportPanel.show(report);
      log(`[db-layout] ${block.name}: ${result.rows.length} 行，${result.sizeBytes} 字节`);
      vscode.window.showInformationMessage(`DB ${block.name} 偏移表已生成：${result.rows.length} 行，${result.sizeBytes} 字节（已导出 CSV/XLSX）`);
    } catch (error) {
      log(`[db-layout] 失败: ${formatError(error)}`);
      vscode.window.showErrorMessage(`计算 DB 偏移表失败: ${formatError(error)}`);
    }
  };

  const runLadExpressionCommand = async (arg?: unknown): Promise<void> => {
    const root = requireWorkspace();
    if (!root) {
      return;
    }
    const files = listBlockRelFiles(root);
    if (files.length === 0) {
      vscode.window.showWarningMessage('工作区 blocks/ 下没有块文件');
      return;
    }
    let rel: string | undefined;
    const uri = resolveEditorUri(arg);
    if (uri && uri.scheme === 'file' && isInBlocksFolder(uri.fsPath)) {
      rel = path.relative(root, uri.fsPath).split(path.sep).join('/');
    }
    if (!rel) {
      const picked = await vscode.window.showQuickPick(files, { placeHolder: '选择 LAD 块文件（.xml / .s7dcl）' });
      rel = picked;
    }
    if (!rel) {
      return;
    }
    try {
      const absPath = path.join(root, ...rel.split('/'));
      const text = fs.readFileSync(absPath, 'utf8');
      const ext = path.extname(absPath).toLowerCase();
      let networks: ReturnType<typeof describeLadNetwork>[] = [];
      if (ext === '.xml') {
        const parsed = parseBlockXml(text);
        if (parsed.kind !== 'lad') {
          throw new Error('该 XML 不是 LAD 块（或暂不支持该语言）');
        }
        networks = describeLadBlock(parsed);
      } else if (ext === '.s7dcl') {
        const resPath = absPath.slice(0, -'.s7dcl'.length) + '.s7res';
        const resource = fs.existsSync(resPath) ? fs.readFileSync(resPath, 'utf8') : undefined;
        const parsed = parseSdSource(text, resource);
        networks = parsed.networks.map((network) => describeLadNetwork(network));
      } else {
        throw new Error('仅支持 .xml 与 .s7dcl（SD）块文件');
      }
      reportPanel.show(reportLadText(rel, networks));
    } catch (error) {
      log(`[lad-text] 失败: ${formatError(error)}`);
      vscode.window.showErrorMessage(`生成 LAD 逻辑表达式失败: ${formatError(error)}`);
    }
  };

  const runCompareBlocksCommand = async (): Promise<void> => {
    const root = requireWorkspace();
    if (!root) {
      return;
    }
    const files = listBlockRelFiles(root);
    if (files.length < 2) {
      vscode.window.showWarningMessage('工作区 blocks/ 下至少需要两个可比较的块文件');
      return;
    }
    const active = vscode.window.activeTextEditor?.document.uri.fsPath;
    const activeRel = active && isInBlocksFolder(active) ? path.relative(root, active).split(path.sep).join('/') : undefined;
    let left = activeRel && files.includes(activeRel) ? activeRel : undefined;
    if (!left) {
      left = await vscode.window.showQuickPick(files, { placeHolder: '选择左侧（基准）块文件' });
    }
    if (!left) {
      return;
    }
    const right = await vscode.window.showQuickPick(
      files.filter((file) => file !== left),
      { placeHolder: `选择右侧（对比）块文件（左侧: ${left}）` }
    );
    if (!right) {
      return;
    }
    try {
      const diff = compareBlockFiles(root, left, right);
      reportPanel.show(reportBlockDiff(diff));
    } catch (error) {
      log(`[diff] 失败: ${formatError(error)}`);
      vscode.window.showErrorMessage(`比较块失败: ${formatError(error)}`);
    }
  };

  const runExportIoListCommand = async (): Promise<void> => {
    const root = requireWorkspace();
    if (!root || !requireConnected()) {
      return;
    }
    try {
      output.show(true);
      log('[io-list] 读取硬件 IO 地址与 PLC 变量表…');
      const plc = selectedPlc;
      const project = currentProjectPath;
      const addressResponse = await getBridge().request<{ ranges: HardwareRange[] }>('getIoAddresses');
      const { ranges: hardware, unresolved } = selectHardware(addressResponse.ranges ?? [], selectedPlc, availablePlcs.length > 1);
      if (unresolved.length) {
        const message = '以下 IO 地址无法确定所属 PLC，已停止对账：' +
          [...new Set(unresolved.map(r => r.devicePath.join(' > ')))].join('、');
        throw new Error(message);
      }
      if (!projectObjects) {
        projectObjects = await getBridge().request<ProjectObjects>('listProjectObjects');
      }
      const tagTables = projectObjects.tagTables ?? [];
      const tags: IoTag[] = [];
      for (const table of tagTables) {
        try {
          const detail = await getBridge().request<{ rows: Array<Record<string, unknown>> }>('getProjectObjectDetail', {
            category: 'tagTable',
            name: table.name,
            groupPath: table.groupPath,
            safetyUnit: false,
          });
          for (const row of detail.rows ?? []) {
            const address = row.address === undefined || row.address === null ? '' : String(row.address);
            if (!address) {
              continue;
            }
            tags.push({
              table: table.name,
              name: String(row.name ?? ''),
              dataType: String(row.dataType ?? ''),
              address,
              comment: row.comment === undefined || row.comment === null ? '' : String(row.comment),
            });
          }
        } catch (error) {
          throw new Error(`读取变量表 ${table.name} 失败，${formatError(error)}`);
        }
      }
      if (selectedPlc !== plc || currentProjectPath !== project || state !== 'connected') {
        throw new Error('工程或 PLC 已切换，请重新导出 IO 点表');
      }
      const result = buildIoList(hardware, tags);
      const ioDir = path.join(root, 'io');
      fs.mkdirSync(ioDir, { recursive: true });
      const xlsxPath = path.join(ioDir, 'io-list.xlsx');
      writeXlsx(xlsxPath, [
        {
          name: 'IO 点表',
          rows: [
            ['站/表', '槽', '位置', 'IO 类型', '地址区', '地址', '字节', '变量表', '变量', '数据类型', '注释', '模块', '订货号', '备注'],
            ...result.rows.map((row) => [
              row.station,
              row.slot,
              row.ownerPath,
              row.ioType,
              row.area,
              row.address,
              row.byteOffset,
              row.tagTable,
              row.tagName,
              row.dataType,
              row.comment,
              row.moduleType,
              row.orderNumber,
              row.note,
            ]),
          ],
        },
        {
          name: '地址冲突',
          rows: [
            ['类型', '左', '右', '起始位', '长度(bit)', '说明'],
            ...result.conflicts.map((conflict) => [
              conflict.kind,
              conflict.left,
              conflict.right,
              conflict.startBit,
              conflict.lengthBits,
              conflict.description,
            ]),
          ],
        },
        {
          name: '有变量无硬件',
          rows: [
            ['变量表', '变量', '地址', '数据类型'],
            ...result.tagsWithoutHardware.map((tag) => [tag.table, tag.name, tag.address, tag.dataType]),
          ],
        },
        {
          name: '有硬件无变量',
          rows: [
            ['站', '槽', '位置', 'IO 类型', '起始字节', '字节数', '模块', '订货号'],
            ...result.hardwareWithoutTags.map((gap) => [
              gap.station,
              gap.slot,
              gap.ownerPath,
              gap.ioType,
              gap.startByte,
              gap.lengthBytes,
              gap.moduleType,
              gap.orderNumber,
            ]),
          ],
        },
      ]);
      const csvFiles: Array<[string, string[], Array<Record<string, unknown>>]> = [
        [
          'io-list.csv',
          ['station', 'slot', 'ownerPath', 'ioType', 'area', 'address', 'byteOffset', 'tagTable', 'tagName', 'dataType', 'comment', 'moduleType', 'orderNumber', 'note'],
          result.rows as unknown as Array<Record<string, unknown>>,
        ],
        [
          'address-conflicts.csv',
          ['kind', 'left', 'right', 'startBit', 'lengthBits', 'description'],
          result.conflicts as unknown as Array<Record<string, unknown>>,
        ],
        [
          'tags-without-hardware.csv',
          ['table', 'name', 'address', 'dataType'],
          result.tagsWithoutHardware as unknown as Array<Record<string, unknown>>,
        ],
        [
          'hardware-without-tags.csv',
          ['station', 'slot', 'ownerPath', 'ioType', 'startByte', 'lengthBytes', 'moduleType', 'orderNumber'],
          result.hardwareWithoutTags as unknown as Array<Record<string, unknown>>,
        ],
      ];
      const written: string[] = [path.relative(root, xlsxPath)];
      for (const [name, columns, rows] of csvFiles) {
        const file = path.join(ioDir, name);
        fs.writeFileSync(file, toCsv(columns, rows), 'utf8');
        written.push(path.relative(root, file));
      }
      const summaryPath = path.join(ioDir, 'io-list.summary.json');
      fs.writeFileSync(
        summaryPath,
        JSON.stringify({ generatedAt: new Date().toISOString(), plc: selectedPlc, counts: result.counts }, null, 2) + '\n',
        'utf8'
      );
      written.push(path.relative(root, summaryPath));
      log(`[io-list] 已导出 ${written.join('、')}`);
      reportPanel.show(reportIoList(result, written));
      vscode.window.showInformationMessage(
        `IO 对账完成：已对齐 ${result.counts.alignedTags} 个变量，冲突 ${result.counts.addressConflicts}，` +
          `有变量无硬件 ${result.counts.tagsWithoutHardware}，有硬件无变量 ${result.counts.hardwareWithoutTags}`
      );
    } catch (error) {
      log(`[io-list] 失败: ${formatError(error)}`);
      vscode.window.showErrorMessage(`导出 IO 表失败: ${formatError(error)}`);
    }
  };

  const runAuditCommand = async (): Promise<void> => {
    const root = requireWorkspace();
    if (!root) {
      return;
    }
    const records = readAudit(root);
    const verification = verifyAudit(root);
    reportPanel.show(reportAudit(records, verification));
    if (verification.ok) {
      vscode.window.showInformationMessage(`审计链校验通过：${verification.count} 条记录`);
    } else {
      vscode.window.showErrorMessage(`审计链校验失败：${verification.errors[0]?.message ?? '记录不连续'}`);
    }
  };

  const runSettleCommand = async (): Promise<void> => {
    const root = requireWorkspace();
    if (!root || !requireConnected()) {
      return;
    }
    const pending = readUnsettled(root).filter((entry) => !entry.settled);
    if (pending.length === 0) {
      vscode.window.showInformationMessage('没有未确认的写入');
      return;
    }
    try {
      output.show(true);
      const results = await settleUnsettled(getBridge(), root, log);
      const lines = results.map(
        (item) =>
          `${item.requestId}: ${item.outcome === 'applied' ? '已应用' : item.outcome === 'not-applied' ? '未应用' : '仍未知'} — ${item.detail}`
      );
      reportPanel.show({
        title: '核对未确认写入',
        subtitle: '按内容哈希回读 TIA 中的目标块，核对状态未知的写入（不会自动重试写入）',
        blocks: results.map((item) => ({
          kind: 'paragraph' as const,
          tone: item.outcome === 'unknown' ? ('warning' as const) : ('info' as const),
          text: `${item.requestId}: ${item.outcome} — ${item.detail}`,
        })),
      });
      if (results.some((item) => item.outcome === 'unknown')) {
        vscode.window.showWarningMessage(`核对完成：${results.filter((item) => item.outcome === 'unknown').length} 项仍未知，请人工核对 TIA 工程`);
      } else {
        vscode.window.showInformationMessage(`核对完成：\n${lines.join('\n')}`);
      }
    } catch (error) {
      log(`[settle] 失败: ${formatError(error)}`);
      vscode.window.showErrorMessage(`核对未确认写入失败: ${formatError(error)}`);
    }
  };

  const runExtractLibraryCommand = async (): Promise<void> => {
    const root = requireWorkspace();
    if (!root) {
      return;
    }
    try {
      const index = buildWorkspaceIndex(root);
      const candidates = analyzeLibraryCandidates(index);
      if (candidates.length === 0) {
        vscode.window.showInformationMessage('工作区 blocks/ 下没有可提取的 FB/FC 块');
        return;
      }
      const items = candidates.map((candidate) => ({
        label: candidate.block.name,
        description: `${candidate.block.id} · 全局耦合 ${candidate.coupling}${candidate.pure ? ' · 可提取' : ' · 有耦合提示'}`,
        detail: candidate.reasons.length > 0 ? candidate.reasons.join('；') : '闭包内无全局符号访问，仅通过接口通信',
        picked: candidate.pure,
        id: candidate.block.id,
      }));
      const picks = await vscode.window.showQuickPick(items, {
        canPickMany: true,
        placeHolder: '选择要打包为组件库的块（自动包含可解析调用的闭包）',
      });
      if (!picks || picks.length === 0) {
        return;
      }
      const packageName = await vscode.window.showInputBox({
        prompt: '组件库包名称',
        value: `component-library-${new Date().toISOString().slice(0, 10)}`,
        validateInput: (value) => (value.trim().length === 0 ? '请输入名称' : undefined),
      });
      if (!packageName) {
        return;
      }
      const { plan, files, manifest } = buildLibraryPackage(index, picks.map((pick) => pick.id), packageName.trim());
      const warnings = candidates
        .filter((candidate) => picks.some((pick) => pick.id === candidate.block.id) && !candidate.pure)
        .flatMap((candidate) => candidate.reasons.map((reason) => `${candidate.block.name}: ${reason}`));
      const detail = [
        `packageHash: ${plan.packageHash}`,
        `打包 ${files.length} 个块（含调用闭包）：`,
        ...files.slice(0, 15).map((file) => `  • ${file.blockName} [${file.kind}] ${file.rel}`),
        files.length > 15 ? `  … 其余 ${files.length - 15} 个块` : '',
        ...warnings.map((warning) => `⚠ ${warning}`),
        '仅复制原始导出文件字节并写入清单，不执行包内任何内容；包写入 .tia-automation/library/ 并记入审计日志。',
      ].filter((line) => line.length > 0);
      const approved = await vscode.window.showWarningMessage(
        '批准生成组件库包？',
        { modal: true, detail: detail.join('\n') },
        '批准并写入组件库包'
      );
      if (approved !== '批准并写入组件库包') {
        appendAudit(root, {
          tool: 'extract-library',
          action: 'approval',
          decision: 'denied',
          planHash: plan.packageHash,
          outcome: 'rejected',
          details: { package: packageName },
        });
        return;
      }
      appendAudit(root, {
        tool: 'extract-library',
        action: 'approval',
        decision: 'approved',
        planHash: plan.packageHash,
        details: { package: packageName, blocks: files.map((file) => file.rel) },
      });
      const entries = [
        { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8') },
        ...files.flatMap((file) => file.files.map((item) => ({ name: item.name, data: item.data }))),
      ];
      const zip = buildZip(entries);
      const dir = path.join(root, '.tia-automation', 'library');
      fs.mkdirSync(dir, { recursive: true });
      const safeName = packageName.trim().replace(/[<>:"/\\|?*]/g, '_');
      const outFile = path.join(dir, `${safeName}.tia-library.zip`);
      fs.writeFileSync(outFile, zip);
      appendAudit(root, {
        tool: 'extract-library',
        action: 'end',
        planHash: plan.packageHash,
        outcome: 'succeeded',
        details: { output: path.relative(root, outFile), bytes: zip.length },
      });
      log(`[library] 已写入 ${path.relative(root, outFile)}（${files.length} 个块，${zip.length} 字节）`);
      vscode.window.showInformationMessage(`组件库包已生成：${path.relative(root, outFile)}（${files.length} 个块）`);
    } catch (error) {
      log(`[library] 提取组件库失败: ${formatError(error)}`);
      vscode.window.showErrorMessage(`提取组件库失败: ${formatError(error)}`);
    }
  };

  context.subscriptions.push(
    statusBar,
    output,
    diagnostics,
    blockDiagnostics,
    analysisDiagnostics,
    treeView,
    previewPanel,
    networkPanel,
    reportPanel,
    vscode.commands.registerCommand('tia-automation.preflight', () => runPreflightCommand()),
    vscode.commands.registerCommand('tia-automation.previewPush', () => runPreflightCommand('推送预览（不写入）')),
    vscode.commands.registerCommand('tia-automation.offlineAnalysis', runOfflineAnalysisCommand),
    vscode.commands.registerCommand('tia-automation.showStateMachines', runStateMachinesCommand),
    vscode.commands.registerCommand('tia-automation.dbLayout', runDbLayoutCommand),
    vscode.commands.registerCommand('tia-automation.ladExpression', runLadExpressionCommand),
    vscode.commands.registerCommand('tia-automation.compareBlocks', runCompareBlocksCommand),
    vscode.commands.registerCommand('tia-automation.exportIoList', runExportIoListCommand),
    vscode.commands.registerCommand('tia-automation.auditLog', runAuditCommand),
    vscode.commands.registerCommand('tia-automation.settleUnsettled', runSettleCommand),
    vscode.commands.registerCommand('tia-automation.validateWorkspace', () => runPreflightCommand('工作区离线检查')),
    vscode.commands.registerCommand('tia-automation.extractLibrary', runExtractLibraryCommand),
    vscode.commands.registerCommand('tia-automation.statusBarClick', statusBarClick),
    vscode.commands.registerCommand('tia-automation.connect', connect),
    vscode.commands.registerCommand('tia-automation.disconnect', disconnect),
    vscode.commands.registerCommand('tia-automation.selectPlc', selectPlc),
    vscode.commands.registerCommand('tia-automation.pull', pull),
    vscode.commands.registerCommand('tia-automation.push', push),
    vscode.commands.registerCommand('tia-automation.compile', compile),
    vscode.commands.registerCommand('tia-automation.syncAndCompile', syncAndCompile),
    vscode.commands.registerCommand('tia-automation.refreshTree', refreshTree),
    vscode.commands.registerCommand('tia-automation.openBlock', openBlock),
    vscode.commands.registerCommand('tia-automation.pullBlock', pullBlock),
    vscode.commands.registerCommand('tia-automation.browseBlock', browseBlock),
    vscode.commands.registerCommand('tia-automation.browseBlockFile', browseBlockFile),
    vscode.commands.registerCommand('tia-automation.validateBlock', validateActiveBlock),
    vscode.commands.registerCommand('tia-automation.openNetworkView', openNetworkView),
    vscode.commands.registerCommand('tia-automation.refreshNetworkFromTia', async () => {
      const root = requireWorkspace();
      if (root) {
        await enqueueNetworkTask(async () => {
          await refreshNetworkFromTia(root);
        });
      }
    }),
    vscode.commands.registerCommand('tia-automation.applyNetworkConfig', async () => {
      const root = requireWorkspace();
      if (root) {
        await enqueueNetworkSync(root);
      }
    }),
    vscode.commands.registerCommand('tia-automation.configureFileIcons', async () => {
      await configureMaterialFileIcons();
      vscode.window.showInformationMessage('已配置 Material Icon Theme 的 TIA 块文件图标关联');
    }),
    vscode.commands.registerCommand('tia-automation.allowOpennessAccess', async () => {
      const exePath = path.join(context.extensionPath, 'bin', 'TiaAutomation.Bridge.exe');
      const result = ensureOpennessWhitelistElevated(exePath);
      if (result.ok) {
        vscode.window.showInformationMessage(`已将桥接程序加入 TIA Openness 白名单：${result.message || exePath}`);
      } else {
        vscode.window.showErrorMessage(`写入 TIA Openness 白名单失败：${result.message}`);
      }
    }),
    vscode.workspace.onDidSaveTextDocument((document) => {
      if (document.uri.scheme !== 'file') {
        return;
      }
      const fsPath = document.uri.fsPath;
      if (isBlockXmlPath(fsPath)) {
        applyValidationDiagnostics(document.uri, validateBlockXml(document.getText()));
      }
      if (isInBlocksFolder(fsPath) && /\.(xml|scl|db|s7dcl)$/i.test(fsPath)) {
        refreshWorkspaceDiagnostics();
      }
      if (localPreviewPath === fsPath && previewPanel.currentTarget?.kind === 'local') {
        void previewPanel.reload();
      }
      const root = workspaceRoot();
      if (root && path.resolve(fsPath) === path.resolve(networkConfigPath(root))) {
        const parsed = parseConfigText(document.getText());
        if (parsed.config) {
          if (networkPanel.isOpen) {
            networkPanel.update(parsed.config, {
              notice:
                state === 'connected'
                  ? '已重新加载本地组态，点击“同步到博途”后确认写入'
                  : '已从 network.json 重新加载（未连接博途，暂未同步）',
              warning: undefined,
              busy: undefined,
            });
          }
        } else if (networkPanel.isOpen) {
          networkPanel.setState({ warning: parsed.error ?? 'network.json 解析失败' });
        }
      }
    }),
    vscode.workspace.onDidCloseTextDocument((document) => {
      if (document.uri.scheme === 'file' && isBlockXmlPath(document.uri.fsPath)) {
        blockDiagnostics.delete(document.uri);
      }
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('tiaAutomation.tiaPortalLocation') && state === 'disconnected') {
        bridge?.stop();
        bridge = undefined;
      }
    })
  );

  updateStatusBar();
  refreshWorkspaceDiagnostics();
  if (vscode.workspace.getConfiguration('tiaAutomation').get<boolean>('autoConfigureFileIcons', true)) {
    void configureMaterialFileIcons().catch((error) => log(`[icons] 配置失败: ${formatError(error)}`));
  }

  deactivateHook = async () => {
    await disconnect();
    previewPanel.dispose();
    networkPanel.dispose();
    reportPanel.dispose();
    analysisDiagnostics.dispose();
    bridge?.stop();
  };
}

function isSuccess(result: CompileResult): boolean {
  return result.errorCount === 0 && !/error/i.test(result.state);
}

export async function deactivate(): Promise<void> {
  await deactivateHook?.();
  deactivateHook = undefined;
}
