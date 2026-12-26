"use strict";

const vm = new Computer(makeROM());
const cpu = vm.cpu;
const screenView = new VideoChip($("screen"), vm);
const library = new DiskLibrary();
let ready = false, power = false, paused = false, fault = false;
let breakpoint = -1, skipFirst = false;
let stepTarget = null;
let loaded = null, debugPanel = "log";
let previous = 0, lastDisplay = 0, fraction = 0;
let measurement = null, effectiveMHz = "";
let audioContext = null, nextAudio = 0;
const AudioDriver = window.AudioContext || window.webkitAudioContext;
let joystickKeys = 0, padButtons = 0;
let inputQueue = [];
const get = addr => vm.peek(addr & 65535);
const extras = document.querySelector(".extras");
const firmwareStore = new FirmwareStore(vm.flash);
const panels = setupPanels(firmwareStore);

function log(text) {
  const el = $("log");
  el.append(document.createTextNode(text + "\n"));
  while (el.childNodes.length > 200) el.firstChild.remove();
  el.scrollTop = el.scrollHeight;
}

function notice(text, error = false) {
  $("notice").textContent = text;
  $("notice").classList.toggle("error", error);
  log(text);
}

function download(name, bytes) {
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function action(id, handler) {
  $(id).onclick = async () => {
    extras.open = false;
    try { await handler(); }
    catch (error) { notice(error.message, true); }
  };
}

function stateName() {
  if (!ready) return "準備中";
  if (!power) return "電源オフ";
  if (fault) return "エラー";
  if (cpu.halted) return "停止 · HLT";
  if (paused) return "一時停止";
  if (cpu.waiting) return vm.mem[0xC041] === IRQ.KEY ? "キー入力待ち" : "割り込み待ち";
  return "実行中";
}

function updateControls() {
  const stopped = !power || cpu.halted || fault;
  $("power-label").textContent = stateName();
  $("power-led").classList.toggle("on", power);
  $("btn-power").setAttribute("aria-pressed", power);
  $("btn-power").title = power ? "電源を切る" : "電源を入れる";
  $("btn-reset").disabled = !power;
  $("btn-stop").disabled = stopped;
  $("btn-stop").lastElementChild.textContent = paused ? "再開" : "一時停止";
  $("btn-stop").querySelector("use").setAttribute("href", paused ? "#play" : "#pause");
  $("btn-step").disabled = !ready || (selected?.system && stopped);
  $("btn-over").disabled = stopped || !paused;
  $("btn-patch").disabled = stopped || !!selected?.system;
  for (const id of ["btn-run", "btn-boot", "btn-debug", "export-boot"])
    $(id).disabled = !ready || !!selected?.system;
  $("btn-power").disabled = $("btn-cycle").disabled = !ready;
  panels.sync();
  updateDrive();
}

function inspect(follow = false) {
  const m = vm.mem;
  $("mode").textContent = (m[0xC004] & 1) ? "160 × 200" : (m[0xC004] & 8) ? "80 × 25 · UTF-8" : "80 × 25";
  $("power-label").textContent = stateName();
  $("metrics").textContent = cpu.instructions.toLocaleString() + " 命令  /  " +
    cpu.cycles.toLocaleString() + " clocks" + effectiveMHz;
  for (const k of ["A", "X", "PC", "SP"])
    $("reg-" + k.toLowerCase()).textContent = hex(cpu[k], k === "A" ? 2 : 4);
  for (const el of $("flags").children) el.classList.toggle("lit", cpu[el.textContent]);
  $("next-op").textContent = power && !cpu.halted ? disassemble(get, cpu.PC) : cpu.halted ? "HLT" : "—";
  const visibleSource = selected?.system || (loaded?.id === selected?.id && loaded?.text === selected?.text);
  markExecution(power && !cpu.halted && visibleSource ? cpu.PC : -1, follow);
  if (debugPanel === "listing") {
    const rows = [];
    for (let i = 0; i < 12; i++) {
      const a = (cpu.PC + i * 3) & 65535;
      const data = [0,1,2].map(n => hex(get(a + n), 2)).join(" ");
      rows.push((a === breakpoint ? "●" : " ") + (i ? "  " : "▶ ") + hex(a) + "  " + data + "   " + disassemble(get, a));
    }
    $("listing").textContent = rows.join("\n");
  }
  if (debugPanel === "memory") {
    const start = parseAddress($("address").value);
    if (start == null) { $("memory").textContent = "アドレスを16進数で入力してください"; return; }
    const rows = [];
    for (let i = 0; i < 256; i += 16) {
      const bytes = Array.from({ length: 16 }, (_, j) => get(start + i + j));
      rows.push(hex((start + i) & 65535) + "  " + bytes.map(v => hex(v, 2)).join(" ") +
        "  " + bytes.map(v => v >= 32 && v < 127 ? String.fromCharCode(v) : ".").join(""));
    }
    $("memory").textContent = rows.join("\n");
  }
}

function parseAddress(str) {
  const s = str.trim();
  const label = selected?.program?.labels.get(s);
  if (label != null && label >= 0) return label;
  if (/^(?:0x|\$)?[0-9a-f]{1,4}$/i.test(s)) return parseInt(s.replace("$", ""), 16);
  return null;
}

function setBreakpoint(address) {
  breakpoint = address;
  const active = address !== -1;
  $("breakpoint").value = active ? "$" + hex(address) : "";
  $("break-toggle").textContent = active ? "解除" : "設定";
  $("break-toggle").setAttribute("aria-pressed", active);
  markBreakpoint();
  notice(active ? "ブレークポイントを $" + hex(address) + " に設定しました" : "ブレークポイントを解除しました");
}

function toggleBreak() {
  const address = parseAddress($("breakpoint").value);
  if (breakpoint !== -1 && (address === breakpoint || !$("breakpoint").value)) return setBreakpoint(-1);
  if (address == null) return notice("アドレスまたは定義済みラベルを入力してください", true);
  setBreakpoint(address);
}

for (const [name, description] of Object.entries({ Z: "ゼロ", C: "キャリー / ボロー", N: "負", V: "オーバーフロー", I: "割り込み禁止" })) {
  const f = document.createElement("span");
  f.textContent = name;
  f.title = description;
  $("flags").append(f);
}
action("break-toggle", toggleBreak);
$("breakpoint").onkeydown = e => { if (e.key === "Enter") toggleBreak(); };
$("address").oninput = () => inspect();
action("clear-log", () => { $("log").textContent = ""; });
for (const btn of document.querySelectorAll("[data-panel]")) {
  btn.onclick = () => {
    debugPanel = btn.dataset.panel;
    for (const item of document.querySelectorAll("[data-panel]")) {
      const active = item === btn;
      item.setAttribute("aria-pressed", active);
      $(item.dataset.panel).hidden = !active;
    }
    $("clear-log").hidden = debugPanel !== "log";
    $("memory-picker").hidden = debugPanel !== "memory";
    inspect();
  };
}

function begin(on, stop = false) {
  power = on;
  stepTarget = null;
  paused = stop;
  skipFirst = fault = false;
  previous = fraction = 0;
  effectiveMHz = "";
  inputQueue = [];
  joystickKeys = padButtons = 0;
  vm.joystick(0);
  if (on) screenView.render();
  else screenView.clear();
  inspect(true);
  updateControls();
}

function boot(cold = true, on = true, diskFirst = false) {
  loaded = null;
  vm.flash.protected = true;
  if (!on) vm.nic.enabled = false;
  vm.reset(cold, ROM_BASE, diskFirst);
  begin(on);
  if (!on) notice("電源を切りました");
  else if (!cold) notice("RAM を保持して BIOS から再起動しました");
  else {
    log("電源投入   PC $E000   /   BIOS " + (vm.flash.bank ? "B" : "A") +
      (vm.flash.isStock(vm.flash.bank) ? " 1.10" : " カスタム"));
    $("notice").classList.remove("error");
    $("notice").textContent = "Ctrl + Enter で実行。行番号を押すと指定した命令の手前で停止します";
  }
}

function build() {
  const p = selected.program || assembleProgram(editor.value);
  if (!p.bytes.length) throw new Error("ソースを入力してください");
  return p;
}

function startProgram(mode, stop = false) {
  const p = build();
  if (p.start === ROM_BASE) throw new Error("BIOS は F2 の「書き換え」から適用できます");
  vm.load(p, mode);
  loaded = { id: selected.id, text: selected.text, name: selected.name };
  if (mode !== "patch") begin(true, stop);
  else inspect(true);
  const what = mode === "patch" ? "PC を保持して差し替え" : stop ? "先頭で停止" : "実行";
  notice(`${selected.name}   ·   ${p.bytes.length} B @ $${hex(p.start)}   ·   ${what}`);
  if (!stop && mode !== "patch") $("screen").focus({ preventScroll: true });
}

function pauseOrResume() {
  stepTarget = null;
  paused = !paused;
  skipFirst = !paused && cpu.PC === breakpoint;
  previous = 0;
  updateControls();
  inspect(true);
  notice((paused ? "一時停止" : "再開") + "   PC $" + hex(cpu.PC));
}

function fail(error) {
  fault = true;
  paused = false;
  notice("実行エラー   " + error.message + (cpu.PC >= ROM_BASE ? "。F2 で BIOS を復旧できます" : ""), true);
  inspect(true);
  updateControls();
}

function finish() {
  paused = false;
  effectiveMHz = "";
  notice("HLT   ·   " + cpu.instructions.toLocaleString() + " 命令   ·   " + cpu.cycles.toLocaleString() + " clocks");
  updateControls();
}

function singleStep() {
  stepTarget = null;
  if (!selected.system && (!power || cpu.halted || fault ||
      (!paused && (loaded?.id !== selected.id || loaded?.text !== selected.text)))) {
    startProgram("cold", true);
    return;
  }
  paused = true;
  try {
    vm.step();
    vm.sound.count = 0;
    screenView.render();
    if (cpu.halted) finish();
    else notice((cpu.waiting ? "割り込み待ち" : "ステップ") + "   PC $" + hex(cpu.PC));
    inspect(true);
    updateControls();
  } catch (error) { fail(error); }
}

action("btn-boot", () => startProgram("cold"));
action("btn-run", () => startProgram("warm"));
action("btn-patch", () => startProgram("patch"));
action("btn-debug", () => startProgram("cold", true));
action("btn-power", () => boot(true, !power));
action("btn-cycle", () => boot(true, true, true));
action("btn-reset", () => boot(false));
action("btn-stop", pauseOrResume);
action("btn-step", singleStep);
action("btn-over", () => {
  const op = get(cpu.PC);
  if (cpu.waiting || (op !== OP.CALL && op !== OP.INT)) return singleStep();
  pauseOrResume();
  stepTarget = { pc: (cpu.PC + INSTRUCTION_SIZE) & 65535, sp: cpu.SP };
});
action("import-asm", () => $("asm-file").click());
$("asm-file").onchange = async e => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  try {
    if (file.size > 1024 * 1024) throw new Error("ソースは 1 MiB 以下にしてください");
    const name = file.name.replace(/\.(asm|txt)$/i, "") + ".asm";
    const text = (await file.text()).replace(/\r\n?/g, "\n");
    openSource(name, text);
  } catch (error) { notice(error.message, true); }
};
action("export-asm", () => download(selected.name, selected.text));
action("export-bin", () => {
  const p = build();
  download(selected.name.replace(/\.asm$/, ".bin"), p.start === ROM_BASE ? romImage(p) : p.bytes);
});
action("export-boot", () => download(selected.name.replace(/\.asm$/, ".img"), bootDisk(build())));
$("clock").onchange = e => { vm.mhz = Number(e.target.value); };
vm.nic.log = log;
document.addEventListener("click", e => { if (!extras.contains(e.target)) extras.open = false; });
document.addEventListener("keydown", e => {
  if (e.isComposing || panels.busy()) return;
  if (e.key === "F2") {
    e.preventDefault();
    if (zoomModal.open) zoomModal.close();
    panels.showSetup();
    return;
  }
  if (e.key === "Escape") extras.open = false;
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); $("btn-boot").click(); }
  if (e.key === "F10") { e.preventDefault(); $(e.shiftKey ? "btn-over" : "btn-step").click(); }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s" && e.target === editor) {
    e.preventDefault();
    $("export-asm").click();
  }
});

