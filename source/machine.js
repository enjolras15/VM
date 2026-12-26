"use strict";

// VM-8 の命令は opcode, low, high の順。ISA はアセンブラと逆アセンブラも参照する。
// 1 バス転送 = 1 クロック。条件分岐は成立時のみ PC 更新に +1。
const hex = (number, width = 4) => number.toString(16).toUpperCase().padStart(width, "0");
const MEM_SIZE = 0x10000;
const ROM_BASE = 0xE000;
const MMIO_BASE = 0xC000;
const MMIO_END = 0xC0FF;
const VRAM_BASE = 0x8000;
const VRAM_COLS = 80, VRAM_ROWS = 25;
const VRAM_SIZE = VRAM_COLS * VRAM_ROWS * 2;
const INSTRUCTION_SIZE = 3;
const ISA = [
  // 旧バイナリの $00..$12 は変更しない
  ["NOP", "", 3], ["HLT", "", 3], ["LDI", "byte", 3], ["LDX", "word", 3],
  ["LDA", "addr", 4], ["STA", "addr", 4], ["LDA_X", "addr", 5], ["STA_X", "addr", 5],
  ["ADD", "addr", 4], ["SUB", "addr", 4], ["CMP", "addr", 4],
  ["INC", "", 3], ["DEC", "", 3], ["INX", "", 3], ["DEX", "", 3],
  ["CPX", "word", 3], ["JMP", "addr", 3], ["JZ", "branch", 3], ["JNZ", "branch", 3],
  ["AND", "addr", 4], ["OR", "addr", 4], ["XOR", "addr", 4], ["NOT", "", 3],
  ["SHL", "", 3], ["SHR", "", 3], ["ROL", "", 3], ["ROR", "", 3],
  ["ADC", "addr", 4], ["SBC", "addr", 4],
  ["JC", "branch", 3], ["JNC", "branch", 3], ["JN", "branch", 3],
  ["JP", "branch", 3], ["JV", "branch", 3], ["JNV", "branch", 3],
  ["PUSH", "", 4], ["POP", "", 4], ["CALL", "addr", 6], ["RET", "", 6],
  ["INT", "", 8], ["IRET", "", 7], ["CLI", "", 3], ["SEI", "", 3],
  ["TAX", "", 3], ["TXA", "", 3], ["WAI", "", 3],
  ["ADDI", "byte", 3], ["SUBI", "byte", 3], ["CMPI", "byte", 3],
  ["ANDI", "byte", 3], ["ORI", "byte", 3], ["XORI", "byte", 3],
  ["LDX_M", "addr", 5], ["STX", "addr", 5], ["ADX", "word", 4],
  ["PUSHX", "", 5], ["POPX", "", 5], ["TXH", "", 3], ["LDS", "word", 3],
  ["CMP_X", "addr", 5], ["JMP_X", "addr", 4], ["CPX_M", "addr", 5],
  ["PUSHF", "", 4], ["POPF", "", 4],
].map(([name, operand, cycles], opcode) => ({ name, operand, cycles, opcode }));
const OP = Object.freeze(Object.fromEntries(ISA.map(ins => [ins.name, ins.opcode])));

class CPU {
  // 生の RAM だけでも CPU 単体で実験できる。VM の場合はバス経由。
  constructor(memory, bus = null) {
    this.mem = memory;
    this.bus = bus;
    this.reset();
  }

  reset(entry = this.bus ? ROM_BASE : 0) {
    this.A = this.X = 0;
    this.SP = ROM_BASE;
    this.PC = entry & 0xFFFF;
    this.Z = this.C = this.N = this.V = false;
    this.I = true; // 1 = 割り込み禁止
    this.halted = this.waiting = false;
    this.cycles = this.instructions = this.interrupts = 0;
  }

