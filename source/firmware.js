"use strict";

const ROM_SIZE = MEM_SIZE - ROM_BASE;
const FLASH_PAGE = 256;
const FLASH_ERRORS = ["", "書き込み保護中", "解除手順が必要です", "ページ範囲外",
  "DMA 範囲外", "消去が必要です", "照合不一致", "不明な命令"];

// A/B は別々の NOR フラッシュ。工場出荷イメージと保護スイッチは CPU から操作できない。
class Firmware {
  #factory;
  #sequence = 0;
  #protected = true;

  constructor(mem, rom) {
    this.check(rom);
    this.mem = mem;
    this.#factory = rom.slice();
    this.images = [rom.slice(), rom.slice()];
    this.bank = 0;
    this.options = 0; // CMOS: bit 0 ROM 優先、1 高速 POST、2 NIC 無効
    this.onChange = () => {};
    this.onEvent = () => {};
    this.reset();
  }
  check(image) {
    if (!(image instanceof Uint8Array) || image.length !== ROM_SIZE)
      throw new Error("BIOS は 8 KiB（8192 バイト）の .bin を指定してください");
  }
  isStock(bank) { return this.images[bank].every((v, i) => v === this.#factory[i]); }
  get protected() { return this.#protected; }
  set protected(value) {
    this.#protected = !!value;
    this.#sequence = 0;
    if (value && this.job && this.job.cmd !== 3) this.finish(1);
    this.sync();
  }
  sync() {
    this.mem[0xC0A2] = +this.#protected | (this.bank << 1);
    this.mem[0xC0A8] = this.diskFirst ? this.options & ~1 : this.options;
  }
  snapshot() { return { bank: this.bank, options: this.options, images: this.images.map(a => a.slice()) }; }
  load(state) {
    if (!Array.isArray(state.images) || state.images.length !== 2) throw new Error("BIOS 保存領域が不正です");
    this.check(state.images[0]);
    this.check(state.images[1]);
    this.checkSettings(state.bank, state.options);
    this.images = state.images.map(a => a.slice());
    this.bank = state.bank;
    this.options = state.options;
    this.protected = true;
    this.reset();
  }
  checkSettings(bank, options) {
    if (![0, 1].includes(bank) || !Number.isInteger(options) || options < 0 || options > 7)
      throw new Error("CMOS の値が不正です");
  }
  configure(bank, options) {
    this.checkSettings(bank, options);
    this.idle();
    this.bank = bank;
    this.options = options;
    this.protected = true;
    this.reset();
    this.onChange();
  }
  idle() {
    if (this.job) throw new Error("フラッシュの処理中です");
  }
  program(image) {
    this.idle();
    if (this.protected) throw new Error(FLASH_ERRORS[1]);
    this.check(image);
    this.images[this.bank] = image.slice();
    this.protected = true;
    this.reset();
    this.onChange();
  }
  recover(bank) {
    this.checkSettings(bank, 0);
    this.job = null;
    this.images[bank] = this.#factory.slice();
    this.configure(bank, 0);
  }

  reset(diskFirst = false) {
    this.diskFirst = diskFirst;
    this.job = null;
    this.#sequence = 0;
    this.mem.set(this.images[this.bank], ROM_BASE);
    this.mem.fill(0, 0xC0A0, 0xC0A9);
    this.sync();
  }
  finish(error) {
    this.job = null;
    this.mem[0xC0A1] = error ? STATUS.ERROR : STATUS.DONE;
    this.mem[0xC0A3] = error;
    this.onEvent(error);
  }
  write(addr, value) {
    const m = this.mem;
    if (addr === 0xC0A7) {
      if (!this.job && !this.protected)
        this.#sequence = value === 0x55 ? 1 : value === 0xAA && this.#sequence === 1 ? 2 : 0;
      return;
    }
    if (addr !== 0xC0A0) {
      if (addr >= 0xC0A4 && addr <= 0xC0A6) m[addr] = value;
      return;
    }
    if (!value) { this.reset(); return; }
    if (this.job) return;
    const armed = this.#sequence === 2;
    this.#sequence = 0;
    m[0xC0A0] = value;
    m[0xC0A3] = 0;
    if (value > 3) return this.finish(7);
    if (value !== 3 && this.protected) return this.finish(1);
    if (value !== 3 && !armed) return this.finish(2);
    const offset = m[0xC0A6] * FLASH_PAGE;
    if (offset >= ROM_SIZE) return this.finish(3);
    const src = wordAt(m, 0xC0A4);
    if (value !== 1 && !canTransfer(src, FLASH_PAGE)) return this.finish(4);
    this.job = { cmd: value, offset, bytes: m.slice(src, src + FLASH_PAGE), remaining: [0, 18000, 3000, 500][value] };
    m[0xC0A1] = STATUS.BUSY;
  }
  tick(us) {
    if (!this.job || (this.job.remaining -= us) > 0) return;
    const { cmd, offset, bytes } = this.job;
    const page = this.images[this.bank].subarray(offset, offset + FLASH_PAGE);
    if (cmd === 3) return this.finish(page.every((v, i) => v === bytes[i]) ? 0 : 6);
    if (cmd === 1) page.fill(255);
    else {
      if (bytes.some((v, i) => (v & page[i]) !== v)) return this.finish(5);
      page.set(bytes);
    }
    this.mem.set(page, ROM_BASE + offset);
    this.finish(0);
    this.onChange();
  }
}

// エディタで ORG $E000 から組んだファームウェアを 8 KiB に整形する。
function romImage(program) {
  if (program.start !== ROM_BASE || !program.bytes.length || program.bytes.length > ROM_SIZE)
    throw new Error("BIOS は ORG $E000 から始まる 1〜8192 バイトのコードにしてください");
  const image = new Uint8Array(ROM_SIZE);
  image.set(program.bytes);
  return image;
}
