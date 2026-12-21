import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { BridgeClient } from '../src/bridge';
import { Manifest, blockRelPath, hashBlockContent, writeManifest } from '../src/manifest';
import { buildPushPlan, checkPlanStale, runPreflight } from '../src/preflight';
import { pushWithApproval, readUnsettled, settleUnsettled } from '../src/pushWorkflow';
import { RemoteMeta } from '../src/sync';

const VALID_SCL = `FUNCTION "Util" : Void
VAR_INPUT
    A : Int;
END_VAR
BEGIN
    "Motor".Run := TRUE;
END_FUNCTION
`;

function workspace(run: (root: string, manifest: Manifest) => Promise<void> | void) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tia-preflight-'));
  const manifest: Manifest = { projectPath: 'C:/Demo/Demo.ap21', plc: 'PLC_1', blocks: {} };
  try {
    writeManifest(root, manifest);
    return Promise.resolve(run(root, manifest)).finally(() => fs.rmSync(root, { recursive: true, force: true }));
  } catch (error) {
    fs.rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

function writeBlock(root: string, rel: string, content: string) {
  const abs = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf8');
}

function metaOf(blocks: RemoteMeta[], groupPath: string[], name: string): RemoteMeta | undefined {
  return blocks.find((item) => item.name === name && item.groupPath.join('/') === groupPath.join('/'));
}

test('预检：生成确定性的推送计划与 planHash', async () => {
  await workspace((root, manifest) => {
    const rel = blockRelPath(['Group'], 'Util', 'scl');
    writeBlock(root, rel, VALID_SCL);
    const remote: RemoteMeta[] = [];
    const first = runPreflight({ root, manifest, remoteBlocks: remote, projectPath: manifest.projectPath, plc: 'PLC_1' });
    const second = runPreflight({ root, manifest, remoteBlocks: remote, projectPath: manifest.projectPath, plc: 'PLC_1' });
    assert.equal(first.blockers.length, 0);
    assert.ok(first.plan);
    assert.equal(first.plan!.files.length, 1);
    assert.equal(first.plan!.files[0].action, 'create');
    assert.equal(first.plan!.planHash, second.plan!.planHash);
    assert.equal(first.plan!.planId, first.plan!.planHash.slice(0, 16));

    const changed = buildPushPlan({ ...first.planBase, files: [{ ...first.planBase.files[0], contentHash: 'b'.repeat(64) }] });
    assert.notEqual(changed.planHash, first.plan!.planHash);
  });
});

test('预检：XML 校验错误与冲突阻止推送', async () => {
  await workspace((root, manifest) => {
    const badXml = fs.readFileSync(path.resolve(__dirname, '..', 'test', 'fixtures', 'lad-basic.xml'), 'utf8').replace(/<Powerrail \/>/g, '');
    writeBlock(root, 'blocks/Bad.xml', badXml);
    const result = runPreflight({ root, manifest, remoteBlocks: [], projectPath: manifest.projectPath, plc: 'PLC_1' });
    assert.ok(result.blockers.length > 0);
    assert.equal(result.plan, undefined);
    assert.ok(result.items.some((item) => item.status === 'blocked'));
  });
});

test('预检：远程修改时间变化判定计划过期', async () => {
  await workspace((root, manifest) => {
    const rel = blockRelPath(['Group'], 'Util', 'scl');
    writeBlock(root, rel, VALID_SCL);
    manifest.blocks[rel] = {
      name: 'Util',
      groupPath: ['Group'],
      kind: 'scl',
      language: 'SCL',
      hash: hashBlockContent('scl', 'OLD'),
      modifiedDate: '2026-01-01T00:00:00Z',
    };
    const remote: RemoteMeta[] = [{ name: 'Util', groupPath: ['Group'], language: 'SCL', modifiedDate: '2026-01-01T00:00:00Z', consistent: true }];
    const result = runPreflight({ root, manifest, remoteBlocks: remote, projectPath: manifest.projectPath, plc: 'PLC_1' });
    assert.ok(result.plan);
    assert.equal(result.plan!.files[0].action, 'overwrite');
    const reasons = checkPlanStale(result.plan!, {
      projectPath: manifest.projectPath,
      plc: 'PLC_1',
      remoteBlocks: [{ ...remote[0], modifiedDate: '2026-01-02T00:00:00Z' }],
    });
    assert.ok(reasons.some((reason) => reason.includes('修改时间')));
    const same = checkPlanStale(result.plan!, { projectPath: manifest.projectPath, plc: 'PLC_1', remoteBlocks: remote });
    assert.deepEqual(same, []);
  });
});

test('推送工作流：批准后执行、读回、写清单并记录审计链', async () => {
  await workspace(async (root, manifest) => {
    const rel = blockRelPath(['Group'], 'Util', 'scl');
    writeBlock(root, rel, VALID_SCL);
    let remoteBlocks: RemoteMeta[] = [];
    let pushCalls = 0;
    const bridge = {
      request: async (method: string, params: Record<string, unknown>) => {
        if (method === 'listBlocks') {
          return { plc: 'PLC_1', blocks: remoteBlocks };
        }
        if (method === 'exportBlocks') {
          return { plc: 'PLC_1', blocks: remoteBlocks.map(b => ({ ...b, kind: 'scl', content: VALID_SCL })) };
        }
        if (method === 'push') {
          pushCalls++;
          const files = params.files as Array<{ name: string; groupPath: string[] }>;
          remoteBlocks = files.map((file) => ({
            name: file.name,
            groupPath: file.groupPath,
            language: 'SCL',
            modifiedDate: '2026-02-01T00:00:00Z',
            consistent: true,
          }));
          return { results: files.map((file) => ({ name: file.name, groupPath: file.groupPath, kind: 'scl', ok: true })), saved: true };
        }
        throw new Error(`unexpected method ${method}`);
      },
    } as unknown as BridgeClient;

    let approvedPlanHash = '';
    const result = await pushWithApproval({
      bridge,
      root,
      manifest,
      projectPath: manifest.projectPath,
      plc: 'PLC_1',
      log: () => {},
      approve: async (plan) => {
        approvedPlanHash = plan.planHash;
        return true;
      },
    });
    assert.equal(result.status, 'done');
    assert.equal(pushCalls, 1);
    assert.equal(result.summary.pushed, 1);
    assert.equal(result.stages?.write, 'done');
    assert.equal(result.stages?.readback, 'done');
    assert.equal(result.stages?.save, 'done');
    assert.equal(manifest.blocks[rel].modifiedDate, '2026-02-01T00:00:00Z');
    assert.equal(manifest.blocks[rel].hash, hashBlockContent('scl', VALID_SCL));
    assert.ok(approvedPlanHash.length === 64);
    const verify = await import('../src/audit').then((module) => module.verifyAudit(root));
    assert.equal(verify.ok, true);
    assert.ok(verify.count >= 3);
  });
});

test('推送工作流：拒绝批准不写入；批准后目标变化返回 PLAN_STALE', async () => {
  await workspace(async (root, manifest) => {
    const rel = blockRelPath(['Group'], 'Util', 'scl');
    writeBlock(root, rel, VALID_SCL);
    manifest.blocks[rel] = {
      name: 'Util',
      groupPath: ['Group'],
      kind: 'scl',
      language: 'SCL',
      hash: hashBlockContent('scl', 'OLD'),
      modifiedDate: '2026-01-01T00:00:00Z',
    };
    let remoteBlocks: RemoteMeta[] = [{ name: 'Util', groupPath: ['Group'], language: 'SCL', modifiedDate: '2026-01-01T00:00:00Z', consistent: true }];
    let pushes = 0;
    const bridge = {
      request: async (method: string) => {
        if (method === 'listBlocks') {
          return { plc: 'PLC_1', blocks: remoteBlocks };
        }
        if (method === 'push') {
          pushes++;
          return { results: [], saved: true };
        }
        throw new Error(`unexpected method ${method}`);
      },
    } as unknown as BridgeClient;

    const rejected = await pushWithApproval({
      bridge,
      root,
      manifest,
      projectPath: manifest.projectPath,
      plc: 'PLC_1',
      log: () => {},
      approve: async () => false,
    });
    assert.equal(rejected.status, 'rejected');
    assert.equal(pushes, 0);

    const stale = await pushWithApproval({
      bridge,
      root,
      manifest,
      projectPath: manifest.projectPath,
      plc: 'PLC_1',
      log: () => {},
      approve: async () => {
        remoteBlocks = [{ ...remoteBlocks[0], modifiedDate: '2026-01-03T00:00:00Z' }];
        return true;
      },
    });
    assert.equal(stale.status, 'stale');
    assert.equal(pushes, 0);
    assert.ok(stale.reasons && stale.reasons.length > 0);
  });
});

test('推送工作流：执行中断记为结果未知且不自动重试，可回读核对', async () => {
  await workspace(async (root, manifest) => {
    const rel = blockRelPath(['Group'], 'Util', 'scl');
    writeBlock(root, rel, VALID_SCL);
    let exported = false;
    const bridge = {
      request: async (method: string) => {
        if (method === 'listBlocks') {
          return {
            plc: 'PLC_1',
            blocks: exported
              ? [{ name: 'Util', groupPath: ['Group'], language: 'SCL', modifiedDate: '2026-03-01T00:00:00Z', consistent: true }]
              : [],
          };
        }
        if (method === 'push') {
          throw new Error('桥接进程已退出');
        }
        if (method === 'exportBlocks') {
          return {
            plc: 'PLC_1',
            blocks: [{ name: 'Util', groupPath: ['Group'], kind: 'scl', language: 'SCL', content: VALID_SCL, modifiedDate: '2026-03-01T00:00:00Z' }],
          };
        }
        throw new Error(`unexpected method ${method}`);
      },
    } as unknown as BridgeClient;

    const result = await pushWithApproval({
      bridge,
      root,
      manifest,
      projectPath: manifest.projectPath,
      plc: 'PLC_1',
      log: () => {},
      approve: async () => true,
    });
    assert.equal(result.status, 'unknown');
    assert.equal(result.stages?.write, 'unknown');
    const entries = readUnsettled(root);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].requestId, result.requestId);

    exported = true;
    const settled = await settleUnsettled(bridge, root, () => {});
    assert.equal(settled.length, 1);
    assert.equal(settled[0].outcome, 'applied');
    assert.equal(readUnsettled(root)[0].settled?.outcome, 'applied');
  });
});

