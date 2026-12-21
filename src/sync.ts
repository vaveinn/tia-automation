import * as fs from 'fs';
import * as path from 'path';
import { BridgeClient } from './bridge';
import {
  BlockExportKind,
  Manifest,
  ManifestEntry,
  blockCompanionRelPath,
  blockKey,
  blockRelPath,
  hashBlockContent,
  hashBlockFiles,
  languageFromLegacySuffix,
  normalizeLanguage,
  parseBlockFileName,
  sha256,
  writeManifest,
} from './manifest';
import { detectBlockLanguage } from './simaticml/block';
import { formatDiagnostic, validateBlockXml } from './simaticml/validate';

export interface RemoteBlock {
  name: string;
  groupPath: string[];
  kind: BlockExportKind | 'error';
  language?: string;
  blockType?: string;
  modifiedDate?: string;
  content?: string;
  resourceContent?: string;
  error?: string;
}

export interface RemoteMeta {
  name: string;
  groupPath: string[];
  language: string;
  blockType?: string;
  modifiedDate: string;
  consistent?: boolean;
}

export type SingleExportOutcome =
  | { status: 'written'; rel: string; abs: string; kind: BlockExportKind }
  | { status: 'conflict'; message: string }
  | { status: 'error'; message: string };

export interface PushItemResult {
  name: string;
  groupPath: string[];
  kind: string;
  ok: boolean;
  error?: string;
}

export interface PullSummary {
  written: number;
  unchanged: number;
  conflicts: string[];
  skipped: string[];
}

export interface PushSummary {
  pushed: number;
  unchanged: number;
  conflicts: string[];
  failed: string[];
  saveError?: string;
}

interface ExportBlocksResponse {
  plc: string;
  blocks: RemoteBlock[];
}

export interface ListBlocksResponse {
  projectPath?: string;
  plc: string;
  blocks: RemoteMeta[];
}

interface PushResponse {
  results: PushItemResult[];
  saved: boolean;
  saveError?: string;
}

export async function pullBlocks(
  bridge: BridgeClient,
  root: string,
  manifest: Manifest,
  log: (line: string) => void
): Promise<PullSummary> {
  const response = await bridge.request<ExportBlocksResponse>('exportBlocks');
  const summary: PullSummary = { written: 0, unchanged: 0, conflicts: [], skipped: [] };
  manifest.plc = response.plc;
  summary.conflicts.push(...migrateLegacyBlockFiles(root, manifest, log).conflicts);

  for (const block of response.blocks) {
    if (block.kind === 'error') {
      summary.skipped.push(`${block.name}: ${block.error ?? '导出失败'}`);
      continue;
    }

    const rel = blockRelPath(block.groupPath, block.name, block.kind);
    const content = block.content ?? '';
    const resourceContent = block.resourceContent;
    const newHash = hashBlockContent(block.kind, content, resourceContent);
    const abs = path.join(root, ...rel.split('/'));

    // A block that changed its on-disk format (e.g. legacy .xml → .s7dcl) replaces the old file.
    const previous = findEntryByBlockKey(manifest, blockKey(block.groupPath, block.name), rel);
    if (previous) {
      const [oldRel, oldEntry] = previous;
      const oldAbs = path.join(root, ...oldRel.split('/'));
      if (fs.existsSync(oldAbs)) {
        const oldHash = hashBlockFiles(root, oldRel);
        if (oldHash !== oldEntry.hash) {
          summary.conflicts.push(`${oldRel}（本地已修改，无法替换为 ${rel}）`);
          log(`[pull] 拒绝覆盖本地已修改的旧格式文件: ${oldRel}`);
          continue;
        }
        removeBlockFiles(root, oldRel);
        log(`[pull] 已替换旧格式文件 ${oldRel} → ${rel}`);
      }
      delete manifest.blocks[oldRel];
    }

    const entry = manifest.blocks[rel];
    if (fs.existsSync(abs)) {
      const localHash = hashBlockFiles(root, rel);
      if (localHash === newHash) {
        manifest.blocks[rel] = toEntry(block, newHash);
        summary.unchanged++;
        continue;
      }
      const localModified = !entry || localHash !== entry.hash;
      if (localModified) {
        summary.conflicts.push(rel);
        log(`[pull] 拒绝覆盖本地已修改文件: ${rel}`);
        continue;
      }
    }

    writeBlockFiles(root, rel, block.kind, content, resourceContent);
    manifest.blocks[rel] = toEntry(block, newHash);
    summary.written++;
  }

  writeManifest(root, manifest);
  return summary;
}

