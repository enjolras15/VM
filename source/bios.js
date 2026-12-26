"use strict";

// ROM 先頭のジャンプ表は BIOS 1.x の固定 ABI。
// PUTC, PUTS, PRINT8 は X を保持。READ/WRITE は X=LBA, C054=DMA, A=結果。
const BIOS_API = `
putc:    EQU $E003
puts:    EQU $E006
getkey:  EQU $E009
cls:     EQU $E00C
read:    EQU $E00F
write:   EQU $E012
getline: EQU $E015
print8:  EQU $E018
cr:      EQU $E01B
`;

const BIOS_SOURCE = `
    ORG $E000
    JMP post
    JMP putc
    JMP puts
    JMP getkey
    JMP cls
    JMP read
    JMP write
    JMP getline
    JMP print8
    JMP cr

; POST は 40 KiB の汎用 RAM にパターンを書き、照合後に元の値を戻す。
post:
    SEI
    LDS $E000
    LDI 0
    STA $C004
    STA $C003
    STA $C041
    STA $C010
    LDX ignore
    STX $C042
    STX $C044
    LDI 3
    STA $C022
    LDI 11
    STA $C002
    CALL cls
    LDX title
    CALL puts
    LDA $C0A2
    ANDI 2
    SHR
    ADDI 'A'
    CALL putc
    CALL cr
; 最終ページに V8 の印があれば最大 64 文字の起動メッセージを表示
    LDA $FF00
    CMPI 'V'
    JNZ noLabel
    LDA $FF01
    CMPI '8'
    JNZ noLabel
    LDX 0
banner:
    LDA_X $FF02
    JZ labelEnd
    CALL putc
    INX
    CPX 64
    JC banner
labelEnd:
    CALL cr
noLabel:
    LDI 7
    STA $C002
    LDA $C0A8
    ANDI 2
    JNZ fast
    LDX testing
    CALL puts
    LDX 0
test:
    LDA_X 0
    PUSH
    LDI $55
    STA_X 0
    LDA_X 0
    CMPI $55
    JNZ badRAM
    LDI $AA
    STA_X 0
    LDA_X 0
    CMPI $AA
    JNZ badRAM
    POP
    STA_X 0
    INX
    CPX $8000
    JNZ checkEnd
    LDX $A000
checkEnd:
    CPX $C000
    JNZ test
    LDI 10
    STA $C002
    LDX ok
    CALL puts
    JMP checkDevices
fast:
    LDX skipped
    CALL puts
checkDevices:
    LDI $5A
    STA $8FFE
    LDA $8FFE
    CMPI $5A
    JNZ fail
    LDI 0
    STA $8FFE
    LDA $C022
    CMPI 1
    JNZ fail
    LDA $C011
    JNZ fail
    LDI 7
    STA $C002
    LDX devices
    CALL puts
    LDA $C0A8
    ANDI 4
    JZ nicReady
    LDX blocked
    CALL puts
nicReady:
    LDA $C0A8
    ANDI 1
    JNZ monitor
boot:
    LDX searching
    CALL puts
    LDA $C056
    ANDI 1
    JZ missing
    LDX $CA00
    STX $C054
    LDX 0
    CALL read
    JNZ invalid
    LDA $CBFE
    CMPI $55
    JNZ invalid
    LDA $CBFF
    CMPI $AA
    JNZ invalid
    JMP $CA00
badRAM:
    POP
    STA_X 0
fail:
    LDI 12
    STA $C002
    LDX failed
    CALL puts
    HLT
missing:
    LDX nodisk
    JMP retry
invalid:
    LDX badboot
retry:
    LDI 14
    STA $C002
    CALL puts
monitor:
    LDI 11
    STA $C002
    LDX menu
    CALL puts
    LDI 7
    STA $C002
    CALL getkey
    ANDI $DF
    CMPI 'R'
    JZ post
    CMPI 'M'
    JZ examine
    JMP boot

; 内蔵モニタ。16進4桁のアドレスから16バイトをバス経由で表示。
examine:
    LDX prompt
    CALL puts
    CALL getline
    CPX 4
    JNZ monitor
    LDX 0
    STX $05FC
parseHex:
    LDA_X $0600
    CMPI '0'
    JC monitor
    CMPI '9'+1
    JC decimal
    ANDI $DF
    CMPI 'A'
    JC monitor
    CMPI 'F'+1
    JNC monitor
    SUBI 7
decimal:
    SUBI '0'
    STA $05FE
    LDA $05FC
    SHR
    SHR
    SHR
    SHR
    STA $05FF
    LDA $05FD
    SHL
    SHL
    SHL
    SHL
    OR $05FF
    STA $05FD
    LDA $05FC
    SHL
    SHL
    SHL
    SHL
    OR $05FE
    STA $05FC
    INX
    CPX 4
    JC parseHex
    LDX_M $05FC
    LDI 16
    STA $05FE
dump:
    LDA_X 0
    PUSH
    SHR
    SHR
    SHR
    SHR
    CALL nibble
    POP
    ANDI 15
    CALL nibble
    LDI ' '
    CALL putc
    INX
    LDA $05FE
    DEC
    STA $05FE
    JNZ dump
    CALL cr
    JMP monitor
nibble:
    CMPI 10
    JC below10
    ADDI 7
below10:
    ADDI '0'
    JMP putc
ignore:
    IRET

title:     DB 13,"  VM-8 BIOS  1.10     [F2] SETUP     BANK ",0
testing:   DB "  RAM test .......... 40 KiB  ",0
skipped:   DB "  RAM test .......... SKIPPED",13,0
ok:        DB "OK",13,0
devices:   DB "  Text VRAM ......... OK",13,"  Keyboard .......... OK",13,"  NIC registers ..... OK",13,0
blocked:   DB "  NIC disabled in setup",13,0
searching: DB "  Booting from drive A ...",13,0
failed:    DB "  SELF TEST FAILED",13,0
nodisk:    DB "  DISK NOT FOUND. Insert a disk and press Enter.",13,0
badboot:   DB "  BOOT ERROR. Replace disk and press Enter.",13,0
menu:      DB 13,"  ROM MONITOR    [Enter] Boot A:   [M] Memory   [R] Restart",13,0
prompt:    DB "  Address (4 hex digits) $",0

; セクタコマンド。シーク中は BUSY。
read:
    LDI 1
    JMP transfer
write:
    LDI 2
transfer:
    STX $C052
    STA $C050
poll:
    LDA $C051
    CMPI 3
    JZ poll
    LDA $C057
    RET

; テキストコンソール
cls:
    PUSHX
    LDX 0
    STX $C000
    LDI 0
blank:
    STA_X $8000
    INX
    CPX 4000
    JNZ blank
    POPX
    RET

puts:
    PUSHX
nextChar:
    LDA_X 0
    JZ stringEnd
    CALL putc
    INX
    JMP nextChar
stringEnd:
    POPX
    RET
cr:
    LDI 13
putc:
    PUSHX
    CMPI 13
    JZ newline
    CMPI 10
    JZ newline
    CMPI 8
    JNZ glyph
    LDA $C000
    JZ outDone
    DEC
    STA $C000
    CALL locate
    LDI 0
    STA_X $8000
    STA_X $8001
    JMP outDone
glyph:
    PUSH
    CALL locate
    POP
    STA_X $8000
    LDA $C002
    STA_X $8001
    LDA $C000
    INC
    STA $C000
    CMPI 80
    JC outDone
newline:
    LDI 0
    STA $C000
    LDA $C001
    INC
    CMPI 25
    JNC scroll
    STA $C001
outDone:
    POPX
    RET
scroll:
    LDX 0
moveRow:
    LDA_X $80A0
    STA_X $8000
    INX
    CPX 3840
    JNZ moveRow
    LDI 0
lastRow:
    STA_X $8000
    INX
    CPX 4000
    JNZ lastRow
    LDI 24
    STA $C001
    JMP outDone
locate:
    LDA $C000
    SHL
    TAX
    LDA $C001
    JZ located
row:
    ADX 160
    DEC
    JNZ row
located:
    RET

getkey:
    PUSHF
    SEI
    LDA $C041
    PUSH
    LDI 1
    STA $C041
waitKey:
    LDA $C021
    ANDI 1
    JNZ accept
    WAI
    JMP waitKey
accept:
    POP
    STA $C041
    LDA $C020
    POPF
    RET

; 72 桁の行入力。行末は NUL。入力先 $0600、戻り値 X=文字数。
getline:
    LDX 0
keyLoop:
    CALL getkey
    CMPI 13
    JZ enter
    CMPI 8
    JZ erase
    CMPI 32
    JC keyLoop
    CMPI 127
    JNC keyLoop
    CPX 72
    JNC keyLoop
    STA_X $0600
    CALL putc
    INX
    JMP keyLoop
erase:
    CPX 0
    JZ keyLoop
    DEX
    CALL putc
    JMP keyLoop
enter:
    LDI 0
    STA_X $0600
    CALL cr
    RET

; 符号なし 8bit 値を十進表示
print8:
    PUSHX
    LDX 0
hundreds:
    CMPI 100
    JC maybe100
    SUBI 100
    INX
    JMP hundreds
maybe100:
    CPX 0
    JZ tens
    CALL digitX
    LDX 0
    CALL count10
    CALL digitX
    JMP units
tens:
    CALL count10
    CPX 0
    JZ units
    CALL digitX
units:
    ADDI '0'
    CALL putc
    POPX
    RET
count10:
    CMPI 10
    JC counted
    SUBI 10
    INX
    JMP count10
counted:
    RET
digitX:
    PUSH
    TXA
    ADDI '0'
    CALL putc
    POP
    RET
`;

function makeROM() {
  return romImage(assembleProgram(BIOS_SOURCE));
}
