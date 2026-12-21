export interface HardwareRange {
  device: string;
  /** PLC names resolved from the address controller, including distributed IO. */
  controllers?: string[];
  devicePath: string[];
  itemName?: string;
  slot?: number;
  orderNumber?: string;
  typeName?: string;
  ioType: string;
  startByte: number;
  lengthBits: number;
}

export interface IoTag {
  table: string;
  name: string;
  dataType: string;
  address: string;
  comment?: string;
}

export interface IoListRow {
  station: string;
  slot: number | '';
  ownerPath: string;
  ioType: string;
  area: 'I' | 'Q' | '';
  address: string;
  byteOffset: number | '';
  tagTable: string;
  tagName: string;
  dataType: string;
  comment: string;
  moduleType: string;
  orderNumber: string;
  note: string;
}

export interface IoConflict {
  kind: 'hardware' | 'tag' | 'tag-hardware';
  ioType: string;
  startBit: number;
  lengthBits: number;
  left: string;
  right: string;
  description: string;
}

export interface IoGapRow {
  station: string;
  slot: number | '';
  ownerPath: string;
  ioType: string;
  area: 'I' | 'Q';
  startByte: number;
  lengthBytes: number;
  moduleType: string;
  orderNumber: string;
}

export interface IoListResult {
  rows: IoListRow[];
  conflicts: IoConflict[];
  tagsWithoutHardware: IoTag[];
  hardwareWithoutTags: IoGapRow[];
  notRead: Array<{ name: string; address: string; reason: string }>;
  counts: {
    hardwareRanges: number;
    nonIoHardwareRanges: number;
    tags: number;
    notIo: number;
    alignedTags: number;
    rows: number;
    addressConflicts: number;
    tagsWithoutHardware: number;
    hardwareWithoutTags: number;
    gaps: number;
  };
}

export interface ParsedIoAddress {
  area: 'I' | 'Q';
  startBit: number;
  widthBits: number;
  raw: string;
  /** Display form such as `%I0.0` / `%IB0` / `%IW2`. */
  text: string;
}

/** Parses a PLC tag logical address (`%I0.0`, `%Q1.2`, `%IB0`, `%QW2`, ...). */
export function parseIoAddress(address: string): ParsedIoAddress | undefined {
  const raw = address.trim();
  const match = /^%([IQ])([BWD]?)(\d+)(?:\.(\d+))?$/i.exec(raw);
  if (!match) {
    return undefined;
  }
  const area = match[1].toUpperCase() as 'I' | 'Q';
  const size = match[2].toUpperCase();
  const numeric = Number.parseInt(match[3], 10);
  const bit = match[4] !== undefined ? Number.parseInt(match[4], 10) : undefined;
  if (!Number.isFinite(numeric) || (bit !== undefined && (bit < 0 || bit > 7))) {
    return undefined;
  }
  if (size === '') {
    if (bit === undefined) {
      return undefined;
    }
    return { area, startBit: numeric * 8 + bit, widthBits: 1, raw, text: `%${area}${numeric}.${bit}` };
  }
  const widthBits = size === 'B' ? 8 : size === 'W' ? 16 : 32;
  if (bit !== undefined) {
    return undefined;
  }
  return { area, startBit: numeric * 8, widthBits, raw, text: `%${area}${size}${numeric}` };
}

interface Interval<T> {
  item: T;
  name: string;
  area: 'I' | 'Q';
  start: number;
  end: number;
}

function overlaps<T>(items: Interval<T>[]): Array<{ left: Interval<T>; right: Interval<T>; start: number; length: number }> {
  const sorted = [...items].sort((a, b) => a.start - b.start || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const result: Array<{ left: Interval<T>; right: Interval<T>; start: number; length: number }> = [];
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length && sorted[j].start < sorted[i].end; j++) {
      if (sorted[i].area !== sorted[j].area) continue;
      const start = Math.max(sorted[i].start, sorted[j].start);
      const end = Math.min(sorted[i].end, sorted[j].end);
      if (end > start) {
        result.push({ left: sorted[i], right: sorted[j], start, length: end - start });
      }
    }
  }
  return result;
}

function ownerLabel(range: HardwareRange): string {
  const parts = range.devicePath.length > 0 ? range.devicePath : [range.device];
  return parts.join('/');
}

