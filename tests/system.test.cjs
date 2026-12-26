const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Computer, makeROM, assembleProgram, BIOS_SOURCE, DOS_SOURCE, screen, wordAt,
  systemDisk, bootDisk, FILE_BASE, DISK_SIZE, SLOT_SIZE } = require("./vm.cjs");

const os = assembleProgram(DOS_SOURCE);
const bios = assembleProgram(BIOS_SOURCE);
const waitPC = bios.labels.get("getkey");

function boot(disk = systemDisk()) {
  const vm = new Computer(makeROM());
  vm.disk.mount(disk);
  vm.run(6000000, waitPC);
  return vm;
}

function type(vm, text, end = true) {
  for (const ch of text + (end ? "\r" : "")) {
    assert.ok(vm.key(ch.charCodeAt(0)));
    vm.run(5000000, waitPC, true);
  }
  return screen(vm);
}
function commands(vm, ...lines) {
  for (const line of lines) type(vm, line);
  return screen(vm);
}
function source(vm) {
  return Buffer.from(vm.mem.subarray(FILE_BASE, wordAt(vm.mem, os.labels.get("progEnd")))).toString();
}

test("BIOS executes disk boot block, machine-code disk and no-media retry", () => {
  const vm = boot(null);
  assert.match(screen(vm), /DISK NOT FOUND/);
  vm.disk.mount(new Uint8Array(DISK_SIZE));
  type(vm, "");
  assert.match(screen(vm), /BOOT ERROR/);
  const demo = assembleProgram("ORG $1000\nLDX msg\nCALL $E006\nHLT\nDS 512\nmsg: DB \"FROM DISK\",0");
  vm.disk.mount(bootDisk(demo));
  type(vm, "");
  assert.ok(vm.cpu.halted);
  assert.equal(screen(vm), "FROM DISK");
  assert.throws(() => bootDisk(assembleProgram("ORG $7FFF\nDB 1")));
  assert.equal(os.start, 0x1000);
  assert.ok(os.bytes.length <= 29 * 512);
});

test("DOS reads a directory, text and machine code through the FDC", () => {
  const vm = boot();
  assert.match(screen(vm), /VM-8 DOS[\s\S]*A>$/);
  assert.deepEqual(vm.mem.slice(os.start, os.start + os.bytes.length), os.bytes);
  assert.match(type(vm, "dir"), /README.TXT +\d+\nHELLO.BAS +\d+/);
  assert.match(type(vm, "type readme.txt"), /Try a BASIC program/);
  assert.match(type(vm, "exec bars.bin"), /Û{64}/);
  assert.match(type(vm, "run BARS.BIN"), /WRONG FILE TYPE/);
  assert.match(type(vm, "exec HELLO.BAS"), /WRONG FILE TYPE/);
  assert.match(type(vm, "load missing"), /FILE NOT FOUND/);
  assert.match(type(vm, "SAVE"), /NO PROGRAM/);
});

test("BASIC edits lines by number and preserves the result across a disk round trip", () => {
  const vm = boot();
  const result = commands(vm, "basic", "30 print 9", "10 print \"hello\"", "20 A=4", "30 PRINT A*2",
    "40 END", "25 REM temporary", "25", "run");
  assert.match(result, /hello\n8\nOK>$/);
  const expected = '10 PRINT "hello"\r20 A=4\r30 PRINT A*2\r40 END\r';
  assert.equal(source(vm), expected);
  assert.match(type(vm, "save m.bas"), /SAVED/);
  assert.match(type(vm, "save m.bas"), /FILE EXISTS/);
  const next = boot(vm.disk.image.slice());
  assert.match(type(next, "run M.BAS"), /hello\n8\nA>$/);
  assert.equal(source(next), expected);
  commands(next, "10", "20", "30", "40");
  assert.equal(source(next), "");
  commands(next, "10 print 7", "save! m.bas", "new", "load M.BAS");
  assert.equal(source(next), "10 PRINT 7\r");
  assert.match(type(next, "run"), /\n7\nA>$/);
});

