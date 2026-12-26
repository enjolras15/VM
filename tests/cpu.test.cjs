const { test } = require("node:test");
const assert = require("node:assert/strict");
const { CPU, OP, ISA, Computer, assemble, assembleProgram, disassemble, makeROM, screen } = require("./vm.cjs");

function machine(code) {
  const vm = new Computer(makeROM());
  vm.load(assembleProgram(code));
  return vm;
}

test("two passes, expressions, strings and line numbers", () => {
  const p = assembleProgram(`foo: EQU $32
    ORG $2345
    LDI HI(data + 1)
    JMP data
    DB "abc,;", ',', ';', -1, foo, %101
data: DW data
    DS 1`);
  assert.equal(p.start, 0x2345);
  assert.equal(p.lines.get(p.start + 3), 4);
  assert.deepEqual([...p.bytes], [2, 35, 0, 16, 85, 35, 97, 98, 99, 44, 59, 44, 59, 255, 50, 5, 85, 35, 0]);
  for (const line of ["STA", "NOP 1", "DB ,", "LDI 256", "LDI -129", "LDX 65536", "JMP -1",
    "DB '猫'", 'DB "xyz', "DB 1,", "DB 256", "ORG $10000", "DS 65537", "JMP unknown",
    "DW 65536", "not_an_opcode", "DB HI(65536)", "DB 1 2", "dup: JMP dup\ndup: HLT"]) {
    assert.throws(() => assemble("; OK\n" + line), /Line [23]:/, line);
  }
});

test("UTF8 uses byte sizes in both passes and keeps JSON and comments separate", () => {
  const p = assembleProgram(`LDX end-msg
msg: UTF8 '{"text":"空,;🦊"}' ; POST
end: UTF8 "北"`);
  const expected = Buffer.from('{"text":"空,;🦊"}');
  assert.equal(p.labels.get("end") - p.labels.get("msg"), expected.length);
  assert.equal(p.bytes[1], expected.length);
  assert.deepEqual(Buffer.from(p.bytes.slice(3)), Buffer.concat([expected, Buffer.from("北")]));
  assert.throws(() => assemble("UTF8 65"), /UTF8/);
  assert.throws(() => assemble("ORG $FFFE\nUTF8 '空'"), /アドレス/);
});

test("every opcode assembles, disassembles and advances the clock", () => {
  for (const ins of ISA) {
    const src = ins.name + (ins.operand ? " 0" : "");
    const mem = new Uint8Array(65536);
    mem.set(assemble(src));
    assert.equal(mem[0], ins.opcode);
    assert.equal(disassemble(a => mem[a], 0).split(" ")[0], ins.name);
    const cpu = new CPU(mem);
    const cost = cpu.step();
    assert.ok(cost >= 3 && (cost === ins.cycles || ins.operand === "branch" && cost === ins.cycles + 1));
    assert.equal(cpu.instructions, 1);
    assert.equal(cpu.cycles, cost);
  }
});

test("all 8-bit operand pairs, carry and borrow, signed overflow and compare", () => {
  const cpu = new CPU(new Uint8Array(65536));
  const signed = v => (v << 24) >> 24;
  for (const minus of [false, true]) for (const c of [0, 1]) {
    for (let a = 0; a < 256; a++) for (let b = 0; b < 256; b++) {
      const r = a + (minus ? -1 : 1) * (b + c);
      const s = signed(a) + (minus ? -1 : 1) * (signed(b) + c);
      cpu.A = a;
      cpu.alu(b, minus, c);
      assert.equal(cpu.A, r & 255);
      assert.equal(cpu.Z, !(r & 255));
      assert.equal(cpu.N, !!(r & 128));
      assert.equal(cpu.C, r > 255 || r < 0);
      assert.equal(cpu.V, s > 127 || s < -128);
      if (minus && !c) {
        const flags = cpu.flags;
        cpu.A = a;
        cpu.alu(b, true, 0, true);
        assert.equal(cpu.A, a);
        assert.equal(cpu.flags, flags);
      }
    }
  }
});

test("carry rotates, ADC/SBC, X comparison, signed branches", () => {
  const vm = machine(`LDI $81
    SHL
    ROR
    SHR
    ROL
    ADC zero
    SUBI $90
    SBC zero
    STA $200
    LDX $8000
    CPX 1
    JV pass
    HLT
pass: TXH
    HLT
zero: DB 0`);
  vm.run(500);
  assert.equal(vm.mem[0x200], 0xF0);
  assert.equal(vm.cpu.A, 0x80);
  assert.equal(vm.cpu.V, true);
  assert.equal(vm.cpu.C, false);
});

test("calls and software interrupts restore the descending stack and flags", () => {
  const vm = machine(`LDX service
    STX $C044
    LDI 127
    INC
    CALL outer
    HLT
outer: PUSH
    INT
    JV restored
    HLT
restored: POP
    RET
service: PUSHX
    LDX $CAFE
    STX $300
    LDI 0
    DEC
    POPX
    IRET`);
  vm.run(200);
  assert.equal(vm.cpu.A, 128);
  assert.equal(vm.cpu.SP, 0xE000);
  assert.equal(vm.mem[0x301], 0xCA);
  assert.equal(vm.cpu.interrupts, 1);
});

test("budget debt and branch timing are independent of frame size", () => {
  const src = "LDI 0\nJNZ 0\nJZ loop\nloop: JMP 0";
  const a = machine(src), b = machine(src);
  for (let i = 0; i < 1301; i++) a.run(1);
  b.run(1301);
  assert.equal(a.cpu.PC, b.cpu.PC);
  assert.equal(a.cpu.cycles, 1303);
  assert.equal(a.cpu.instructions, 401);
  assert.equal(a.cpu.instructions, b.cpu.instructions);
});

test("fetch wraps at FFFF, invalid op reports its PC, ROM ignores writes", () => {
  const vm = machine("JMP $FFFF");
  vm.step();
  assert.equal(vm.cpu.PC, 65535);
  assert.equal(vm.step(), 3);
  assert.equal(vm.cpu.PC, 2);
  const op = vm.mem[0xE000];
  vm.cpu.wr8(0xE000, 0xFF);
  assert.equal(vm.mem[0xE000], op);
  assert.throws(() => vm.step(), /0xFF at 0x0002/);
  assert.equal(vm.cpu.PC, 2);
  assert.throws(() => vm.load(assembleProgram("ORG $DFFF\nHLT")), /ROM/);
});

test("warm load, patch, breakpoint, HLT rerun and ROM memory test", () => {
  const p = assembleProgram("LDI 'H'\nSTA $8000\nHLT");
  const vm = new Computer(makeROM());
  vm.load(p);
  assert.equal(vm.run(60, 3), "break");
  vm.load(p, "patch");
  assert.equal(vm.cpu.PC, 3);
  assert.equal(vm.run(60, 3, true), "halt");
  vm.mem[0x1000] = 45;
  vm.load(p, "warm");
  assert.equal(vm.run(60), "halt");
  assert.equal(screen(vm), "H");
  vm.reset();
  vm.run(5000000);
  assert.match(screen(vm), /40 KiB  OK[\s\S]+DISK NOT FOUND/);
  assert.equal(vm.mem[0x1000], 45);
  vm.reset(true);
  assert.equal(vm.mem[0x1000], 0);
});
