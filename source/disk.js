"use strict";

// 720 KiB のフラットイメージ。BIOS は LBA 0 を $CA00 に読み込んで実行する。
// アプリ専用ディスクも同じ経路で起動できる。
const FILE_BASE = 0x5000;
const SLOT_SECTORS = 22;
const SLOT_SIZE = SLOT_SECTORS * SECTOR_SIZE;
const DIRECTORY_LBA = 30;
const DATA_LBA = 32;

function bootDisk(program, system = false) {
  const { start, bytes } = program;
  const sectors = Math.ceil(bytes.length / SECTOR_SIZE);
  if (!sectors || start + sectors * SECTOR_SIZE > 0x8000 || (system && sectors >= DIRECTORY_LBA))
    throw new Error("起動用プログラムはセクタ単位で $0000〜$7FFF に収めてください");
  const loader = assemble(`
    ${BIOS_API}
    ORG $CA00
    LDX ${start}
    STX $C054
    LDX 1
next:
    CALL read
    JNZ error
    LDA $C055
    ADDI 2
    STA $C055
    INX
    CPX ${sectors + 1}
    JNZ next
    CALL cls
    LDX 0
    LDI 0
    JMP ${start}
error:
    LDX message
    CALL puts
    HLT
message: DB "DISK READ ERROR",13,0
  `);
  if (loader.length > 506) throw new Error("ブートセクタの容量を超えています");
  const image = new Uint8Array(DISK_SIZE);
  image.set(loader);
  if (system) image.set([86, 56, 70, 83], 506); // V8FS
  image.set([0x55, 0xAA], 510);
  image.set(bytes, SECTOR_SIZE);
  return image;
}

// 初期配布イメージの作成専用。運転中のファイル操作は DOS が行う。
function systemDisk() {
  const image = bootDisk(assembleProgram(DOS_SOURCE), true);
  function file(index, name, content, executable = false) {
    const bytes = typeof content === "string" ? new TextEncoder().encode(content.replaceAll("\n", "\r")) : content;
    if (name.length > 12 || bytes.length > SLOT_SIZE) throw new Error("不正なシステムファイル " + name);
    const entry = DIRECTORY_LBA * SECTOR_SIZE + index * 16;
    image.set(new TextEncoder().encode(name), entry);
    image.set([bytes.length & 255, bytes.length >> 8, +executable], entry + 12);
    image.set(bytes, DATA_LBA * SECTOR_SIZE + index * SLOT_SIZE);
  }
  file(0, "README.TXT", `VM-8 SYSTEM DISK   /   V8FS 1.0
  RUN HELLO.BAS    Try a BASIC program
  RUN SQUARES.BAS  Count with GOSUB
  RUN RAINBOW.BAS  Write directly to text VRAM
  EXEC BARS.BIN    Run a machine-code program
  BASIC            Open the interpreter
  HELP             Show command list
`);
  file(1, "HELLO.BAS", `10 PRINT "HELLO FROM DRIVE A"
20 LET A=1
30 PRINT A*10
40 A=A+1
50 IF A<6 THEN 30
60 END
`);
  file(2, "SQUARES.BAS", `10 INPUT N
20 LET I=1
30 GOSUB 100
40 I=I+1
50 IF I<=N THEN 30
60 END
100 PRINT I*I
110 RETURN
`);
  file(3, "BARS.BIN", assemble(`
    ${BIOS_API}
    ORG $5000
    LDX 0
loop:
    TXA
    ANDI 15
    STA $C002
    LDI 219
    CALL putc
    INX
    CPX 64
    JNZ loop
    CALL cr
    RET
  `), true);
  file(4, "RAINBOW.BAS", `10 CLS
20 PRINT "DIRECT VIDEO MEMORY"
30 FOR I=0 TO 158 STEP 2
40 POKE 34688+I,219
50 POKE 34689+I,I/2
60 NEXT I
70 END
`);
  return image;
}
