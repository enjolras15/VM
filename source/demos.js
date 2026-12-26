"use strict";

// 風景の原画をサンプル内の DB データに変換する。展開・描画・水面の色送りは VM が行う。
function landscapeData() {
  const pixels = new Uint8Array(160 * 200);
  let seed = 251;
  function rand(n) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 8) % n;
  }
  function span(y, from, to, color) {
    pixels.fill(color, y * 160 + Math.max(0, from), y * 160 + Math.min(160, to));
  }
  for (let y = 0; y < 200; y++) {
    const col = [0, 1, 2, 3, 4, 5, 6][Math.min(6, Math.floor(y / 18))];
    span(y, 0, 160, y < 123 ? col : 8);
    if (y < 58) {
      for (let i = 0; i < 2; i++) {
        const x = rand(160);
        pixels[y * 160 + x] = rand(4) === 0 ? 15 : 3;
      }
    }
    const radius = Math.round(Math.sqrt(Math.max(0, 24 ** 2 - ((y - 86) / 2) ** 2)));
    if (y < 123 && (y < 86 || y % 7 > (y - 86) / 11))
      span(y, 101 - radius, 101 + radius, y < 81 ? 15 : y < 102 ? 14 : 6);
    if (y >= 123) {
      const t = y - 123;
      for (let i = 0; i < 8; i++) {
        const x = rand(160);
        span(y, x, x + rand(13), 9 + rand(3));
      }
      if (y % 3 !== 0) {
        const w = 16 - Math.floor(t / 7);
        span(y, 101 - w - rand(11), 101 + w + rand(11), 10 + (Math.floor(t / 3) % 4));
      }
    }
  }
  function range(points, color, bottom) {
    for (let i = 1; i < points.length; i++) {
      const [x0, y0] = points[i - 1], [x1, y1] = points[i];
      for (let x = x0; x < x1; x++) {
        const h = Math.round(y0 + (x - x0) * (y1 - y0) / (x1 - x0)) + rand(3);
        for (let y = h; y < bottom; y++) pixels[y * 160 + x] = color;
      }
    }
  }
  range([[0,74],[15,97],[37,51],[53,87],[60,78],[91,122],[109,110],[115,114],[136,67],[160,100]], 7, 123);
  range([[0,69],[29,109],[45,94],[67,122],[83,119],[87,125]], 8, 126);
  range([[111,124],[143,96],[160,85]], 8, 126);
  range([[0,96],[12,107],[19,101],[42,133],[67,140]], 0, 142);
  range([[124,135],[143,128],[160,104]], 0, 140);
  range([[0,154],[25,174],[53,190],[99,203],[130,191],[160,158]], 0, 200);
  for (const [x, y, h] of [[5,169,84],[14,178,66],[23,181,47],[33,185,33],[148,181,42],[155,172,78]]) {
    for (let i = 0; i < h; i++) {
      const w = i > h - 6 ? 0 : Math.floor(i / 10 - i % 10 / 4);
      span(y - h + i, x - Math.max(0, w), x + Math.max(0, w) + 1, 0);
    }
  }
  const pairs = [];
  for (let i = 0; i < pixels.length; i += 2) {
    const color = (pixels[i] << 4) | pixels[i + 1];
    if (color === pairs.at(-1) && pairs.at(-2) < 255) pairs[pairs.length - 2]++;
    else pairs.push(1, color);
  }
  const rows = [];
  for (let i = 0; i < pairs.length; i += 16) rows.push("    DB " + pairs.slice(i, i + 16).join(","));
  return rows.join("\n");
}