for (const scenario of ['saveError', 'unsaved', 'wrongContent', 'wrongTarget', 'missingResult', 'wrongResult', 'wrongFormat'] as const) {
  test('写入未验证时保留旧清单：' + scenario, async () => {
    await workspace(async (root, manifest) => {
      const rel = 'blocks/Util.scl';
      writeBlock(root, rel, VALID_SCL);
      let written = false;
      const meta = { name: 'Util', groupPath: [], language: 'SCL', modifiedDate: '2026-01-01', consistent: true };
      const bridge = {
        request: async (method: string) => {
          if (method === 'listBlocks') return { plc: 'PLC_1', blocks: written ? [meta] : [] };
          if (method === 'push') {
            written = true;
            return {
              results: scenario === 'missingResult' ? [] : [{ ...meta, name: scenario === 'wrongResult' ? 'Other' : 'Util', kind: 'scl', ok: true }],
              saved: !['saveError', 'unsaved'].includes(scenario),
              saveError: scenario === 'saveError' ? 'disk full' : undefined,
            };
          }
          if (method === 'exportBlocks') return {
            plc: scenario === 'wrongTarget' ? 'PLC_2' : 'PLC_1',
            blocks: [{ ...meta, kind: scenario === 'wrongFormat' ? 'xml' : 'scl',
              content: scenario === 'wrongContent' ? VALID_SCL.replace('TRUE', 'FALSE') : VALID_SCL }],
          };
          throw new Error(method);
        },
      } as unknown as BridgeClient;
      const deps = { bridge, root, manifest, projectPath: manifest.projectPath, plc: manifest.plc, log: () => {}, approve: async () => true };
      const result = await pushWithApproval(deps);
      assert.notEqual(result.status, 'done');
      assert.equal(result.summary.pushed, 0);
      assert.equal(manifest.blocks[rel], undefined);
      assert.equal((await pushWithApproval(deps)).status, 'blocked');
    });
  });
}

