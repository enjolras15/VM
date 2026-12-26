const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { Computer, makeROM, assembleProgram, IRQ, DISK_SIZE, STATUS } = require("./vm.cjs");

function machine(asm = "JMP 0") {
  const vm = new Computer(makeROM());
  vm.load(assembleProgram(asm));
  return vm;
}

test("keyboard FIFO, status, peek, overrun, joystick and IRQ acknowledgement", () => {
  const vm = machine();
  const m = vm.mem;
  for (let i = 0; i < 32; i++) assert.ok(vm.key(i + 1));
  assert.ok(!vm.key(33));
  assert.equal(m[0xC021], 7);
  assert.equal(vm.peek(0xC020), 1);
  assert.equal(vm.read(0xC024), 1);
  vm.write(0xC040, 0xFF);
  assert.equal(m[0xC040], IRQ.KEY);
  for (let i = 0; i < 32; i++) assert.equal(vm.read(0xC020), i + 1);
  assert.equal(m[0xC021], 2);
  assert.equal(m[0xC040], 0);
  vm.write(0xC022, 2);
  assert.ok(!vm.key(65));
  assert.equal(m[0xC021], 0);
  vm.joystick(0xD5);
  assert.equal(vm.read(0xC023), 0x15);
});

test("hardware IRQ wakes WAI at every clock speed, saves PC and flags, and obeys masks", () => {
  for (const mhz of [1, 2, 4]) {
    const vm = machine(`LDX irq
      STX $C042
      LDI 1
      STA $C041
      CLI
      LDI 0
      WAI
      JZ back
      HLT
back: LDI 99
      HLT
irq:  LDA $C020
      STA $2000
      IRET`);
    vm.mhz = mhz;
    vm.run(200 * mhz);
    assert.equal(vm.cpu.waiting, true);
    assert.equal(vm.time, 200);
    vm.write(0xC041, 0);
    vm.key(69);
    vm.run(50);
    assert.equal(vm.cpu.interrupts, 0);
    vm.write(0xC041, 1);
    assert.equal(vm.step(), 7);
    assert.ok(vm.cpu.I);
    assert.equal(vm.run(100), "halt");
    assert.equal(vm.cpu.interrupts, 1);
    assert.equal(vm.mem[0x2000], 69);
    assert.equal(vm.cpu.A, 99);
    assert.equal(vm.cpu.SP, 0xE000);
    assert.equal(vm.cpu.I, false);
  }
});

test("timers: latched counter, periodic reload, single-shot, 60 Hz video and clock domains", () => {
  for (const mhz of [1, 2, 4]) {
    const vm = machine("WAI");
    vm.mhz = mhz;
    vm.write(0xC030, 0);
    vm.write(0xC031, 2);
    vm.write(0xC032, 3);
    vm.run(1 * mhz + 3);
    vm.run(99 * mhz - 3);
    assert.equal(vm.read(0xC033), 156);
    vm.run(300 * mhz);
    assert.equal(vm.read(0xC034), 1);
    assert.equal(vm.peek(0xC034), 0);
    vm.run(112 * mhz);
    assert.equal(vm.timer, 512);
    assert.equal(vm.mem[0xC040], IRQ.TIMER);
    vm.write(0xC032, 1);
    vm.run(512 * mhz);
    assert.equal(vm.timer, 0);
    vm.write(0xC040, IRQ.TIMER);
    vm.run((16666 - 1024) * mhz);
    assert.equal(vm.mem[0xC040], 0);
    vm.run(mhz);
    assert.equal(vm.mem[0xC040], IRQ.VIDEO);
    vm.write(0xC031, 0);
    vm.write(0xC032, 1);
    assert.equal(vm.timer, 65536);
  }
});

