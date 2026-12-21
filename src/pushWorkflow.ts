import * as fs from 'fs';
import * as path from 'path';
import { appendAudit, newRequestId, readAudit } from './audit';
import { BridgeClient } from './bridge';
import {
  BlockExportKind,
  Manifest,
  hashBlockContent,
  hashBlockFiles,
} from './manifest';
import { checkPlanStale, PreflightResult, PushPlan, runPreflight } from './preflight';
import { ListBlocksResponse, PushSummary, RemoteBlock, RemoteMeta } from './sync';

export interface UnsettledFile {
  rel: string;
  name: string;
  groupPath: string[];
  kind: BlockExportKind;
  contentHash: string;
  action: 'create' | 'overwrite';
}

export interface UnsettledEntry {
  requestId: string;
  planHash: string;
  createdAt: string;
  files: UnsettledFile[];
  settled?: { outcome: 'applied' | 'not-applied'; verifiedAt: string };
}

export interface PushStages {
  write: 'done' | 'failed' | 'partial' | 'unknown' | 'not-done' | 'not-applicable';
  readback: 'done' | 'failed' | 'partial' | 'unknown' | 'not-done' | 'not-applicable';
  compile: 'done' | 'failed' | 'partial' | 'unknown' | 'not-done' | 'not-applicable';
  save: 'done' | 'failed' | 'partial' | 'unknown' | 'not-done' | 'not-applicable';
  download: 'done' | 'failed' | 'partial' | 'unknown' | 'not-done' | 'not-applicable';
  behavior: 'done' | 'failed' | 'partial' | 'unknown' | 'not-done' | 'not-applicable';
}

export interface PushWorkflowResult {
  status: 'noop' | 'blocked' | 'rejected' | 'stale' | 'done' | 'partial' | 'failed' | 'unknown';
  summary: PushSummary;
  stages?: PushStages;
  requestId?: string;
  plan?: PushPlan;
  preflight?: PreflightResult;
  reasons?: string[];
  readbackFailed?: string[];
}

export interface PushWorkflowDeps {
  bridge: BridgeClient;
  root: string;
  manifest: Manifest;
  projectPath: string;
  plc: string;
  log: (line: string) => void;
  approve: (plan: PushPlan, preflight: PreflightResult) => Promise<boolean>;
  semanticRules?: boolean;
  lint?: boolean;
}

interface PushResponse {
  results: Array<{ name: string; groupPath: string[]; kind: string; ok: boolean; error?: string }>;
  saved: boolean;
  saveError?: string;
}

export const UNSETTLED_RELATIVE_PATH = '.tia-automation/unsettled.json';

export function unsettledPath(root: string): string {
  return path.join(root, ...UNSETTLED_RELATIVE_PATH.split('/'));
}