  rd8(addr) {
    addr &= 0xFFFF;
    return this.bus ? this.bus.read(addr) : this.mem[addr];
  }
  rd16(addr) { return this.rd8(addr) | (this.rd8(addr + 1) << 8); }
  wr8(addr, value) {
    addr &= 0xFFFF;
    if (this.bus) this.bus.write(addr, value & 255);
    else this.mem[addr] = value;
  }

  push(v) { this.SP = (this.SP - 1) & 65535; this.wr8(this.SP, v); }
  pop() { const v = this.rd8(this.SP); this.SP = (this.SP + 1) & 65535; return v; }
  push16(v) { this.push(v >> 8); this.push(v); }
  pop16() { return this.pop() | (this.pop() << 8); }
  get flags() { return +this.Z | (this.C << 1) | (this.N << 2) | (this.V << 3) | (this.I << 4); }
  set flags(f) {
    this.Z = !!(f & 1);
    this.C = !!(f & 2);
    this.N = !!(f & 4);
    this.V = !!(f & 8);
    this.I = !!(f & 16);
  }

  interrupt(vector) {
    this.push16(this.PC);
    this.push(this.flags);
    this.I = true;
    this.waiting = false;
    this.PC = this.rd16(vector);
    this.interrupts++;
  }

  setA(v) { this.A = v & 255; this.Z = !this.A; this.N = this.A >= 128; }
  setX(v) { this.X = v & 65535; this.Z = !this.X; this.N = this.X >= 32768; }

  // 減算の C は borrow（負なら 1）。V は符号付きの範囲を越えたときに立てる。
  alu(v, subtract = false, carry = 0, compare = false) {
    const a = this.A;
    const r = subtract ? a - v - carry : a + v + carry;
    this.C = r < 0 || r > 255;
    this.V = !!((subtract ? a ^ v : ~(a ^ v)) & (a ^ r) & 128);
    this.setA(r);
    if (compare) this.A = a;
  }
  compareX(v) {
    const r = this.X - v;
    this.C = r < 0;
    this.V = !!((this.X ^ v) & (this.X ^ r) & 32768);
    this.Z = r === 0;
    this.N = !!(r & 32768);
  }