// ドライブ。読み込み中とダイアログ表示中は CPU を進めず、別のメディアへの誤書き込みを防ぐ。
let changingMedia = false;
function updateDrive() {
  const disk = vm.disk;
  const locked = changingMedia || disk.busy || !ready;
  $("disk-led").classList.toggle("on", disk.busy);
  $("media").disabled = locked;
  $("eject-btn").disabled = $("download").disabled = $("protect").disabled = locked || !disk.image;
  $("protect").checked = !!disk.protected;
  const item = library.current;
  $("rename-btn").disabled = locked || !item || !!library.pending;
  $("delete-btn").disabled = locked || !library.canDelete;
  $("delete-btn").title = item?.id === library.system.id ? "標準のシステムディスクは削除できません" : "ディスクを削除";
  const failure = !library.db || item?.failed;
  $("storage").classList.toggle("error", !!failure);
  $("storage").textContent = changingMedia ? "読み込み中" : !item ? "未挿入" :
    failure ? library.lastError : library.pending ? "保存中…" :
    item.revision ? "720 KiB · ブラウザに保存済み" : "720 KiB · システムディスク";
}
library.onChange = updateDrive;
vm.disk.onWrite = () => library.dirty();

function listMedia() {
  const selector = $("media");
  selector.replaceChildren(new Option("未挿入", ""));
  for (const { id, name } of library.items.values()) selector.add(new Option(name, id));
  selector.add(new Option("＋ .img を読み込む…", "open"));
  selector.add(new Option("＋ データディスクを作成", "blank"));
  selector.add(new Option("＋ 新しいシステムディスク", "fresh"));
  selector.value = library.current?.id ?? "";
}