const DEMOS = {
  north: NORTH_SOURCE,
  flash: `; BIOS 設定で保護を外してから実行。選択中の最終ページを消去します。
; 初期 BIOS の $FF00〜$FFFF は起動メッセージ用。リセットで確認。
    LDA $C0A2
    ANDI 1
    JNZ locked
    LDX page
    STX $C0A4
    LDI 31
    STA $C0A6
    CALL unlock
    LDI 1
    CALL command
    CALL unlock
    LDI 2
    CALL command
    LDI 3
    CALL command
    LDX success
    JMP done
unlock:
    LDI $55
    STA $C0A7
    LDI $AA
    STA $C0A7
    RET
command:
    STA $C0A0
busy:
    LDA $C0A1
    CMPI 3
    JZ busy
    CMPI 1
    JNZ failed
    RET
locked:
    LDX protected
    JMP done
failed:
    LDX error
done:
    CALL $E006
    HLT
protected: DB "WRITE PROTECTED - CHECK BIOS SETUP (F2)",0
error:     DB "FLASH ERROR - CHECK $C0A3",0
success:   DB "PAGE 31 VERIFIED - RESET TO SEE THE NEW BANNER",0
    ORG $1000
page:
    DB "V8","  Hello from flash!",0
    ORG $10FF
    DB 0`,
  hello: `; ROM の文字出力とサブルーチン
; X に文字列の先頭を指定する
    LDX message
    CALL print
    HLT

print:
    LDA_X 0        ; 1 文字読む
    JZ done        ; 0 なら終了
    CALL $E003     ; BIOS PUTC
    INX
    JMP print
done:
    RET

message:
    DB "Hello, VM-8!",13,0`,

  dusk: `; 夕暮れの湖  160 x 200 / 16 色
; 4 KiB の窓を切り替えながら展開
    LDX 0
palette:
    LDA_X colors
    STA_X $C080
    INX
    CPX 32
    JNZ palette
    LDX image
    STX src
    LDX 0
unpack:
    STX dst
    LDX_M src
    LDA_X 0
    JZ ready
    STA length
    LDA_X 1
    STA pair
    ADX 2
    STX src
    LDX_M dst
paint:
    LDA pair
    STA_X $9000
    INX
    CPX 4096
    JNZ sameBank
    LDA $C005
    INC
    STA $C005
    LDX 0
sameBank:
    LDA length
    DEC
    STA length
    JNZ paint
    JMP unpack

; 垂直帰線割り込みで水面の色を送る
ready:
    LDI 1
    STA $C004
    LDX wave
    STX $C042
    LDI 16
    STA $C040
    STA $C041
    CLI
idle:
    WAI
    JMP idle
wave:
    LDI 16
    STA $C040
    LDA frames
    DEC
    STA frames
    JNZ exit
    LDI 8
    STA frames
    LDX_M $C094
    PUSHX
    LDX 0
rotate:
    LDA_X $C096
    STA_X $C094
    INX
    CPX 6
    JNZ rotate
    POPX
    STX $C09A
exit:
    IRET
frames: DB 8
src: DW 0
dst: DW 0
length: DB 0
pair: DB 0
colors:
    DW $112,$225,$437,$755
    DW $B56,$E77,$FA7,$535
    DW $224,$348,$558,$A68
    DW $F97,$FC8,$FD8,$FFE

; 回数, 2 ピクセル分の色番号
image:
${landscapeData()}
    DB 0,0`,

  timer: `; 50 ms × 20 回の IRQ で数字を進める
    LDX tick
    STX $C042
    LDX 50000
    STX $C030
    LDI 3          ; 開始 + 周期
    STA $C032
    LDI 2
    STA $C041
    LDI '0'
    STA $8000
    LDI 14
    STA $8001
    CLI
wait:
    WAI
    JMP wait

tick:
    PUSH
    LDI 2
    STA $C040
    LDA count
    DEC
    STA count
    JNZ done
    LDI 20
    STA count
    LDA $8000
    INC
    CMPI '9'+1
    JC show
    LDI '0'
show:
    STA $8000
done:
    POP
    IRET
count: DB 20`,

  keys: `; キー割り込みで文字を表示。Esc で終了
    LDX title
    CALL $E006
    LDX key
    STX $C042
    LDI 1
    STA $C041
    CLI
idle:
    WAI
    LDA quit
    JZ idle
    HLT
key:
    PUSH
    LDA $C020
    CMPI 27
    JNZ echo
    LDI 1
    STA quit
    JMP done
echo:
    CALL $E003
done:
    POP
    IRET
quit: DB 0
title: DB "TYPE HERE  /  ESC TO EXIT",13,0`,

  stick: `; 矢印で移動、Space で色を変更
; 画面を選択してから操作
    LDI 2
    STA $C004
    LDX title
    CALL $E006
    LDX frame
    STX $C042
    LDI 16
    STA $C041
    LDX 2000
    CLI
wait:
    WAI
    JMP wait
frame:
    LDI 16
    STA $C040
    LDA delay
    DEC
    STA delay
    JNZ done
    LDI 4
    STA delay
    LDI 0
    STA_X $8000
    LDA $C023
    ANDI 1
    JZ down
    CPX 320
    JC down
    ADX -160
down:
    LDA $C023
    ANDI 2
    JZ left
    CPX 3840
    JNC left
    ADX 160
left:
    LDA $C023
    ANDI 4
    JZ right
    CPX 162
    JC right
    ADX -2
right:
    LDA $C023
    ANDI 8
    JZ draw
    CPX 3998
    JNC draw
    ADX 2
draw:
    LDI 219
    STA_X $8000
    LDA $C023
    ANDI 16
    JZ normal
    LDI 14
    JMP paint
normal:
    LDI 11
paint:
    STA_X $8001
done:
    IRET
delay: DB 1
title: DB "ARROWS: MOVE    SPACE: COLOR",0`,

  sound: `; 音源テスト。音をオンにして 1〜4 で各音を切替
; 1〜3 は矩形波、4 はノイズ。Esc で消音
    LDX title
    CALL $E006
    LDX 220
    STX $C060
    LDX 330
    STX $C063
    LDX 440
    STX $C066
    LDX 6000
    STX $C069
wait:
    CALL $E009
    CMPI 27
    JZ mute
    SUBI '1'
    CMPI 4
    JNC wait
    STA ch
    SHL
    ADD ch
    TAX
    LDA_X $C062
    XORI 8
    STA_X $C062
    JZ off
    LDI '*'
    JMP led
off:
    LDI '-'
led:
    STA_X $8140
    LDI 10
    STA_X $8141
    JMP wait
mute:
    LDI 0
    STA $C062
    STA $C065
    STA $C068
    STA $C06B
    HLT
ch: DB 0
title: DB "AUDIO TEST    ESC: MUTE",13,"1  2  3  4",0`,

  disk: `; ドライブ A のブート署名を調べる
    LDX $4000
    STX $C054
    LDX 0
    CALL $E00F
    JNZ error
    LDX_M $41FE
    CPX $AA55
    JNZ bad
    LDX ok
    JMP show
bad:
    LDX blank
    JMP show
error:
    LDX missing
show:
    CALL $E006
    HLT
ok:      DB "BOOT SIGNATURE: 55 AA",0
blank:   DB "NO BOOT SIGNATURE",0
missing: DB "DRIVE A: READ ERROR",0`,

  interrupt: `; ソフトウェア割り込みを文字出力に使う
    LDX print
    STX $C044
    LDI 'A'
    INT
    LDI 'B'
    INT
    HLT
print:
    PUSH
    CALL $E003
    POP
    IRET`,

  flags: `; ステップ実行で C / V / N / Z を観察
    LDI 127
    ADDI 1         ; $80, V=1, N=1
    JV overflow
    HLT
overflow:
    LDI $FF
    ADDI 1         ; $00, C=1, Z=1
    ADC zero       ; $01
    ROR
    ROL
    SUBI 2         ; $FF, borrow
    SBC zero       ; $FE
    CALL $E018     ; 254
    HLT
zero: DB 0`,

  fill: `; 画面を 2000 個の X で埋める
    LDI 4
    STA $C003
    LDX 0
loop:
    LDI 'X'
    STA_X $8000
    LDI 15
    STA_X $8001
    ADX 2
    CPX 4000
    JNZ loop
    HLT`,

  lines: `; 上下の行に罫線を引く
    LDX 0
loop:
    LDI 196
    STA_X $8000
    STA_X $8F00
    LDI 11
    STA_X $8001
    STA_X $8F01
    ADX 2
    CPX 160
    JNZ loop
    HLT`,

  counter: `; カウンタを退避して BIOS を呼び出す
    LDI 0
loop:
    PUSH
    CALL $E018
    POP
    INC
    CMPI 10
    JNZ loop
    HLT`,

  colors: `; セルごとに背景色と文字色を設定
    LDI 6
    STA $C004
    LDX 0
loop:
    TXA
    SHR
    ANDI 15
    TAX
    LDA_X digits
    PUSH
    LDX_M pos
    POP
    STA_X $8000
    TXA
    SHR
    ANDI 15
    STA fg
    LDA pos+1
    ANDI 15
    SHL
    SHL
    SHL
    SHL
    OR fg
    STA_X $8001
    ADX 2
    STX pos
    CPX 4000
    JNZ loop
    HLT
pos: DW 0
fg: DB 0
digits: DB "0123456789ABCDEF"`,

  json: `; 手元の /echo に JSON を POST。NIC をオンにして実行。
; 受信の先頭 255 バイトを UTF-8 表示。続きの受信例は north.asm。
    LDX url
    STX $C012
    LDI headers-url
    STA $C014
    LDX headers
    STX $C070
    LDX body-headers
    STX $C072
    LDX body
    STX $C074
    LDX end-body
    STX $C076
    LDX $5000
    STX $C015
    LDI 1
    STA $C018       ; POST
    LDI 0
    STA $C019       ; ホストの鍵は使用しない
    LDI 2
    STA $C010
wait:
    LDA $C011
    CMPI 3
    JZ wait
    CMPI 1
    JNZ error
    LDX response
    CALL $E006
    LDX_M $C01A
    LDI 0
digits:
    CPX 100
    JC rest
    ADX -100
    INC
    JMP digits
rest:
    CALL $E018
    CPX 10
    JNC print
    LDI '0'
    CALL $E003
print:
    TXA
    CALL $E018
    LDX $5000
    STX $C00C
    LDI 2
    STA $C006
    LDI 22
    STA $C007
    LDI 15
    STA $C00E
    LDI 10
    STA $C004
    HLT
error:
    LDX failed
    CALL $E006
    LDA $C01D
    CALL $E018
    HLT
response: DB "HTTP ",0
failed:   DB "NIC ERROR ",0
url:      DB "http://127.0.0.1:8000/echo"
headers:  DB "Content-Type: application/json",13,10
          DB "Accept: application/json"
body:     UTF8 '{"text":"VM-8からこんにちは"}'
end:`,
  nic: `; NIC をオンにして実行。URL は自分のサーバーに変更
; ブラウザの CORS 制限が適用される
    LDX url
    STX $C012
    LDI end-url
    STA $C014
    LDX $4000
    STX $C015
    LDI 1
    STA $C010
wait:
    LDA $C011
    CMPI 3
    JZ wait
    CMPI 1
    JNZ error
    LDX $4000
    CALL $E006
    HLT
error:
    LDX failed
    CALL $E006
    HLT
failed: DB "NIC ERROR",0
url: DB "http://localhost:8000/index.html"
end:`,
};
