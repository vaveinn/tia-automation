import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { computeDbLayout } from '../src/analysis/dbLayout';
import { compareBlockFiles } from '../src/analysis/diff';
import { buildWorkspaceIndex, indexBlockFile } from '../src/analysis/index';
import { describeLadNetwork } from '../src/analysis/ladText';
import {
  impactSymbol,
  queryCallers,
  queryReadOnlyUnwritten,
  queryReferences,
  queryUnusedDefinitions,
  queryWriteOnly,
  traceSymbol,
} from '../src/analysis/references';
import { extractStateMachinesFromTokens, parseScl, tokenizeScl } from '../src/analysis/scl';
import { analyzeWorkspace } from '../src/analysis/semantic';
import { parseBlockXml } from '../src/simaticml/block';
import { parseSdSource } from '../src/simaticml/sd';
import { LadBlock } from '../src/simaticml/model';

function withWorkspace(files: Record<string, string>, run: (root: string) => void) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tia-analysis-'));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const abs = path.join(root, ...rel.split('/'));
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content, 'utf8');
    }
    run(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const STATE_SCL = `FUNCTION_BLOCK "FB_Step"
{ S7_Optimized_Access := 'TRUE' }
VERSION : 0.1
VAR_INPUT
    Start : Bool;
END_VAR
VAR
    state : Int;
    inst : TON;
END_VAR
VAR_TEMP
    tmpTimer : TON;
END_VAR
BEGIN
    #tmpTimer(IN := "Motor".Run, PT := T#100ms);
    #inst(IN := #Start, PT := T#1s);
    "Data".Used := #Start;
    CASE #state OF
        0:
            "Motor".Run := TRUE;
            IF #Start THEN
                #state := 1;
            END_IF;
        1, 2:
            "Motor".Run := FALSE;
            #state := 3;
        3:
            ;
    END_CASE;
END_FUNCTION_BLOCK
`;

test('SCL 解析：接口、调用、读写点与 CASE 状态机', () => {
  const parsed = parseScl(STATE_SCL);
  assert.equal(parsed.name, 'FB_Step');
  assert.equal(parsed.blockType, 'FB');
  assert.equal(parsed.members.find((m) => m.name === 'state')?.section, 'Static');
  assert.equal(parsed.members.find((m) => m.name === 'tmpTimer')?.dataType, 'TON');

  const machines = extractStateMachinesFromTokens(parsed.bodyTokens, 'FB_Step', 'blocks/FB_Step.scl');
  assert.equal(machines.length, 1);
  const machine = machines[0];
  assert.deepEqual(machine.states, ['0', '1', '2', '3']);
  assert.equal(machine.variable, 'state');
  assert.equal(machine.start, '0');
  assert.deepEqual(machine.noExit, ['3']);
  assert.deepEqual(machine.noEntry, ['2']);
  assert.ok(machine.transitions.some((t) => t.from === '0' && t.to === '1'));
  assert.ok(machine.transitions.some((t) => t.from === '2' && t.to === '3'));
  assert.ok(machine.mermaid.includes('stateDiagram-v2'));
  assert.ok(machine.mermaid.includes('s0 --> s1'));
});

test('SCL 符号读写方向：赋值、输出参数与调用参数', () => {
  const tokens = tokenizeScl('"Motor".Run := TRUE; #state := "Motor".Run;');
  const parsed = parseScl('FUNCTION "F" : Void\nBEGIN\n"Motor".Run := TRUE;\n#state := "Motor".Run;\nEND_FUNCTION');
  const sites = parsed.sites.filter((s) => !s.local);
  const motor = sites.filter((s) => s.components[0] === 'Motor');
  assert.equal(motor.length, 2);
  assert.equal(motor[0].access, 'write');
  assert.equal(motor[1].access, 'read');
  assert.ok(tokens.length > 0);
});

test('工作区索引：引用、调用图、追踪、影响面、未使用与只读未写', () => {
  const files: Record<string, string> = {
    'blocks/Main.xml': fs.readFileSync(path.resolve(__dirname, '..', 'test', 'fixtures', 'lad-basic.xml'), 'utf8'),
    'blocks/Lib/FB_Step.scl': STATE_SCL,
    'blocks/Data.db': `DATA_BLOCK "Data"
{ S7_Optimized_Access := 'FALSE' }
VAR
    Used : Bool;
    Unused : Int;
END_VAR
BEGIN
END_DATA_BLOCK
`,
  };
  withWorkspace(files, (root) => {
    const index = buildWorkspaceIndex(root);
    assert.equal(index.blocks.length, 3);
    const names = index.blocks.map((b) => b.name).sort();
    assert.deepEqual(names, ['Data', 'DemoFC', 'FB_Step']);

    const callers = queryCallers(index, 'DemoFC');
    assert.equal(callers.error, undefined);

    const refs = queryReferences(index, '"Motor".Run');
    assert.ok(refs.rows.length >= 1);
    assert.ok(refs.rows.some((row) => row.block === 'blocks/Lib/FB_Step.scl'));

    const trace = traceSymbol(index, '"Motor".Run', 3);
    assert.ok(trace.rows.some((hop) => hop.block.includes('Main.xml')) === false);
    // Writing "Motor".Run triggers a hop from the readers in the same network.
    const readers = index.blocks.find((b) => b.name === 'FB_Step')!;
    const writes = readers.sites.filter((s) => s.components[0] === 'Motor' && s.access === 'write');
    assert.ok(writes.length > 0);

    const impact = impactSymbol(index, '"Motor".Run', 3);
    assert.equal(impact.targetKind, 'symbol');
    assert.ok(impact.rows.some((row) => row.kind === 'reader' && row.block.includes('FB_Step')));

    const unused = queryUnusedDefinitions(index);
    assert.ok(unused.rows.some((row) => row.symbol.includes('Unused')));
    assert.ok(!unused.rows.some((row) => row.symbol.includes('Used')));

    const readOnly = queryReadOnlyUnwritten(index);
    assert.ok(Array.isArray(readOnly.rows));
    const writeOnly = queryWriteOnly(index);
    assert.ok(Array.isArray(writeOnly.rows));
  });
});

test('语义规则：Temp 实例、多线圈、CASE 无出口', () => {
  const scl = STATE_SCL.replace('state : Int;', 'state : Int;').replace('"Motor".Run := FALSE;', '"Motor".Run := FALSE;');
  const files: Record<string, string> = {
    'blocks/FB_Step.scl': scl,
    'blocks/DupCoil.xml': `<?xml version="1.0" encoding="utf-8"?>
<Document><Engineering version="V21" /><SW.Blocks.FB ID="0"><AttributeList><Name>DupCoil</Name><ProgrammingLanguage>LAD</ProgrammingLanguage>
<Interface><Sections xmlns="http://www.siemens.com/automation/Openness/SW/Interface/v5"><Section Name="Input"><Member Name="A" Datatype="Bool" /></Section></Sections></Interface>
</AttributeList><ObjectList>
<SW.Blocks.CompileUnit ID="1"><AttributeList><NetworkSource><FlgNet xmlns="http://www.siemens.com/automation/Openness/SW/NetworkSource/FlgNet/v5">
<Parts>
<Access Scope="LocalVariable" UId="11"><Symbol><Component Name="A" /></Symbol></Access>
<Access Scope="GlobalVariable" UId="12"><Symbol><Component Name="Out" /></Symbol></Access>
<Access Scope="GlobalVariable" UId="13"><Symbol><Component Name="Out" /></Symbol></Access>
<Part Name="Contact" UId="21" /><Part Name="Coil" UId="22" />
</Parts>
<Wires>
<Wire UId="31"><Powerrail /><NameCon UId="21" Name="in" /></Wire>
<Wire UId="32"><IdentCon UId="11" /><NameCon UId="21" Name="operand" /></Wire>
<Wire UId="33"><NameCon UId="21" Name="out" /><NameCon UId="22" Name="in" /></Wire>
<Wire UId="34"><IdentCon UId="12" /><NameCon UId="22" Name="operand" /></Wire>
</Wires></FlgNet></NetworkSource><ProgrammingLanguage>LAD</ProgrammingLanguage></AttributeList></SW.Blocks.CompileUnit>
<SW.Blocks.CompileUnit ID="2"><AttributeList><NetworkSource><FlgNet xmlns="http://www.siemens.com/automation/Openness/SW/NetworkSource/FlgNet/v5">
<Parts>
<Access Scope="LocalVariable" UId="14"><Symbol><Component Name="A" /></Symbol></Access>
<Access Scope="GlobalVariable" UId="15"><Symbol><Component Name="Out" /></Symbol></Access>
<Part Name="Contact" UId="23" /><Part Name="Coil" UId="24" />
</Parts>
<Wires>
<Wire UId="35"><Powerrail /><NameCon UId="23" Name="in" /></Wire>
<Wire UId="36"><IdentCon UId="14" /><NameCon UId="23" Name="operand" /></Wire>
<Wire UId="37"><NameCon UId="23" Name="out" /><NameCon UId="24" Name="in" /></Wire>
<Wire UId="38"><IdentCon UId="15" /><NameCon UId="24" Name="operand" /></Wire>
</Wires></FlgNet></NetworkSource><ProgrammingLanguage>LAD</ProgrammingLanguage></AttributeList></SW.Blocks.CompileUnit>
</ObjectList></SW.Blocks.FB></Document>`,
  };
  withWorkspace(files, (root) => {
    const index = buildWorkspaceIndex(root);
    const findings = analyzeWorkspace(index);
    const rules = new Set(findings.map((f) => f.rule));
    assert.ok(rules.has('temp-instance'), `expected temp-instance, got ${[...rules].join(',')}`);
    assert.ok(rules.has('case-no-exit'));
    assert.ok(rules.has('multi-assign-coil'));
    const tempFinding = findings.find((f) => f.rule === 'temp-instance')!;
    assert.ok(tempFinding.message.includes('tmpTimer'));
  });
});

test('DB 标准访问偏移表：位打包、字对齐、Struct 与 String', () => {
  const result = computeDbLayout(
    'LayoutDB',
    [
      { name: 'flag1', dataType: 'Bool', section: 'Static', line: 1 },
      { name: 'flag2', dataType: 'Bool', section: 'Static', line: 2 },
      { name: 'count', dataType: 'Int', section: 'Static', line: 3 },
      {
        name: 'motor',
        dataType: 'Struct',
        section: 'Static',
        line: 4,
        children: [
          { name: 'run', dataType: 'Bool', section: 'Static', line: 5 },
          { name: 'speed', dataType: 'Real', section: 'Static', line: 6 },
        ],
      },
    ],
    { dbNumber: '10' }
  );
  const byPath = new Map(result.rows.map((row) => [row.symbolPath, row]));
  assert.equal(byPath.get('"LayoutDB".flag1')?.byteOffset, 0);
  assert.equal(byPath.get('"LayoutDB".flag1')?.bitOffset, 0);
  assert.equal(byPath.get('"LayoutDB".flag2')?.bitOffset, 1);
  assert.equal(byPath.get('"LayoutDB".count')?.byteOffset, 2);
  assert.equal(byPath.get('"LayoutDB".count')?.s7Address, 'DB10.DBW2');
  assert.equal(byPath.get('"LayoutDB".motor.run')?.byteOffset, 4);
  assert.equal(byPath.get('"LayoutDB".motor.speed')?.byteOffset, 6);
  assert.equal(byPath.get('"LayoutDB".motor')?.sizeBits, 6 * 8);
  assert.equal(result.sizeBytes, 10);
  assert.throws(() => computeDbLayout('Bad', [{ name: 'big', dataType: 'LReal', section: 'Static', line: 1 }]), /八字节/);
  assert.throws(() => computeDbLayout('Opt', [], { memoryLayout: 'Optimized' }), /标准访问/);
});

test('LAD 布尔表达式：串联触点与线圈', () => {
  const xml = fs.readFileSync(path.resolve(__dirname, '..', 'test', 'fixtures', 'lad-basic.xml'), 'utf8');
  const block = parseBlockXml(xml) as LadBlock;
  const text = describeLadNetwork(block.networks[0]);
  assert.ok(text.lines.some((line) => line.includes('"Lamp"') || line.includes('Lamp')));
  assert.ok(text.lines.some((line) => line.includes('Start') && line.includes('Stop')));
});

test('SD 解析后的 SCL 网络也被索引并提取状态机', () => {
  const sd = `{ S7_PreferredLanguage := "SCL" }
FUNCTION_BLOCK "SdStep"
    VAR
        step : Int;
    END_VAR
    { S7_Language := "SCL" }
    NETWORK
        CASE #step OF
            0:
                #step := 1;
            1:
                #step := 0;
        END_CASE;
    END_NETWORK
END_FUNCTION_BLOCK
`;
  const parsed = parseSdSource(sd);
  assert.equal(parsed.networks.length, 1);
  const block = indexBlockFile('/tmp', 'blocks/SdStep.s7dcl', sd);
  assert.ok(block);
  assert.equal(block!.stateMachines.length, 1);
  assert.deepEqual(block!.stateMachines[0].states, ['0', '1']);
});

test('块差异：接口与网络差异', () => {
  const leftXml = fs.readFileSync(path.resolve(__dirname, '..', 'test', 'fixtures', 'lad-basic.xml'), 'utf8');
  const rightXml = leftXml.replace('<Member Name="Start" Datatype="Bool" />', '<Member Name="Start" Datatype="Bool" /><Member Name="Run" Datatype="Bool" />');
  withWorkspace({ 'blocks/DemoFC.xml': leftXml, 'blocks/DemoFC2.xml': rightXml }, (root) => {
    const diff = compareBlockFiles(root, 'blocks/DemoFC.xml', 'blocks/DemoFC2.xml');
    assert.ok(diff.interfaceRows.some((row) => row.path === 'Run' && row.status === 'added'));
    assert.equal(diff.summary.interfaceChanged, 1);
  });
});

test('语义规则：主循环 OB 与循环中断 OB 共写同一符号', () => {
  const files: Record<string, string> = {
    'blocks/OB1.scl': `ORGANIZATION_BLOCK "Main"
BEGIN
    "Motor".Run := TRUE;
END_ORGANIZATION_BLOCK
`,
    'blocks/OB30.scl': `ORGANIZATION_BLOCK "CyclicInterrupt"
BEGIN
    "Motor".Run := FALSE;
END_ORGANIZATION_BLOCK
`,
  };
  withWorkspace(files, (root) => {
    const index = buildWorkspaceIndex(root);
    const findings = analyzeWorkspace(index);
    assert.ok(findings.some((f) => f.rule === 'cross-ob-shared-write'));
  });
});

test('并联支路的第二个触点影响逻辑和程序段比较', () => {
  const xml = fs.readFileSync(path.resolve(__dirname, '..', 'docs/examples/lad-demo-fc.xml'), 'utf8');
  const modified = xml.replace('<Component Name="Bypass" />', '<Component Name="Stop" />');
  withWorkspace({ 'blocks/a.xml': xml, 'blocks/b.xml': modified }, (root) => {
    const diff = compareBlockFiles(root, 'blocks/a.xml', 'blocks/b.xml');
    assert.equal(diff.summary.networksChanged, 1);
    assert.equal(diff.networkRows[1].status, 'changed');
    assert.match(diff.networkRows[1].leftLines[0], /#Start.* OR .*#Bypass/);
    assert.match(diff.networkRows[1].rightLines[0], /#Start.* OR .*#Stop/);
  });
});

test('SCL 中文变量、混合标识符及带引号的状态变量', () => {
  for (const name of ['步骤', '工位2_步骤A', '"步骤"']) {
    const p = parseScl(`FUNCTION_BLOCK "FB"
VAR
  ${name} : Int;
END_VAR
BEGIN
  CASE #${name} OF
    0: #${name} := 10;
    10: #${name} := 0;
  END_CASE;
END_FUNCTION_BLOCK`);
    assert.equal(p.members[0]?.name, name.replaceAll('"', ''));
    const [machine] = extractStateMachinesFromTokens(p.bodyTokens, 'FB', 'FB.scl');
    assert.equal(machine.transitions.length, 2);
  }
});
