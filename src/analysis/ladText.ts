import { LadBlock, LadNetwork, LadPart } from '../simaticml/model';

export interface LadNetworkText {
  network: number;
  title: string;
  /** Power-flow assignments and call statements, one per line. */
  lines: string[];
  /** Notes on literals or unsupported elements. */
  findings: string[];
}

const COMPARE_OPERATORS: Record<string, string> = {
  eq: '=',
  ne: '<>',
  gt: '>',
  ge: '>=',
  lt: '<',
  le: '<=',
};

function findOperand(operands: Record<string, string[]>, pin: string): string | undefined {
  const direct = operands[pin];
  if (direct && direct.length > 0) {
    return direct[0];
  }
  const lower = pin.toLowerCase();
  for (const [key, values] of Object.entries(operands)) {
    if (key.toLowerCase() === lower && values.length > 0) {
      return values[0];
    }
  }
  return undefined;
}

function operandFor(part: LadPart, network: LadNetwork): string | undefined {
  const operands = network.operands[part.uid] ?? {};
  return findOperand(operands, 'operand') ?? findOperand(operands, 'in') ?? findOperand(operands, 'bit');
}

function isLiteral(text: string | undefined): boolean {
  if (!text) {
    return false;
  }
  const trimmed = text.trim();
  return (
    /^(TRUE|FALSE)$/i.test(trimmed) ||
    /^[+-]?\d/.test(trimmed) ||
    (trimmed.length > 1 && trimmed.startsWith("'") && trimmed.endsWith("'"))
  );
}

function flowPins(part: LadPart, pinNet: Map<string, string>): { input?: string; output?: string } {
  const pins = new Set<string>();
  const prefix = `${part.uid}:`;
  for (const key of pinNet.keys()) {
    if (key.startsWith(prefix)) {
      pins.add(key.slice(prefix.length));
    }
  }
  const pick = (candidates: string[]): string | undefined => {
    for (const candidate of candidates) {
      if (pins.has(candidate)) {
        return candidate;
      }
    }
    return undefined;
  };
  if (part.kind === 'contact') {
    return { input: pick(['in', 'pre']), output: pick(['out']) };
  }
  if (part.kind === 'coil') {
    return { input: pick(['in', 'pre']) };
  }
  if (part.kind === 'call') {
    return { input: pick(['en', 'in', 'pre']), output: pick(['eno', 'out']) };
  }
  const name = (part.rawName || part.name || '').toLowerCase();
  if (name === 'not' || name === 'invert') {
    return { input: pick(['pre', 'in', 'en']), output: pick(['out', 'eno']) };
  }
  if (name in COMPARE_OPERATORS || /^(eq|ne|gt|ge|lt|le)$/.test(name)) {
    return { input: pick(['pre', 'in', 'en']), output: pick(['out', 'eno']) };
  }
  const outputs = pick(['out', 'eno', 'q', 'qn', 'qu', 'qd']);
  const inputs = pick(['en', 'in', 'pre', 'cu', 'cd', 'clk', 'in1']);
  return { input: inputs, output: outputs };
}

/**
 * Reconstructs the readable boolean expression / statement list of one LAD
 * network. Series connections become `AND`, parallel branches merge with `OR`
 * at the shared net, coils become assignments and boxes/calls become symbolic
 * statements. Unsupported instructions stay visible as symbolic calls.
 */
