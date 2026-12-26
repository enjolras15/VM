"use strict";

// ラベルと命令列を展開するだけのマクロ。比較・分岐・文字列走査はすべてゲスト側。
function commandTable(prefix, commands) {
  const entries = Object.entries(commands);
  const names = entries.map(([word], i) => `${prefix}${i}: DB "${word}",0`).join("\n");
  const branches = entries.map(([, handler], i) => `
    LDX ${prefix}${i}
    CALL match
    JNZ ${handler}`).join("\n");
  return `
    JMP ${prefix}Dispatch
    ${names}
${prefix}Dispatch:
    ${branches}
  `;
}

const DOS_CODE = `
    ${BIOS_API}
    ORG $1000
; カーネルのワーク領域
cursor:    EQU $0300
token:     EQU $0302
letter:    EQU $0304
basicMode: EQU $0305
progEnd:   EQU $0306
entry:     EQU $0308
sector:    EQU $030A
fileSize:  EQU $030C
fileOp:    EQU $030E
remaining: EQU $0310
source:    EQU $0312
temp:      EQU $0314
emptySlot: EQU $0316
emptyLba:  EQU $0318
buffer:    EQU $0600
filename:  EQU $0650
directory: EQU $0800
program:   EQU $5000
limit:     EQU $7C00

start:
    LDS $E000
    LDI 0
    STA basicMode
    CALL clearProgram
    LDX 0
setColors:
    LDA_X theme
    STA_X $C080
    INX
    CPX 32
    JNZ setColors
    CALL cr
    ${[15, 11, 10, 14, 12].map((color, i) => `
    LDI ${color}
    STA $C002
    LDX logo${i}
    CALL puts`).join("\n")}
    CALL cr
    LDI 15
    STA $C002
    LDX version
    CALL puts
    LDI 7
    STA $C002
    LDX hint
    CALL puts
prompt:
    LDS $E000
    LDX returns
    STX gosubSP
    LDX loops
    STX loopSP
    LDI 0
    STA running
    LDI 14
    STA $C002
    LDX diskPrompt
    LDA basicMode
    JZ showPrompt
    LDX basicPrompt
showPrompt:
    CALL puts
    LDI 15
    STA $C002
    CALL getline
    LDX buffer
    CALL uppercase
    LDX buffer
    STX cursor
    CALL spaces
    JZ prompt
    CMPI '0'
    JC command
    CMPI '9'+1
    JC editLine
command:
    ${commandTable("shell", {
      HELP: "helpCmd", DIR: "dirCmd", TYPE: "typeCmd", VER: "verCmd",
      SAVE: "saveCmd", "SAVE!": "overwriteCmd", LOAD: "loadCmd", RUN: "runCmd",
      EXEC: "execCmd", DEL: "deleteCmd", CLS: "clsCmd", REBOOT: "rebootCmd",
      BASIC: "basicCmd", DOS: "dosCmd", LIST: "listCmd", NEW: "newCmd",
    })}
    JMP statement
helpCmd:
    LDX help
    JMP message
verCmd:
    LDX version
    JMP message
clsCmd:
    CALL cls
    JMP prompt
rebootCmd:
    JMP $E000
basicCmd:
    LDI 1
    STA basicMode
    LDX basicHelp
    JMP message
dosCmd:
    LDI 0
    STA basicMode
    JMP prompt
newCmd:
    CALL clearProgram
    JMP prompt
clearProgram:
    LDX program
    STX progEnd
    LDI 0
    STA program
    RET
listCmd:
    LDX program
    CALL puts
    JMP prompt
message:
    CALL puts
    JMP prompt
error:
    LDI 12
    STA $C002
    JMP message

; 行の引用符外を大文字化
uppercase:
    LDI 0
    STA letter
upperLoop:
    LDA_X 0
    JZ upperDone
    CMPI '"'
    JNZ upperTest
    LDA letter
    XORI 1
    STA letter
    JMP upperNext
upperTest:
    LDA letter
    JNZ upperNext
    LDA_X 0
    CMPI 'a'
    JC upperNext
    CMPI 'z'+1
    JNC upperNext
    SUBI 32
    STA_X 0
upperNext:
    INX
    JMP upperLoop
upperDone:
    RET

; cursor が指す文字列と X のキーワードを照合。成功時だけ cursor を進める。
match:
    STX token
    LDX_M cursor
    STX temp
matchLoop:
    LDX_M token
    LDA_X 0
    JZ boundary
    INX
    STX token
    LDX_M temp
    CMP_X 0
    JNZ miss
    INX
    STX temp
    JMP matchLoop
boundary:
    LDX_M temp
    LDA_X 0
    JZ hit
    CMPI 13
    JZ hit
    CMPI ' '
    JNZ miss
hit:
    STX cursor
    CALL spaces
    LDI 1
    RET
miss:
    LDI 0
    RET
spaces:
    LDX_M cursor
skip:
    LDA_X 0
    CMPI 32
    JNZ found
    INX
    JMP skip
found:
    STX cursor
    CMPI 0
    RET
advance:
    LDX_M cursor
    INX
    STX cursor
    JMP spaces

; V8FS。LBA 30..31 に 64 エントリ、各スロットは 22 セクタ固定。
dirCmd:
    CALL readDirectory
    LDX dirHeader
    CALL puts
    LDX directory
dirLoop:
    STX entry
    LDA_X 0
    JZ dirNext
    LDX 0
nameLoop:
    STX temp
    LDX_M entry
    LDA_X 0
    JNZ visible
    LDI ' '
visible:
    CALL putc
    INX
    STX entry
    LDX_M temp
    INX
    CPX 12
    JNZ nameLoop
    LDI 32
    CALL putc
    LDX_M entry
    LDA_X 0
    STA fileSize
    LDA_X 1
    STA fileSize+1
    LDX_M fileSize
    CALL printWord
    CALL cr
    LDX_M entry
    ADX -12
    STX entry
dirNext:
    LDX_M entry
    ADX 16
    CPX directory+1024
    JNZ dirLoop
    JMP prompt

readDirectory:
    LDX $0C00
    STX $C054
    LDX 0
    CALL read
    JNZ diskError
    LDX 0
magicLoop:
    LDA_X $0C00+506
    CMP_X magic
    JNZ badFormat
    INX
    CPX 4
    JNZ magicLoop
    LDX directory
    STX $C054
    LDX 30
    CALL read
    JNZ diskError
    LDX directory+512
    STX $C054
    LDX 31
    CALL read
    JNZ diskError
    RET
magic: DB "V8FS"

typeCmd:
    LDI 1
    JMP file
loadCmd:
    LDI 2
    JMP file
runCmd:
    CALL spaces
    JZ runBasic
    LDI 3
    JMP file
execCmd:
    LDI 4
    JMP file
deleteCmd:
    LDI 7
    JMP file
saveCmd:
    LDI 5
    JMP saveCheck
overwriteCmd:
    LDI 6
saveCheck:
    LDX_M progEnd
    CPX program
    JZ noProgram
file:
    STA fileOp
    LDX 0
    LDI 0
wipeName:
    STA_X filename
    INX
    CPX 13
    JNZ wipeName
    LDX_M cursor
    STX source
    LDX 0
copyName:
    STX temp
    LDX_M source
    LDA_X 0
    JZ endName
    CMPI '!'
    JC badName
    INX
    STX source
    LDX_M temp
    CPX 12
    JNC badName
    STA_X filename
    INX
    JMP copyName
endName:
    LDA filename
    JZ badName
    CALL readDirectory
    LDX 0
    STX emptySlot
    LDX 32
    STX sector
    LDX directory
search:
    STX entry
    LDA_X 0
    JNZ compareName
    LDX_M emptySlot
    JNZ nextFile
    LDX_M entry
    STX emptySlot
    LDX_M sector
    STX emptyLba
    JMP nextFile
compareName:
    STX source
    LDX 0
compareByte:
    LDA_X filename
    INX
    STX temp
    LDX_M source
    CMP_X 0
    JNZ nextFile
    INX
    STX source
    LDX_M temp
    CPX 12
    JNZ compareByte
    JMP existing
nextFile:
    LDX_M sector
    ADX 22
    STX sector
    LDX_M entry
    ADX 16
    CPX directory+1024
    JNZ search
    LDA fileOp
    CMPI 7
    JZ notFound
    CMPI 5
    JC notFound
    LDX_M emptySlot
    JZ full
    STX entry
    LDX_M emptyLba
    STX sector
    JMP saveFile
existing:
    LDA fileOp
    CMPI 7
    JZ confirmDelete
    CMPI 5
    JZ exists
    JNC saveFile
    LDX_M entry
    LDA_X 12
    STA fileSize
    LDA_X 13
    STA fileSize+1
    LDA_X 14
    STA letter
    LDA fileOp
    CMPI 4
    JZ wantBinary
    LDA letter
    JNZ badType
    JMP loadFile
wantBinary:
    LDA letter
    CMPI 1
    JNZ badType
loadFile:
    LDX_M fileSize
    CPX 0
    JZ badFormat
    CPX 11265
    JNC badFormat
    CALL blockCount
    LDX program
    STX $C054
    LDA fileOp
    CMPI 1
    JZ typeBlock
    CALL clearProgram
loadLoop:
    LDX_M sector
    CALL read
    JNZ loadError
    CALL nextBlock
    JNZ loadLoop
    LDA fileOp
    CMPI 4
    JZ execute
    LDX_M fileSize
    ADX program
    STX progEnd
    LDI 0
    STA_X 0
    LDA_X $FFFF
    CMPI 13
    JNZ loadError
    LDA fileOp
    CMPI 3
    JZ runBasic
    JMP prompt
execute:
    CALL program
    CALL clearProgram
    JMP prompt
loadError:
    CALL clearProgram
    JMP diskError

; ファイル名を表示し、明示的に YES と入力したときだけ登録を解除する。
confirmDelete:
    LDI 0
    STA $C058
    LDX filename
    CALL puts
    LDX deleteQuestion
    CALL puts
    CALL getline
    LDX buffer
    CALL uppercase
    LDA buffer
    CMPI 'Y'
    JNZ prompt
    LDA buffer+1
    CMPI 'E'
    JNZ prompt
    LDA buffer+2
    CMPI 'S'
    JNZ prompt
    LDA buffer+3
    JNZ prompt
    ; 入力中にディスクが交換されていたら中止
    LDA $C058
    JNZ diskError
    LDX_M entry
    LDI 0
    STA_X 0
    JMP commitEntry

; TYPE はプログラム領域を使わない
typeBlock:
    LDX_M fileSize
    JZ prompt
    LDX $0C00
    STX $C054
    LDX_M sector
    CALL read
    JNZ diskError
    LDX 0
typeChar:
    CPX_M fileSize
    JZ prompt
    LDA_X $0C00
    CALL putc
    INX
    CPX 512
    JC typeChar
    LDX_M fileSize
    ADX -512
    STX fileSize
    LDX_M sector
    INX
    STX sector
    JMP typeBlock

saveFile:
    LDX_M entry
    STX source
    LDX 0
saveName:
    LDA_X filename
    INX
    STX temp
    LDX_M source
    STA_X 0
    INX
    STX source
    LDX_M temp
    CPX 12
    JNZ saveName
    LDX_M progEnd
    ADX -program
    STX fileSize
    LDX_M entry
    LDA fileSize
    STA_X 12
    LDA fileSize+1
    STA_X 13
    LDI 0
    STA_X 14
    STA_X 15
    CALL blockCount
    LDX program
    STX $C054
    ; 最終セクタの余白から古いプログラムが漏れないようにする
    LDX_M progEnd
    LDI 0
padTail:
    CPX limit
    JNC writeLoop
    TXA
    JNZ padByte
    TXH
    ANDI 1
    JZ writeLoop
padByte:
    LDI 0
    STA_X 0
    INX
    JMP padTail
writeLoop:
    LDX_M sector
    CALL write
    JNZ diskError
    CALL nextBlock
    JNZ writeLoop
commitEntry:
    LDX_M entry
    CPX directory+512
    JNC secondPage
    LDX directory
    STX $C054
    LDX 30
    JMP updateDirectory
secondPage:
    LDX directory+512
    STX $C054
    LDX 31
updateDirectory:
    CALL write
    JNZ diskError
    LDA fileOp
    CMPI 7
    JZ prompt
    LDX saved
    JMP message

blockCount:
    LDX_M fileSize
    ADX 511
    TXH
    SHR
    STA remaining
    RET
nextBlock:
    LDX_M sector
    INX
    STX sector
    LDA $C055
    ADDI 2
    STA $C055
    LDA remaining
    DEC
    STA remaining
    RET

; X を符号なし十進数で表示
printWord:
    LDI 0
    STA letter
    ${[10000, 1000, 100, 10].map(n => `
    LDI 0