test("floppy DMA latches command, sector and address, honours motor timing, aborts on reset", () => {
  const vm = machine("WAI");
  const disk = new Uint8Array(DISK_SIZE);
  const m = vm.mem;
  assert.throws(() => vm.disk.mount(new Uint8Array(512)));
  vm.write(0xC050, 1);
  assert.equal(m[0xC057], 1);
  vm.disk.mount(disk);
  const writes = [];
  vm.disk.onWrite = lba => writes.push(lba);
  m[0xC055] = 0x40;
  m[0x4000] = 49;
  m[0x41FF] = 51;
  m[0xC052] = 2;
  vm.write(0xC050, 2);
  assert.equal(m[0xC051], STATUS.BUSY);
  assert.throws(() => vm.disk.mount(null), /アクセス/);
  m[0xC055] = 0x60;
  m[0xC052] = 4;
  vm.write(0xC050, 1);
  vm.run(171999);
  assert.equal(disk[1024], 0);
  vm.run(1);
  assert.equal(disk[1024], 49);
  assert.deepEqual(writes, [2]);
  assert.equal(m[0xC040] & IRQ.DISK, IRQ.DISK);
  m[0xC052] = 2;
  vm.write(0xC050, 1);
  vm.run(22000);
  assert.equal(m[0x61FF], 51);
  m[0x6000] = 18;
  vm.write(0xC050, 2);
  vm.reset(true);
  vm.tick(500000);
  assert.equal(disk[1024], 49);
  assert.equal(m[0xC056], 1);
  vm.disk.mount(disk, true);
  vm.write(0xC050, 2);
  assert.equal(m[0xC057], 4);
  assert.equal(m[0xC051], STATUS.ERROR);
  for (const high of [0x8F, 0x90, 0xBF, 0xC0, 0xDF, 0xE0, 0xFF]) {
    m[0xC055] = high;
    vm.write(0xC050, 1);
    assert.equal(m[0xC057], 3);
  }
  m[0xC053] = 6;
  vm.write(0xC050, 1);
  assert.equal(m[0xC057], 2);
});

test("independent video banks, square waves and noise survive frame partitioning", () => {
  const a = machine("WAI"), b = machine("WAI");
  for (const vm of [a, b]) {
    for (let i = 0; i < 4; i++) {
      vm.write(0xC005, i);
      vm.write(0x9FFF, 10 + i);
      vm.write(0xC061 + i * 3, i + 1);
      vm.write(0xC062 + i * 3, 15);
    }
    for (let i = 0; i < 4; i++) {
      vm.write(0xC005, i);
      assert.equal(vm.read(0x9FFF), 10 + i);
    }
  }
  a.run(100000);
  b.mhz = 4;
  for (let i = 0; i < 100; i++) b.run(4000);
  assert.equal(a.sound.count, 4800);
  assert.ok(a.sound.samples.some(n => n < 0));
  assert.notEqual(a.sound.lfsr, 0x7FFF);
  assert.deepEqual(a.sound.samples, b.sound.samples);
  a.reset(true);
  assert.equal(a.read(0x9FFF), 0);
});

test("NIC distinguishes busy, idle, error and done with real loopback HTTP and cancellation", async t => {
  const vm = machine();
  const m = vm.mem;
  const server = http.createServer((req, res) => {
    if (req.url === "/slow") return;
    res.writeHead(200, { "Content-Type": "application/octet-stream" });
    res.end(Buffer.alloc(300, 0xE9));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = "http://127.0.0.1:" + server.address().port;
  const send = (path, rx = 0x50) => {
    const bytes = Buffer.from(url + path);
    m.set(bytes, 0x2000);
    m.set([0, 32, bytes.length, 0, rx], 0xC012);
    return vm.nic.command(1);
  };
  assert.equal(m[0xC011], STATUS.IDLE);
  await send("/");
  assert.equal(m[0xC011], STATUS.ERROR);
  vm.nic.enabled = true;
  const pending = send("/");
  assert.equal(m[0xC011], STATUS.BUSY);
  m[0xC016] = 0x70;
  await pending;
  assert.equal(m[0xC011], STATUS.DONE);
  assert.equal(m[0xC017], 255);
  assert.equal(m[0x50FE], 0xE9);
  assert.equal(m[0x50FF], 0);
  assert.equal(m[0x7000], 0);
  await send("/", 0xE0);
  assert.equal(m[0xC011], STATUS.ERROR);
  const stale = send("/slow");
  vm.reset(true);
  await stale;
  assert.equal(m[0xC011], STATUS.IDLE);
  assert.equal(m[0xC040], 0);
});

test("a pending disk operation and PSG keep running after CPU halt", () => {
  const vm = machine(`LDX $2000
    STX $C054
    LDX 440
    STX $C060
    LDI 10
    STA $C062
    LDI 1
    STA $C050
    HLT`);
  const image = new Uint8Array(DISK_SIZE);
  image[0] = 42;
  vm.disk.mount(image);
  vm.run(50);
  assert.ok(vm.cpu.halted);
  assert.ok(vm.disk.busy);
  const cycles = vm.cpu.cycles;
  vm.run(200000);
  assert.equal(vm.mem[0x2000], 42);
  assert.equal(vm.cpu.cycles, cycles);
  assert.ok(!vm.disk.busy);
  assert.ok(vm.sound.samples.some(v => v < 0));
});