for (const changed of [false, true]) {
  test(changed ? 'SD 资源读回不一致时整批保留原清单' : '回读允许 BOM 和换行差异', async () => {
    await workspace(async (root, manifest) => {
      const dcl = '{ S7_PreferredLanguage := "LAD" }\nFUNCTION "NewLad" : Void\nNETWORK\nEND_NETWORK\nEND_FUNCTION\n';
      const res = 'MultiLingualTexts:\n  - id: MLC_1\n    zh-CN: 标题\n';
      writeBlock(root, 'blocks/Util.scl', VALID_SCL);
      writeBlock(root, 'blocks/NewLad.s7dcl', dcl);
      writeBlock(root, 'blocks/NewLad.s7res', res);
      const blocks = [
        { name: 'NewLad', language: 'LAD', kind: 'sd', content: dcl, resourceContent: changed ? res + 'x' : res },
        { name: 'Util', language: 'SCL', kind: 'scl', content: '\uFEFF' + VALID_SCL.replaceAll('\n', '\r\n') },
      ].map(block => ({ ...block, groupPath: [], consistent: true, modifiedDate: 'm1' }));
      let written = false;
      const bridge = {
        request: async (method: string, params: { files: object[] }) => {
          if (method === 'listBlocks') return { plc: 'PLC_1', blocks: written ? blocks : [] };
          if (method === 'push') {
            written = true;
            return { saved: true, results: params.files.map(file => ({ ...file, ok: true })) };
          }
          if (method === 'exportBlocks') return { plc: 'PLC_1', blocks };
          throw new Error(method);
        },
      } as unknown as BridgeClient;
      const result = await pushWithApproval({
        bridge, root, manifest, projectPath: manifest.projectPath, plc: manifest.plc, log: () => {}, approve: async () => true,
      });
      assert.equal(result.status, changed ? 'partial' : 'done');
      assert.equal(Object.keys(manifest.blocks).length, changed ? 0 : 2);
    });
  });
}
