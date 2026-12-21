import {
  AccessKind,
  InterfaceMember,
  StateMachine,
  StateTransition,
  formatSymbol,
  normalizeComponent,
} from './types';

export type SclTokenType = 'ident' | 'quoted' | 'string' | 'number' | 'punct';

export interface SclToken {
  type: SclTokenType;
  text: string;
  /** Decoded value: unescaped identifier for quoted tokens. */
  value: string;
  line: number;
  column: number;
}

export interface SclCallSite {
  callee: string;
  instance?: string;
  instanceLocal?: boolean;
  instanceComponents?: string[];
  line: number;
}

export interface SclSite {
  components: string[];
  access: AccessKind;
  writeKind?: string;
  line: number;
  local: boolean;
}

export interface ParsedScl {
  name: string;
  blockType: string;
  headerLine: number;
  members: InterfaceMember[];
  calls: SclCallSite[];
  sites: SclSite[];
  bodyTokens: SclToken[];
  tokens: SclToken[];
  lines: string[];
  /** Start line of `bodyTokens` inside the original file (1-based). */
  bodyLine: number;
}

export const SCL_KEYWORDS = new Set(
  (
    'IF THEN ELSIF ELSE END_IF WHILE DO END_WHILE REPEAT UNTIL END_REPEAT FOR TO BY END_FOR CASE OF END_CASE ' +
    'RETURN EXIT CONTINUE GOTO BEGIN END_VAR VAR VAR_INPUT VAR_OUTPUT VAR_IN_OUT VAR_INOUT VAR_TEMP VAR_STAT ' +
    'VAR_CONSTANT VAR_RETAIN VAR_INST VAR_DB VAR_INPUT_OUTPUT VAR_TEMP_CONSTANT RETAIN NON_RETAIN ' +
    'STRUCT END_STRUCT FUNCTION FUNCTION_BLOCK ORGANIZATION_BLOCK DATA_BLOCK TYPE END_FUNCTION END_FUNCTION_BLOCK ' +
    'END_ORGANIZATION_BLOCK END_DATA_BLOCK END_TYPE VERSION TITLE AUTHOR FAMILY NAME KNOW_HOW_PROTECT ' +
    'TRUE FALSE NULL AND OR XOR NOT MOD DIV REGION END_REGION AT CONSTANT ARRAY OF STRING WSTRING ' +
    'BOOL BYTE CHAR SINT USINT INT UINT WORD DINT UDINT DWORD REAL LREAL LINT ULINT LWORD TIME S5TIME ' +
    'DATE TIME_OF_DAY TOD DTL LTIME LDATE LDT LTOD DATE_AND_TIME DT ANY VOID POINTER VARIANT '
  ).split(/\s+/)
);

export const SCL_INSTRUCTIONS = new Set(
  (
    'TON TOF TP TONR TON_TIME TOF_TIME P_TRIG N_TRIG R_TRIG F_TRIG CTU CTD CTUD SR RS ' +
    'MOVE ADD SUB MUL DIV MOD INC DEC ABS SQRT SQR EXP LN LOG SIN COS TAN ASIN ACOS ATAN ' +
    'MIN MAX LIMIT SEL MUX ROUND TRUNC CEIL FLOOR CONVERT CONV INT_TO_REAL DINT_TO_REAL REAL_TO_INT ' +
    'REAL_TO_DINT INT_TO_STRING DINT_TO_STRING REAL_TO_STRING STRING_TO_INT STRING_TO_DINT ' +
    'CHAR_TO_STRING STRING_TO_CHAR STRG_TO_CHARS CHARS_TO_STRG RESET_TIMER RESET_FB LIMIT'
  ).split(/\s+/)
);

const MULTI_CHAR_OPERATORS = [':=', '=>', '<>', '<=', '>=', '..', '+=', '-=', '*=', '/=', '**', '<>'];