export async function pushBlocks(
  bridge: BridgeClient,
  root: string,
  manifest: Manifest,
  log: (line: string) => void
): Promise<PushSummary> {
  const summary: PushSummary = { pushed: 0, unchanged: 0, conflicts: [], failed: [] };
  const blocksDir = path.join(root, 'blocks');
  if (!fs.existsSync(blocksDir)) {
    log('[push] 工作区没有 blocks 目录，无可推送内容');
    return summary;
  }

  interface Candidate {
    rel: string;
    abs: string;
    name: string;
    groupPath: string[];
    kind: BlockExportKind;
    language?: string;
    hash: string;
    entry?: ManifestEntry;
  }

  summary.conflicts.push(...migrateLegacyBlockFiles(root, manifest, log).conflicts);

  const candidates: Candidate[] = [];
  for (const rel of listBlockFiles(blocksDir)) {
    const sub = rel.split('/').slice(1);
    const fileName = sub[sub.length - 1];
    const parsedName = parseBlockFileName(fileName);
    if (!parsedName) {
      continue;
    }
    const { name, kind } = parsedName;
    const groupPath = sub.slice(0, -1);
    const abs = path.join(root, ...rel.split('/'));
    const content = fs.readFileSync(abs, 'utf8');
    const resourceContent = kind === 'sd' ? readCompanion(root, rel) : undefined;
    const hash = hashBlockContent(kind, content, resourceContent);
    const entry = manifest.blocks[rel];
    if (entry && entry.hash === hash) {
      summary.unchanged++;
      continue;
    }
    candidates.push({
      rel,
      abs,
      name,
      groupPath,
      kind,
      language: normalizeLanguage(entry?.language),
      hash,
      entry,
    });
  }

  if (candidates.length === 0) {
    log('[push] 没有新增或修改的块');
    return summary;
  }

  const metaResponse = await bridge.request<ListBlocksResponse>('listBlocks');
  manifest.plc = metaResponse.plc;
  const remoteByKey = new Map<string, RemoteMeta>();
  for (const meta of metaResponse.blocks) {
    remoteByKey.set(blockKey(meta.groupPath, meta.name), meta);
  }

  const toPush: Candidate[] = [];
  for (const candidate of candidates) {
    const remote = remoteByKey.get(blockKey(candidate.groupPath, candidate.name));
    if (candidate.entry) {
      if (!remote) {
        summary.conflicts.push(`${candidate.rel}（TIA 中该块已不存在）`);
        continue;
      }
      if (remote.modifiedDate !== candidate.entry.modifiedDate) {
        summary.conflicts.push(`${candidate.rel}（TIA 侧已被修改）`);
        continue;
      }
    } else if (remote) {
      summary.conflicts.push(`${candidate.rel}（TIA 中已存在同名块但清单无记录）`);
      continue;
    }
    if (!candidate.language) {
      candidate.language = detectLanguageForPush(
        candidate.kind,
        fs.readFileSync(candidate.abs, 'utf8'),
        remote?.language
      );
    }
    toPush.push(candidate);
  }

  const validated: Candidate[] = [];
  for (const candidate of toPush) {
    const content = fs.readFileSync(candidate.abs, 'utf8');
    if (candidate.kind === 'xml') {
      const diagnostics = validateBlockXml(content);
      const errors = diagnostics.filter((item) => item.severity === 'error');
      if (errors.length > 0) {
        log(`[push] 校验失败 ${candidate.rel}: ${errors.map(formatDiagnostic).join('；')}`);
        const extra = errors.length > 1 ? ` 等 ${errors.length} 处` : '';
        summary.failed.push(`${candidate.rel}（校验失败：${formatDiagnostic(errors[0])}${extra}）`);
        continue;
      }
      diagnostics
        .filter((item) => item.severity === 'warning')
        .forEach((item) => log(`[push] 校验警告 ${candidate.rel}: ${formatDiagnostic(item)}`));
    }
    validated.push(candidate);
  }

  if (validated.length > 0) {
    const files = validated.map((c) => {
      const file: {
        name: string;
        groupPath: string[];
        kind: BlockExportKind;
        content: string;
        resourceContent?: string;
      } = {
        name: c.name,
        groupPath: c.groupPath,
        kind: c.kind,
        content: fs.readFileSync(c.abs, 'utf8'),
      };
      if (c.kind === 'sd') {
        const resource = readCompanion(root, c.rel);
        if (resource !== undefined) {
          file.resourceContent = resource;
        }
      }
      return file;
    });

    const pushResponse = await bridge.request<PushResponse>('push', { files, save: true, projectPath: manifest.projectPath, plc: manifest.plc });
    if (!pushResponse.saved || pushResponse.saveError || pushResponse.results.length !== files.length ||
        pushResponse.results.some(r => !r.ok)) {
      summary.saveError = pushResponse.saveError ?? '导入或保存未完成';
      summary.failed.push(...pushResponse.results.filter(r => !r.ok).map(r => r.name + ': ' + r.error));
      return summary;
    }

    let freshMeta: Map<string, RemoteMeta> | undefined;
    if (pushResponse.results.some((r) => r.ok)) {
      try {
        const refreshed = await bridge.request<ListBlocksResponse>('listBlocks');
        freshMeta = new Map<string, RemoteMeta>();
        for (const meta of refreshed.blocks) {
          freshMeta.set(blockKey(meta.groupPath, meta.name), meta);
        }
      } catch (error) {
        log(`[push] 推送后刷新元数据失败: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    pushResponse.results.forEach((result, index) => {
      const candidate = validated[index];
      if (!candidate) {
        return;
      }
      if (result.ok) {
        const meta = freshMeta?.get(blockKey(candidate.groupPath, candidate.name));
        manifest.blocks[candidate.rel] = {
          name: candidate.name,
          groupPath: candidate.groupPath,
          kind: candidate.kind,
          language: candidate.language,
          hash: candidate.hash,
          modifiedDate: meta?.modifiedDate ?? candidate.entry?.modifiedDate ?? '',
        };
        summary.pushed++;
      } else {
        summary.failed.push(`${candidate.rel}: ${result.error ?? '推送失败'}`);
      }
    });
  }

  writeManifest(root, manifest);
  return summary;
}

export async function fetchRemoteBlock(
  bridge: BridgeClient,
  name: string,
  groupPath: string[]
): Promise<RemoteBlock> {
  const response = await bridge.request<ExportBlocksResponse>('exportBlocks', { name, groupPath });
  const block = response.blocks.find((b) => b.name === name && sameGroupPath(b.groupPath, groupPath));
  if (!block) {
    throw new Error('在 TIA 中未找到该块');
  }
  if (block.kind === 'error') {
    throw new Error(block.error ?? '导出失败');
  }
  return block;
}

export async function exportSingleBlock(
  bridge: BridgeClient,
  root: string,
  manifest: Manifest,
  name: string,
  groupPath: string[],
  log: (line: string) => void
): Promise<SingleExportOutcome> {
  const response = await bridge.request<ExportBlocksResponse>('exportBlocks', { name, groupPath });
  manifest.plc = response.plc;
  const block = response.blocks.find((b) => b.name === name && sameGroupPath(b.groupPath, groupPath));
  if (!block) {
    return { status: 'error', message: '在 TIA 中未找到该块' };
  }
  if (block.kind === 'error') {
    return { status: 'error', message: block.error ?? '导出失败' };
  }

  for (const conflict of migrateLegacyBlockFiles(root, manifest, log).conflicts) {
    log(`[pull] 迁移冲突: ${conflict}`);
  }
  const rel = blockRelPath(block.groupPath, block.name, block.kind);
  const content = block.content ?? '';
  const resourceContent = block.resourceContent;
  const newHash = hashBlockContent(block.kind, content, resourceContent);
  const abs = path.join(root, ...rel.split('/'));

  const previous = findEntryByBlockKey(manifest, blockKey(block.groupPath, block.name), rel);
  if (previous) {
    const [oldRel, oldEntry] = previous;
    const oldAbs = path.join(root, ...oldRel.split('/'));
    if (fs.existsSync(oldAbs)) {
      const oldHash = hashBlockFiles(root, oldRel);
      if (oldHash !== oldEntry.hash) {
        log(`[pull] 拒绝覆盖本地已修改文件: ${oldRel}`);
        return { status: 'conflict', message: `本地文件已修改，已取消覆盖: ${oldRel}` };
      }
      removeBlockFiles(root, oldRel);
    }
    delete manifest.blocks[oldRel];
  }

  const entry = manifest.blocks[rel];
  if (fs.existsSync(abs)) {
    const localHash = hashBlockFiles(root, rel);
    if (localHash !== newHash) {
      const localModified = !entry || localHash !== entry.hash;
      if (localModified) {
        log(`[pull] 拒绝覆盖本地已修改文件: ${rel}`);
        return { status: 'conflict', message: `本地文件已修改，已取消覆盖: ${rel}` };
      }
    }
  }

  writeBlockFiles(root, rel, block.kind, content, resourceContent);
  manifest.blocks[rel] = toEntry(block, newHash);
  writeManifest(root, manifest);
  log(`[pull] 已拉取块: ${rel}`);
  return { status: 'written', rel, abs, kind: block.kind };
}

function sameGroupPath(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((segment, index) => segment === right[index]);
}

function toEntry(block: RemoteBlock, hash: string): ManifestEntry {
  return {
    name: block.name,
    groupPath: block.groupPath,
    kind: block.kind === 'error' ? 'xml' : block.kind,
    language: normalizeLanguage(block.language),
    hash,
    modifiedDate: block.modifiedDate ?? '',
  };
}

function findEntryByBlockKey(
  manifest: Manifest,
  key: string,
  excludeRel?: string
): [string, ManifestEntry] | undefined {
  for (const [rel, entry] of Object.entries(manifest.blocks)) {
    if (rel !== excludeRel && blockKey(entry.groupPath, entry.name) === key) {
      return [rel, entry];
    }
  }
  return undefined;
}

function readCompanion(root: string, rel: string): string | undefined {
  const companionRel = blockCompanionRelPath(rel);
  if (!companionRel) {
    return undefined;
  }
  const abs = path.join(root, ...companionRel.split('/'));
  return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : undefined;
}

function writeBlockFiles(
  root: string,
  rel: string,
  kind: BlockExportKind,
  content: string,
  resourceContent?: string
): void {
  const abs = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, Buffer.from(content, 'utf8'));
  if (kind === 'sd') {
    const companionRel = blockCompanionRelPath(rel);
    if (companionRel) {
      const companionAbs = path.join(root, ...companionRel.split('/'));
      fs.writeFileSync(companionAbs, Buffer.from(resourceContent ?? '', 'utf8'));
    }
  }
}

function removeBlockFiles(root: string, rel: string): void {
  const paths = [rel];
  const companion = blockCompanionRelPath(rel);
  if (companion) {
    paths.push(companion);
  }
  for (const item of paths) {
    const abs = path.join(root, ...item.split('/'));
    try {
      if (fs.existsSync(abs)) {
        fs.unlinkSync(abs);
      }
    } catch {
      // Keep going with the remaining files.
    }
  }
}

export interface MigrationResult {
  renamed: string[];
  conflicts: string[];
}

/**
 * Migrates legacy language-qualified XML names (`Foo.lad.xml`, `Foo.db.xml`, …)
 * to the standard `.xml` suffix and updates manifest entries.
 */
export function migrateLegacyBlockFiles(
  root: string,
  manifest: Manifest,
  log: (line: string) => void
): MigrationResult {
  const result: MigrationResult = { renamed: [], conflicts: [] };
  const blocksDir = path.join(root, 'blocks');
  if (!fs.existsSync(blocksDir)) {
    return result;
  }
  for (const rel of listBlockFiles(blocksDir)) {
    const parts = rel.split('/');
    const fileName = parts[parts.length - 1];
    const parsedName = parseBlockFileName(fileName);
    if (!parsedName || parsedName.kind !== 'xml' || !parsedName.legacy) {
      continue;
    }
    const language = languageFromLegacySuffix(parsedName.suffix);
    const abs = path.join(root, ...rel.split('/'));
    parts[parts.length - 1] = `${parsedName.name}.xml`;
    const newRel = parts.join('/');
    const newAbs = path.join(root, ...newRel.split('/'));
    const entry = manifest.blocks[rel] ?? manifest.blocks[newRel];
    if (fs.existsSync(newAbs)) {
      let same = false;
      try {
        same = sha256(fs.readFileSync(abs)) === sha256(fs.readFileSync(newAbs));
      } catch {
        same = false;
      }
      if (!same) {
        const message = `${rel} → ${newRel}（目标文件已存在且内容不同）`;
        result.conflicts.push(message);
        log(`[sync] 跳过重命名 ${rel}：目标 ${newRel} 已存在且内容不同`);
        continue;
      }
      fs.unlinkSync(abs);
      log(`[sync] 已移除重复旧文件 ${rel}（与 ${newRel} 内容相同）`);
    } else {
      fs.renameSync(abs, newAbs);
      log(`[sync] 已重命名 ${rel} → ${newRel}`);
    }
    if (entry) {
      delete manifest.blocks[rel];
      if (!entry.language && language) {
        entry.language = language;
      }
      manifest.blocks[newRel] = entry;
    }
    result.renamed.push(newRel);
  }
  if (result.renamed.length > 0) {
    writeManifest(root, manifest);
  }
  return result;
}

function detectLanguageForPush(
  kind: BlockExportKind,
  content: string,
  remoteLanguage?: string
): string | undefined {
  const remote = normalizeLanguage(remoteLanguage);
  if (remote) {
    return remote;
  }
  if (kind === 'scl') {
    return 'SCL';
  }
  if (kind === 'db') {
    return 'DB';
  }
  if (kind === 'sd') {
    const match = content.match(/S7_(?:PreferredLanguage|Language)\s*:=\s*"([^"]+)"/i);
    return normalizeLanguage(match?.[1]);
  }
  return detectBlockLanguage(content);
}

export function listBlockFiles(blocksDir: string): string[] {
  const files: string[] = [];

  const walk = (dir: string, relative: string[]) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        walk(path.join(dir, entry.name), [...relative, entry.name]);
      } else if (entry.isFile()) {
        files.push(['blocks', ...relative, entry.name].join('/'));
      }
    }
  };

  walk(blocksDir, []);
  return files;
}
