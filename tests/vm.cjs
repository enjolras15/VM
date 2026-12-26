"use strict";

// Load the same classic scripts, in the same order, as a browser opening index.html.
const fs = require("node:fs");
const path = require("node:path");
const files = ["machine", "assembler", "devices", "computer", "bios", "dos", "basic", "disk", "video", "demos"];
const api = ["CPU", "ISA", "OP", "Computer", "IRQ", "SoundChip", "DISK_SIZE", "STATUS",
  "hex", "assemble", "assembleProgram", "disassemble", "makeROM", "BIOS_SOURCE", "wordAt",
  "DOS_SOURCE", "systemDisk", "bootDisk", "SLOT_SIZE", "FILE_BASE", "DEMOS", "VideoChip"];
const code = files.map(name => fs.readFileSync(path.join(__dirname, "../source", name + ".js"), "utf8"));
module.exports = new Function(code.join("\n") + "\nreturn {" + api.join(",") + "};")();
module.exports.files = files;

module.exports.screen = vm => Array.from({ length: 25 }, (_, y) => {
  let row = "";
  for (let x = 0; x < 80; x++) row += String.fromCharCode(vm.mem[0x8000 + y * 160 + x * 2] || 32);
  return row.trimEnd();
}).join("\n").trimEnd();