/** Tokenizes Siemens SCL source. Comments and attribute blocks are skipped. */
export function tokenizeScl(text: string, startLine = 1): SclToken[] {
  const tokens: SclToken[] = [];
  const source = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  let i = 0;
  let line = startLine;
  let column = 1;
  const advance = (count: number) => {
    for (let k = 0; k < count && i < source.length; k++) {
      if (source[i] === '\n') {
        line++;
        column = 1;
      } else {
        column++;
      }
      i++;
    }
  };
  while (i < source.length) {
    const ch = source[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      advance(1);
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      while (i < source.length && source[i] !== '\n') {
        advance(1);
      }
      continue;
    }
    if (ch === '(' && source[i + 1] === '*') {
      advance(2);
      while (i < source.length && !(source[i] === '*' && source[i + 1] === ')')) {
        advance(1);
      }
      advance(2);
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      advance(2);
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        advance(1);
      }
      advance(2);
      continue;
    }
    if (ch === '{') {
      // Attribute block: may contain quoted braces; skip balanced.
      let depth = 0;
      while (i < source.length) {
        const c = source[i];
        if (c === '"') {
          advance(1);
          while (i < source.length && source[i] !== '"') {
            if (source[i] === '$' && i + 1 < source.length) {
              advance(2);
            } else {
              advance(1);
            }
          }
          advance(1);
          continue;
        }
        if (c === '{') {
          depth++;
        } else if (c === '}') {
          depth--;
          advance(1);
          if (depth === 0) {
            break;
          }
          continue;
        }
        advance(1);
      }
      continue;
    }
    const tokenLine = line;
    const tokenColumn = column;
    if (ch === '"') {
      const start = i;
      advance(1);
      let value = '';
      while (i < source.length) {
        const c = source[i];
        if (c === '"') {
          if (source[i + 1] === '"') {
            value += '"';
            advance(2);
            continue;
          }
          advance(1);
          break;
        }
        if (c === '$' && i + 1 < source.length) {
          value += source[i + 1];
          advance(2);
          continue;
        }
        value += c;
        advance(1);
      }
      tokens.push({ type: 'quoted', text: source.slice(start, i), value, line: tokenLine, column: tokenColumn });
      continue;
    }
    if (ch === "'") {
      const start = i;
      advance(1);
      while (i < source.length) {
        const c = source[i];
        if (c === "'") {
          if (source[i + 1] === "'") {
            advance(2);
            continue;
          }
          advance(1);
          break;
        }
        if (c === '$' && i + 1 < source.length) {
          advance(2);
          continue;
        }
        advance(1);
      }
      const raw = source.slice(start, i);
      tokens.push({ type: 'string', text: raw, value: raw, line: tokenLine, column: tokenColumn });
      continue;
    }
    if (/[0-9]/.test(ch)) {
      const start = i;
      let hasBase = false;
      while (i < source.length) {
        const c = source[i];
        if (/[0-9A-Za-z_.#]/.test(c)) {
          if (c === '#' && source.slice(start, i).toLowerCase() !== '16' && source.slice(start, i).toLowerCase() !== '2' && source.slice(start, i).toLowerCase() !== '8') {
            break;
          }
          if (c === '#' && source[start] === '1' && source.slice(start, i).toLowerCase() === '16') {
            hasBase = true;
          }
          if (c === '.' && source[i + 1] === '.') {
            break;
          }
          advance(1);
        } else {
          break;
        }
      }
      const raw = source.slice(start, i);
      tokens.push({ type: 'number', text: raw, value: raw, line: tokenLine, column: tokenColumn });
      void hasBase;
      continue;
    }
    if (/[\p{L}_]/u.test(ch)) {
      const start = i;
      while (i < source.length && /[\p{L}\p{M}\p{Nd}_]/u.test(source[i])) {
        advance(1);
      }
      // Time literals such as T#500ms, T#1s_500ms.
      if (source[i] === '#' && /^(T|TIME|LT|LTIME|D|DATE|TOD|TIME_OF_DAY|DT|DTL|B|BYTE|W|WORD|DW|DWORD|L|LWORD|S|S5T|S5TIME)$/i.test(source.slice(start, i))) {
        advance(1);
        while (i < source.length && /[0-9A-Za-z_#.]/.test(source[i])) {
          advance(1);
        }
        const raw = source.slice(start, i);
        tokens.push({ type: 'number', text: raw, value: raw, line: tokenLine, column: tokenColumn });
        continue;
      }
      const raw = source.slice(start, i);
      tokens.push({ type: 'ident', text: raw, value: raw, line: tokenLine, column: tokenColumn });
      continue;
    }
    let matched = false;
    for (const op of MULTI_CHAR_OPERATORS) {
      if (source.startsWith(op, i)) {
        tokens.push({ type: 'punct', text: op, value: op, line: tokenLine, column: tokenColumn });
        advance(op.length);
        matched = true;
        break;
      }
    }
    if (matched) {
      continue;
    }
    tokens.push({ type: 'punct', text: ch, value: ch, line: tokenLine, column: tokenColumn });
    advance(1);
  }
  return tokens;
}

export function isKeyword(token: SclToken | undefined, word?: string): boolean {
  if (!token || token.type !== 'ident') {
    return false;
  }
  const upper = token.value.toUpperCase();
  return word ? upper === word : SCL_KEYWORDS.has(upper);
}

function joinTokens(tokens: SclToken[]): string {
  let out = '';
  for (let i = 0; i < tokens.length; i++) {
    const value = tokens[i].type === 'quoted' ? `"${tokens[i].value}"` : tokens[i].value;
    const previous = i > 0 ? tokens[i - 1].value : '';
    const noSpaceBefore = value === ']' || value === ')' || value === ',' || value === ';' || value === '.' || value === '..';
    const noSpaceAfterPrev = previous === '[' || previous === '(' || previous === '.' || previous === '..' || previous === '#';
    if (i > 0 && !noSpaceBefore && !noSpaceAfterPrev) {
      out += ' ';
    }
    out += value;
  }
  return out;
}

function sectionName(keyword: string): string {
  const upper = keyword.toUpperCase();
  switch (upper) {
    case 'VAR_INPUT':
      return 'Input';
    case 'VAR_OUTPUT':
      return 'Output';
    case 'VAR_IN_OUT':
    case 'VAR_INOUT':
    case 'VAR_INPUT_OUTPUT':
      return 'InOut';
    case 'VAR_TEMP':
    case 'VAR_TEMP_CONSTANT':
      return 'Temp';
    case 'VAR_CONSTANT':
      return 'Constant';
    default:
      return 'Static';
  }
}

function isSectionKeyword(token: SclToken): boolean {
  return token.type === 'ident' && /^VAR(_[A-Z_]+)?$/.test(token.value.toUpperCase()) && token.value.toUpperCase() !== 'VAR_INST';
}

function blockTypeFromKeyword(keyword: string): string {
  switch (keyword.toUpperCase()) {
    case 'FUNCTION_BLOCK':
      return 'FB';
    case 'FUNCTION':
      return 'FC';
    case 'ORGANIZATION_BLOCK':
      return 'OB';
    case 'DATA_BLOCK':
      return 'DB';
    case 'TYPE':
      return 'UDT';
    default:
      return keyword;
  }
}

/**
 * Parses SCL source (`.scl`, or an SCL network inside `.s7dcl` / SimaticML text)
 * into interface declarations, calls, symbol accesses and CASE state machines.
 */
export function parseScl(text: string, startLine = 1): ParsedScl {
  const tokens = tokenizeScl(text, startLine);
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n');
  const result: ParsedScl = {
    name: '（未命名）',
    blockType: 'SCL',
    headerLine: startLine,
    members: [],
    calls: [],
    sites: [],
    bodyTokens: [],
    tokens,
    lines,
    bodyLine: startLine,
  };

  let index = 0;
  const header = tokens[index];
  const hasHeader = Boolean(
    header && header.type === 'ident' && /^(FUNCTION_BLOCK|FUNCTION|ORGANIZATION_BLOCK|DATA_BLOCK|TYPE)$/i.test(header.value)
  );
  if (hasHeader) {
    result.blockType = blockTypeFromKeyword(header!.value);
    result.headerLine = header!.line;
    index++;
    if (tokens[index] && (tokens[index].type === 'quoted' || tokens[index].type === 'ident')) {
      result.name = tokens[index].value;
      index++;
    }
    // Skip an optional return type (`: Void`, `: Int`, `: "UDT"`, `: Array[..] of T`).
    if (tokens[index]?.value === ':') {
      index++;
      const first = tokens[index];
      if (first && first.type === 'ident' && first.value.toLowerCase() === 'array') {
        while (index < tokens.length && !/^of$/i.test(tokens[index].value)) {
          index++;
        }
        index++; // skip 'of'
        if (index < tokens.length) {
          index++;
        }
        while (tokens[index]?.value === '[') {
          let depth = 0;
          while (index < tokens.length) {
            if (tokens[index].value === '[') {
              depth++;
            } else if (tokens[index].value === ']') {
              depth--;
              if (depth === 0) {
                index++;
                break;
              }
            }
            index++;
          }
        }
      } else if (first && first.type === 'ident' && first.value.toLowerCase() === 'struct') {
        while (index < tokens.length && !isKeyword(tokens[index], 'END_STRUCT')) {
          index++;
        }
        index++;
      } else if (first) {
        index++;
        while (tokens[index]?.value === '[') {
          let depth = 0;
          while (index < tokens.length) {
            if (tokens[index].value === '[') {
              depth++;
            } else if (tokens[index].value === ']') {
              depth--;
              if (depth === 0) {
                index++;
                break;
              }
            }
            index++;
          }
        }
      }
    }
    // Skip header metadata lines such as `VERSION : 0.1` that follow the name.
    for (;;) {
      const t = tokens[index];
      if (!t) {
        break;
      }
      if (isSectionKeyword(t) || (t.type === 'ident' && /^(BEGIN|END_[A-Z_]+)$/i.test(t.value))) {
        break;
      }
      if (t.type === 'ident' && /^(VERSION|TITLE|AUTHOR|FAMILY|NAME|COMMENT|KNOW_HOW_PROTECT|RETURN_TYPE|EXTENDS|IMPLEMENTS)$/i.test(t.value)) {
        const line = t.line;
        index++;
        while (index < tokens.length && tokens[index].line === line) {
          index++;
        }
        continue;
      }
      break;
    }
  } else {
    // Plain SCL fragment without a header.
    result.headerLine = tokens[0]?.line ?? startLine;
  }

  // Parse interface sections.
  while (hasHeader && index < tokens.length) {
    const token = tokens[index];
    if (token.type === 'ident' && token.value.toUpperCase() === 'BEGIN') {
      index++;
      break;
    }
    if (isSectionKeyword(token)) {
      const keyword = token.value.toUpperCase();
      index++;
      // Skip modifiers such as RETAIN / NON_RETAIN / DB_SPECIFIC.
      while (index < tokens.length && tokens[index].type === 'ident' && /^(RETAIN|NON_RETAIN|DB_SPECIFIC)$/i.test(tokens[index].value)) {
        index++;
      }
      const section = sectionName(keyword);
      const members: InterfaceMember[] = [];
      const stack: InterfaceMember[][] = [members];
      while (index < tokens.length) {
        const current = tokens[index];
        if (current.type === 'ident' && current.value.toUpperCase() === 'END_VAR') {
          index++;
          break;
        }
        if (current.type === 'ident' && current.value.toUpperCase() === 'END_STRUCT') {
          index++;
          if (tokens[index]?.value === ';') {
            index++;
          }
          if (stack.length > 1) {
            stack.pop();
          }
          continue;
        }
        if (current.type === 'ident' && current.value.toUpperCase() === 'STRUCT') {
          index++;
          const nested: InterfaceMember[] = [];
          const parent = stack[stack.length - 2]?.[stack[stack.length - 2].length - 1];
          if (parent) {
            parent.children = nested;
          } else {
            members.push({ name: '(struct)', dataType: 'Struct', section, line: current.line, children: nested });
          }
          stack.push(nested);
          continue;
        }
        // Declaration: name [, name2] : Type [:= init] ;
        if (current.type === 'ident' || current.type === 'quoted') {
          const names: string[] = [];
          while (index < tokens.length && (tokens[index].type === 'ident' || tokens[index].type === 'quoted')) {
            names.push(tokens[index].value);
            index++;
            if (tokens[index]?.value === ',') {
              index++;
            } else {
              break;
            }
          }
          if (tokens[index]?.value !== ':') {
            // Unexpected token: skip until ';'.
            while (index < tokens.length && tokens[index].value !== ';' && !isKeyword(tokens[index], 'END_VAR')) {
              index++;
            }
            if (tokens[index]?.value === ';') {
              index++;
            }
            continue;
          }
          index++;
          const typeTokens: SclToken[] = [];
          let parenDepth = 0;
          while (index < tokens.length) {
            const t = tokens[index];
            if (parenDepth === 0 && (t.value === ':=' || t.value === ';' || isKeyword(t, 'END_VAR') || isKeyword(t, 'END_STRUCT'))) {
              break;
            }
            if (t.value === '[') {
              parenDepth++;
            } else if (t.value === ']') {
              parenDepth--;
            }
            typeTokens.push(t);
            index++;
          }
          const dataType = joinTokens(typeTokens).trim() || 'Bool';
          let initialValue: string | undefined;
          if (tokens[index]?.value === ':=') {
            index++;
            const initTokens: SclToken[] = [];
            let depth = 0;
            while (index < tokens.length) {
              const t = tokens[index];
              if (depth === 0 && (t.value === ';' || isKeyword(t, 'END_VAR') || isKeyword(t, 'END_STRUCT'))) {
                break;
              }
              if (t.value === '(' || t.value === '[') {
                depth++;
              } else if (t.value === ')' || t.value === ']') {
                depth--;
              }
              initTokens.push(t);
              index++;
            }
            initialValue = joinTokens(initTokens).trim();
          }
          if (tokens[index]?.value === ';') {
            index++;
          }
          const target = stack[stack.length - 1];
          // Look ahead for a trailing // comment on the same line.
          const lineText = lines[current.line - startLine] ?? '';
          const commentMatch = lineText.match(/\/\/(.*)$/);
          for (const name of names) {
            target.push({
              name,
              dataType,
              section,
              line: current.line,
              initialValue,
              comment: commentMatch ? commentMatch[1].trim() : undefined,
            });
          }
          continue;
        }
        index++;
      }
      result.members.push(...members);
      continue;
    }
    if (token.type === 'ident' && /^END_/.test(token.value.toUpperCase())) {
      break;
    }
    // Anything else marks the start of the code body (FB/FC without BEGIN).
    break;
  }

  const bodyStart = index;
  let bodyEnd = tokens.length;
  for (let k = bodyStart; k < tokens.length; k++) {
    if (tokens[k].type === 'ident' && /^(END_FUNCTION_BLOCK|END_FUNCTION|END_ORGANIZATION_BLOCK|END_DATA_BLOCK|END_TYPE)$/i.test(tokens[k].value)) {
      bodyEnd = k;
      break;
    }
  }
  result.bodyTokens = tokens.slice(bodyStart, bodyEnd);
  result.bodyLine = result.bodyTokens[0]?.line ?? startLine;

  const analysis = analyzeSclBody(result.bodyTokens, result.members);
  result.calls = analysis.calls;
  result.sites = analysis.sites;
  return result;
}

interface InternalCall extends SclCallSite {
  instanceComponents?: string[];
  instanceLocal?: boolean;
}

/**
 * Extracts the variable references and calls from a token stream. Exposed for
 * the SCL networks embedded in `.s7dcl` documents.
 */
export function analyzeSclBody(
  tokens: SclToken[],
  members: InterfaceMember[]
): { calls: SclCallSite[]; sites: SclSite[] } {
  const localNames = new Set<string>();
  const memberTypes = new Map<string, string>();
  const collect = (list: InterfaceMember[]) => {
    for (const member of list) {
      localNames.add(normalizeComponent(member.name));
      if (member.dataType) {
        memberTypes.set(normalizeComponent(member.name), member.dataType);
      }
      if (member.children) {
        collect(member.children);
      }
    }
  };
  collect(members);
  const SCALAR_TYPES = new Set(
    'BOOL BYTE CHAR SINT USINT INT UINT WORD DINT UDINT DWORD REAL LREAL LINT ULINT LWORD TIME S5TIME DATE TOD TIME_OF_DAY DTL LTIME STRING WSTRING'.split(' ')
  );
  const calls: InternalCall[] = [];
  const sites: SclSite[] = [];

  const isBoundaryKeyword = (token: SclToken): boolean =>
    token.type === 'ident' &&
    /^(IF|THEN|ELSIF|ELSE|END_IF|WHILE|DO|END_WHILE|REPEAT|UNTIL|END_REPEAT|FOR|TO|BY|END_FOR|CASE|OF|END_CASE|RETURN|EXIT|CONTINUE|GOTO|REGION|END_REGION|BEGIN)$/i.test(token.value);

  interface Ref {
    components: string[];
    next: number;
    bracketDepthUsed: boolean;
  }

  const skipBrackets = (list: SclToken[], at: number): number => {
    // at points at '['; returns index after the matching ']'.
    let depth = 0;
    let k = at;
    while (k < list.length) {
      if (list[k].value === '[') {
        depth++;
      } else if (list[k].value === ']') {
        depth--;
        if (depth === 0) {
          return k + 1;
        }
      }
      k++;
    }
    return k;
  };

  const readReference = (list: SclToken[], at: number): Ref | undefined => {
    let k = at;
    const components: string[] = [];
    if (list[k]?.type === 'punct' && list[k].value === '#') {
      k++;
      if (!list[k] || (list[k].type !== 'ident' && list[k].type !== 'quoted')) {
        return undefined;
      }
      components.push(list[k].value);
      k++;
    } else if (list[k]?.type === 'quoted') {
      components.push(list[k].value);
      k++;
    } else if (list[k]?.type === 'ident') {
      const upper = list[k].value.toUpperCase();
      if (SCL_KEYWORDS.has(upper) || SCL_INSTRUCTIONS.has(upper)) {
        return undefined;
      }
      // A bare identifier followed by '(' is a call, not a variable reference.
      if (list[k + 1]?.value === '(') {
        return undefined;
      }
      components.push(list[k].value);
      k++;
    } else {
      return undefined;
    }
    for (;;) {
      if (list[k]?.value === '[') {
        k = skipBrackets(list, k);
        continue;
      }
      if (list[k]?.value === '.' && (list[k + 1]?.type === 'ident' || list[k + 1]?.type === 'quoted')) {
        components.push(list[k + 1].value);
        k += 2;
        continue;
      }
      break;
    }
    return { components, next: k, bracketDepthUsed: false };
  };

  interface DetectedCall {
    callee: string;
    instance?: string;
    instanceComponents?: string[];
    instanceLocal?: boolean;
    open: number;
    close: number;
  }

  const matchingClose = (list: SclToken[], open: number): number => {
    let depth = 0;
    for (let k = open; k < list.length; k++) {
      if (list[k].value === '(') {
        depth++;
      } else if (list[k].value === ')') {
        depth--;
        if (depth === 0) {
          return k;
        }
      }
    }
    return list.length - 1;
  };

  const detectCall = (list: SclToken[], at: number): DetectedCall | undefined => {
    const token = list[at];
    if (!token) {
      return undefined;
    }
    // #inst.TON(...) / #inst(...)
    if (token.value === '#' && (list[at + 1]?.type === 'ident' || list[at + 1]?.type === 'quoted')) {
      let k = at + 1;
      const parts: string[] = [];
      parts.push(list[k].value);
      k++;
      while (list[k]?.value === '.' && (list[k + 1]?.type === 'ident' || list[k + 1]?.type === 'quoted')) {
        parts.push(list[k + 1].value);
        k += 2;
      }
      if (list[k]?.value === '(') {
        if (parts.length === 1) {
          const declared = memberTypes.get(parts[0].toLowerCase());
          const typeName = declared?.trim().replace(/^"|"$/g, '');
          if (typeName && !SCALAR_TYPES.has(typeName.toUpperCase()) && !typeName.includes('[')) {
            return {
              callee: typeName,
              instance: '#' + parts[0],
              instanceComponents: parts,
              instanceLocal: true,
              open: k,
              close: matchingClose(list, k),
            };
          }
        }
        return {
          callee: parts[parts.length - 1],
          instance: parts.length > 1 ? '#' + parts.slice(0, -1).join('.') : undefined,
          instanceComponents: parts.length > 1 ? parts.slice(0, -1) : undefined,
          instanceLocal: true,
          open: k,
          close: matchingClose(list, k),
        };
      }
      return undefined;
    }
    if ((token.type === 'quoted' || token.type === 'ident') && list[at + 1]?.value === '(') {
      if (token.type === 'ident' && SCL_KEYWORDS.has(token.value.toUpperCase())) {
        return undefined;
      }
      return { callee: token.value, open: at + 1, close: matchingClose(list, at + 1) };
    }
    // "Inst"."TON"(...) is not valid SCL; "Inst".member(...) not needed.
    return undefined;
  };

  const recordSite = (components: string[], access: AccessKind, line: number, local: boolean, writeKind?: string) => {
    sites.push({ components, access, line, local, writeKind });
  };

  const processExpression = (list: SclToken[], direction: AccessKind, inWriteTarget = false) => {
    let k = 0;
    let bracketDepth = 0;
    while (k < list.length) {
      const token = list[k];
      if (token.type === 'punct' && token.value === '[') {
        bracketDepth++;
        k++;
        continue;
      }
      if (token.type === 'punct' && token.value === ']') {
        bracketDepth = Math.max(0, bracketDepth - 1);
        k++;
        continue;
      }
      const call = detectCall(list, k);
      if (call) {
        calls.push({
          callee: call.callee,
          instance: call.instance,
          instanceComponents: call.instanceComponents,
          instanceLocal: call.instanceLocal,
          line: token.line,
        });
        const args = splitArguments(list.slice(call.open + 1, call.close));
        for (const arg of args) {
          let argDirection: AccessKind = 'read';
          let start = 0;
          if (arg.length >= 2 && (arg[0].type === 'ident' || arg[0].type === 'quoted') && (arg[1].value === ':=' || arg[1].value === '=>')) {
            argDirection = arg[1].value === '=>' ? 'write' : 'read';
            start = 2;
          } else if (arg.length >= 2 && arg[0].value === '#' && arg[1].type === 'ident' && arg[2]?.value === '=>') {
            argDirection = 'write';
            start = 3;
          }
          processExpression(arg.slice(start), argDirection, argDirection === 'write');
        }
        k = call.close + 1;
        continue;
      }
      const ref = readReference(list, k);
      if (ref) {
        const isLocal = isReferenceLocal(list, k, ref.components, localNames);
        const access = inWriteTarget && bracketDepth > 0 ? 'read' : direction;
        recordSite(ref.components, access, token.line, isLocal);
        k = ref.next;
        continue;
      }
      k++;
    }
  };

  const splitArguments = (argTokens: SclToken[]): SclToken[][] => {
    const args: SclToken[][] = [];
    let current: SclToken[] = [];
    let depth = 0;
    for (const token of argTokens) {
      if (token.value === '(' || token.value === '[') {
        depth++;
      } else if (token.value === ')' || token.value === ']') {
        depth--;
      }
      if (token.value === ',' && depth === 0) {
        if (current.length > 0) {
          args.push(current);
        }
        current = [];
        continue;
      }
      current.push(token);
    }
    if (current.length > 0) {
      args.push(current);
    }
    return args;
  };

  // Split the body into segments at depth 0 on `;` and control keywords.
  let segment: SclToken[] = [];
  let depth = 0;
  const flush = () => {
    if (segment.length > 0) {
      processSegment(segment);
      segment = [];
    }
  };
  for (const token of tokens) {
    if (token.type === 'punct' && (token.value === '(' || token.value === '[')) {
      depth++;
      segment.push(token);
      continue;
    }
    if (token.type === 'punct' && (token.value === ')' || token.value === ']')) {
      depth = Math.max(0, depth - 1);
      segment.push(token);
      continue;
    }
    if (depth === 0 && token.type === 'punct' && token.value === ';') {
      flush();
      continue;
    }
    if (depth === 0 && isBoundaryKeyword(token)) {
      flush();
      if (token.value.toUpperCase() !== 'THEN' && token.value.toUpperCase() !== 'DO' && token.value.toUpperCase() !== 'OF') {
        segment.push(token);
      }
      continue;
    }
    segment.push(token);
  }
  flush();

  function processSegment(seg: SclToken[]) {
    // Find the first top-level assignment operator.
    let d = 0;
    let opIndex = -1;
    for (let k = 0; k < seg.length; k++) {
      const v = seg[k].value;
      if (v === '(' || v === '[') {
        d++;
      } else if (v === ')' || v === ']') {
        d--;
      } else if (d === 0 && (v === ':=' || v === '+=' || v === '-=' || v === '*=' || v === '/=')) {
        opIndex = k;
        break;
      }
    }
    if (opIndex < 0) {
      // Strip leading statement keyword (FOR/IF/CASE...) before treating as read expression.
      let start = 0;
      while (start < seg.length && isBoundaryKeyword(seg[start])) {
        start++;
      }
      processExpression(seg.slice(start), 'read');
      return;
    }
    const op = seg[opIndex].value;
    const lhs = seg.slice(0, opIndex).filter((t) => !isBoundaryKeyword(t));
    const rhs = seg.slice(opIndex + 1);
    processExpression(lhs, op === ':=' ? 'write' : 'readWrite', true);
    processExpression(rhs, 'read');
  }

  return { calls, sites };
}

function isReferenceLocal(
  tokens: SclToken[],
  at: number,
  components: string[],
  localNames: Set<string>
): boolean {
  if (components.length === 0) {
    return false;
  }
  const token = tokens[at];
  if (token?.value === '#') {
    return true;
  }
  if (token?.type === 'quoted') {
    // Quoted identifiers in SCL denote global tags/DBs unless declared in the interface.
    return localNames.has(normalizeComponent(components[0]));
  }
  return localNames.has(normalizeComponent(components[0]));
}

/** Returns the member declaration matching a (possibly nested) path. */
export function findMember(members: InterfaceMember[], name: string): InterfaceMember | undefined {
  const wanted = normalizeComponent(name);
  for (const member of members) {
    if (normalizeComponent(member.name) === wanted) {
      return member;
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// CASE state machine extraction
// ---------------------------------------------------------------------------

interface LabelInfo {
  text: string;
  value?: number;
}

interface RawMachine {
  selector: string;
  displayVariable: string;
  line: number;
  states: Map<string, LabelInfo>;
  stateOrder: string[];
  transitions: StateTransition[];
  unresolved: number;
  truncated: boolean;
}

function normalizeSelector(components: string[]): string {
  return components.map(normalizeComponent).join('.');
}

function readSelector(tokens: SclToken[], at: number): { key: string; display: string; next: number } | undefined {
  let k = at;
  const components: string[] = [];
  if (tokens[k]?.value === '#') {
    k++;
    if (!tokens[k] || (tokens[k].type !== 'ident' && tokens[k].type !== 'quoted')) {
      return undefined;
    }
    components.push(tokens[k].value);
    k++;
  } else if (tokens[k]?.type === 'ident' || tokens[k]?.type === 'quoted') {
    components.push(tokens[k].value);
    k++;
  } else {
    return undefined;
  }
  while (tokens[k]?.value === '.' && (tokens[k + 1]?.type === 'ident' || tokens[k + 1]?.type === 'quoted')) {
    components.push(tokens[k + 1].value);
    k += 2;
  }
  // Optional array index on the selector: keep the base path.
  if (tokens[k]?.value === '[') {
    let depth = 0;
    while (k < tokens.length) {
      if (tokens[k].value === '[') {
        depth++;
      } else if (tokens[k].value === ']') {
        depth--;
        if (depth === 0) {
          k++;
          break;
        }
      }
      k++;
    }
  }
  return { key: normalizeSelector(components), display: formatSymbol(components), next: k };
}

const MAX_STATES = 200;
const MAX_TRANSITIONS = 1000;

export function extractStateMachinesFromTokens(
  tokens: SclToken[],
  blockName: string,
  file: string
): StateMachine[] {
  const machines: RawMachine[] = [];

  const parseCase = (startIndex: number): number => {
    // startIndex points at CASE keyword.
    let k = startIndex + 1;
    const selector = readSelector(tokens, k);
    let selectorKey = '';
    let selectorDisplay = '(表达式)';
    if (selector) {
      selectorKey = selector.key;
      selectorDisplay = selector.display;
      k = selector.next;
    }
    while (k < tokens.length && !isKeyword(tokens[k], 'OF')) {
      k++;
    }
    if (k >= tokens.length) {
      return k;
    }
    k++; // skip OF
    const machine: RawMachine = {
      selector: selectorKey,
      displayVariable: selectorDisplay,
      line: tokens[startIndex].line,
      states: new Map(),
      stateOrder: [],
      transitions: [],
      unresolved: 0,
      truncated: false,
    };
    machines.push(machine);

    let currentLabels: string[] = [];
    let atStatementStart = true;
    const addState = (label: LabelInfo) => {
      if (!machine.states.has(label.text)) {
        if (machine.states.size >= MAX_STATES) {
          machine.truncated = true;
          return;
        }
        machine.states.set(label.text, label);
        machine.stateOrder.push(label.text);
      }
    };

    const finish = (endIndex: number) => endIndex;

    while (k < tokens.length) {
      const token = tokens[k];
      if (isKeyword(token, 'END_CASE')) {
        return k + 1;
      }
      if (isKeyword(token, 'CASE')) {
        // Nested CASE: extract as its own machine. Assignments to the outer
        // selector inside the nested branch are not tracked.
        k = parseCase(k);
        atStatementStart = false;
        continue;
      }
      // Try to read a branch label at a statement start: list of numbers/ranges/identifiers followed by ':'.
      if (atStatementStart && (token.type === 'number' || token.type === 'ident' || token.type === 'quoted')) {
        const labelResult = tryReadLabels(tokens, k);
        if (labelResult) {
          currentLabels = labelResult.labels.map((label) => {
            addState(label);
            return label.text;
          });
          k = labelResult.next;
          atStatementStart = true;
          continue;
        }
      }
      if (token.type === 'punct' && token.value === ';') {
        atStatementStart = true;
        k++;
        continue;
      }
      // Detect an assignment to this CASE's selector.
      const ref = readSelector(tokens, k);
      if (ref && ref.key === selectorKey && tokens[ref.next]?.value === ':=') {
        const rhsStart = ref.next + 1;
        let rhsEnd = rhsStart;
        let depth = 0;
        while (rhsEnd < tokens.length) {
          const t = tokens[rhsEnd];
          if (depth === 0 && (t.value === ';' || isKeyword(t, 'END_CASE') || isKeyword(t, 'ELSE'))) {
            break;
          }
          if (t.value === '(' || t.value === '[') {
            depth++;
          } else if (t.value === ')' || t.value === ']') {
            depth--;
          }
          rhsEnd++;
        }
        const rhs = tokens.slice(rhsStart, rhsEnd);
        const toText = joinTokens(rhs).trim();
        let to: string | undefined;
        if (rhs.length === 1 && (rhs[0].type === 'number' || rhs[0].type === 'ident' || rhs[0].type === 'quoted')) {
          if (rhs[0].type === 'number') {
            to = rhs[0].value;
          } else {
            const candidate = normalizeLabelText(rhs[0].value);
            to = [...machine.states.entries()].find(([label]) => normalizeLabelText(label) === candidate)?.[0];
          }
        }
        if (to === undefined) {
          machine.unresolved++;
        }
        if (machine.transitions.length >= MAX_TRANSITIONS) {
          machine.truncated = true;
        } else if (to !== undefined) {
          const froms = currentLabels.length > 0 ? currentLabels : ['(未命名)'];
          for (const from of froms) {
            machine.transitions.push({
              from,
              to,
              toText,
              line: token.line,
            });
          }
        }
        k = rhsEnd;
        atStatementStart = false;
        continue;
      }
      // Any other token consumes the statement-start position.
      if (!(token.type === 'punct' && token.value === ')')) {
        atStatementStart = false;
      }
      k++;
    }
    return finish(k);
  };

  for (let i = 0; i < tokens.length; i++) {
    if (isKeyword(tokens[i], 'CASE')) {
      i = parseCase(i) - 1;
    }
  }

  return machines.map((machine) => finalizeMachine(machine, blockName, file));
}

function normalizeLabelText(text: string): string {
  return text.trim().replace(/^#/, '').replace(/^"|"$/g, '').toLowerCase();
}

function tryReadLabels(tokens: SclToken[], at: number): { labels: LabelInfo[]; next: number } | undefined {
  let k = at;
  const labels: LabelInfo[] = [];
  // ELSE is a branch label without a state.
  if (isKeyword(tokens[k], 'ELSE')) {
    if (tokens[k + 1]?.value === ':') {
      return { labels: [], next: k + 2 };
    }
    return undefined;
  }
  for (;;) {
    const token = tokens[k];
    if (!token) {
      return undefined;
    }
    if (token.type === 'number' || token.type === 'ident' || token.type === 'quoted') {
      if (token.type === 'ident' && SCL_KEYWORDS.has(token.value.toUpperCase())) {
        return undefined;
      }
      // Range a..b
      if (tokens[k + 1]?.value === '..' && tokens[k + 2] && (tokens[k + 2].type === 'number' || tokens[k + 2].type === 'ident')) {
        const low = parseLabelValue(token);
        const high = parseLabelValue(tokens[k + 2]);
        if (low !== undefined && high !== undefined && high - low >= 0 && high - low <= 512) {
          for (let v = low; v <= high; v++) {
            labels.push({ text: String(v), value: v });
          }
          k += 3;
        } else {
          labels.push({ text: token.value, value: low });
          if (high !== undefined) {
            labels.push({ text: tokens[k + 2].value, value: high });
          }
          k += 3;
        }
      } else {
        labels.push({ text: token.value, value: parseLabelValue(token) });
        k++;
      }
      if (tokens[k]?.value === ',') {
        k++;
        continue;
      }
      if (tokens[k]?.value === ':') {
        return { labels, next: k + 1 };
      }
      return undefined;
    }
    return undefined;
  }
}

function parseLabelValue(token: SclToken): number | undefined {
  if (token.type !== 'number') {
    return undefined;
  }
  const value = Number(token.value.replace(/_/g, ''));
  return Number.isFinite(value) ? value : undefined;
}

function finalizeMachine(machine: RawMachine, blockName: string, file: string): StateMachine {
  const order = [...machine.stateOrder].filter((label) => !label.startsWith('('));
  const numeric = order.length > 0 && order.every((label) => machine.states.get(label)?.value !== undefined);
  if (numeric) {
    order.sort((a, b) => (machine.states.get(a)!.value ?? 0) - (machine.states.get(b)!.value ?? 0));
  }
  const norm = normalizeLabelText;
  const start = order[0] ?? null;
  const startKey = start !== null ? norm(start) : null;
  const transitions = machine.transitions.filter((t) => !t.from.startsWith('('));
  const exits = new Set(transitions.map((t) => norm(t.from)));
  const entries = new Set(transitions.map((t) => norm(t.to)));
  const defined = new Set(order.map((label) => norm(label)));
  const undefinedTargets = [...new Set(transitions.map((t) => t.to).filter((to) => !defined.has(norm(to))))];
  const noExit = order.filter((label) => !exits.has(norm(label)));
  const noEntry = order.filter((label) => norm(label) !== startKey && !entries.has(norm(label)));
  return {
    block: blockName,
    file,
    variable: machine.displayVariable,
    start,
    states: order,
    transitions,
    noExit,
    noEntry,
    undefinedTargets,
    unresolvedTransitions: machine.unresolved,
    line: machine.line,
    truncated: machine.truncated,
    mermaid: renderMermaid(order, transitions, machine.displayVariable),
  };
}

function mermaidId(label: string, index: number): string {
  return `s${index}`;
}

export function renderMermaid(states: string[], transitions: StateTransition[], variable: string): string {
  const ids = new Map<string, string>();
  states.forEach((state, index) => ids.set(normalizeLabelText(state), mermaidId(state, index)));
  const lines = ['stateDiagram-v2'];
  states.forEach((state, index) => {
    lines.push(`  state "${escapeMermaid(state)}" as ${mermaidId(state, index)}`);
  });
  for (const transition of transitions) {
    const from = ids.get(normalizeLabelText(transition.from));
    const to = ids.get(normalizeLabelText(transition.to)) ?? ids.get(normalizeLabelText(transition.toText));
    if (from && to) {
      lines.push(`  ${from} --> ${to} : ${escapeMermaid(transition.toText)}`);
    }
  }
  if (states.length > 0) {
    lines.push(`  note right of ${ids.get(normalizeLabelText(states[0]))}: ${escapeMermaid(variable)}`);
  }
  return lines.join('\n');
}

function escapeMermaid(text: string): string {
  return text.replace(/"/g, "'").replace(/\r?\n/g, ' ');
}
