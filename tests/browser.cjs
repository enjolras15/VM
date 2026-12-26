// Optional Playwright end-to-end checks. Uses disposable profiles, no public server.
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const fs = require("node:fs");
const { pathToFileURL } = require("node:url");
const playwright = require("playwright");
const root = path.join(__dirname, "..");

async function session(engine, url) {
  const browser = await playwright[engine].launch(engine === "chromium" ? { channel: "chrome" } : {});
  const errors = [];
  let step = "launch";
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const click = sel => page.locator(sel).click();
  const wait = fn => page.waitForFunction(fn);
  const choose = name => page.selectOption("#examples", name);
  const text = () => page.evaluate(() => {
    let screen = "";
    for (let i = 0; i < 4000; i += 2) screen += String.fromCharCode(vm.mem[32768 + i] || 32);
    return screen.replace(/ +/g, " ").trim();
  });
  async function type(command) {
    await page.keyboard.type(command);
    await page.keyboard.press("Enter");
    await wait(() => vm.cpu.waiting && vm.keys.length === 0);
  }
  page.setDefaultTimeout(10000);
  page.on("pageerror", e => errors.push(e.message));
  page.on("request", r => {
    if (!r.url().startsWith(url.slice(0, url.lastIndexOf("/") + 1)) && !r.url().startsWith("blob:"))
      errors.push("Unexpected request " + r.url());
  });
  try {
    step = "ROM boot";
    await page.goto(url);
    await wait(() => vm.cpu.waiting && ready);
    assert.match(await text(), /VM-8 DOS/);
    assert.equal(await page.isChecked("#nic"), false);
    assert.ok(await page.evaluate(() => !!library.db));

    step = "narrow, tablet and desktop layouts";
    for (const width of [320, 390, 768, 860, 861, 1001, 1366]) {
      await page.setViewportSize({ width, height: 850 });
      const layout = await page.evaluate(() => ({
        page: document.documentElement.scrollWidth,
        heights: ["screen", "source", "btn-boot"].map(id => document.getElementById(id).clientHeight),
      }));
      assert.equal(layout.page, width, "overflow at " + width);
      assert.ok(layout.heights[0] > 130 && layout.heights[1] > 200 && layout.heights[2] >= 34);
    }
    await click("#zoom");
    assert.ok(await page.isVisible("dialog #screen"));
    await click("#zoom");
    await wait(() => !document.querySelector("dialog").open);

    step = "guest keyboard, disk and browser persistence";
    await click("#screen");
    await type("basic");
    await type('10 print "browser"');
    await type("save ui.bas");
    await wait(() => !library.pending);
    assert.match(await text(), /SAVED/);
    assert.equal(await page.evaluate(() => library.current.revision > 0), true);

    step = "delete a duplicate system disk, keeping the original";
    assert.ok(await page.isDisabled("#delete-btn"));
    await page.selectOption("#media", "fresh");
    await page.waitForFunction(() => !changingMedia && !library.pending);
    const duplicate = await page.inputValue("#media");
    await click("#delete-btn");
    assert.equal(await page.textContent("#delete-name"), "VM-8 System (2)");
    assert.equal(await page.evaluate(() => document.activeElement.id), "delete-cancel");
    await page.keyboard.press("F2");
    assert.equal(await page.isVisible("#bios-panel"), false);
    await page.keyboard.press("Enter");
    assert.equal(await page.isVisible("#delete-panel"), false);
    await click("#delete-btn");
    await page.keyboard.press("Escape");
    await wait(() => !$("delete-panel").open);
    assert.equal(await page.inputValue("#media"), duplicate);
    assert.ok(await page.evaluate(() => vm.disk.image === library.current.image));
    step = "validate and rename the selected disk";
    await click("#rename-btn");
    assert.equal(await page.inputValue("#rename-input"), "VM-8 System (2)");
    await page.fill("#rename-input", "仮の名前");
    await page.keyboard.press("Escape");
    await wait(() => !$("rename-panel").open);
    assert.equal(await page.innerText("#media option:checked"), "VM-8 System (2)");
    await click("#rename-btn");
    await page.fill("#rename-input", "  ");
    await click("#rename-confirm");
    assert.match(await page.innerText("#rename-error"), /入力/);
    await page.fill("#rename-input", " VM-8 System ");
    await click("#rename-confirm");
    assert.match(await page.innerText("#rename-error"), /同じ名前/);
    await page.fill("#rename-input", "  実験用  ");
    await page.keyboard.press("Enter");
    await wait(() => !$("rename-panel").open);
    assert.equal(await page.inputValue("#media"), duplicate);
    assert.equal(await page.innerText("#media option:checked"), "実験用");
    await click("#delete-btn");
    assert.equal(await page.textContent("#delete-name"), "実験用");
    await click("#delete-confirm");
    await wait(() => !$("delete-panel").open);
    assert.equal(await page.inputValue("#media"), "");
    assert.ok(await page.isDisabled("#rename-btn"));
    assert.ok(await page.isDisabled("#delete-btn"));
    assert.ok(await page.evaluate(() => !vm.disk.image && !library.current && library.items.size === 1));
    step = "rename and boot the protected default disk";
    await page.selectOption("#media", "system-v1");
    await click("#rename-btn");
    await page.fill("#rename-input", "起動用");
    await click("#rename-confirm");
    await wait(() => !$("rename-panel").open);
    await page.reload();
    await wait(() => vm.cpu.waiting && ready);
    assert.equal(await page.evaluate(() => library.items.size), 1);
    assert.equal(await page.innerText("#media option:checked"), "起動用");
    assert.ok(await page.isDisabled("#delete-btn"));
    await click("#screen");
    await type("run ui.bas");
    assert.match(await text(), /browser A>$/);

    step = "export and mount";
    const event = page.waitForEvent("download");
    await click("#download");
    const download = await event;
    assert.equal(download.suggestedFilename(), "起動用.img");
    const buffer = fs.readFileSync(await download.path());
    assert.equal(buffer.length, 737280);
    assert.equal(buffer.readUInt16LE(510), 0xAA55);
    await click("#eject-btn");
    await wait(() => !vm.disk.image);
    await click("#btn-cycle");
    await wait(() => vm.cpu.waiting);
    assert.match(await text(), /DISK NOT FOUND/);
    await page.setInputFiles("#file", { name: "test.img", mimeType: "application/octet-stream", buffer });
    await wait(() => vm.disk.protected && !changingMedia);
    assert.equal(await page.isChecked("#protect"), true);
    await click("#screen");
    await page.keyboard.press("Enter");
    await wait(() => vm.cpu.waiting && vm.keys.length === 0);
    assert.match(await text(), /VM-8 DOS/);
    await click("#delete-btn");
    assert.equal(await page.textContent("#delete-name"), "test.img");
    await click("#delete-cancel");
    await click("#rename-btn");
    await page.fill("#rename-input", "予備.img");
    await click("#rename-confirm");
    await wait(() => !$("rename-panel").open);
    assert.ok(await page.isChecked("#protect"));
    assert.equal(await page.evaluate(() => vm.disk.protected && vm.disk.image === library.current.image), true);

    step = "breakpoint, step, resume, rerun";
    await click("#line-numbers div:nth-child(4)");
    await click("#btn-boot");
    await wait(() => paused);
    assert.equal(await page.evaluate(() => vm.cpu.PC), 3);
    await click("#btn-step");
    assert.equal(await page.evaluate(() => vm.cpu.SP), 0xDFFE);
    await click("#break-toggle");
    await click("#btn-step");
    await click("#btn-step");
    await page.keyboard.press("Shift+F10");
    await wait(() => paused && vm.cpu.PC === 18);
    assert.equal(await text(), "H");
    assert.equal(await page.evaluate(() => vm.cpu.SP), 0xDFFE);
    await click("#btn-stop");
    await wait(() => vm.cpu.halted);
    assert.equal(await text(), "Hello, VM-8!");
    await click(".extras summary");
    await click("#btn-run");
    await wait(() => vm.cpu.halted);
    assert.equal(await page.evaluate(() => vm.cpu.PC), 9);
    assert.equal(await page.evaluate(() => fault), false);
    await click('[data-panel="memory"]');
    await page.fill("#address", "$8000");
    assert.match(await page.innerText("#memory"), /8000 +48 0F/);
    await click('[data-panel="listing"]');
    assert.ok((await page.innerText("#listing")).includes("LDA_X"));

    step = "banked graphics, audio, pause, swap, reset";
    await choose("dusk");
    await click("#btn-boot");
    await wait(() => vm.cpu.interrupts >= 4);
    assert.ok(await page.evaluate(() => document.querySelector("#screen").classList.contains("bitmap")));
    await click("#btn-stop");
    const pc = await page.evaluate(() => vm.cpu.PC);
    await click(".extras summary");
    await click("#btn-patch");
    assert.equal(await page.evaluate(() => vm.cpu.PC), pc);
    await click("#btn-stop");
    await wait(() => !paused);
    await choose("sound");
    const webAudio = await page.evaluate(() => !!(window.AudioContext || window.webkitAudioContext));
    if (webAudio) {
      await click("#sound");
      await wait(() => audioContext?.state === "running");
    } else {
      assert.ok(await page.isDisabled("#sound"));
      assert.match(await page.innerText("#sound"), /非対応/);
      console.log(engine + " has no Web Audio driver, checking PCM only");
    }
    await click("#btn-boot");
    await wait(() => vm.cpu.waiting);
    await page.keyboard.press("1");
    await wait(() => vm.mem[0xC062] === 8 && vm.sound.samples.some(v => v > 0));
    if (webAudio) assert.ok(await page.evaluate(() => nextAudio > 0));
    await page.keyboard.press("Escape");
    await wait(() => vm.cpu.halted);
    if (webAudio) {
      await click("#sound");
      await wait(() => !audioContext);
    }
    await page.selectOption("#clock", "4");
    await click("#btn-reset");
    await wait(() => vm.cpu.waiting);
    assert.match(await text(), /VM-8 DOS/);
    await click("#btn-power");
    assert.equal(await page.evaluate(() => power), false);
    await click("#btn-power");
    await wait(() => vm.cpu.waiting);

    step = "joystick and source isolation";
    await choose("stick");
    await click("#btn-boot");
    await wait(() => vm.mem[0x8000 + 2000] === 219);
    await page.keyboard.down("ArrowRight");
    await wait(() => vm.mem[0x8000 + 2000] === 0);
    await page.keyboard.up("ArrowRight");
    await click(".add");
    await page.fill("#source", "STA");
    const current = await page.evaluate(() => vm.cpu.instructions);
    await click("#btn-boot");
    assert.match(await page.innerText("#notice"), /Line 1/);
    assert.ok(await page.evaluate(() => vm.cpu.instructions) >= current);
    await choose("hello");
    assert.match(await page.inputValue("#source"), /CALL print/);
    await click("#files .tab:last-child button:first-child");
    assert.equal(await page.inputValue("#source"), "STA");
    await page.fill("#source", "DB \"<img src=x onerror=alert(1)>\"");
    assert.equal(await page.locator("#highlight img").count(), 0);

    step = "opt-in network adapter";
    await choose("nic");
    const code = await page.inputValue("#source");
    await page.fill("#source", code.replace("http://localhost:8000/index.html", url.replace("index.html", "note")));
    await page.check("#nic");
    await click("#btn-boot");
    await wait(() => vm.cpu.halted);
    assert.equal(await text(), "LOCAL TEST");
    await page.uncheck("#nic");
    step = "load an assembly file and create a bootable image";
    await page.setInputFiles("#asm-file", {
      name: "fresh.asm", mimeType: "text/plain",
      buffer: Buffer.from("ORG $4000\r\nLDI 'V'\r\nCALL $E003\r\nHLT"),
    });
    await wait(() => selected.name === "fresh.asm");
    await click(".extras summary");
    const bootEvent = page.waitForEvent("download");
    await click("#export-boot");
    const bootFile = await bootEvent;
    const bootImage = fs.readFileSync(await bootFile.path());
    await page.setInputFiles("#file", { name: "fresh.img", mimeType: "application/octet-stream", buffer: bootImage });
    await wait(() => !changingMedia && library.current.name === "fresh.img");
    await click("#btn-cycle");
    await wait(() => vm.cpu.halted);
    assert.equal(await text(), "V");
    assert.deepEqual(errors, []);
    step = "NIC and BIOS";
    await require("./panels.cjs")(browser, url, engine);
    console.log(engine + " passed");
  } catch (err) {
    console.error(engine, step, errors, await page.locator("#notice").textContent());
    throw err;
  } finally {
    await browser.close();
  }
}