async function mount(id, file) {
  if (vm.disk.busy || changingMedia || panels.busy()) { listMedia(); return; }
  changingMedia = true;
  updateDrive();
  try {
    if (library.pending) await library.pending;
    if (file) {
      if (file.size !== DISK_SIZE) throw new Error("720 KiB（737280 バイト）の .img を指定してください");
      library.create(file.name, new Uint8Array(await file.arrayBuffer()));
    } else if (id === "blank") {
      const blank = new Uint8Array(DISK_SIZE);
      blank.set([86, 56, 70, 83], 506);
      library.create("Data", blank);
    } else if (id === "fresh") library.create("VM-8 System", systemDisk());
    else await library.select(id);

    vm.disk.mount(library.current?.image ?? null, !!file);
    notice(library.current ? "A   ·   " + library.current.name + (file ? "（書き込み保護）" : "") : "ディスクを取り出しました");
  } catch (error) { notice(error.message, true); }
  finally {
    changingMedia = false;
    listMedia();
    updateDrive();
    previous = 0;
  }
}
$("media").onchange = e => {
  const id = e.target.value;
  if (id === "open") {
    listMedia();
    $("file").click();
  } else mount(id);
};
$("file").onchange = e => {
  const file = e.target.files[0];
  if (file) mount(null, file);
  e.target.value = "";
};
action("eject-btn", () => mount(""));

