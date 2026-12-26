// Isolated browser context per engine. North URLs are intercepted before any network access.
const assert = require("node:assert/strict");
const fs = require("node:fs");

module.exports = async function panels(browser, url, engine) {
  const page = await browser.newPage({ viewport: { width: 1250, height: 850 } });
  const errors = [], calls = [];
  const local = new URL(".", url).href;
  const home = "https://api.north.rip/2/timelines/home";
  const fixture = "nth_live_" + "T".repeat(32);
  const click = selector => page.locator(selector).click();
  const wait = fn => page.waitForFunction(fn);
  const setup = () => click("#setup");
  const tab = id => click('[data-bios="' + id + '"]');
  const close = () => click("#bios-panel .dismiss");
  const changed = () => wait(() => !firmwareStore.pending && firmwareStore.revision > 0);
  const source = name => page.selectOption("#examples", name);
  const text = () => page.evaluate(() =>
    Array.from({length:2000}, (_,i) => String.fromCharCode(vm.mem[0x8000+2*i] || 32)).join("").trim());
  let step, accept = true;
  page.setDefaultTimeout(12000);
  page.on("pageerror", err => errors.push(err.message));
  page.on("dialog", d => {
    if (d.type() === "beforeunload" || accept) return d.accept();
    return d.dismiss();
  });
  await page.route(/^https?:\/\//, async route => {
    const request = route.request();
    if (request.url().startsWith(local)) return route.continue();
    if (request.url() !== home) { errors.push("unknown HTTP origin"); return route.abort(); }
    const headers = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "authorization, content-type",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
    };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    calls.push(request.method() === "GET" && request.headers().authorization === "Bearer " + fixture);
    return route.fulfill({ status: 200, headers, contentType: "application/json", body: JSON.stringify({data:{
      items: [{ author:{handle:"sample"}, text:"長文テスト ".repeat(165) }, { author:{handle:"writer"}, text:"北の空🦊" }],
      nextCursor: null,
    }}) });
  });

  try {
    step = "network setup";
    await page.goto(url);
    await wait(() => ready && cpu.waiting);
    await click("#connection");
    await page.fill("#north-key", "bad");
    await click("#north-connect");
    assert.match(await page.innerText("#network-error"), /確認/);
    assert.equal(await page.inputValue("#north-key"), "");
    await page.fill("#north-key", fixture);
    await page.keyboard.press("Enter");
    await wait(() => !document.querySelector("#network-panel").open);
    assert.equal(await page.evaluate(() => !inputQueue.length && !vm.keys.length && paused && !!vm.nic.scope), true);
    assert.equal(await page.inputValue("#north-key"), "");
    assert.equal(calls.length, 0);
    assert.ok(await page.isChecked("#nic"));
    assert.match(await page.inputValue("#source"), /timelines\/home/);
    await click("#btn-boot");
    await wait(() => cpu.waiting && vm.textWindow?.maxScroll > 0 && vm.mem[0xC041] === 1);
    assert.match(await text(), /@sample/);
    await page.keyboard.press("ArrowDown");
    await wait(() => vm.mem[0xC008] === 1);
    await page.keyboard.press("Enter");
    await wait(() => vm.textWindow?.lines[0] === "北の空🦊");
    assert.match(await text(), /@writer/);
    assert.deepEqual(calls, [true]);
    assert.equal(await page.evaluate(value => new TextDecoder().decode(vm.mem).includes(value) ||
      document.body.textContent.includes(value) || editor.value.includes(value) ||
      !!$("north-key").value || JSON.stringify(localStorage).includes(value), fixture), false);
    await page.keyboard.press("Escape");
    await wait(() => cpu.halted);
    await page.uncheck("#nic");
    assert.equal(await page.evaluate(() => vm.nic.scope), "");
    await page.check("#nic");
    await click("#btn-boot");
    await wait(() => cpu.halted);
    assert.match(await text(), /read key/i);
    assert.equal(calls.length, 1);
    step = "JSON POST";
    await source("json");
    await page.fill("#source", (await page.inputValue("#source")).replace("http://127.0.0.1:8000/echo", local + "echo"));
    await click("#btn-boot");
    await wait(() => cpu.halted);
    assert.match(await text(), /HTTP 201/);
    assert.equal(await page.evaluate(() => vm.textWindow.lines[0]), '{"text":"VM-8からこんにちは"}');
    step = "boot setup and device gate";
    await page.keyboard.press("F2");
    await wait(() => $("bios-panel").open);
    await page.selectOption("#boot-bank", "1");
    await page.selectOption("#boot-order", "1");
    await page.check("#fast-post");
    await page.check("#block-nic");
    await click("#bios-apply");
    await changed();
    await wait(() => cpu.waiting);
    assert.match(await text(), /BANK B.*SKIPPED.*ROM MONITOR/);
    assert.ok(await page.isDisabled("#nic"));
    await click("#btn-cycle");
    await wait(() => cpu.waiting);
    assert.match(await text(), /VM-8 DOS/);
    await page.reload();
    await wait(() => ready && cpu.waiting);
    assert.match(await text(), /ROM MONITOR/);
    assert.equal(await page.evaluate(() => vm.flash.options), 7);
    assert.ok(await page.isDisabled("#nic"));
    await click("#connection");
    assert.ok(await page.isDisabled("#north-connect"));
    await click("#network-panel .dismiss");
    step = "protect, flash, reboot and export";
    await source("flash");
    await click("#btn-boot");
    await wait(() => cpu.halted);
    assert.match(await text(), /WRITE PROTECTED/);
    await setup();
    accept = false;
    await click("#rom-protect");
    assert.ok(await page.isChecked("#rom-protect"));
    accept = true;
    await page.uncheck("#rom-protect");
    await close();
    await click("#btn-boot");
    await wait(() => cpu.halted);
    await changed();
    assert.match(await text(), /PAGE 31 VERIFIED/);
    await click("#btn-reset");
    await wait(() => cpu.waiting);
    assert.match(await text(), /Hello from flash!/);
    assert.ok(await page.evaluate(() => vm.flash.protected));
    await setup();
    const exportEvent = page.waitForEvent("download");
    await click("#bios-export");
    const file = await exportEvent;
    const saved = fs.readFileSync(await file.path());
    assert.equal(saved.length, 8192);
    assert.equal(saved.toString("ascii", 7936, 7938), "V8");
    await click("#bios-copy");
    assert.equal(await page.isEditable("#source"), true);
    step = "custom BIOS editor and power cycle";
    await page.fill("#source", "ORG $E000\nLDI 'V'\nSTA $8000\nHLT");
    await setup();
    await page.uncheck("#rom-protect");
    await click("#bios-burn");
    await wait(() => cpu.halted);
    await changed();
    assert.equal(await text(), "V");
    await page.reload();
    await wait(() => ready && cpu.halted);
    assert.equal(await text(), "V");
    assert.equal(await page.evaluate(() => vm.flash.isStock(0)), true);
    step = "import, fault and recovery";
    await setup();
    await tab("flash");
    await page.uncheck("#rom-protect");
    const input = buffer => page.setInputFiles("#bios-file", {name:"lab.bin", mimeType:"application/octet-stream", buffer});
    await input(Buffer.alloc(15));
    assert.match(await page.innerText("#bios-error"), /8192/);
    await input(saved);
    await wait(() => cpu.waiting);
    assert.match(await text(), /Hello from flash!/);
    await changed();
    await setup();
    await tab("flash");
    await page.uncheck("#rom-protect");
    await input(Buffer.alloc(8192,255));
    await wait(() => fault);
    await changed();
    await page.reload();
    await wait(() => ready && fault);
    await page.keyboard.press("F2");
    assert.ok(await page.isVisible("#recovery"));
    assert.equal(await page.inputValue("#restore-bank"), "1");
    await click("#bios-recover");
    await changed();
    await wait(() => cpu.waiting);
    assert.match(await text(), /VM-8 DOS/);
    assert.ok(await page.isEnabled("#nic"));
    assert.equal(await page.evaluate(() => {
      const stockDisk = systemDisk();
      return vm.flash.isStock(0) && vm.flash.isStock(1) && vm.flash.options === 0 &&
        vm.flash.protected && vm.disk.image.every((v,i) => v === stockDisk[i]);
    }), true);
    step = "keyboard, dialogs and responsive layout";
    for (const width of [320, 390, 768, 861, 1024, 1366]) {
      await page.setViewportSize({ width, height: 660 });
      await setup();
      for (const id of ["startup", "flash", "recovery"]) {
        await tab(id);
        assert.ok(await page.evaluate(() => $("bios-panel").scrollWidth <= $("bios-panel").clientWidth));
      }
      await close();
      await click("#connection");
      assert.ok(await page.evaluate(() => $("network-panel").scrollWidth <= $("network-panel").clientWidth));
      await page.keyboard.press("Escape");
      await wait(() => !$("network-panel").open);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    }
    assert.deepEqual(errors, []);
    console.log(engine + " North, POST, flash, CMOS, dual bank and recovery passed");
  } catch (error) {
    console.error(engine, step, errors, await page.innerText("#notice"));
    throw error;
  } finally { await page.close(); }
};
