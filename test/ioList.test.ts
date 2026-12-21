import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { buildIoList, selectHardware, parseIoAddress, toCsv } from '../src/ioList';
import { buildXlsx, writeXlsx } from '../src/xlsx';

test('IO 地址解析：位、字节、字、双字', () => {
  assert.deepEqual(parseIoAddress('%I0.0'), { area: 'I', startBit: 0, widthBits: 1, raw: '%I0.0', text: '%I0.0' });
  assert.equal(parseIoAddress('%Q1.3')?.startBit, 11);
  assert.equal(parseIoAddress('%IB2')?.widthBits, 8);
  assert.equal(parseIoAddress('%QW4')?.startBit, 32);
  assert.equal(parseIoAddress('%ID8')?.widthBits, 32);
  assert.equal(parseIoAddress('%M0.0'), undefined);
});

test('IO 对账：对齐硬件范围、冲突、有变量无硬件与有硬件无变量', () => {
  const result = buildIoList(
    [
      { device: 'PLC_1', devicePath: ['PLC_1', 'DI 8x24VDC'], itemName: 'DI', slot: 1, orderNumber: '6ES7', typeName: 'SM 1221', ioType: 'Input', startByte: 0, lengthBits: 8 },
      { device: 'PLC_1', devicePath: ['PLC_1', 'DQ 8x24VDC'], itemName: 'DQ', slot: 2, orderNumber: '6ES7', typeName: 'SM 1222', ioType: 'Output', startByte: 4, lengthBits: 32 },
      { device: 'PLC_1', devicePath: ['PLC_1', 'CPU'], itemName: 'CPU', ioType: 'Diagnosis', startByte: -1, lengthBits: 0 },
    ],
    [
      { table: 'IO', name: 'Start', dataType: 'Bool', address: '%I0.0', comment: '启动' },
      { table: 'IO', name: 'Second', dataType: 'Bool', address: '%I0.1' },
      { table: 'IO', name: 'Conflict', dataType: 'Bool', address: '%I0.1' },
      { table: 'IO', name: 'Lamp', dataType: 'Bool', address: '%Q4.0' },
      { table: 'IO', name: 'Ghost', dataType: 'Bool', address: '%Q9.0' },
      { table: 'IO', name: 'Memory', dataType: 'Bool', address: '%M0.0' },
    ]
  );
  assert.equal(result.counts.alignedTags, 4);
  assert.equal(result.counts.addressConflicts, 1);
  assert.ok(result.conflicts.some((item) => item.kind === 'tag' && item.description.includes('Conflict')));
  assert.ok(result.tagsWithoutHardware.some((tag) => tag.name === 'Ghost'));
  assert.ok(!result.hardwareWithoutTags.some((gap) => gap.ioType === 'Input'));
  assert.ok(result.hardwareWithoutTags.some((gap) => gap.ioType === 'Output' && gap.startByte === 5 && gap.lengthBytes === 3));
  assert.equal(result.counts.nonIoHardwareRanges, 1);
  const row = result.rows.find((item) => item.tagName === 'Start');
  assert.equal(row?.slot, 1);
  assert.equal(row?.ownerPath, 'PLC_1/DI 8x24VDC');
});

test('CSV 与 XLSX 导出可写文件', () => {
  const csv = toCsv(['a', 'b'], [{ a: 'x,y', b: 'say "hi"' }]);
  assert.ok(csv.startsWith('\uFEFF'));
  assert.ok(csv.includes('"x,y"'));
  assert.ok(csv.includes('"say ""hi"""'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tia-xlsx-'));
  try {
    const file = path.join(dir, 'test.xlsx');
    writeXlsx(file, [{ name: 'IO', rows: [['列1', '列2'], ['值', 42]] }]);
    const buffer = fs.readFileSync(file);
    assert.equal(buffer.readUInt32LE(0), 0x04034b50);
    const zip = buildXlsx([{ name: 'S1', rows: [['a']] }]);
    assert.ok(zip.length > 100);
    assert.ok(buffer.includes(Buffer.from('xl/worksheets/sheet1.xml')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('输入与输出的数值地址相同不冲突，同一输入区仍检测重叠', () => {
  const hardware = ['Input','Output'].map(ioType => ({
    device: 'PLC_A', devicePath: ['PLC_A',ioType], ioType, startByte: 0, lengthBits: 8
  }));
  const tags = ['%I0.0','%Q0.0'].map(address => ({ table: 'IO', name: address, dataType: 'Bool', address }));
  assert.deepEqual(buildIoList(hardware,tags).conflicts, []);
  assert.equal(buildIoList([...hardware,hardware[0]], []).conflicts.length, 1);
});

test('多 PLC 按控制器筛选，保留分布式 IO 和同一 PLC 下的真实冲突', () => {
  const hardware = ['A','B','A',''].map((owner, i) => ({
    device: 'ET' + i, devicePath: ['ET' + i], controllers: owner ? [owner] : [],
    ioType: 'Input', startByte: 0, lengthBits: 8
  }));
  const a = selectHardware(hardware, 'A', true);
  assert.deepEqual(a.ranges.map(r => r.device), ['ET0','ET2']);
  assert.equal(a.unresolved.length, 1);
  assert.equal(buildIoList(a.ranges, []).conflicts.length, 1);
  assert.equal(buildIoList(selectHardware(hardware, 'B', true).ranges, []).conflicts.length, 0);
  assert.equal(selectHardware([hardware[3]], 'A', false).ranges.length, 1);
});
