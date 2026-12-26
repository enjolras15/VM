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
      await new Promise((resolve, reject) => {
        const tx = this.db.transaction("images", "readwrite");
        const store = tx.objectStore("images");
        const req = store.get(item.id);
        let conflict = false;
        req.onsuccess = () => {
          if ((req.result?.revision ?? 0) !== item.revision) {
            conflict = true;
            tx.abort();
            return;
          }
          store.put({ name: item.name, image: item.image, id: item.id, revision: item.revision + 1 });
        };
        tx.oncomplete = () => { item.revision++; resolve(); };
        tx.onabort = () => reject(new Error(conflict ? "他のタブの更新を検出しました" : "保存できませんでした"));
      });
    }
  }
}
