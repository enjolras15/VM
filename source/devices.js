"use strict";

const SECTOR_SIZE = 512;
const SECTORS = 1440;
const DISK_SIZE = SECTORS * SECTOR_SIZE;
const STATUS = Object.freeze({ IDLE: 0, DONE: 1, ERROR: 2, BUSY: 3 });
const IRQ = Object.freeze({ KEY: 1, TIMER: 2, DISK: 4, NIC: 8, VIDEO: 16 });
const wordAt = (m, a) => m[a] | (m[a + 1] << 8);

// DMA は連続する RAM またはテキスト VRAM に限定。バンク窓・MMIO・ROM には届かない。
function canTransfer(addr, size) {
  const end = addr + size;
  return end <= 0x9000 || (addr >= 0xA000 && end <= 0xC000) || (addr >= 0xC100 && end <= ROM_BASE);
}

class Floppy {
  constructor(mem) {
    this.mem = mem;
    this.image = null;
    this.onWrite = () => {};
    this.reset();
  }

  get busy() { return !!this.job; }
  reset() {
    this.job = null;
    this.track = 0;
    this.motor = 0;
    this.mem.fill(0, 0xC050, 0xC058);
    this.mem[0xC040] &= ~IRQ.DISK;
    this.mem[0xC056] = this.image ? 1 | (this.protected << 1) : 0;
  }
  mount(image, writeProtected = false) {
    if (this.busy) throw new Error("ディスクアクセス中です");
    if (image !== null && (!(image instanceof Uint8Array) || image.length !== DISK_SIZE))
      throw new Error("720 KiB（737280 バイト）の .img を指定してください");
    this.image = image;
    this.protected = writeProtected;
    this.reset();
    this.mem[0xC058] = 1;
  }
  finish(error) {
    this.job = null;
    this.mem[0xC051] = error ? STATUS.ERROR : STATUS.DONE;
    this.mem[0xC057] = error;
    this.mem[0xC040] |= IRQ.DISK;
  }
  command(cmd) {
    if (cmd === 0) { this.reset(); return; }
    if (this.busy) return;
    const m = this.mem;
    m[0xC040] &= ~IRQ.DISK;
    m[0xC050] = cmd;
    const lba = wordAt(m, 0xC052), addr = wordAt(m, 0xC054);
    if (!this.image) return this.finish(1);
    if (lba >= SECTORS) return this.finish(2);
    if (!canTransfer(addr, SECTOR_SIZE)) return this.finish(3);
    if (cmd === 2 && this.protected) return this.finish(4);
    if (cmd !== 1 && cmd !== 2) return this.finish(5);

    // 2 面 × 9 セクタ。停止中はスピンアップ、シーク距離に応じて待機。
    const track = Math.floor(lba / 18);
    const delay = (this.motor ? 0 : 150000) + 3000 * Math.abs(track - this.track) + 22000;
    this.job = { cmd, lba, addr, track, remaining: delay };
    m[0xC051] = STATUS.BUSY;
    m[0xC057] = 0;
  }
  tick(us) {
    if (!this.job) {
      this.motor = Math.max(0, this.motor - us);
      return;
    }
    this.job.remaining -= us;
    if (this.job.remaining > 0) return;
    const { cmd, lba, addr, track } = this.job;
    const offset = lba * SECTOR_SIZE;
    this.track = track;
    this.motor = 2000000;
    if (cmd === 1) this.mem.set(this.image.subarray(offset, offset + SECTOR_SIZE), addr);
    else this.image.set(this.mem.subarray(addr, addr + SECTOR_SIZE), offset);
    this.finish(0);
    if (cmd === 2) this.onWrite(lba);
  }
}

class NIC {
  constructor(mem) {
    this.mem = mem;
    this.enabled = false; // ディスク内コードから勝手に通信しない
    this.log = () => {};
    this.reset();
  }
  reset() {
    this.request?.abort();
    this.request = null;
    this.mem[0xC011] = STATUS.IDLE;
    this.mem[0xC017] = 0;
    this.mem[0xC040] &= ~IRQ.NIC;
  }
  async command(cmd) {
    this.reset();
    const m = this.mem;
    m[0xC010] = cmd;
    if (cmd === 0) return;
    const control = this.request = new AbortController();
    const timeout = setTimeout(() => control.abort(), 10000);
    m[0xC011] = STATUS.BUSY;
    try {
      if (cmd !== 1 || !this.enabled) throw new Error("NIC がオフ、または不明なコマンドです");
      const tx = wordAt(m, 0xC012), size = m[0xC014], rx = wordAt(m, 0xC015);
      if (!canTransfer(tx, size) || !canTransfer(rx, 256)) throw new Error("不正な DMA 範囲です");
      let name = "";
      for (let i = 0; i < size && m[tx + i]; i++) name += String.fromCharCode(m[tx + i]);
      const url = new URL(name);
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
        throw new Error("HTTP(S) URL を指定してください");
      const response = await fetch(url, {
        signal: control.signal, credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
      });
      if (!response.ok) throw new Error("HTTP " + response.status);
      const reader = response.body?.getReader();
      const data = new Uint8Array(256);
      let n = 0;
      if (reader) {
        while (n < 255) {
          const { done, value } = await reader.read();
          if (done) break;
          const piece = value.subarray(0, 255 - n);
          data.set(piece, n);
          n += piece.length;
        }
        reader.cancel().catch(() => {});
      }
      if (this.request !== control) return;
      m.set(data.subarray(0, n + 1), rx);
      m[0xC017] = n;
      m[0xC011] = STATUS.DONE;
      this.log("NIC  " + n + " bytes");
    } catch (error) {
      if (this.request !== control) return;
      m[0xC011] = STATUS.ERROR;
      this.log("NIC  " + error.message);
    } finally {
      clearTimeout(timeout);
      if (this.request === control) {
        this.request = null;
        m[0xC040] |= IRQ.NIC;
      }
    }
  }
}

// 矩形波 3 チャンネルと 15bit シフトレジスタのノイズ。時間軸は CPU と共有。
class SoundChip {
  constructor(mem) {
    this.mem = mem;
    this.rate = 48000;
    this.samples = new Float32Array(8192);
    this.reset();
  }
  reset() {
    this.phase = [0, 0, 0, 0];
    this.lfsr = 0x7FFF;
    this.fraction = this.count = 0;
  }
  tick(us) {
    this.fraction += us * this.rate;
    while (this.fraction >= 1000000) {
      this.fraction -= 1000000;
      let level = 0;
      for (let channel = 0; channel < 4; channel++) {
        const addr = 0xC060 + channel * 3;
        const hz = wordAt(this.mem, addr);
        if (!hz) continue;
        this.phase[channel] += hz / this.rate;
        while (this.phase[channel] >= 1) {
          this.phase[channel]--;
          if (channel === 3)
            this.lfsr = (this.lfsr >> 1) | (((this.lfsr ^ (this.lfsr >> 1)) & 1) << 14);
        }
        const bit = channel === 3 ? this.lfsr & 1 : this.phase[channel] < 0.5;
        level += (bit ? 1 : -1) * (this.mem[addr + 2] & 15);
      }
      if (this.count < this.samples.length) this.samples[this.count++] = level / 120;
    }
  }
}