test("BASIC precedence, byte wrap, strings, comparisons, input and nested GOSUB", () => {
  const vm = boot();
  assert.match(type(vm, "run HELLO.BAS"), /HELLO FROM DRIVE A\n10\n20\n30\n40\n50/);
  assert.match(commands(vm, "run squares.bas", "5"), /\n1\n4\n9\n16\n25/);
  assert.match(commands(vm, "poke 40960,229", 'print "value";peek(40960),6*(10-2)/4+3,255+1,-1'), /value229 15 0 255/);
  assert.match(commands(vm, "NEW", "10 GOSUB 100", "20 END", "100 GOSUB 150", "110 RETURN",
    "150 PRINT 4", "160 RETURN", "RUN"), /\n4\nA>$/);
  for (const cond of ["1<2", "2>1", "2>=2", "2<=2", "2=2", "0<>2"]) {
    assert.match(type(vm, "if " + cond + " then print 123"), /\n123\nA>$/);
  }
  assert.match(type(vm, "PRINT 1/0"), /DIVISION BY ZERO/);
  assert.match(type(vm, "PRINT 256"), /OUT OF RANGE/);
  assert.match(type(vm, "GOTO 65535"), /UNDEFINED LINE/);
  assert.match(type(vm, "65536 PRINT 3"), /OUT OF RANGE/);
  assert.match(type(vm, "PRINT (4 +"), /SYNTAX/);
});

test("line editor, loop break and error recovery", () => {
  const vm = boot();
  type(vm, "10 PRINT 44\b3");
  assert.equal(source(vm), "10 PRINT 43\r");
  commands(vm, "10 goto 10", "run");
  for (let i = 0; i < 32; i++) vm.key(65);
  vm.key(27);
  vm.run(500000, waitPC);
  assert.match(screen(vm), /BREAK\nA>$/);
  assert.match(type(vm, "print 5"), /\n5\nA>$/);
});

test("multi-sector files use the second directory page, last slot and write protection", () => {
  const image = systemDisk();
  for (let i = 4; i < 63; i++) image[30 * 512 + i * 16] = 65;
  const vm = boot(image);
  const expected = Array.from({ length: 19 }, (_, i) => (i + 1) + " REM " + "X".repeat(50));
  commands(vm, ...expected, "SAVE LONG.BAS");
  const text = expected.join("\r") + "\r";
  assert.equal(Buffer.from(image.subarray(DISK_SIZE - SLOT_SIZE, DISK_SIZE - SLOT_SIZE + text.length)).toString(), text);
  assert.match(type(vm, "SAVE OTHER.BAS"), /DISK FULL/);
  commands(vm, "new", "load long.bas");
  assert.equal(source(vm), text);
  const copy = image.slice();
  vm.disk.mount(image, true);
  assert.match(type(vm, "SAVE! LONG.BAS"), /DISK ERROR/);
  assert.deepEqual(image, copy);
  vm.disk.mount(null);
  assert.match(type(vm, "DIR"), /DISK ERROR/);
  vm.disk.mount(new Uint8Array(DISK_SIZE));
  assert.match(type(vm, "DIR"), /BAD DISK FORMAT/);
});

test("BASIC iterates nested FOR loops, skips empty ranges, stops at carry and writes VRAM", () => {
  const vm = boot();
  const result = commands(vm, "10 FOR I=1 TO 2", "20 FOR J=251 TO 255 STEP 3",
    "30 PRINT I;J", "40 NEXT J", "50 NEXT I", "60 FOR K=2 TO 1",
    "70 FOR L=1 TO 1", "80 PRINT 99", "90 NEXT", "100 NEXT", "110 END", "run");
  assert.match(result, /1251\n1254\n2251\n2254\nA>$/);
  assert.match(commands(vm, "new", "10 FOR I=1 TO 5 STEP 0", "run"), /OUT OF RANGE/);
  commands(vm, "run rainbow.bas");
  for (let i = 0; i < 80; i++) {
    assert.equal(vm.mem[34688 + 2 * i], 219);
    assert.equal(vm.mem[34689 + 2 * i], i);
  }
  assert.match(commands(vm, "I=3", "POKE 40960+I,PEEK(34688+2*I)", "PRINT PEEK(40960+I)"), /219\nA>\n+Û{80}$/);
});

test("DOS DEL requires explicit input and cancels on a media change", () => {
  const vm = boot();
  commands(vm, "10 END", "SAVE SCRATCH.BAS");
  const disk = vm.disk.image.slice();
  commands(vm, "DEL SCRATCH.BAS", "Y");
  assert.deepEqual(vm.disk.image, disk);
  type(vm, "DEL SCRATCH.BAS");
  vm.disk.mount(disk.slice());
  assert.match(type(vm, "YES"), /DISK ERROR/);
  assert.deepEqual(vm.disk.image, disk);
  commands(vm, "DEL SCRATCH.BAS", "YES");
  assert.match(type(vm, "LOAD SCRATCH.BAS"), /FILE NOT FOUND/);
  assert.match(type(vm, "SAVE SCRATCH.BAS"), /SAVED\nA>$/);
});
