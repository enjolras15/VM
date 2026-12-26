"use strict";

// 引用符の外側だけを区切る。DB "a,b;c", ',' のような構文に対応。
function splitOutside(text, separator) {
  const parts = [];
  let start = 0, quote = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === separator) {
      parts.push(text.slice(start, i).trim());
      if (c === ";") return parts;
      start = i + 1;
    }
  }
  if (quote) throw new Error("引用符が閉じていません");
  parts.push(text.slice(start).trim());
  return parts;
}

function checked(value, min, max, label) {
  if (!Number.isSafeInteger(value) || value < min || value > max)
    throw new Error(`${label} は ${min}〜${max} の範囲です (${value})`);
  return value;
}

// +, -, 括弧とバイト抽出のみ。ホストの JavaScript としては一切評価しない。
function parseOperand(text, labels) {
  let rest = text.trim();
  function take(re) {
    const m = rest.match(re);
    if (m) rest = rest.slice(m[0].length).trimStart();
    return m;
  }
  function atom() {
    let m;
    if (take(/^-/)) return -atom();
    if (take(/^\+/)) return atom();
    if ((m = take(/^(?:(LO|HI)\s*)?\(/i))) {
      const value = expression();
      if (!take(/^\)/)) throw new Error(") が必要です");
      if (!m[1]) return value;
      checked(value, -32768, 65535, "16bit 値");
      return (m[1].toUpperCase() === "LO" ? value : value >> 8) & 255;
    }
    if ((m = take(/^(?:0x|\$)([\da-f]+)/i))) return parseInt(m[1], 16);
    if ((m = take(/^%([01]+)/))) return parseInt(m[1], 2);
    if ((m = take(/^\d+/))) return checked(Number(m[0]), 0, Number.MAX_SAFE_INTEGER, "整数");
    if ((m = take(/^'(.)'/))) return checked(m[1].charCodeAt(0), 0, 255, "文字コード");
    if ((m = take(/^[a-z_]\w*/i))) {
      if (labels.has(m[0])) return labels.get(m[0]);
      throw new Error("未定義のラベル " + m[0]);
    }
    throw new Error("不正なオペランド " + text);
  }
  function expression() {
    let value = atom(), sign;
    while ((sign = take(/^[+-]/))) value += (sign[0] === "+" ? 1 : -1) * atom();
    return value;
  }
  const result = expression();
  if (rest) throw new Error("余分な文字 " + rest);
  return result;
}

function lineError(line, error) {
  return Object.assign(new Error(`Line ${line}: ${error.message}`), { line });
}

function assembleProgram(source, origin = 0) {
  const labels = new Map();
  const statements = [];
  const lines = new Map();
  let addr = checked(origin, 0, 65535, "開始アドレス");
  let start = addr;
  source.split("\n").forEach((raw, index) => {
    const line = index + 1;
    try {
      let [rest] = splitOutside(raw, ";");
      if (!rest) return;
      const label = rest.match(/^([a-z_]\w*)\s*:\s*/i);
      if (label) {
        const name = label[1];
        if (labels.has(name)) throw new Error("ラベルが重複しています " + name);
        rest = rest.slice(label[0].length);
        if (/^EQU\b/i.test(rest)) {
          labels.set(name, checked(parseOperand(rest.slice(3), labels), -32768, 65535, "定数"));
          return;
        }
        labels.set(name, checked(addr, 0, 65535, "ラベル位置"));
        if (!rest) return;
      }
      const [, word, args] = rest.match(/^(\S+)\s*(.*)$/);
      const mnemonic = word.toUpperCase();
      if (mnemonic === "ORG") {
        addr = checked(parseOperand(args, labels), addr, 65535, "ORG");
        if (!statements.length) start = addr;
        return;
      }
      const st = { line, addr, mnemonic, args };
      if (mnemonic === "UTF8") {
        if (!/^(?:"[^"]*"|'[^']*')$/.test(args)) throw new Error("UTF8 には引用符で囲んだ文字列を指定してください");
        st.utf8 = new TextEncoder().encode(args.slice(1, -1));
        addr += st.utf8.length;
      } else if (mnemonic === "DB" || mnemonic === "DW") {
        st.items = splitOutside(args, ",");
        for (const item of st.items) {
          if (!item) throw new Error(mnemonic + " に空の値があります");
          if (mnemonic === "DB" && /^"[^"]*"$/.test(item)) addr += item.length - 2;
          else addr += mnemonic === "DW" ? 2 : 1;
        }
      } else if (mnemonic === "DS") {
        addr += checked(parseOperand(args, labels), 0, 65536, "DS");
      } else {
        const ins = ISA[OP[mnemonic]];
        if (!ins) throw new Error("不明な命令 " + mnemonic);
        if (ins.operand && !args) throw new Error(mnemonic + " にはオペランドが必要です");
        if (!ins.operand && args) throw new Error(mnemonic + " にオペランドは指定できません");
        lines.set(addr, line);
        addr += INSTRUCTION_SIZE;
      }
      if (addr > MEM_SIZE) throw new Error("アドレス空間を超えています");
      statements.push(st);
    } catch (error) { throw lineError(line, error); }
  });

  const bytes = new Uint8Array(addr - start);
  for (const { line, addr, mnemonic, args, items, utf8 } of statements) {
    let pos = addr - start;
    const byte = value => { bytes[pos++] = checked(value, -128, 255, "8bit 値"); };
    const word = value => {
      checked(value, -32768, 65535, "16bit 値");
      bytes[pos++] = value & 255;
      bytes[pos++] = (value >> 8) & 255;
    };
    try {
      if (mnemonic === "DS") continue;
      if (utf8) { bytes.set(utf8, pos); continue; }
      if (items) {
        for (const item of items) {
          if (mnemonic === "DW") word(parseOperand(item, labels));
          else if (/^"[^"]*"$/.test(item)) {
            for (let i = 1; i < item.length - 1; i++) byte(item.charCodeAt(i));
          } else byte(parseOperand(item, labels));
        }
      } else {
        const ins = ISA[OP[mnemonic]];
        const v = args ? parseOperand(args, labels) : 0;
        bytes[pos++] = ins.opcode;
        if (ins.operand === "byte") byte(v); // 上位はゼロ
        else if (ins.operand === "addr" || ins.operand === "branch") word(checked(v, 0, 65535, "アドレス"));
        else word(v);
      }
    } catch (error) { throw lineError(line, error); }
  }
  return { bytes, start, labels, lines };
}

function assemble(source) { return assembleProgram(source).bytes; }