function bindDiskDialog(prefix, prepare, apply) {
  const panel = $(prefix + "-panel");
  const error = $(prefix + "-error");
  const controls = panel.querySelectorAll("button, input");
  const input = panel.querySelector("input");
  let id;
  action(prefix + "-btn", () => {
    id = library.current.id;
    error.textContent = "";
    prepare(library.current.name);
    panel.showModal();
    input?.select();
  });
  $(prefix + "-cancel").onclick = () => panel.close();
  panel.oncancel = e => { if (library.pending) e.preventDefault(); };
  action(prefix + "-confirm", async () => {
    if (!panel.open || vm.disk.busy || changingMedia || library.pending) return;
    for (const control of controls) control.disabled = true;
    try {
      const message = await apply(id);
      listMedia();
      updateDrive();
      panel.close();
      $("media").focus({ preventScroll: true });
      if (message) notice(message);
    } catch (err) {
      error.textContent = err.message;
    } finally {
      for (const control of controls) control.disabled = false;
      if (panel.open) input?.focus();
    }
  });
}

const renameInput = $("rename-input");
renameInput.oninput = () => { $("rename-error").textContent = ""; };
renameInput.onkeydown = e => {
  if (e.key === "Enter" && !e.isComposing) {
    e.preventDefault();
    $("rename-confirm").click();
  }
};
bindDiskDialog("rename", name => { renameInput.value = name; }, async id => {
  const previousName = library.current.name;
  await library.renameCurrent(id, renameInput.value);
  if (previousName !== library.current.name) return "ディスク名を「" + library.current.name + "」に変更しました";
});
bindDiskDialog("delete", name => { $("delete-name").textContent = name; }, async id => {
  const name = library.current.name;
  await library.deleteCurrent(id);
  vm.disk.mount(null);
  return "「" + name + "」を削除しました";
});
action("download", () => {
  const name = library.current.name.replace(/\.img$/i, "");
  download(name + ".img", vm.disk.image);
});
$("protect").onchange = e => vm.disk.mount(vm.disk.image, e.target.checked);
window.addEventListener("beforeunload", e => {
  if (firmwareStore.pending || firmwareStore.dirty || library.pending || [...library.items.values()].some(item => item.unsaved) ||
      [...sourceTabs.values()].some(tab => tab.dirty)) {
    e.preventDefault();
    e.returnValue = true;
  }
});