async function main() {
  const server = http.createServer((req, res) => {
    if (req.url === "/echo" && req.method === "POST" && req.headers["content-type"] === "application/json") {
      res.writeHead(201, {"Content-Type":"application/json"});
      req.pipe(res);
      return;
    }
    if (req.url === "/note") { res.end("LOCAL TEST"); return; }
    if (!/^\/(index\.html|manual\.html|source\/[a-z]+\.(js|css|png))$/.test(req.url)) {
      res.writeHead(404).end();
      return;
    }
    const type = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".png": "image/png" };
    res.setHeader("Content-Type", type[path.extname(req.url)]);
    fs.createReadStream(path.join(root, req.url)).on("error", () => res.writeHead(404).end()).pipe(res);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const url = "http://127.0.0.1:" + server.address().port + "/index.html";
    const engines = process.argv.length > 2 ? process.argv.slice(2) : ["chromium", "firefox", "webkit"];
    for (const engine of engines) await session(engine, url);
    const b = await playwright.chromium.launch({ channel: "chrome" });
    try {
      await storageChecks(b, url);
      const page = await b.newPage();
      await page.goto(pathToFileURL(path.join(root, "index.html")).href);
      await page.waitForFunction(() => vm.cpu.waiting);
      await page.click("#btn-boot");
      await page.waitForFunction(() => vm.cpu.halted);
      assert.equal(await page.evaluate(() => vm.mem[0x8000]), 72);
      console.log("file:// passed");
    } finally { await b.close(); }
  } finally { server.close(); }
}