div${n}:
    CPX ${n}
    JC digit${n}
    ADX -${n}
    INC
    JMP div${n}
digit${n}:
    CMPI 0
    JNZ out${n}
    LDA letter
    JZ end${n}
    LDI 0
out${n}:
    ADDI '0'
    CALL putc
    LDI 1
    STA letter
end${n}:`).join("\n")}
    TXA
    ADDI '0'
    CALL putc
    RET

diskError:
    LDX ioError
    JMP error
badFormat:
    LDX formatError
    JMP error
badName:
    LDX nameError
    JMP error
badType:
    LDX typeError
    JMP error
notFound:
    LDX missingFile
    JMP error
exists:
    LDX existsMsg
    JMP error
full:
    LDX fullMsg
    JMP error
noProgram:
    LDX emptyMsg
    JMP error
ioError:     DB "?DISK ERROR",13,0
formatError: DB "?BAD DISK FORMAT",13,0
nameError:   DB "?FILENAME (1-12 CHARACTERS)",13,0
typeError:   DB "?WRONG FILE TYPE",13,0
missingFile: DB "?FILE NOT FOUND",13,0
existsMsg:   DB "?FILE EXISTS. USE SAVE! TO OVERWRITE.",13,0
fullMsg:     DB "?DISK FULL",13,0
emptyMsg:    DB "?NO PROGRAM",13,0
saved:       DB "SAVED",13,0
deleteQuestion: DB " - DELETE? TYPE YES: ",0
diskPrompt:  DB "A> ",0
basicPrompt: DB "OK> ",0
dirHeader:   DB "DRIVE A      BYTES",13,0
theme: DW $112,$13B,$094,$077,$A23,$A1A,$A62,$ABC
       DW $667,$79F,$7DA,$6DF,$F76,$F7C,$FC6,$FFE
${[
    "##   ##  ##   ##          ##### ",
    "##   ##  ### ###         ##   ##",
    "##   ##  ## # ##  #####   ##### ",
    " ## ##   ##   ##         ##   ##",
    "  ###    ##   ##          ##### ",
].map((line, row) => {
    const band = " ".repeat(8 - row) + "#".repeat(20) + " ## ## #";
    return `logo${row}: DB "   ${(line + band).replaceAll("#", String.fromCharCode(219))}",13,0`;
}).join("\n")}
version: DB "   VM-8 DOS   1.00                          720K SYSTEM DISK",13,13,0
hint: DB "   HELP             Command list",13,"   DIR              Files on drive A",13
      DB "   BASIC            Start BASIC",13,"   RUN HELLO.BAS    Try a program",13,13,0
help:
    DB "DIR   TYPE file   EXEC file   DEL file   VER   CLS   REBOOT",13
    DB "BASIC   LIST   NEW   RUN [file]   LOAD file   SAVE file   SAVE! file   DOS",13
    DB "Try RUN HELLO.BAS or TYPE README.TXT",13,0
basicHelp:
    DB "VM-8 BASIC 1.00    8-bit integers    11264 bytes for source",13
    DB "10 PRINT ",34,"HELLO",34,"    then RUN. Enter a line number alone to remove it.",13
    DB "LET PRINT INPUT IF THEN FOR NEXT GOTO GOSUB RETURN POKE PEEK REM END",13
    DB "LIST NEW LOAD SAVE RUN DOS    [Esc] Break",13,0
`;