// 実機への入力はコンソールにフォーカスがある場合だけ受け付ける。
const sticks = { ArrowUp: 1, ArrowDown: 2, ArrowLeft: 4, ArrowRight: 8, " ": 16, Shift: 32 };
const controlKeys = { Enter: 13, Backspace: 8, Escape: 27, ArrowUp: 17, ArrowDown: 18, ArrowLeft: 19, ArrowRight: 20 };
function enqueue(text) {
  for (const c of text.replace(/\r\n?/g, "\n")) {
    if (inputQueue.length >= 16384) { notice("入力待ちが上限に達しました", true); break; }
    if (c === "\n") inputQueue.push(13);
    else if (c >= " " && c <= "~") inputQueue.push(c.charCodeAt(0));
  }
}

const glass = document.querySelector(".glass");
const keyboard = $("keyboard");
const zoomModal = $("zoom-modal");
const monitor = document.querySelector(".monitor");
action("zoom", () => {
  if (zoomModal.open) { zoomModal.close(); return; }
  zoomModal.append(monitor);
  $("zoom").textContent = "元に戻す";
  zoomModal.showModal();
  $("screen").focus({ preventScroll: true });
});
zoomModal.onclose = () => {
  document.querySelector(".computer").prepend(monitor);
  $("zoom").textContent = "拡大";
  $("zoom").focus({ preventScroll: true });
};
$("screen").onclick = () => keyboard.focus({ preventScroll: true });
keyboard.oninput = e => {
  if (!e.isComposing) { enqueue(keyboard.value); keyboard.value = ""; }
};
glass.addEventListener("paste", e => {
  e.preventDefault();
  enqueue(e.clipboardData.getData("text/plain"));
});
glass.addEventListener("focusin", () => { $("key-hint").textContent = "キー入力中 · 英数 / Enter"; });
glass.addEventListener("focusout", () => {
  joystickKeys = 0;
  $("key-hint").textContent = "画面を選択してキー入力";
});
glass.onkeydown = e => {
  if (e.ctrlKey || e.altKey || e.metaKey || e.isComposing || !power) return;
  joystickKeys |= sticks[e.key] ?? 0;
  const code = controlKeys[e.key] ?? (/^[ -~]$/.test(e.key) ? e.key.charCodeAt(0) : null);
  if (code != null) {
    e.preventDefault();
    if (e.key === "Escape") inputQueue.length = 0;
    vm.key(code);
  }
};
glass.onkeyup = e => { joystickKeys &= ~(sticks[e.key] ?? 0); };
window.addEventListener("blur", () => { joystickKeys = padButtons = 0; });
for (const btn of document.querySelectorAll("[data-bit]")) {
  btn.onpointerdown = e => {
    btn.setPointerCapture(e.pointerId);
    padButtons |= Number(btn.dataset.bit);
  };
  btn.onlostpointercapture = () => { padButtons &= ~Number(btn.dataset.bit); };
}
function pollInput() {
  let bits = joystickKeys | padButtons;
  if (glass.contains(document.activeElement) && navigator.getGamepads) {
    try {
      const pad = Array.from(navigator.getGamepads()).find(Boolean);
      if (pad) {
        const held = i => pad.buttons[i]?.pressed;
        if (pad.axes[1] < -0.4 || held(12)) bits |= 1;
        if (pad.axes[1] > 0.4 || held(13)) bits |= 2;
        if (pad.axes[0] < -0.4 || held(14)) bits |= 4;
        if (pad.axes[0] > 0.4 || held(15)) bits |= 8;
        if (held(0)) bits |= 16;
        if (held(1)) bits |= 32;
      }
    } catch { /* 埋め込み先で Gamepad API を利用できない場合はキー操作のみ */ }
  }
  vm.joystick(bits);
  while (inputQueue.length && vm.keys.length < 16 && (vm.mem[0xC022] & 1)) vm.key(inputQueue.shift());
}

