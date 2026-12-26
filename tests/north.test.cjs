const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Computer, DEMOS, makeROM, assembleProgram, screen, STATUS, IRQ, wordAt, VideoChip } = require("./vm.cjs");
const home = "https://api.north.rip/2/timelines/home";
const demo = assembleProgram(DEMOS.north);
const fake = "nth_oat_" + "t".repeat(40);

function start() {
  const vm = new Computer(makeROM());
  vm.nic.setNorth(fake);
  vm.load(demo);
  return vm;
}
async function advance(vm, key) {
  if (key != null) vm.key(key);
  for (let i = 0; i < 2000; i++) {
    vm.run(300000);
    if (vm.cpu.halted || (vm.cpu.waiting && vm.mem[0xC041] === IRQ.KEY && !vm.keys.length)) return;
    await new Promise(setImmediate);
  }
  assert.fail("guest stalled at $" + vm.cpu.PC.toString(16));
}

test("North assembly streams out-of-order JSON fields, mixed UTF-8 and escapes, reposts and cursors", async t => {
  const cursor = "nthc." + "z".repeat(310) + ".A_a-b";
  const long = "🌊".repeat(2000);
  const item = { author: { name: "not the handle", handle: "first" }, retweetOf: null,
    quoted: { text: "not shown", author: {handle: "ignored"} }, text: "北の海🌊\n\"A\" \\ 終わり" };
  const shared = { retweetOf: { text: "REPOST", author: { handle: "original" } },
    author: { handle: "second" }, text: "" };
  const json = JSON.stringify({ info: [null, "a\"b", { text: "{,[}]}" }], data: {
    nextCursor: cursor, nested: { x: ["}]", null, 2] }, items: [item, shared], newestAt: null,
  } }).replace("北の海🌊", "\\u5317\\u306e\\u6d77\\ud83c\\udf0a");
  const bytes = new TextEncoder().encode(json);
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.headers.get("authorization"), "Bearer " + fake);
    assert.equal(init.headers.get("accept"), "application/json");
    assert.equal(init.method, "GET");
    calls++;
    if (url.href === home) {
      // Even when the server splits every UTF-8 character and escape sequence.
      const stream = new ReadableStream({ start(c) {
        for (const b of bytes) c.enqueue(Uint8Array.of(b));
        c.close();
      } });
      return new Response(stream);
    }
    assert.equal(url.href, home + "?cursor=" + cursor);
    return Response.json({data:{items:[{text:long, author:{handle:"third"}}], nextCursor:null}});
  });
  const vm = start();
  await advance(vm);
  assert.match(screen(vm), /PAGE 1 +#1\s+@first/);
  assert.deepEqual(vm.textWindow.lines, item.text.split("\n"));
  await advance(vm, 110);
  assert.match(screen(vm), /@original +reposted by @second/);
  assert.deepEqual(vm.textWindow.lines, ["REPOST"]);
  await advance(vm, 13);
  assert.match(screen(vm), /Next page/);
  assert.equal(calls, 1);
  await advance(vm, 13);
  assert.match(screen(vm), /PAGE 2 +#1\s+@third/);
  assert.equal(vm.textWindow.lines.join(""), long);
  assert.equal(vm.textWindow.maxScroll, Math.ceil(2000 / 38) - 19);
  assert.equal(calls, 2);
  await advance(vm, 18);
  assert.equal(wordAt(vm.mem, 0xC008), 1);
  await advance(vm, 17);
  assert.equal(wordAt(vm.mem, 0xC008), 0);
  await advance(vm, 13);
  assert.match(screen(vm), /End of the home timeline/);
  assert.ok(vm.cpu.halted);
  assert.ok(!Buffer.from(vm.mem).includes(fake));
});

test("North sample handles empty data, incomplete responses, missing auth and HTTP errors", async t => {
  let response;
  const fetch = t.mock.method(globalThis, "fetch", async () => response);
  for (const [status, data, msg] of [[200,'{"data":{"items":[]}}',/No posts/],
    [200, '{"data":{}', /Unexpected JSON/],
    [200,'{"data":{"items":[{"text":"broken',/Unexpected JSON/],
    [401,"{}",/401/], [403,"{}",/403/], [429,"{}",/429/], [500,"{}",/HTTP error/]]) {
    response = new Response(data,{status});
    const vm = start();
    await advance(vm);
    assert.match(screen(vm), msg);
    assert.ok(vm.cpu.halted);
  }
  const disabled = start();
  disabled.nic.enabled = false;
  await advance(disabled);
  assert.match(screen(disabled), /NIC OFF/);
  disabled.nic.enabled = true;
  disabled.load(demo);
  await advance(disabled);
  assert.match(screen(disabled), /Set a read key/);
  assert.equal(fetch.mock.callCount(), 7);
});

test("North reload and escape cancel open streams, text stays guest data", async t => {
  let closed = 0;
  t.mock.method(globalThis, "fetch", async () => {
    const source = new ReadableStream({ start(c) {
      c.enqueue(new TextEncoder().encode(JSON.stringify({data:{items:[{
        text:'<a href="https://example.invalid">plain text</a>',author:{handle:"lab"},
      }]}})));
    }, cancel() { closed++; } });
    return new Response(source);
  });
  const vm = start();
  await advance(vm);
  assert.equal(vm.textWindow.lines[0], '<a href="https://example.invalid">plain text</a>');
  await advance(vm, 82);
  assert.equal(closed, 1);
  await advance(vm, 27);
  assert.match(screen(vm), /Closed/);
  assert.equal(closed, 2);
  assert.equal(vm.mem[0xC011], STATUS.IDLE);
});

test("UTF-8 window latches text and bounds, 16-bit scroll, untrusted data is drawn as glyphs", () => {
  const vm = new Computer(makeROM());
  const m = vm.mem;
  m.set([3, 1, 0, 0, 0, 0, 0, 80, 7, 2], 0xC006);
  m.set(Buffer.from("a\n".repeat(300) + "日本語"), 0x5000);
  vm.write(0xC004, 10);
  assert.equal(wordAt(m, 0xC00A), 300);
  vm.write(0xC00B, 8);
  assert.equal(wordAt(m, 0xC00A), 300);
  const drawn = [];
  const ctx = { canvas: { classList: { toggle() {} } }, fillRect() {}, save() {}, restore() {},
    putImageData() {}, createImageData: (w,h) => ({ data: new Uint8ClampedArray(w*h*4) }),
    fillText: (...args) => drawn.push(args) };
  const display = new VideoChip({getContext: () => ctx}, vm);
  display.render();
  assert.deepEqual(drawn, [["a",16,56,8]]);
  m.set([44,1], 0xC008);
  display.render();
  assert.deepEqual(drawn.slice(-3), [["日",16,56,16],["本",32,56,16],["語",48,56,16]]);
  m[0xC00D] = 0xC0;
  vm.write(0xC004, 8);
  assert.equal(vm.textWindow.lines.length, 0);
  vm.reset();
  assert.equal(vm.textWindow, null);
});
