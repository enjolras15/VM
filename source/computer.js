"use strict";

class Computer {
  constructor(rom) {
    this.mem = new Uint8Array(MEM_SIZE);
    this.flash = new Firmware(this.mem, rom);
    this.graphics = new Uint8Array(16384);
    this.cpu = new CPU(this.mem, this);
    this.disk = new Floppy(this.mem);
    this.nic = new NIC(this.mem);
    this.sound = new SoundChip(this.mem);
    this.mhz = 1;
    this.reset();
  }

  reset(cold = false, entry = ROM_BASE, diskFirst = false) {
    const m = this.mem;
    if (cold) {
      m.fill(0, 0, ROM_BASE);
      this.graphics.fill(0);
    }
    m.fill(0, MMIO_BASE, MMIO_END + 1);
    this.textWindow = null;
    m[0xC002] = 15;
    m[0xC022] = 1;
    // 16 個の 12bit RGB レジスタ。初期値は従来の VGA 風パレット。
    const colors = [0x000, 0x00A, 0x0A0, 0x0AA, 0xA00, 0xA0A, 0xA50, 0xAAA,
      0x555, 0x55F, 0x5F5, 0x5FF, 0xF55, 0xF5F, 0xFF5, 0xFFF];
    colors.forEach((rgb, i) => {
      m[0xC080 + i * 2] = rgb & 255;
      m[0xC081 + i * 2] = rgb >> 8;
    });
    this.disk.reset();
    this.flash.reset(diskFirst);
    this.nic.blocked = !!(this.flash.options & 4);
    if (this.nic.blocked) this.nic.enabled = false;
    this.nic.reset();
    this.sound.reset();
    this.keys = [];
    this.timer = this.time = this.videoPhase = this.debt = 0;
    this.cpu.reset(entry);
  }

  // 通常ロードは毎回先頭から。実験用の差し替えだけが実行中の PC / I/O を維持する。
  load(program, mode = "cold") {
    const { bytes, start } = program;
    if (!bytes.length) throw new Error("ロードするデータがありません");
    if (!canTransfer(start, bytes.length)) throw new Error("ROM・I/O・バンク窓に重なるプログラムです");
    if (mode !== "patch") this.reset(mode === "cold", start);
    this.mem.set(bytes, start);
  }

  // peek はデバッガ用。キーを消費せず、タイマーのラッチも変更しない。
  peek(addr) {
    const m = this.mem;
    if (addr >= 0x9000 && addr < 0xA000)
      return this.graphics[(m[0xC005] << 12) | (addr & 4095)];
    if (addr === 0xC020 || addr === 0xC024) return this.keys[0] ?? 0;
    if (addr === 0xC033) return this.timer & 255;
    if (addr === 0xC034) return (this.timer >> 8) & 255;
    return m[addr];
  }
  read(addr) {
    if (addr === 0xC020) {
      const key = this.keys.shift() ?? 0;
      this.updateKeyboard();
      return key;
    }
    if (addr === 0xC033) this.mem[0xC034] = (this.timer >> 8) & 255;
    if (addr === 0xC034) return this.mem[addr];
    return this.peek(addr);
  }

  updateKeyboard() {
    const m = this.mem;
    m[0xC021] = (m[0xC021] & 2) | Number(this.keys.length > 0) | (this.keys.includes(27) ? 4 : 0);
    if (this.keys.length) m[0xC040] |= IRQ.KEY;
    else m[0xC040] &= ~IRQ.KEY;
  }
  key(code) {
    if (!(this.mem[0xC022] & 1)) return false;
    if (this.keys.length >= 32) {
      this.mem[0xC021] |= 2;
      if (code !== 27) return false;
      this.keys.pop(); // Break は満杯のときも最後の入力より優先する
    }
    this.keys.push(code & 255);
    this.updateKeyboard();
    return true;
  }
  joystick(bits) { this.mem[0xC023] = bits & 63; }

