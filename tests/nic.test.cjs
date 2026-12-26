const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { Computer, makeROM, wordAt, STATUS, IRQ } = require("./vm.cjs");

const home = "https://api.north.rip/2/timelines/home";
const fake = () => "nth_live_" + "T".repeat(32);
function host() {
  const vm = new Computer(makeROM());
  vm.nic.enabled = true;
  return vm;
}
function packet(vm, url, { method = 0, headers = "", body = "", auth = 0, rx = 0x6000, timeout = 0 } = {}) {
  const m = vm.mem;
  const put = (address, v) => m.set([v & 255, v >> 8], address);
  function copy(base, ptr, text) {
    const bytes = Buffer.from(text);
    m.set(bytes, base);
    put(ptr, base);
    return bytes.length;
  }
  const size = copy(0x1000, 0xC012, url);
  m[0xC014] = size;
  m[0xC078] = size >> 8;
  put(0xC015, rx);
  m[0xC018] = method;
  m[0xC019] = auth;
  put(0xC01E, timeout);
  put(0xC072, copy(0x2000, 0xC070, headers));
  put(0xC076, copy(0x3000, 0xC074, body));
}
async function readAll(vm, first = 2) {
  const m = vm.mem, data = [];
  let cmd = first;
  do {
    assert.ok(data.length < 2500);
    vm.write(0xC040, IRQ.NIC);
    await vm.nic.command(cmd);
    assert.equal(m[0xC011], STATUS.DONE, "error " + m[0xC01D]);
    assert.equal(m[0xC040] & IRQ.NIC, IRQ.NIC);
    const rx = wordAt(m, 0xC015);
    const len = m[0xC017];
    assert.equal(m[rx + len], 0);
    data.push(Buffer.from(m.subarray(rx, rx + len)));
    cmd = 3;
  } while (m[0xC01C]);
  return Buffer.concat(data);
}

test("real HTTP methods, JSON and binary, outgoing headers, non-2xx bodies, multi-window DMA", async t => {
  const vm = host(), m = vm.mem;
  const payload = Buffer.from("北の空🌌\n".repeat(8500) + "\0tail");
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks) });
    if (req.url === "/slow") return;
    if (req.url === "/redirect") return res.writeHead(302, { Location: "/unused" }).end();
    if (req.url === "/limit") return res.writeHead(429).end('{"errors":[{"code":88}]}');
    if (req.url.startsWith("/long")) return res.end(payload);
    res.writeHead(201).end("ok");
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = "http://127.0.0.1:" + server.address().port;
  for (const [method, name] of ["GET","POST","PUT","PATCH","DELETE","HEAD","OPTIONS"].entries()) {
    const body = [0,5,6].includes(method) ? "" : method === 2 ? Buffer.from([0,1,2,255]) : '{"text":"テスト"}';
    packet(vm, url, { method, headers: "Content-Type: application/json\r\nX-Test: 123\nAuthorization: Bearer demo", body });
    const pending = readAll(vm);
    m.fill(0, 0x1000, 0x5000);
    assert.equal(m[0xC011], STATUS.BUSY);
    vm.write(0xC010, 2); // BUSY 中は重複送信しない
    assert.equal((await pending).toString(), method === 5 ? "" : "ok");
    assert.equal(wordAt(m, 0xC01A), 201);
    const last = requests.at(-1);
    assert.equal(last.method, name);
    assert.equal(last.headers["x-test"], "123");
    assert.equal(last.headers.authorization, "Bearer demo");
    assert.equal(last.headers["content-type"], "application/json");
    assert.deepEqual(last.body, Buffer.from(body));
  }
  assert.equal(requests.length, 7);
  packet(vm, url + "/long?" + "n".repeat(388));
  assert.deepEqual(await readAll(vm), payload);
  assert.equal(Buffer.from(m).readUInt32LE(0xC07A), payload.length);
  assert.equal(requests.at(-1).url.length, 394);
  await vm.nic.command(3);
  assert.equal(m[0xC01D], 10);
  packet(vm, url + "/limit");
  assert.equal((await readAll(vm)).toString(), '{"errors":[{"code":88}]}');
  assert.equal(wordAt(m, 0xC01A), 429);
  await vm.nic.command(1);
  assert.equal(m[0xC011], STATUS.ERROR);
  assert.equal(wordAt(m, 0xC01A), 429);
  packet(vm, url + "/redirect");
  await vm.nic.command(2);
  assert.equal(m[0xC01D], 9);
  assert.equal(requests.at(-1).url, "/redirect");
  packet(vm, url + "/slow", { timeout: 40 });
  await vm.nic.command(2);
  assert.equal(m[0xC01D], 8);
  assert.equal(m[0xC040] & IRQ.NIC, IRQ.NIC);
});