function formatBit(area: 'I' | 'Q', bit: number): string {
  return `%${area}${Math.floor(bit / 8)}.${bit % 8}`;
}

export function selectHardware(hardware: HardwareRange[], plc: string, multiPlc: boolean) {
  const ranges: HardwareRange[] = [];
  const unresolved: HardwareRange[] = [];
  for (const range of hardware) {
    if (range.controllers?.length) {
      if (range.controllers.includes(plc)) ranges.push(range);
    } else if (!multiPlc) {
      ranges.push(range);
    } else if (/^(input|output)$/i.test(range.ioType)) {
      unresolved.push(range);
    }
  }
  return { ranges, unresolved };
}

export function buildIoList(hardware: HardwareRange[], tags: IoTag[]): IoListResult {
  const conflicts: IoConflict[] = [];
  const notRead: IoListResult['notRead'] = [];
  const rows: IoListRow[] = [];
  const tagsWithoutHardware: IoTag[] = [];
  const hardwareWithoutTags: IoGapRow[] = [];

  const modules: Array<Interval<HardwareRange>> = [];
  let nonIoHardwareRanges = 0;
  for (const range of hardware) {
    const area = range.ioType.toLowerCase() === 'input' ? 'I' : range.ioType.toLowerCase() === 'output' ? 'Q' : undefined;
    if (!area) {
      nonIoHardwareRanges++;
      continue;
    }
    const owner = ownerLabel(range);
    if (range.startByte < 0 || !(range.lengthBits > 0)) {
      notRead.push({ name: owner, address: range.startByte >= 0 ? `%${area}B${range.startByte}` : '', reason: '硬件地址范围无效或未读到' });
      continue;
    }
    modules.push({
      item: range,
      name: `${owner} (${range.ioType} %${area}B${range.startByte}, ${range.lengthBits} bit)`,
      area,
      start: range.startByte * 8,
      end: range.startByte * 8 + range.lengthBits,
    });
  }

  const signals: Array<Interval<IoTag>> = [];
  let notIo = 0;
  for (const tag of tags) {
    const parsed = parseIoAddress(tag.address);
    if (!parsed) {
      if (/^%[IQ]/i.test(tag.address.trim())) {
        notRead.push({ name: `${tag.table}/${tag.name}`, address: tag.address, reason: '地址格式无法识别' });
      } else {
        notIo++;
      }
      continue;
    }
    signals.push({
      item: tag,
      name: `${tag.table}/${tag.name}`,
      area: parsed.area,
      start: parsed.startBit,
      end: parsed.startBit + parsed.widthBits,
    });
  }

  for (const entry of overlaps(modules)) {
    conflicts.push({
      kind: 'hardware',
      ioType: entry.left.area === 'I' ? 'Input' : 'Output',
      startBit: entry.start,
      lengthBits: entry.length,
      left: entry.left.name,
      right: entry.right.name,
      description: `硬件地址重叠：${entry.left.name} 与 ${entry.right.name} 在 ${formatBit(entry.left.area, entry.start)} 重叠 ${entry.length} bit`,
    });
  }
  for (const entry of overlaps(signals)) {
    conflicts.push({
      kind: 'tag',
      ioType: entry.left.area === 'I' ? 'Input' : 'Output',
      startBit: entry.start,
      lengthBits: entry.length,
      left: entry.left.name,
      right: entry.right.name,
      description: `变量地址冲突：${entry.left.name} 与 ${entry.right.name} 在 ${formatBit(entry.left.area, entry.start)} 重叠 ${entry.length} bit`,
    });
  }

  let alignedTags = 0;
  const usedBytesByModule = new Map<Interval<HardwareRange>, Set<number>>();
  for (const signal of signals) {
    const areaModules = modules.filter((module) => module.area === signal.area && module.start < signal.end && module.end > signal.start);
    const exact = areaModules.filter((module) => module.start <= signal.start && module.end >= signal.end);
    let owner: Interval<HardwareRange> | undefined;
    let note = '';
    if (areaModules.length > 0 && exact.length !== 1) {
      // Partial or ambiguous coverage.
      const parts = areaModules.map((module) => module.name).join('、');
      conflicts.push({
        kind: 'tag-hardware',
        ioType: signal.area === 'I' ? 'Input' : 'Output',
        startBit: signal.start,
        lengthBits: signal.end - signal.start,
        left: signal.name,
        right: parts,
        description: `变量 ${signal.name}（${signal.item.address}）跨越或同时落入多个硬件地址范围：${parts}`,
      });
      if (exact.length === 1) {
        owner = exact[0];
      }
    } else if (exact.length === 1) {
      owner = exact[0];
    }
    if (!owner) {
      tagsWithoutHardware.push(signal.item);
      const parsed = parseIoAddress(signal.item.address);
      rows.push({
        station: '',
        slot: '',
        ownerPath: '',
        ioType: signal.area === 'I' ? 'Input' : 'Output',
        area: signal.area,
        address: signal.item.address,
        byteOffset: parsed ? Math.floor(parsed.startBit / 8) : '',
        tagTable: signal.item.table,
        tagName: signal.item.name,
        dataType: signal.item.dataType,
        comment: signal.item.comment ?? '',
        moduleType: '',
        orderNumber: '',
        note: '有变量无硬件',
      });
      continue;
    }
    alignedTags++;
    const parsed = parseIoAddress(signal.item.address);
    const used = usedBytesByModule.get(owner) ?? new Set<number>();
    const firstByte = Math.floor(signal.start / 8);
    const lastByte = Math.floor((signal.end - 1) / 8);
    for (let byte = firstByte; byte <= lastByte; byte++) {
      used.add(byte);
    }
    usedBytesByModule.set(owner, used);
    // Tags spanning multiple modules are flagged above.
    if (areaModules.length > 1 && !note) {
      note = `与 ${areaModules.length} 个硬件范围重叠`;
    }
    rows.push({
      station: signal.item.table,
      slot: owner.item.slot ?? '',
      ownerPath: ownerLabel(owner.item),
      ioType: owner.item.ioType,
      area: signal.area,
      address: signal.item.address,
      byteOffset: parsed ? Math.floor(parsed.startBit / 8) : '',
      tagTable: signal.item.table,
      tagName: signal.item.name,
      dataType: signal.item.dataType,
      comment: signal.item.comment ?? '',
      moduleType: owner.item.typeName ?? '',
      orderNumber: owner.item.orderNumber ?? '',
      note,
    });
  }

  // Hardware bytes not referenced by any tag.
  for (const module of modules) {
    const firstByte = Math.floor(module.start / 8);
    const lastByte = Math.floor((module.end - 1) / 8);
    const used = usedBytesByModule.get(module) ?? new Set<number>();
    let gapStart: number | undefined;
    for (let byte = firstByte; byte <= lastByte + 1; byte++) {
      const covered = byte <= lastByte ? used.has(byte) : true;
      if (!covered && gapStart === undefined) {
        gapStart = byte;
      } else if (covered && gapStart !== undefined) {
        hardwareWithoutTags.push({
          station: module.item.device,
          slot: module.item.slot ?? '',
          ownerPath: ownerLabel(module.item),
          ioType: module.item.ioType,
          area: module.area,
          startByte: gapStart,
          lengthBytes: byte - gapStart,
          moduleType: module.item.typeName ?? '',
          orderNumber: module.item.orderNumber ?? '',
        });
        gapStart = undefined;
      }
    }
  }

  const areaOrder = (area: 'I' | 'Q' | ''): number => (area === 'I' ? 0 : area === 'Q' ? 1 : 2);
  rows.sort((a, b) => areaOrder(a.area) - areaOrder(b.area) || Number(a.byteOffset || 0) - Number(b.byteOffset || 0));

  return {
    rows,
    conflicts,
    tagsWithoutHardware,
    hardwareWithoutTags,
    notRead,
    counts: {
      hardwareRanges: hardware.length,
      nonIoHardwareRanges,
      tags: tags.length,
      notIo,
      alignedTags,
      rows: rows.length,
      addressConflicts: conflicts.length,
      tagsWithoutHardware: tagsWithoutHardware.length,
      hardwareWithoutTags: hardwareWithoutTags.length,
      gaps: hardwareWithoutTags.length,
    },
  };
}

export function csvEscape(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(columns: string[], rows: Array<Record<string, unknown>>): string {
  const lines = [columns.map(csvEscape).join(',')];
  for (const row of rows) {
    lines.push(columns.map((column) => csvEscape(row[column])).join(','));
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}