  write(addr, value) {
    const m = this.mem;
    if (addr >= ROM_BASE) return;
    if (addr >= 0x9000 && addr < 0xA000) {
      this.graphics[(m[0xC005] << 12) | (addr & 4095)] = value;
      return;
    }
    if (addr < MMIO_BASE || addr > MMIO_END) { m[addr] = value; return; }
    if (addr >= 0xC0A0 && addr <= 0xC0A8) return this.flash.write(addr, value);
    switch (addr) {
      case 0xC004: {
        m[addr] = value;
        // モード書き込み時に文字列をラッチ。表示フレームと独立して行数を読み出せる。
        this.textWindow = (value & 9) === 8 ? utf8Layout(m) : null;
        const max = this.textWindow?.maxScroll ?? 0;
        m[0xC00A] = max & 255;
        m[0xC00B] = max >> 8;
        break;
      }
      case 0xC00A: case 0xC00B: break;
      case 0xC005: m[addr] = value & 3; break;
      case 0xC010: this.nic.command(value); break;
      case 0xC022:
        m[addr] = value & 1;
        if (value & 2) { this.keys.length = 0; m[0xC021] = 0; }
        this.updateKeyboard();
        break;
      case 0xC032:
        m[addr] = value & 3;
        this.timer = (value & 1) ? wordAt(m, 0xC030) || 65536 : 0;
        m[0xC040] &= ~IRQ.TIMER;
        break;
      case 0xC040:
        m[addr] &= ~value;
        this.updateKeyboard();
        break;
      case 0xC050: this.disk.command(value); break;
      case 0xC058: m[addr] = 0; break;
      case 0xC011: case 0xC017: case 0xC01A: case 0xC01B: case 0xC01C: case 0xC01D:
      case 0xC079: case 0xC07A: case 0xC07B: case 0xC07C: case 0xC07D:
      case 0xC020: case 0xC021: case 0xC023:
      case 0xC024: case 0xC033: case 0xC034: case 0xC051: case 0xC056: case 0xC057:
        break; // read-only
      default: m[addr] = value;
    }
  }

  // CPU だけを倍率変更し、周辺回路の時刻は μs 基準に保つ。
  tick(cycles) {
    const us = cycles / this.mhz;
    const m = this.mem;
    this.time += us;
    if (this.timer) {
      this.timer -= us;
      if (this.timer <= 0) {
        m[0xC040] |= IRQ.TIMER;
        if (m[0xC032] & 2) {
          const period = wordAt(m, 0xC030) || 65536;
          this.timer = period + (this.timer % period);
        } else {
          m[0xC032] &= ~1;
          this.timer = 0;
        }
      }
    }
    this.videoPhase += us * 60;
    if (this.videoPhase >= 1000000) {
      this.videoPhase %= 1000000;
      m[0xC040] |= IRQ.VIDEO;
    }
    if (this.disk.busy || this.disk.motor) this.disk.tick(us);
    if (this.flash.job) this.flash.tick(us);
    this.sound.tick(us);
  }

  step(maxIdle = 1) {
    const cpu = this.cpu;
    let cost = cpu.step();
    if (cpu.waiting && !cost) {
      const next = Math.min(this.timer || Infinity, this.disk.job?.remaining ?? Infinity,
        (1000000 - this.videoPhase) / 60);
      cost = Math.min(maxIdle, Math.ceil(next * this.mhz));
      cpu.cycles += cost;
    }
    if (cost) this.tick(cost);
    return cost;
  }

  // 命令は途中で分割せず、超過クロックは次フレームの予算から引く。
  run(cycles, breakpoint = -1, skipFirst = false, until = null) {
    let remaining = cycles - this.debt;
    this.debt = 0;
    while (remaining > 0 && !this.cpu.halted) {
      if (!skipFirst && this.cpu.PC === breakpoint && !this.cpu.waiting) return "break";
      if (until && this.cpu.PC === until.pc && this.cpu.SP === until.sp && !this.cpu.waiting) return "return";
      skipFirst = false;
      remaining -= this.step(remaining);
    }
    // HLT は CPU のみを止める。最後に発行した DMA や音源は動作を続ける。
    if (remaining > 0) this.tick(remaining);
    this.debt = Math.max(0, -remaining);
    return this.cpu.halted ? "halt" : "run";
  }
}