export function readUnsettled(root: string): UnsettledEntry[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(unsettledPath(root), 'utf8')) as UnsettledEntry[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function writeUnsettled(root: string, entries: UnsettledEntry[]): void {
  const file = unsettledPath(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(entries, null, 2) + '\n', 'utf8');
}

export function recordUnsettled(root: string, plan: PushPlan, requestId: string): void {
  const entries = readUnsettled(root);
  entries.push({
    requestId,
    planHash: plan.planHash,
    createdAt: new Date().toISOString(),
    files: plan.files.map((file) => ({
      rel: file.rel,
      name: file.name,
      groupPath: file.groupPath,
      kind: file.kind,
      contentHash: file.contentHash,
      action: file.action,
    })),
  });
  writeUnsettled(root, entries);
}

function readResource(root: string, rel: string): string | undefined {
  if (!rel.toLowerCase().endsWith('.s7dcl')) {
    return undefined;
  }
  const resRel = rel.slice(0, -'.s7dcl'.length) + '.s7res';
  const abs = path.join(root, ...resRel.split('/'));
  return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : undefined;
}

function sameGroup(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((segment, index) => segment === right[index]);
}

function stages(partial: Partial<PushStages>): PushStages {
  return {
    write: 'not-done',
    readback: 'not-done',
    compile: 'not-done',
    save: 'not-done',
    download: 'not-applicable',
    behavior: 'not-applicable',
    ...partial,
  };
}

/**
 * Guarded push workflow modelled after the Automation Engineering Workbench:
 * preflight → deterministic plan hash → explicit human approval → staleness
 * re-check → execute once → readback verification → audit chain. A transport
 * failure during execution is recorded as an unsettled (unknown) write and is
 * never retried automatically.
 */
export async function pushWithApproval(deps: PushWorkflowDeps): Promise<PushWorkflowResult> {
  const { bridge, root, manifest, log } = deps;
  const summary: PushSummary = { pushed: 0, unchanged: 0, conflicts: [], failed: [] };
  const metaResponse = await bridge.request<ListBlocksResponse>('listBlocks');
  if (metaResponse.plc !== deps.plc || (metaResponse.projectPath && metaResponse.projectPath !== deps.projectPath)) {
    return { status: 'blocked', summary, reasons: ['当前项目或 PLC 与目标不一致，请重新连接'] };
  }
  const remoteBlocks = metaResponse.blocks;

  const preflight = runPreflight({
    root,
    manifest,
    remoteBlocks,
    projectPath: deps.projectPath,
    plc: deps.plc,
    semanticRules: deps.semanticRules,
    lint: deps.lint,
  });
  summary.unchanged = preflight.items.filter((item) => item.status === 'unchanged').length;
  summary.conflicts = [...preflight.conflicts];
  if (preflight.blockers.length > 0) {
    log('[push] 导入前检查未通过：');
    preflight.blockers.forEach((reason) => log(`[push]   ${reason}`));
    return { status: 'blocked', summary, preflight, reasons: preflight.blockers };
  }
  const plan = preflight.plan;
  if (!plan || plan.files.length === 0) {
    log('[push] 没有需要推送的变更');
    return { status: 'noop', summary, preflight, plan: undefined };
  }
  log(`[push] 预检通过：${plan.files.length} 个块待推送，planHash=${plan.planHash}`);

  const decision = await deps.approve(plan, preflight);
  if (!decision) {
    appendAudit(root, {
      tool: 'push',
      action: 'approval',
      decision: 'denied',
      planHash: plan.planHash,
      outcome: 'rejected',
      details: { files: plan.files.map((file) => file.rel) },
    });
    return { status: 'rejected', summary, preflight, plan, reasons: ['用户拒绝了推送'] };
  }
  appendAudit(root, {
    tool: 'push',
    action: 'approval',
    decision: 'approved',
    planHash: plan.planHash,
    details: { files: plan.files.map((file) => file.rel) },
  });

  // Re-check TIA state after approval: any change makes the plan stale.
  let freshMeta: ListBlocksResponse;
  try {
    freshMeta = await bridge.request<ListBlocksResponse>('listBlocks');
  } catch (error) {
    const reason = `批准后无法重新读取 TIA 状态：${error instanceof Error ? error.message : String(error)}`;
    appendAudit(root, { tool: 'push', action: 'end', planHash: plan.planHash, outcome: 'rejected', details: { reason } });
    return { status: 'stale', summary, preflight, plan, reasons: [reason] };
  }
  const staleReasons = checkPlanStale(plan, {
    projectPath: freshMeta.projectPath ?? deps.projectPath,
    plc: freshMeta.plc,
    remoteBlocks: freshMeta.blocks,
  });
  if (staleReasons.length > 0) {
    appendAudit(root, {
      tool: 'push',
      action: 'end',
      planHash: plan.planHash,
      outcome: 'rejected',
      details: { code: 'PLAN_STALE', reasons: staleReasons },
    });
    return { status: 'stale', summary, preflight, plan, reasons: staleReasons };
  }

  // Re-read local files and verify content hashes have not changed since preview.
  const files: Array<{ name: string; groupPath: string[]; kind: BlockExportKind; content: string; resourceContent?: string }> = [];
  for (const planned of plan.files) {
    const abs = path.join(root, ...planned.rel.split('/'));
    if (!fs.existsSync(abs)) {
      const reason = `${planned.rel} 在批准后被删除`;
      appendAudit(root, { tool: 'push', action: 'end', planHash: plan.planHash, outcome: 'rejected', details: { code: 'PLAN_STALE', reasons: [reason] } });
      return { status: 'stale', summary, preflight, plan, reasons: [reason] };
    }
    const content = fs.readFileSync(abs, 'utf8');
    const resource = readResource(root, planned.rel);
    const hash = hashBlockContent(planned.kind, content, resource);
    if (hash !== planned.contentHash) {
      const reason = `${planned.rel} 在批准后已被修改（内容哈希变化）`;
      appendAudit(root, { tool: 'push', action: 'end', planHash: plan.planHash, outcome: 'rejected', details: { code: 'PLAN_STALE', reasons: [reason] } });
      return { status: 'stale', summary, preflight, plan, reasons: [reason] };
    }
    files.push({
      name: planned.name,
      groupPath: planned.groupPath,
      kind: planned.kind,
      content,
      resourceContent: resource,
    });
  }

  const requestId = newRequestId();
  appendAudit(root, {
    tool: 'push',
    action: 'start',
    requestId,
    planHash: plan.planHash,
    details: { files: plan.files.map((file) => ({ rel: file.rel, action: file.action, contentHash: file.contentHash })) },
  });

  let response: PushResponse;
  try {
    response = await bridge.request<PushResponse>('push', { files, save: true, projectPath: plan.projectPath, plc: plan.plc });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log(`[push] 执行结果未知: ${message}`);
    recordUnsettled(root, plan, requestId);
    appendAudit(root, {
      tool: 'push',
      action: 'end',
      requestId,
      planHash: plan.planHash,
      outcome: 'unknown',
      details: { code: 'OUTCOME_UNKNOWN', message },
    });
    summary.failed.push(`执行结果未知（请求 ${requestId}）：${message}`);
    return {
      status: 'unknown',
      summary,
      requestId,
      plan,
      preflight,
      stages: stages({ write: 'unknown', readback: 'unknown', save: 'unknown' }),
      reasons: ['推送执行期间桥接中断或异常，写入结果未知；不会自动重试。请使用「核对未确认写入」命令确认 TIA 侧实际状态。'],
    };
  }

  const saved = response.saved === true && !response.saveError;
  if (!saved) summary.saveError = response.saveError || '博途未确认保存项目';
  const readbackFailed: string[] = [];
  const countMatches = response.results.length === plan.files.length;
  for (const [index, planned] of plan.files.entries()) {
    const result = response.results[index];
    if (!countMatches || !result?.ok || result.name !== planned.name ||
        result.kind !== planned.kind || !sameGroup(result.groupPath, planned.groupPath)) {
      summary.failed.push(planned.rel + ': ' + (result?.error || '桥接返回的写入结果与计划不匹配'));
    }
  }
  const failedCount = summary.failed.length;
  const writeStage = !failedCount ? 'done' : failedCount === plan.files.length ? 'failed' : 'partial';
  const saveStage = saved ? 'done' : response.saveError ? 'failed' : 'not-done';
  const verified: Manifest['blocks'] = {};
  // Openness can change BOM and line endings. Do not ignore source or resource changes.
  const normalize = (s?: string) => s?.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (saved && !failedCount) {
    try {
      const fresh = await bridge.request<ListBlocksResponse>('listBlocks');
      if (fresh.plc !== plan.plc || (fresh.projectPath && fresh.projectPath !== plan.projectPath)) {
        throw new Error('读回时目标项目或 PLC 已变化');
      }
      for (const [i, file] of plan.files.entries()) {
        try {
          const matches = (b: RemoteMeta | RemoteBlock) => b.name === file.name && sameGroup(b.groupPath, file.groupPath);
          const meta = fresh.blocks.find(matches);
          if (!meta || meta.consistent !== true) throw new Error('未找到一致的目标块，请在博途中核对编译状态');
          const exported = await bridge.request<{ projectPath?: string; plc: string; blocks: RemoteBlock[] }>('exportBlocks', {
            name: file.name, groupPath: file.groupPath,
          });
          const block = exported.blocks.find(matches);
          if (exported.plc !== plan.plc || (exported.projectPath && exported.projectPath !== plan.projectPath) ||
              !block || block.kind !== file.kind ||
              (block.modifiedDate && block.modifiedDate !== meta.modifiedDate) ||
              normalize(block.content) !== normalize(files[i].content) ||
              normalize(block.resourceContent) !== normalize(files[i].resourceContent)) {
            throw new Error(block?.error || '导出内容、格式或目标与计划不符，请核对博途生成的源文件');
          }
          verified[file.rel] = {
            name: file.name, groupPath: file.groupPath, kind: file.kind, language: file.language ?? meta.language,
            hash: file.contentHash, modifiedDate: meta.modifiedDate,
          };
        } catch (error) {
          readbackFailed.push(file.rel + '：' + String(error));
        }
      }
    } catch (error) {
      readbackFailed.push('无法读回目标：' + String(error));
    }
  }
  const readbackStage = !saved || failedCount ? 'not-done' : !readbackFailed.length ? 'done'
    : Object.keys(verified).length ? 'partial' : 'failed';
  const computedStages = stages({ write: writeStage, readback: readbackStage, save: saveStage });
  if (readbackStage === 'done') {
    Object.assign(manifest.blocks, verified);
    summary.pushed = plan.files.length;
  }
  const status = readbackStage === 'done' ? 'done' : writeStage === 'failed' ? 'failed' : 'partial';
  const outcome = status === 'done' ? 'succeeded' : status;
  appendAudit(root, {
    tool: 'push',
    action: 'end',
    requestId,
    planHash: plan.planHash,
    outcome,
    details: {
      stages: computedStages,
      pushed: summary.pushed,
      failed: failedCount,
      readbackFailed,
      saveError: response.saveError,
    },
  });
  return { status, summary, stages: computedStages, requestId, plan, preflight, readbackFailed };
}

export interface SettleResult {
  requestId: string;
  outcome: 'applied' | 'not-applied' | 'unknown';
  detail: string;
}

/**
 * Re-reads the TIA project to settle writes whose outcome was unknown.
 * Compares exported block content hashes with the planned content.
 */
export async function settleUnsettled(
  bridge: BridgeClient,
  root: string,
  log: (line: string) => void
): Promise<SettleResult[]> {
  const entries = readUnsettled(root);
  const results: SettleResult[] = [];
  for (const entry of entries) {
    if (entry.settled) {
      continue;
    }
    let applied = 0;
    let notApplied = 0;
    let unknown = 0;
    const details: string[] = [];
    for (const file of entry.files) {
      try {
        const response = await bridge.request<{ plc: string; blocks: Array<{ name: string; groupPath: string[]; kind: string; content?: string; resourceContent?: string; error?: string }> }>(
          'exportBlocks',
          { name: file.name, groupPath: file.groupPath }
        );
        const block = response.blocks.find((item) => item.name === file.name && sameGroup(item.groupPath, file.groupPath));
        if (!block) {
          notApplied++;
          details.push(`${file.rel}: 未找到`);
          continue;
        }
        if (block.kind === 'error' || !block.content) {
          unknown++;
          details.push(`${file.rel}: 读取失败 ${block.error ?? ''}`);
          continue;
        }
        const hash = hashBlockContent(block.kind as BlockExportKind, block.content, block.resourceContent);
        if (hash === file.contentHash) {
          applied++;
          details.push(`${file.rel}: 内容一致`);
        } else {
          unknown++;
          details.push(`${file.rel}: 内容与本地不一致`);
        }
      } catch (error) {
        unknown++;
        details.push(`${file.rel}: 读取异常 ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const outcome: SettleResult['outcome'] = unknown > 0 ? 'unknown' : applied === entry.files.length ? 'applied' : notApplied === entry.files.length ? 'not-applied' : 'unknown';
    if (outcome !== 'unknown') {
      entry.settled = { outcome, verifiedAt: new Date().toISOString() };
    }
    const detail = details.join('；');
    log(`[settle] ${entry.requestId}: ${outcome} — ${detail}`);
    appendAudit(root, {
      tool: 'push',
      action: 'settle',
      requestId: entry.requestId,
      planHash: entry.planHash,
      outcome,
      details: { detail },
    });
    results.push({ requestId: entry.requestId, outcome, detail });
  }
  writeUnsettled(root, entries);
  return results;
}

export function hasAuditRequest(root: string, requestId: string): boolean {
  return readAudit(root).some((record) => record.requestId === requestId);
}

export { hashBlockFiles };
