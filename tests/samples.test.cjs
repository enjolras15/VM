const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { Computer, makeROM, assembleProgram, DEMOS, VideoChip, ISA, screen,
  systemDisk, bootDisk, hex } = require("./vm.cjs");

function sample(name, cycles = 800000) {
  const vm = new Computer(makeROM());
  vm.disk.mount(systemDisk());
  vm.load(assembleProgram(DEMOS[name]));
  vm.run(cycles);
  return vm;
}

test("all samples produce bootable images; control and text examples halt", () => {
  for (const [name, asm] of Object.entries(DEMOS)) {
    const image = bootDisk(assembleProgram(asm));
    assert.equal(image.length, 737280, name);
    assert.equal(image[510], 85);
    assert.equal(image[511], 170);
  }
  for (const [name, expected] of Object.entries({
    hello: "Hello, VM-8!", interrupt: "AB", flags: "254", counter: "0123456789",
    fill: Array(25).fill("X".repeat(80)).join("\n"),
    lines: "Ä".repeat(80) + "\n".repeat(24) + "Ä".repeat(80),
    colors: Array(25).fill("0123456789ABCDEF".repeat(5)).join("\n"),
    disk: "BOOT SIGNATURE: 55 AA", nic: "NIC ERROR",
  })) {
    const vm = sample(name);
    assert.equal(screen(vm), expected, name);
    assert.ok(vm.cpu.halted);
  }
});

test("timer, keys, joystick and sound are controllable via MMIO", () => {
  const timer = sample("timer", 999999);
  assert.equal(screen(timer), "0");
  timer.run(1000);
  assert.equal(screen(timer), "1");
  assert.equal(timer.cpu.interrupts, 20);
  const keys = sample("keys");
  keys.key(75);
  keys.run(10000);
  assert.match(screen(keys), /\nK$/);
  keys.key(27);
  assert.equal(keys.run(10000), "halt");
  const stick = sample("stick");
  assert.equal(stick.mem[0x8000 + 2000], 219);
  stick.joystick(8 | 16);
  stick.run(67000);
  assert.equal(stick.mem[0x8000 + 2000], 0);
  assert.equal(stick.mem[0x8000 + 2003], 14);
  const sound = sample("sound");
  for (let i = 0; i < 4; i++) sound.key(49 + i);
  sound.run(60000);
  for (let i = 0; i < 4; i++) assert.equal(sound.mem[0xC062 + 3 * i], 8);
  sound.key(27);
  assert.equal(sound.run(1000), "halt");
  for (let i = 0; i < 4; i++) assert.equal(sound.mem[0xC062 + 3 * i], 0);
});

function video(vm) {
  const ctx = {
    canvas: { classList: { toggle() {} } },
    createImageData: (w,h) => ({ data: new Uint8ClampedArray(w*h*4) }),
    putImageData() {}, fillRect() {},
  };
  return new VideoChip({ getContext: () => ctx }, vm);
}

test("full image decoding, animation IRQ and packed pixels cross banks", () => {
  const vm = sample("dusk", 1000000);
  assert.equal(vm.mem[0xC004], 1);
  assert.ok(vm.cpu.waiting);
  assert.equal(vm.mem[0xC005], 3);
  assert.ok(vm.cpu.interrupts > 0);
  const v = video(vm);
  v.render();
  const frame = v.pixels.slice();
  assert.equal(new Set(frame).size, 16);
  const pixels = vm.graphics.slice();
  vm.run(133334);
  v.render();
  assert.deepEqual(vm.graphics, pixels);
  assert.notDeepEqual(v.pixels, frame);
  for (const addr of [0, 4095, 4096, 8191, 8192, 12287, 12288, 15999]) {
    const pos = Math.floor(addr / 80) * 1280 + addr % 80 * 8;
    assert.equal(v.pixels[pos], v.colors[pixels[addr] >> 4]);
    assert.equal(v.pixels[pos + 7 + 640], v.colors[pixels[addr] & 15]);
  }
});

test("text ink, cell background, palette changes and cursor blinking", () => {
  const vm = sample("hello");
  const v = video(vm);
  vm.write(0xC000, 0);
  vm.write(0xC001, 0);
  vm.write(0xC004, 4);
  vm.write(0x8001, 0x5A);
  vm.time = 0;
  v.render();
  assert.equal(v.pixels[0], v.colors[5]);
  assert.equal(v.pixels[641], v.colors[10]);
  assert.equal(v.pixels[13 * 640], v.colors[15]);
  vm.time = 500000;
  vm.write(0xC094, 0x34);
  vm.write(0xC095, 2);
  v.render();
  assert.equal(v.pixels[13 * 640], v.colors[5]);
  assert.deepEqual([...v.frame.data.slice(641 * 4, 641 * 4 + 4)], [34, 51, 68, 255]);
});

test("manual links, opcode table, sample list and script order match shipped files", () => {
  const html = file => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
  const manual = html("manual.html");
  for (const [, id] of manual.matchAll(/href="#([^"]+)"/g)) assert.ok(manual.includes('id="' + id + '"'), id);
  for (const ins of ISA) {
    const key = "<tr><td>$" + hex(ins.opcode, 2) + "</td><td><code>" + ins.name;
    const row = manual.split("\n").find(line => line.startsWith(key));
    assert.ok(row && row.endsWith("<td>" + ins.cycles + (ins.operand === "branch" ? " / 4" : "") + "</td></tr>"), key);
  }
  const page = html("index.html");
  for (const name of Object.keys(DEMOS)) assert.ok(page.includes('value="' + name + '"'));
  const scripts = [...page.matchAll(/<script src="source\/(\w+)\.js"/g)].map(m => m[1]);
  const expected = require("./vm.cjs").files;
  assert.deepEqual(scripts, [...expected, "storage", "editor", "panels", "ui"]);
  for (const name of scripts) assert.ok(html("source/" + name + ".js").length);
});
