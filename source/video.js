"use strict";

// VM-8 の文字 ROM。5×7 ドットを 8×16 セルに収める。ビット 4 が左端。
const FONT_ROWS = [
  "00000000000000","04040404040004","0A0A0A00000000","0A0A1F0A1F0A0A",
  "040F140E051E04","19190204081313","0C12140815120D","04040400000000",
  "02040808080402","08040202020408","0004150E150400","0004041F040400",
  "00000000040408","0000001F000000","00000000000C0C","01010204081010",
  "0E11131519110E","040C040404040E","0E11010204081F","1E01010E01011E",
  "02060A121F0202","1F10101E01011E","0608101E11110E","1F010204080808",
  "0E11110E11110E","0E11110F01020C","00040400040400","00040400040408",
  "02040810080402","00001F001F0000","08040201020408","0E110102040004",
  "0E11171517100E","0E11111F111111","1E11111E11111E","0F10101010100F",
  "1C12111111121C","1F10101E10101F","1F10101E101010","0F10101711110F",
  "1111111F111111","0E04040404040E","0702020202120C","11121418141211",
  "1010101010101F","111B1515111111","11191513111111","0E11111111110E",
  "1E11111E101010","0E11111115120D","1E11111E141211","0F10100E01011E",
  "1F040404040404","1111111111110E","11111111110A04","1111111515150A",
  "11110A040A1111","11110A04040404","1F01020408101F","0E08080808080E",
  "10100804020101","0E02020202020E","040A1100000000","0000000000001F",
  "08040200000000","00000E010F110F","10101E1111111E","00000F1010100F",
  "01010F1111110F","00000E111F100F","0608081E080808","000F11110F010E",
  "10101E11111111","04000C0404040E","0200060202120C","10101214181412",
  "0C04040404040E","00001A15151515","00001E11111111","00000E1111110E",
  "001E11111E1010","000F11110F0101","00001619101010","00000F100E011E",
  "08081E08080906","0000111111130D","00001111110A04","0000111115150A",
  "0000110A040A11","001111110F010E","00001F0204081F","02040408040402",
  "04040404040404","08040402040408","00000915020000",
];

const GLYPHS = Array.from({ length: 256 }, (_, code) => {
  const bytes = new Uint8Array(16);
  if (code < 32) return bytes;
  for (let y = 0; y < 16; y++) {
    const row = (y - 1) >> 1;
    const pattern = FONT_ROWS[code - 32] || FONT_ROWS[31];
    if (row >= 0 && row < 7) bytes[y] = parseInt(pattern.slice(row * 2, row * 2 + 2), 16) << 2;
    if (code === 176) bytes[y] = (y & 1) ? 0x22 : 0x88;
    if (code === 177) bytes[y] = (y & 1) ? 0x55 : 0xAA;
    if (code === 178) bytes[y] = (y & 1) ? 0xDD : 0x77;
    if (code === 179) bytes[y] = 0x18;
    if (code === 196) bytes[y] = y === 7 || y === 8 ? 255 : 0;
    if (code === 219) bytes[y] = 255;
    if (code === 220) bytes[y] = y >= 8 ? 255 : 0;
    if (code === 221) bytes[y] = 0xF0;
    if (code === 222) bytes[y] = 0x0F;
    if (code === 223) bytes[y] = y < 8 ? 255 : 0;
  }
  return bytes;
});

class VideoChip {
  constructor(canvas, machine) {
    this.vm = machine;
    canvas.width = 640;
    canvas.height = 400;
    this.ctx = canvas.getContext("2d", { alpha: false });
    this.frame = this.ctx.createImageData(640, 400);
    this.pixels = new Uint32Array(this.frame.data.buffer);
    this.colors = new Uint32Array(16);
    this.saved = new Uint8Array(VRAM_SIZE);
    this.clear();
  }
  clear() {
    this.ctx.fillStyle = "#080D10";
    this.ctx.fillRect(0, 0, 640, 400);
    this.lastMode = -1;
  }

  render() {
    const m = this.vm.mem;
    const mode = m[0xC004];
    if (this.lastMode !== mode) this.ctx.canvas.classList.toggle("bitmap", !!(mode & 1));
    const bg = m[0xC003] & 15;
    const cursor = !(mode & 2) && m[0xC000] < 80 && m[0xC001] < 25 &&
      Math.floor(this.vm.time / 500000) % 2 === 0 ? (m[0xC000] + m[0xC001] * 80) * 2 : -1;
    let redraw = this.lastMode !== mode || this.lastBg !== bg;
    this.lastMode = mode;
    this.lastBg = bg;
    for (let i = 0; i < 16; i++) {
      const rgb = wordAt(m, 0xC080 + i * 2);
      const color = (0xFF000000 | ((rgb & 15) * 17 << 16) |
        (((rgb >> 4) & 15) * 17 << 8) | ((rgb >> 8) & 15) * 17) >>> 0;
      if (this.colors[i] !== color) redraw = true;
      this.colors[i] = color;
    }
    if (mode & 1) {
      this.bitmap();
      redraw = true;
    } else {
      let changed = false;
      for (let i = 0; i < VRAM_SIZE; i += 2) {
        const ch = m[VRAM_BASE + i], attr = m[VRAM_BASE + i + 1];
        if (!redraw && ch === this.saved[i] && attr === this.saved[i + 1] &&
            (cursor === this.lastCursor || (i !== cursor && i !== this.lastCursor))) continue;
        this.saved[i] = ch;
        this.saved[i + 1] = attr;
        changed = true;
        const glyph = GLYPHS[ch];
        const fgColor = this.colors[attr & 15];
        const bgColor = this.colors[mode & 4 ? attr >> 4 : bg];
        let p = Math.floor(i / 160) * 640 * 16 + (i % 160) * 4;
        for (let y = 0; y < 16; y++, p += 640) {
          const underline = i === cursor && (y === 13 || y === 14);
          const bits = ch < 128 ? glyph[y] | ((glyph[y] >> 1) & ~(glyph[y] << 1)) : glyph[y];
          for (let x = 0; x < 8; x++) {
            this.pixels[p + x] = underline ? this.colors[15] : (bits & (128 >> x)) ? fgColor : bgColor;
          }
        }
      }
      this.lastCursor = cursor;
      redraw = changed;
    }
    if (redraw) this.ctx.putImageData(this.frame, 0, 0);
  }

  bitmap() {
    // 160×200 の横長画素。左が上位ニブル。640×400 に整数倍で展開する。
    const pixels = this.pixels;
    for (let y = 0; y < 200; y++) {
      let p = y * 1280;
      for (let x = 0; x < 80; x++) {
        const pair = this.vm.graphics[y * 80 + x];
        const a = this.colors[pair >> 4], b = this.colors[pair & 15];
        pixels[p++] = a; pixels[p++] = a; pixels[p++] = a; pixels[p++] = a;
        pixels[p++] = b; pixels[p++] = b; pixels[p++] = b; pixels[p++] = b;
      }
      pixels.copyWithin(p, p - 640, p);
    }
  }
}
