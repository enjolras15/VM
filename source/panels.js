"use strict";

// CPU から独立した設定パネル。ROM 先頭で例外が起きても F2 から操作できる。
function setupPanels(firmwareStore) {
  const flash = vm.flash;
  const bios = $("bios-panel");
  const net = $("network-panel");
  const protect = $("rom-protect");
  const key = $("north-key");
  const scopes = { home: "ホームのみ", read: "読み取り", write: "読み書き" };
  const bankName = n => n ? "B" : "A";
  const dialogs = [bios, net, $("rename-panel"), $("delete-panel")];
  const busy = () => dialogs.some(panel => panel.open);

  function sync() {
    $("setup").disabled = $("connection").disabled = !ready;
    $("nic").checked = vm.nic.enabled;
    $("nic").disabled = !ready || vm.nic.blocked;
    $("nic").parentElement.title = vm.nic.blocked ? "BIOS で NIC が無効です" :
      "VM から HTTP 通信を許可。オフにすると North の鍵を破棄します";
    $("connection").classList.toggle("linked", !!vm.nic.scope);
    $("connection").lastElementChild.textContent = vm.nic.scope ? "North 設定済み" : "North 接続";
    $("network-state").textContent = vm.nic.blocked ? "BIOS で無効" : scopes[vm.nic.scope] || "鍵なし";
    $("north-clear").disabled = !vm.nic.scope;
    $("north-connect").disabled = key.disabled = vm.nic.blocked;
    $("north-scope").disabled = vm.nic.blocked;
    const bank = bankName(flash.bank);
    $("rom-summary").textContent = bank + (flash.protected ? " · 保護中" : " · 書込可") +
      (firmwareStore.dirty && firmwareStore.error ? " 未保存" : "");
    $("rom-summary").classList.toggle("warning", !flash.protected || !!(firmwareStore.dirty && firmwareStore.error));
    $("rom-state").textContent = "BANK " + bank + "   /   8 KiB";
    $("rom-status").textContent = flash.protected ? "書き込み保護中" : "書き込み可";
    $("rom-status").classList.toggle("unlocked", !flash.protected);
    protect.checked = flash.protected;
    $("bios-import").disabled = $("bios-burn").disabled = flash.protected || !!flash.job;
    $("bios-apply").disabled = !!flash.job;
    $("rom-save").classList.toggle("warning", !!firmwareStore.error);
    $("rom-save").textContent = firmwareStore.error || (firmwareStore.pending ? "保存中…" :
      firmwareStore.revision ? "BIOS と CMOS はブラウザに保存済み" : "設定と書き換えた BIOS はこのブラウザに保存されます");
  }

  for (const panel of dialogs) {
    panel.querySelector(".dismiss").onclick = () => panel.close();
    panel.addEventListener("close", () => {
      key.value = "";
      previous = 0;
    });
  }
  function section(id) {
    for (const btn of bios.querySelectorAll("[data-bios]")) {
      const current = btn.dataset.bios === id;
      btn.setAttribute("aria-pressed", current);
      $(btn.dataset.bios).hidden = !current;
    }
    $("bios-error").textContent = flash.job ? "書き込み中です。設定を閉じて処理の完了を待ってください" : "";
  }
  for (const btn of bios.querySelectorAll("[data-bios]")) btn.onclick = () => section(btn.dataset.bios);

  function showSetup() {
    if (!ready || busy()) return;
    extras.open = false;
    sync();
    for (const menu of [$("boot-bank"), $("restore-bank")]) {
      menu.replaceChildren();
      for (const bank of [0, 1]) menu.add(new Option((bank ? "B  予備" : "A  メイン") +
        (flash.isStock(bank) ? "  ·  標準" : "  ·  カスタム"), bank));
      menu.value = String(flash.bank);
    }
    $("fast-post").checked = !!(flash.options & 2);
    $("block-nic").checked = !!(flash.options & 4);
    $("boot-order").value = String(flash.options & 1);
    $("rom-source").textContent = "エディタの選択内容   " + selected.name +
      (selected.program?.start === ROM_BASE ? "   ·   " + selected.program.bytes.length + " B" : "（ORG $E000 が必要です）");
    section(fault ? "recovery" : selected.program?.start === ROM_BASE || selected.name === "flash.asm" ? "flash" : "startup");
    bios.showModal();
  }
  $("setup").onclick = showSetup;
  function restart(message) {
    bios.close();
    vm.nic.enabled = false;
    boot();
    notice(message + "。再起動しました");
  }
  function bind(id, fn) {
    $(id).onclick = async () => {
      try { await fn(); }
      catch (error) { $("bios-error").textContent = error.message; }
    };
  }
  bind("bios-apply", () => {
    const options = Number($("boot-order").value) | ($("fast-post").checked << 1) | ($("block-nic").checked << 2);
    flash.configure(Number($("boot-bank").value), options);
    restart("起動設定を適用しました");
  });
  bind("bios-copy", () => {
    bios.close();
    openSource("custom-bios.asm", BIOS_SOURCE.trim());
    editor.focus({ preventScroll: true });
    notice("編集後、F2 の「書き換え」で BIOS に書き込めます");
  });
  bind("bios-export", () => download("VM-8-BIOS-" + bankName(flash.bank) + ".bin", flash.images[flash.bank]));
  protect.onchange = () => {
    // 一時停止に伴うパネルの再描画より前に、スイッチの操作を確定する。
    const requested = protect.checked;
    if (!requested && !confirm("バンク " + bankName(flash.bank) +
        " の書き込み保護を外しますか？\nこの後に実行するコードも BIOS を変更できます。")) {
      protect.checked = true;
      return;
    }
    if (!requested && power && !cpu.halted && !paused && !fault) pauseOrResume();
    flash.protected = requested;
    sync();
  };
  function burn(image, name) {
    const label = "BIOS " + bankName(flash.bank);
    if (!bios.open || flash.protected) return;
    flash.check(image);
    if (!confirm(label + " を " + name + " で上書きして再起動しますか？\nRAM は消去されます。起動に失敗した場合は F2 → 復旧を使えます。")) return;
    flash.program(image);
    restart(label + " を書き換えました");
  }
  bind("bios-burn", () => burn(romImage(build()), selected.name));
  bind("bios-import", () => $("bios-file").click());
  $("bios-file").onchange = async e => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    try {
      if (file.size !== ROM_SIZE) throw new Error("8 KiB（8192 バイト）の BIOS を選択してください");
      burn(new Uint8Array(await file.arrayBuffer()), file.name);
    } catch (error) { $("bios-error").textContent = error.message; }
  };
  bind("bios-recover", () => {
    const n = Number($("restore-bank").value);
    if (!confirm("BIOS " + bankName(n) + " と CMOS を工場出荷状態に戻しますか？\n選択した BIOS と RAM の内容が失われます。仮想ディスクは初期化しません。")) return;
    flash.recover(n);
    restart("BIOS " + bankName(n) + " と CMOS を復旧しました");
  });

  $("nic").onchange = e => {
    vm.nic.enabled = e.target.checked;
    sync();
    notice(vm.nic.enabled ? "NIC オン。プログラムから HTTP 通信が可能です" : "NIC オフ。North の鍵を破棄しました");
  };
  $("connection").onclick = () => {
    key.value = "";
    $("north-scope").value = vm.nic.scope || "home";
    $("network-error").textContent = vm.nic.blocked ? "BIOS 設定の「NIC を無効化」を解除してください" : "";
    sync();
    net.showModal();
    if (!key.disabled) key.focus();
  };
  $("north-clear").onclick = () => {
    key.value = "";
    vm.nic.clearNorth();
    $("north-scope").value = "home";
    $("network-error").textContent = "";
    sync();
    notice("North の鍵を破棄しました");
  };
  key.onkeydown = e => {
    if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); $("north-connect").click(); }
  };
  $("north-connect").onclick = () => {
    const scope = $("north-scope").value;
    if (scope === "write" && !confirm("実行するプログラムに North への投稿や削除を含む操作を許可しますか？\n取得サンプルには「ホームの取得のみ」で十分です。")) return;
    try {
      vm.nic.setNorth(key.value, scope);
      if (power && !cpu.halted && !paused && !fault) pauseOrResume();
      openSource("north.asm", DEMOS.north);
      net.close();
      notice("North の鍵を設定しました。「実行」でホームの投稿を取得します");
    } catch (error) {
      $("network-error").textContent = error.message;
    } finally {
      key.value = "";
      sync();
    }
  };
  window.addEventListener("pagehide", () => {
    key.value = "";
    vm.nic.enabled = false;
    flash.protected = true;
    sync();
  });
  firmwareStore.onChange = sync;
  flash.onEvent = error => {
    const message = "BIOS " + bankName(flash.bank) + "  /  " + (error ? FLASH_ERRORS[error] :
      ["", "消去", "書き込み", "照合"][vm.mem[0xC0A0]] + "完了");
    log(message);
    sync();
  };
  return { sync, showSetup, busy };
}