test("host token stays off the bus and out of logs, limited to a canonical HTTPS origin and requested rights", async t => {
  const vm = host(), m = vm.mem, calls = [], log = [];
  vm.nic.log = value => log.push(value);
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url: url.href, method: init.method, auth: init.headers.get("Authorization"),
      redirect: init.redirect, credentials: init.credentials, referrer: init.referrerPolicy });
    return new Response("yes");
  });
  const denied = async (url, error, options) => {
    const count = calls.length;
    packet(vm, url, { auth: 1, ...options });
    await vm.nic.command(2);
    assert.equal(m[0xC011], STATUS.ERROR);
    assert.equal(m[0xC01D], error, url);
    assert.equal(calls.length, count);
  };
  await denied(home, 6);
  assert.throws(() => vm.nic.setNorth("not a key"));
  vm.nic.setNorth(fake());
  assert.equal(m[0xC079], 3);
  for (const url of ["http://api.north.rip/2/timelines/home", home.replace(".rip/", ".rip.invalid/"),
    home.replace(".rip/", ".rip:444/"), "https://north.rip/2/timelines/home", home + "/stream",
    home.replace("/2/", "/api/"), home.replace("home", "%68ome")]) await denied(url, 7);
  await denied("https://api.north.rip@localhost/2/timelines/home", 4);
  await denied(home, 7, { method: 1 });
  await denied(home, 7, { headers: "aUthorization: guest" });
  await denied(home, 7, { headers: "X-HTTP-Method-Override: DELETE" });
  await denied(home, 5, { headers: "Date: now" });
  await denied(home, 5, { headers: "Cookie: anything" });
  await denied(home, 5, { headers: "Bad\rInjected: 1" });
  await denied(home, 5, { body: "{}" });
  packet(vm, home, { auth: 1 });
  await readAll(vm);
  assert.deepEqual(calls[0], { url: home, method: "GET", auth: "Bearer " + fake(), redirect: "error",
    credentials: "omit", referrer: "no-referrer" });
  assert.ok(!Buffer.from(m).includes(fake()));
  assert.ok(!JSON.stringify(vm.nic).includes(fake()));
  packet(vm, home, { auth: 0 });
  await readAll(vm);
  assert.equal(calls.at(-1).auth, null);
  const endpoint = "https://api.north.rip/2/tweets";
  vm.nic.setNorth(fake(), "read");
  await denied(endpoint, 7, { method: 4 });
  packet(vm, endpoint, { auth: 1 });
  await readAll(vm);
  vm.nic.setNorth("Bearer " + fake(), "write");
  packet(vm, endpoint, { auth: 1, method: 1, body: "{}" });
  await readAll(vm);
  assert.equal(calls.at(-1).auth, "Bearer " + fake());
  await denied("https://example.invalid/2/test", 7);
  vm.nic.enabled = false;
  vm.nic.enabled = true;
  await denied(home, 6);
  assert.ok(!log.join("").includes(fake()));
});

test("MMIO, malformed requests and stale network completions cannot modify protected or new memory", async t => {
  const vm = host(), m = vm.mem;
  let complete;
  const fetch = t.mock.method(globalThis, "fetch", () => new Promise(resolve => { complete = resolve; }));
  for (const [options, error] of [[{method: 9},2], [{auth: 2},2], [{rx: 0xC000},3],
    [{rx: 0xDF01},3], [{headers: "bad"},5], [{headers:"X: a\0b"},5]]) {
    packet(vm, home, options);
    await vm.nic.command(2);
    assert.equal(m[0xC01D], error);
  }
  for (const ptr of [0xC012, 0xC070, 0xC074]) {
    packet(vm, home, {method:1, headers:"X: test", body:"hi"});
    m[ptr+1] = 0xE0;
    await vm.nic.command(2);
    assert.equal(m[0xC01D], 3);
  }
  assert.equal(fetch.mock.callCount(), 0);
  for (const addr of [0xC011,0xC017,0xC01A,0xC01B,0xC01C,0xC01D,0xC079,0xC07A,0xC07B,0xC07C,0xC07D]) {
    const v = m[addr];
    vm.write(addr, v ^ 255);
    assert.equal(m[addr], v);
  }
  packet(vm, home);
  const stale = vm.nic.command(2);
  vm.reset(true);
  complete(new Response("late"));
  await stale;
  assert.equal(m[0xC011], 0);
  assert.equal(m[0x6000], 0);
  packet(vm, home);
  const active = vm.nic.command(2);
  vm.nic.enabled = false;
  assert.equal(m[0xC01D], 12);
  complete(new Response("late again"));
  await active;
  assert.equal(m[0x6000], 0);
});