async function storageChecks(browser, url) {
  const context = await browser.newContext();
  try {
    const a = await context.newPage();
    const b = await context.newPage();
    await Promise.all([a, b].map(async page => {
      await page.goto(url);
      await page.waitForFunction(() => ready);
      await page.click("#btn-stop");
    }));
    // Two tabs loaded the same disk revision. A stale sector cannot overwrite the newer image.
    const write = async (page, value) => page.evaluate(async byte => {
      const m = vm.mem;
      m[0x7000] = byte;
      m[0xC055] = 0x70;
      m[0xC054] = 0;
      m[0xC052] = 0x9F;
      m[0xC053] = 5;
      vm.write(0xC050, 2);
      vm.disk.tick(1000000);
      await library.pending;
      return [vm.disk.image.at(-512), !!library.current.failed];
    }, value);
    assert.deepEqual(await write(a, 12), [12, false]);
    assert.deepEqual(await write(b, 45), [45, true]);
    assert.match(await b.innerText("#storage"), /他のタブ/);
    const setCMOS = (page, bits) => page.evaluate(async options => {
      vm.flash.configure(1, options);
      await firmwareStore.pending;
      return firmwareStore.error;
    }, bits);
    assert.equal(await setCMOS(a, 2), "");
    assert.match(await setCMOS(b, 4), /他のタブ/);
    await a.reload();
    await a.waitForFunction(() => ready);
    assert.equal(await a.evaluate(() => vm.flash.options), 2);
    assert.equal(await a.evaluate(() => vm.disk.image.at(-512)), 12);

    // Recheck names and revisions in storage, including changes made after opening a dialog.
    await a.waitForFunction(() => vm.cpu.waiting);
    await a.selectOption("#media", "blank");
    await a.waitForFunction(() => !changingMedia && !library.pending);
    const data = await a.inputValue("#media");
    await b.reload();
    await b.waitForFunction(() => ready && vm.cpu.waiting);
    await a.click("#rename-btn");
    await b.selectOption("#media", "fresh");
    await b.waitForFunction(() => !changingMedia && !library.pending);
    await a.fill("#rename-input", "VM-8 System (2)");
    await a.click("#rename-confirm");
    await a.waitForSelector("#rename-error");
    assert.match(await a.innerText("#rename-error"), /同じ名前/);
    await b.selectOption("#media", data);
    await b.waitForFunction(() => !changingMedia);
    await a.fill("#rename-input", "別名");
    assert.deepEqual(await write(b, 23), [23, false]);
    await a.click("#rename-confirm");
    await a.waitForSelector("#rename-error");
    assert.match(await a.innerText("#rename-error"), /他のタブ/);
    await a.click("#rename-cancel");
    assert.equal(await a.innerText("#media option:checked"), "Data");
    await a.click("#delete-btn");
    await a.click("#delete-confirm");
    await a.waitForSelector("#delete-error");
    assert.match(await a.innerText("#delete-error"), /他のタブ/);
    await a.click("#delete-cancel");
    assert.equal(await a.inputValue("#media"), data);
    await a.reload();
    await a.waitForFunction(() => ready && vm.cpu.waiting);
    await a.selectOption("#media", data);
    await a.waitForFunction(() => !changingMedia);
    assert.equal(await a.evaluate(() => vm.disk.image.at(-512)), 23);
    await b.click("#delete-btn");
    await b.click("#delete-confirm");
    await b.waitForFunction(() => !vm.disk.image);
    assert.deepEqual(await write(a, 35), [35, true]);
    await a.goto(new URL("manual.html", url).href);
    await a.setViewportSize({ width: 320, height: 600 });
    assert.equal(await a.evaluate(() => document.documentElement.scrollWidth), 320);
    const denied = await context.newPage();
    await denied.addInitScript(() => Object.defineProperty(window, "indexedDB", { value: undefined }));
    await denied.goto(url);
    await denied.waitForFunction(() => vm.cpu.waiting);
    assert.match(await denied.innerText("#storage"), /ブラウザ保存が使えません/);
    assert.match(await denied.evaluate(() => firmwareStore.error), /このタブのみ/);
    await denied.selectOption("#media", "blank");
    await denied.waitForFunction(() => !changingMedia && library.current.name === "Data");
    await denied.click("#screen");
    await denied.keyboard.type("10 PRINT 1");
    await denied.keyboard.press("Enter");
    await denied.keyboard.type("SAVE TEST.BAS");
    await denied.keyboard.press("Enter");
    await denied.waitForFunction(() => vm.cpu.waiting && !vm.keys.length);
    assert.equal(await denied.evaluate(() => vm.disk.image[30 * 512]), 84);
    assert.ok(await denied.isEnabled("#download"));
    await denied.click("#rename-btn");
    await denied.fill("#rename-input", "一時用");
    await denied.click("#rename-confirm");
    assert.equal(await denied.innerText("#media option:checked"), "一時用");
    await denied.click("#delete-btn");
    await denied.click("#delete-confirm");
    assert.ok(await denied.evaluate(() => !vm.disk.image && library.items.size === 1));
    console.log("conflict, fallback, manual passed");
  } finally { await context.close(); }
}
main().catch(err => { console.error(err); process.exitCode = 1; });