  // 戻り値は消費クロック。IRQ は命令境界で受理し、命令数に含めない。
  step() {
    if (this.halted) return 0;
    if (this.mem[0xC040] & this.mem[0xC041]) {
      // WAI は IRQ 線で復帰する。I はベクタへの分岐だけを抑止する。
      this.waiting = false;
      if (!this.I) {
        this.interrupt(0xC042);
        this.cycles += 7;
        return 7;
      }
    }
    if (this.waiting) return 0;

    const pc = this.PC;
    const op = this.rd8(pc);
    const ins = ISA[op];
    if (!ins) throw new Error(`Unknown opcode 0x${hex(op, 2)} at 0x${hex(pc)}`);
    const v = this.rd16(pc + 1);
    this.PC = (pc + INSTRUCTION_SIZE) & 65535;
    let branch = false;
    switch (op) {
      case OP.NOP: break;
      case OP.HLT: this.halted = true; break;
      case OP.WAI: this.waiting = true; break;
      case OP.LDI: this.setA(v); break;
      case OP.LDX: this.setX(v); break;
      case OP.LDA: this.setA(this.rd8(v)); break;
      case OP.STA: this.wr8(v, this.A); break;
      case OP.LDA_X: this.setA(this.rd8(v + this.X)); break;
      case OP.STA_X: this.wr8(v + this.X, this.A); break;
      case OP.LDX_M: this.setX(this.rd16(v)); break;
      case OP.STX: this.wr8(v, this.X); this.wr8(v + 1, this.X >> 8); break;
      case OP.TAX: this.setX(this.A); break;
      case OP.TXA: this.setA(this.X); break;
      case OP.TXH: this.setA(this.X >> 8); break;
      case OP.LDS: this.SP = v; break;

      case OP.ADD: this.alu(this.rd8(v)); break;
      case OP.SUB: this.alu(this.rd8(v), true); break;
      case OP.ADC: this.alu(this.rd8(v), false, +this.C); break;
      case OP.SBC: this.alu(this.rd8(v), true, +this.C); break;
      case OP.ADDI: this.alu(v & 255); break;
      case OP.SUBI: this.alu(v & 255, true); break;
      case OP.CMP: this.alu(this.rd8(v), true, 0, true); break;
      case OP.CMPI: this.alu(v & 255, true, 0, true); break;
      case OP.CMP_X: this.alu(this.rd8(v + this.X), true, 0, true); break;
      case OP.CPX: this.compareX(v); break;
      case OP.CPX_M: this.compareX(this.rd16(v)); break;
      case OP.INC: this.V = this.A === 127; this.setA(this.A + 1); break;
      case OP.DEC: this.V = this.A === 128; this.setA(this.A - 1); break;
      case OP.INX: this.V = this.X === 32767; this.setX(this.X + 1); break;
      case OP.DEX: this.V = this.X === 32768; this.setX(this.X - 1); break;
      case OP.ADX: {
        const r = this.X + v;
        this.C = r > 65535;
        this.V = !!(~(this.X ^ v) & (this.X ^ r) & 32768);
        this.setX(r);
        break;
      }
      case OP.AND: this.setA(this.A & this.rd8(v)); break;
      case OP.OR: this.setA(this.A | this.rd8(v)); break;
      case OP.XOR: this.setA(this.A ^ this.rd8(v)); break;
      case OP.ANDI: this.setA(this.A & v); break;
      case OP.ORI: this.setA(this.A | v); break;
      case OP.XORI: this.setA(this.A ^ v); break;
      case OP.NOT: this.setA(~this.A); break;
      case OP.SHL: case OP.ROL: {
        const bit = op === OP.ROL && this.C;
        this.C = this.A >= 128;
        this.setA((this.A << 1) | bit);
        break;
      }
      case OP.SHR: case OP.ROR: {
        const bit = op === OP.ROR && this.C;
        this.C = !!(this.A & 1);
        this.setA((this.A >> 1) | (bit << 7));
        break;
      }

      case OP.JMP: this.PC = v; break;
      case OP.JMP_X: this.PC = (v + this.X) & 65535; break;
      case OP.JZ: branch = this.Z; break;
      case OP.JNZ: branch = !this.Z; break;
      case OP.JC: branch = this.C; break;
      case OP.JNC: branch = !this.C; break;
      case OP.JN: branch = this.N; break;
      case OP.JP: branch = !this.N; break;
      case OP.JV: branch = this.V; break;
      case OP.JNV: branch = !this.V; break;
      case OP.PUSH: this.push(this.A); break;
      case OP.POP: this.setA(this.pop()); break;
      case OP.PUSHX: this.push16(this.X); break;
      case OP.POPX: this.setX(this.pop16()); break;
      case OP.PUSHF: this.push(this.flags); break;
      case OP.POPF: this.flags = this.pop(); break;
      case OP.CALL: this.push16(this.PC); this.PC = v; break;
      case OP.RET: this.PC = this.pop16(); break;
      case OP.INT: this.interrupt(0xC044); break;
      case OP.IRET: this.flags = this.pop(); this.PC = this.pop16(); break;
      case OP.CLI: this.I = false; break;
      case OP.SEI: this.I = true; break;
    }
    if (branch) this.PC = v;
    const cost = ins.cycles + Number(branch);
    this.cycles += cost;
    this.instructions++;
    return cost;
  }

  runSlice(maxSteps) {
    let n = 0;
    while (n < maxSteps && this.step()) n++;
    return n;
  }
}

function disassemble(peek, addr) {
  const op = peek(addr);
  const ins = ISA[op];
  if (!ins) return "DB $" + hex(op, 2);
  if (!ins.operand) return ins.name;
  const lo = peek((addr + 1) & 65535);
  const hi = peek((addr + 2) & 65535);
  return ins.name + " $" + (ins.operand === "byte" ? hex(lo, 2) : hex(lo | (hi << 8)));
}
