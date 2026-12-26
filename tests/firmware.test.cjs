const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Computer, makeROM, assembleProgram, BIOS_SOURCE, screen, systemDisk, romImage, DEMOS } = require("./vm.cjs");
const stock = makeROM();
const create = () => new Computer(stock);
function command(vm, id, page = 0, addr = 0x3000, unlock = true) {
  vm.write(0xC0A4, addr & 255);
  vm.write(0xC0A5, addr >> 8);
  vm.write(0xC0A6, page);
  if (unlock) {
    vm.write(0xC0A7, 0x55);
    vm.write(0xC0A7, 0xAA);
  }
  vm.write(0xC0A0, id);
}

test("flash requires a physical unlock, then a fresh key sequence for every erase and program", () => {
  const vm = create(), f = vm.flash, m = vm.mem;
  assert.equal(m[0xC0A2], 1);
  for (const x of [1, 2, 3, 7, 8]) {
    vm.write(0xC0A0 + x, 0xFF);
    assert.equal(m[0xC0A0 + x], x === 2 ? 1 : 0);
  }
  command(vm, 1);
  assert.equal(m[0xC0A3], 1);
  assert.throws(() => f.program(stock), /保護/);
  f.protected = false;
  vm.write(0xE000, 0xFF);
  assert.equal(m[0xE000], stock[0]);
  vm.write(0xC0A7, 0xAA);
  command(vm, 1, 0, 0, false);
  assert.equal(m[0xC0A3], 2);
  command(vm, 1, 32);
  assert.equal(m[0xC0A3], 3);
  command(vm, 2, 0, 0xDF01);
  assert.equal(m[0xC0A3], 4);
  command(vm, 2, 0, 0xC000);
  assert.equal(m[0xC0A3], 4);
  command(vm, 1, 0);
  vm.write(0xC0A6, 3);
  vm.tick(17999);
  assert.equal(m[0xC0A1], 3);
  assert.equal(m[0xE000], stock[0]);
  vm.tick(1);
  assert.equal(m[0xC0A1], 1);
  assert.deepEqual(m.slice(0xE000, 0xE100), new Uint8Array(256).fill(255));
  assert.equal(m[0xE300], stock[768]);
  command(vm, 2, 0, 0x3000, false);
  assert.equal(m[0xC0A3], 2);
  m[0x3000] = 23;
  command(vm, 2);
  m[0x3000] = 24;
  vm.tick(3000);
  assert.equal(m[0xE000], 23);
  command(vm, 2);
  vm.tick(3000);
  assert.equal(m[0xC0A3], 5);
  assert.equal(m[0xE000], 23);
  command(vm, 3);
  vm.tick(500);
  assert.equal(m[0xC0A3], 6);
  command(vm, 1);
  f.protected = true;
  vm.tick(50000);
  assert.equal(m[0xC0A3], 1);
  assert.equal(m[0xE000], 23);
  m[0x3000] = 23;
  command(vm, 3, 0, 0x3000, false);
  vm.tick(500);
  assert.equal(m[0xC0A1], 1);
});

test("assembly flashes last page, verifies, survives a cold start, respects aborted erase", () => {
  const vm = create(), p = assembleProgram(DEMOS.flash);
  vm.load(p);
  vm.run(200000);
  assert.match(screen(vm), /WRITE PROTECTED/);
  vm.flash.protected = false;
  vm.load(p);
  vm.run(200000);
  assert.match(screen(vm), /PAGE 31 VERIFIED/);
  assert.deepEqual(vm.mem.slice(0xE000, 0xFF00), stock.slice(0, 0x1F00));
  command(vm, 1, 31);
  vm.tick(100);
  vm.reset(true);
  vm.run(6000000);
  assert.match(screen(vm), /Hello from flash!/);
  assert.ok(vm.flash.isStock(1));
  const reloaded = create();
  reloaded.flash.load(vm.flash.snapshot());
  assert.ok(reloaded.flash.protected);
  assert.equal(reloaded.mem[0xFF00], 86);
});

test("dual ROM isolation, setup, isolated factory recovery, disk preserved even when both CPUs fault", () => {
  const vm = create(), f = vm.flash;
  const image = systemDisk();
  vm.disk.mount(image);
  assert.throws(() => f.load({ images: [stock, new Uint8Array(8191)] }), /8192/);
  assert.throws(() => f.configure(2, 1), /CMOS/);
  assert.throws(() => f.configure(0, 8), /CMOS/);
  assert.throws(() => romImage(assembleProgram("HLT")), /ORG/);
  assert.throws(() => romImage(assembleProgram("ORG $E000")), /ORG/);
  const custom = romImage(assembleProgram('ORG $E000\nLDI 82\nSTA $8000\nHLT'));
  f.protected = false;
  f.program(custom);
  custom[0] = 0xFF;
  vm.reset(true);
  vm.run(1000);
  assert.equal(screen(vm), "R");
  for (const bank of [0,1]) {
    f.configure(bank, 5);
    f.protected = false;
    f.program(new Uint8Array(8192).fill(255));
    vm.reset(true);
    assert.throws(() => vm.step(), /Unknown opcode/);
  }
  f.recover(1);
  assert.ok(!f.isStock(0) && f.isStock(1));
  assert.equal(f.options, 0);
  vm.reset(true);
  vm.run(6000000);
  assert.match(screen(vm), /VM-8 DOS/);
  assert.deepEqual(image, systemDisk());
  assert.deepEqual(stock, makeROM());
});

test("CMOS boot order, POST, NIC gate, ROM monitor memory command and handoff to disk", () => {
  const vm = create();
  vm.disk.mount(systemDisk(), true);
  vm.nic.enabled = true;
  vm.flash.configure(1, 7);
  vm.reset(true);
  vm.run(500000);
  assert.match(screen(vm), /BANK B[\s\S]+SKIPPED[\s\S]+ROM MONITOR/);
  assert.equal(vm.nic.enabled, false);
  assert.throws(() => vm.nic.setNorth(""), /BIOS/);
  assert.equal(vm.mem[0xC079], 0);
  const type = s => {
    for (const char of s) vm.key(char.charCodeAt(0));
    vm.run(6000000);
  };
  type("mE000\r");
  assert.ok(screen(vm).includes(Buffer.from(stock.slice(0,16)).toString("hex").match(/../g).join(" ").toUpperCase()));
  type("mGGGG\r");
  assert.ok(vm.cpu.waiting);
  type("\r");
  assert.match(screen(vm), /VM-8 DOS/);
  vm.flash.configure(0,0);
  vm.reset(true);
  assert.equal(vm.nic.enabled, false);
  assert.deepEqual(romImage(assembleProgram(BIOS_SOURCE)), stock);
});
