"use strict";

// 一つの .img が一つの IndexedDB レコード。revision は別タブの書き込みとの衝突検出に使う。
class DiskLibrary {
  constructor() {
    this.db = null;
    this.system = { id: "system-v1", name: "VM-8 System", revision: 0 };
    this.items = new Map([[this.system.id, this.system]]);
    this.current = null;
    this.lastError = "";
    this.pending = null;
    this.onChange = () => {};
  }
  async open() {
    try {
      this.db = await new Promise((resolve, reject) => {
        const req = indexedDB.open("vm8-media", 1);
        req.onupgradeneeded = () => {
          const store = req.result.createObjectStore("images", { keyPath: "id" });
          store.createIndex("name", "name");
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
        req.onblocked = () => reject(new Error("ほかのタブが保存領域を使用中です"));
      });
      await new Promise((resolve, reject) => {
        const req = this.db.transaction("images").objectStore("images").index("name").openKeyCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor) { resolve(); return; }
          this.items.set(cursor.primaryKey, { id: cursor.primaryKey, name: cursor.key });
          cursor.continue();
        };
        req.onerror = () => reject(req.error);
      });
    } catch {
      this.db = null;
      this.lastError = "ブラウザ保存が使えません。変更したディスクは .img で保存してください";
    }
  }

  async select(id) {
    if (this.pending) await this.pending;
    if (!id) { this.current = null; return null; }
    let item = this.items.get(id);
    if (!item) throw new Error("ディスクが見つかりません");
    if (!item.image && this.db) {
      const saved = await new Promise((resolve, reject) => {
        const req = this.db.transaction("images").objectStore("images").get(id);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      if (saved) item = saved;
    }
    if (!item.image && id === this.system.id) item = { ...this.system, image: systemDisk() };
    if (!(item.image instanceof Uint8Array) || item.image.length !== DISK_SIZE)
      throw new Error("保存されたディスクのサイズが正しくありません");
    this.current = item;
    this.items.set(id, item);
    return item.image;
  }

  create(name, image) {
    if (!(image instanceof Uint8Array) || image.length !== DISK_SIZE)
      throw new Error(".img は 737280 バイトのファイルを選択してください");
    let suffix = 2, title = name;
    const names = new Set([...this.items.values()].map(item => item.name));
    while (names.has(title)) title = name + " (" + suffix++ + ")";
    const id = Date.now() + "-" + Math.random().toString(36).slice(2);
    this.current = { id, name: title, image, revision: 0 };
    this.items.set(id, this.current);
    this.dirty();
  }

  dirty() {
    const item = this.current;
    if (!item) return;
    item.unsaved = true;
    if (!this.db || item.failed || this.pending) { this.onChange(); return; }
    this.pending = this.flush(item).catch(error => {
      item.failed = true;
      item.unsaved = true;
      this.lastError = error.message + "。.img を保存してください";
    }).finally(() => {
      this.pending = null;
      this.onChange();
    });
    this.onChange();
  }

  async flush(item) {
    while (item.unsaved) {
      item.unsaved = false;
      await this.updateRecord(item, store => store.put({
        name: item.name, image: item.image, id: item.id, revision: item.revision + 1
      }));
      item.revision++;
    }
  }

  get canDelete() {
    return !!this.current && this.current.id !== this.system.id && !this.pending;
  }

  async renameCurrent(id, name) {
    const item = this.current;
    if (!item || item.id !== id || this.pending) throw new Error("このディスクの名前は変更できません");
    name = name.trim();
    if (!name) throw new Error("ディスク名を入力してください");
    if (name === item.name) return;
    const duplicate = "同じ名前のディスクがあります。別の名前を入力してください";
    if ([...this.items.values()].some(other => other.name === name)) throw new Error(duplicate);
    if (this.db) {
      await this.editRecord(item, (store, abort) => {
        // ダイアログを開いた後に別タブで付いた名前も確認する。
        const check = store.index("name").getKey(name);
        check.onsuccess = () => {
          if (check.result !== undefined) abort(duplicate);
          else store.put({ id, name, image: item.image, revision: item.revision + 1 });
        };
      });
      item.revision++;
    }
    item.name = name;
  }

  async deleteCurrent(id) {
    if (!this.canDelete || this.current.id !== id) throw new Error("このディスクは削除できません");
    if (this.db) await this.editRecord(this.current, store => store.delete(id));
    this.items.delete(id);
    this.current = null;
  }

  async editRecord(item, change) {
    this.pending = this.updateRecord(item, change);
    try { await this.pending; }
    finally { this.pending = null; }
  }

  // 保存・名前変更・削除は、別タブによる更新の確認と同じトランザクションで行う。
  updateRecord(item, change) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction("images", "readwrite");
      const store = tx.objectStore("images");
      const req = store.get(item.id);
      let message = "ディスクを更新できませんでした";
      const abort = reason => {
        message = reason;
        tx.abort();
      };
      req.onsuccess = () => {
        if ((req.result?.revision ?? 0) !== item.revision) abort("他のタブの更新を検出しました");
        else change(store, abort);
      };
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(new Error(message));
    });
  }
}

// フロッピーとは別の保存領域。CMOS と両 ROM は 1 回のトランザクションで確定する。
class FirmwareStore {
  constructor(flash) {
    this.flash = flash;
    this.revision = 0;
    this.db = this.pending = null;
    this.error = "";
    this.dirty = false;
    this.onChange = () => {};
    flash.onChange = () => this.save();
  }
  async open() {
    try {
      this.db = await new Promise((resolve, reject) => {
        const req = indexedDB.open("vm8-firmware", 1);
        req.onupgradeneeded = () => req.result.createObjectStore("chip");
        req.onsuccess = () => resolve(req.result);
        req.onerror = req.onblocked = () => reject(new Error());
      });
      const state = await new Promise((resolve, reject) => {
        const req = this.db.transaction("chip").objectStore("chip").get("bios");
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      if (state) {
        this.flash.load(state);
        this.revision = state.revision;
      }
    } catch {
      this.error = "BIOS の保存領域を利用できません。変更はこのタブのみ有効です";
      this.db?.close();
      this.db = null;
    }
  }
  save() {
    this.dirty = true;
    if (this.db && !this.pending && !this.error) {
      this.pending = this.flush().catch(error => {
        this.dirty = true;
        this.error = error.message + "。未保存の BIOS は .bin で退避してください";
      }).finally(() => {
        this.pending = null;
        this.onChange();
      });
    }
    this.onChange();
  }
  async flush() {
    while (this.dirty) {
      this.dirty = false;
      const next = { ...this.flash.snapshot(), revision: this.revision + 1 };
      await new Promise((resolve, reject) => {
        const tx = this.db.transaction("chip", "readwrite");
        const store = tx.objectStore("chip");
        const read = store.get("bios");
        let conflict = false;
        read.onsuccess = () => {
          if ((read.result?.revision ?? 0) !== this.revision) {
            conflict = true;
            tx.abort();
          } else store.put(next, "bios");
        };
        tx.oncomplete = () => { this.revision = next.revision; resolve(); };
        tx.onabort = () => reject(new Error(conflict ? "他のタブが BIOS を更新しました" : "BIOS を保存できませんでした"));
      });
    }
  }
}