export function describeLadNetwork(network: LadNetwork): LadNetworkText {
  if (network.code !== undefined) {
    return { network: network.index, title: network.title, lines: network.code.split(/\r?\n/).map((line) => line.trim()).filter(Boolean), findings: [] };
  }
  const findings: string[] = [];
  const partByUid = new Map<string, LadPart>();
  for (const part of network.parts) {
    partByUid.set(part.uid, part);
  }
  const pinNet = new Map<string, string>();
  network.wires.forEach((wire, index) => {
    const netId = wire.powerrail ? 'powerrail' : `wire:${wire.uid || index}`;
    for (const pinRef of wire.nameCons) {
      pinNet.set(`${pinRef.partUid}:${pinRef.pin.toLowerCase()}`, netId);
    }
  });

  const inputCache = new Map<string, string>();
  const evaluating = new Set<string>();
  const lines: string[] = [];

  const evalNet = (netId: string | undefined): string => {
    if (!netId || netId === 'powerrail') {
      return 'TRUE';
    }
    const cached = inputCache.get(netId);
    if (cached !== undefined) {
      return cached;
    }
    if (evaluating.has(netId)) {
      return '…';
    }
    evaluating.add(netId);
    const terms: string[] = [];
    for (const part of network.parts) {
      const pins = flowPins(part, pinNet);
      if (!pins.input && part.kind !== 'coil' && !pins.output) {
        continue;
      }
      if (!pins.output || pinNet.get(`${part.uid}:${pins.output}`) !== netId) {
        continue;
      }
      const expression = evalPartOutput(part, pins.input);
      if (expression !== 'TRUE' && expression.length > 0) {
        terms.push(expression);
      }
    }
    evaluating.delete(netId);
    const result = terms.length === 0 ? 'TRUE' : terms.length === 1 ? terms[0] : terms.map((term) => `(${term})`).join(' OR ');
    inputCache.set(netId, result);
    return result;
  };

  const combineAnd = (input: string, term: string): string => {
    if (input === 'TRUE') {
      return term;
    }
    if (term === 'TRUE') {
      return input;
    }
    return `(${input} AND ${term})`;
  };

  const operandSummary = (part: LadPart): string => {
    const operands = network.operands[part.uid] ?? {};
    const pieces: string[] = [];
    for (const [pin, values] of Object.entries(operands)) {
      if (values.length === 0) {
        continue;
      }
      const value = values.join(', ');
      if (pin.toLowerCase() === 'operand' || pin.toLowerCase() === 'in') {
        continue;
      }
      pieces.push(`${pin} := ${value}`);
    }
    return pieces.join(', ');
  };

  const recordOutputs = (part: LadPart, source: string): void => {
    const operands = network.operands[part.uid] ?? {};
    const outputs: Array<{ pin: string; text: string }> = [];
    if (part.kind === 'call' && part.callInfo) {
      for (const param of part.callInfo.parameters) {
        if (param.section.toLowerCase() === 'output' || param.section.toLowerCase() === 'inout') {
          const text = findOperand(operands, param.name);
          if (text) {
            outputs.push({ pin: param.name, text });
          }
        }
      }
    } else {
      const isOutputPin = (pin: string) =>
        /^(out\d*|q|qn|qu|qd|et|cv|ret_val|out)$/i.test(pin) && !/^(en|eno)$/i.test(pin);
      for (const [pin, values] of Object.entries(operands)) {
        if (isOutputPin(pin) && values.length > 0) {
          outputs.push({ pin, text: values[0] });
        }
      }
    }
    for (const output of outputs) {
      const line = `${output.text} := ${source}.${output.pin}`;
      if (!lines.includes(line)) {
        lines.push(line);
      }
    }
  };

  const evalPartOutput = (part: LadPart, inputPin: string | undefined): string => {
    const inputNet = inputPin ? pinNet.get(`${part.uid}:${inputPin}`) : undefined;
    const inputExpr = evalNet(inputNet);
    if (part.kind === 'contact') {
      const operand = operandFor(part, network) ?? '?';
      if (isLiteral(operand)) {
        findings.push(`程序段 ${network.index} 的触点操作数为常量 ${operand}`);
      }
      const term = part.negated ? `NOT ${operand}` : operand;
      return combineAnd(inputExpr, term);
    }
    if (part.kind === 'coil') {
      return inputExpr;
    }
    const name = part.rawName || part.name || '';
    const lower = name.toLowerCase();
    if (lower === 'not' || lower === 'invert') {
      return `NOT ${inputExpr === 'TRUE' ? 'TRUE' : `(${inputExpr})`}`;
    }
    if (lower in COMPARE_OPERATORS) {
      const operands = network.operands[part.uid] ?? {};
      const left = findOperand(operands, 'in1') ?? '?';
      const right = findOperand(operands, 'in2') ?? '?';
      return combineAnd(inputExpr, `${left} ${COMPARE_OPERATORS[lower]} ${right}`);
    }
    if (lower === 'o' || lower === 'or' || lower === 'and') {
      const operands = network.operands[part.uid] ?? {};
      // Numbered inputs may be driven by upstream wires, direct operands or both.
      const prefix = part.uid + ':';
      const inputs = new Set(Object.keys(operands).map(pin => pin.toLowerCase()));
      for (const key of pinNet.keys()) {
        if (key.startsWith(prefix)) inputs.add(key.slice(prefix.length));
      }
      const values = [...inputs].filter(pin => /^in\d*$/i.test(pin))
        .sort((a, b) => Number(a.slice(2)) - Number(b.slice(2)))
        .map(pin => findOperand(operands, pin) ?? evalNet(pinNet.get(prefix + pin)));
      if (values.length >= 2) {
        return values.map(value => '(' + value + ')').join(lower === 'and' ? ' AND ' : ' OR ');
      }
      return inputExpr;
    }
    const args = operandSummary(part);
    if (part.kind === 'call') {
      const source = `${name}(${args})`;
      if (!lines.includes(source)) {
        lines.push(source);
      }
      recordOutputs(part, name);
      return combineAnd(inputExpr, `${name}()`);
    }
    const source = args.length > 0 ? `${name}(${args})` : `${name}()`;
    if (!lines.includes(source)) {
      lines.push(source);
    }
    recordOutputs(part, name);
    const gated = lower === 'move' || lower === 'add' || lower === 'sub' || lower === 'mul' || lower === 'div' || lower === 'ton' || lower === 'tof' || lower === 'tp';
    return gated ? inputExpr : combineAnd(inputExpr, source);
  };

  // Emit assignments for every coil in declaration order.
  for (const part of network.parts) {
    if (part.kind !== 'coil') {
      continue;
    }
    const pins = flowPins(part, pinNet);
    const inputNet = pins.input ? pinNet.get(`${part.uid}:${pins.input}`) : undefined;
    const expression = evalNet(inputNet);
    const target = operandFor(part, network) ?? '?';
    if (isLiteral(target)) {
      findings.push(`程序段 ${network.index} 的线圈操作数为常量 ${target}`);
    }
    const raw = (part.rawName || '').toLowerCase();
    if (raw.includes('reset') || raw === 'rcoil') {
      lines.push(`RESET ${target} IF ${expression}`);
    } else if (raw.includes('set') || raw === 'scoil') {
      lines.push(`SET ${target} IF ${expression}`);
    } else if (part.negated) {
      lines.push(`${target} := NOT (${expression})`);
    } else {
      lines.push(`${target} := ${expression}`);
    }
  }

  // Boxes and calls that are not wired into the flow (e.g. EN-only calls) are still listed.
  for (const part of network.parts) {
    if (part.kind !== 'box' && part.kind !== 'call') {
      continue;
    }
    const pins = flowPins(part, pinNet);
    if (pins.output && pinNet.get(`${part.uid}:${pins.output}`)) {
      continue;
    }
    const name = part.rawName || part.name || '';
    const args = operandSummary(part);
    const source = args.length > 0 ? `${name}(${args})` : `${name}()`;
    if (!lines.includes(source)) {
      lines.push(source);
    }
    recordOutputs(part, name);
  }

  return { network: network.index, title: network.title, lines, findings };
}

export function describeLadBlock(block: LadBlock): LadNetworkText[] {
  return block.networks.map((network) => describeLadNetwork(network));
}