// ユーザーの操作でのみ音声を有効化。VM 時間で生成した PCM を短い単位で予約する。
if (!AudioDriver) {
  $("sound").disabled = true;
  $("sound").lastElementChild.textContent = "音声 非対応";
}
action("sound", async () => {
  $("sound").disabled = true;
  try {
    if (!audioContext) {
      const context = new AudioDriver();
      try { await context.resume(); }
      catch (error) { await context.close(); throw error; }
      audioContext = context;
      nextAudio = 0;
    } else {
      await audioContext.close();
      audioContext = null;
    }
    $("sound").setAttribute("aria-pressed", !!audioContext);
    $("sound").lastElementChild.textContent = audioContext ? "音声 オン" : "音声 オフ";
  } finally {
    $("sound").disabled = false;
  }
});
function playSamples() {
  const chip = vm.sound;
  if (audioContext && chip.count && audioContext.state === "running") {
    const ctx = audioContext;
    const buffer = ctx.createBuffer(1, chip.count, chip.rate);
    buffer.copyToChannel(chip.samples.subarray(0, chip.count), 0);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    if (nextAudio < ctx.currentTime || nextAudio > ctx.currentTime + 0.12) nextAudio = ctx.currentTime + 0.035;
    source.start(nextAudio);
    nextAudio += buffer.duration;
  }
  chip.count = 0;
}

function frame(now) {
  if (power && !paused && !fault && !changingMedia && !document.hidden && !panels.busy()) {
    try {
      if (!previous) measurement = { time: now, cycles: cpu.cycles };
      const elapsed = previous ? Math.min(100, now - previous) : 0;
      previous = now;
      const budget = elapsed * vm.mhz * 1000 + fraction;
      fraction = budget % 1;
      const wasHalted = cpu.halted;
      if (!wasHalted) pollInput();
      const result = vm.run(Math.floor(budget), breakpoint, skipFirst, stepTarget);
      if (!cpu.halted && now - measurement.time >= 1000) {
        const mhz = (cpu.cycles - measurement.cycles) / (now - measurement.time) / 1000;
        effectiveMHz = "  /  実測 " + mhz.toFixed(2) + " MHz";
        measurement = { time: now, cycles: cpu.cycles };
      }
      if (budget >= 1) skipFirst = false;
      playSamples();
      screenView.render();
      if (!wasHalted && result === "halt") finish();
      if (result === "break" || result === "return") {
        paused = true;
        stepTarget = null;
        notice((result === "return" ? "ステップオーバー" : "ブレークポイントで停止") + "   $" + hex(cpu.PC));
        updateControls();
      }
      if (now - lastDisplay > 100 || (!wasHalted && result !== "run")) {
        lastDisplay = now;
        inspect(result !== "run");
      }
      if ($("disk-led").classList.contains("on") !== vm.disk.busy) updateDrive();
    } catch (error) { fail(error); }
  }
  requestAnimationFrame(frame);
}

document.addEventListener("visibilitychange", () => { previous = 0; });
async function init() {
  const sample = location.hash === "#north" ? "north" : "hello";
  openSource(sample + ".asm", DEMOS[sample]);
  vm.mhz = Number($("clock").value);
  await Promise.all([library.open(), firmwareStore.open()]);
  await mount(library.system.id);
  ready = true;
  boot();
  if (firmwareStore.error) log(firmwareStore.error);
  requestAnimationFrame(frame);
}
init().catch(error => notice(error.message, true));
