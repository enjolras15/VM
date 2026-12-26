"use strict";

// VM-8 BASIC。行番号付き ASCII ソースを $5000 から保持し、実行時に逐次解釈する。
// 演算は 8bit、行番号・アドレス・ポインタのみ 16bit。
const BASIC_CODE = `
running:    EQU $0340
number:     EQU $0341
times2:     EQU $0343
decimal:    EQU $0345
target:     EQU $0346
location:   EQU $0348
following:  EQU $034A
newEnd:     EQU $034C
inputStart: EQU $034E
lineLen:    EQU $0350
dest:       EQU $0351
pcLine:     EQU $0353
gosubSP:    EQU $0355
variable:   EQU $0357
relation:   EQU $0358
left:       EQU $0359
right:      EQU $035A
address:    EQU $035B
loopSP:     EQU $035D
ceiling:    EQU $035F
stride:     EQU $0360
depth:      EQU $0361
offset:     EQU $0362
base:       EQU $0363
vars:       EQU $0400
returns:    EQU $0700
loops:      EQU $0E00

; 10 進数を X に返す。cursor は最後の数字の次。
readNumber:
    LDX 0
    STX number
    CALL spaces
    CMPI '0'
    JC syntax
    CMPI '9'+1
    JNC syntax
digitLoop:
    SUBI '0'
    STA decimal
    LDX_M number
    CPX 6553
    JC times10
    JNZ rangeError
    LDA decimal
    CMPI 6
    JNC rangeError
times10:
    CALL double
    LDX_M number
    STX times2
    CALL double
    CALL double
    LDA number
    ADD times2
    STA number
    LDA number+1
    ADC times2+1
    STA number+1
    LDA number
    ADD decimal
    STA number
    JNC noCarry
    LDA number+1
    INC
    STA number+1
noCarry:
    LDX_M cursor
    INX
    STX cursor
    LDA_X 0
    CMPI '0'
    JC parsed
    CMPI '9'+1
    JC digitLoop
parsed:
    LDX_M number
    RET
double:
    LDA number
    SHL
    STA number
    LDA number+1
    ROL
    STA number+1
    RET

; target 以上の最初の行。location=行頭、following=置換後に残す先頭、A=完全一致
findLine:
    LDX program
searchLine:
    STX location
    STX cursor
    LDA_X 0
    JZ between
    CALL readNumber
    CPX_M target
    JZ exact
    JNC between
    CALL scanNext
    JMP searchLine
exact:
    CALL scanNext
    STX following
    LDI 1
    RET
between:
    LDX_M location
    STX following
    LDI 0
    RET
scanNext:
    LDX_M cursor
scanChar:
    LDA_X 0
    JZ syntax
    INX
    CMPI 13
    JNZ scanChar
    RET

; 挿入・上書き・行番号のみでの削除。容量確認後にだけ本文を移動する。
editLine:
    STX inputStart
    CALL readNumber
    CPX 0
    JZ rangeError
    STX target
    CALL spaces
    JZ removeLine
    LDX_M inputStart
    LDI 0
    STA lineLen
measure:
    LDA lineLen
    INC
    STA lineLen
    LDA_X 0
    JZ terminateInput
    INX
    JMP measure
terminateInput:
    LDI 13
    STA_X 0
    JMP resize
removeLine:
    LDI 0
    STA lineLen
resize:
    CALL findLine
    LDA progEnd
    SUB following
    STA newEnd
    LDA progEnd+1
    SBC following+1
    STA newEnd+1
    LDA location
    ADD lineLen
    STA dest
    LDA location+1
    ADC zero
    STA dest+1
    LDA newEnd
    ADD dest
    STA newEnd
    LDA newEnd+1
    ADC dest+1
    STA newEnd+1
    LDX_M newEnd
    CPX limit+1
    JNC outOfSpace
    CPX_M progEnd
    JZ copyLine
    JC shrink
    STX dest
    LDX_M progEnd
moveBack:
    LDA_X 0
    DEX
    STX source
    LDX_M dest
    STA_X 0
    DEX
    STX dest
    LDX_M source
    CPX_M following
    JNC moveBack
    JMP copyLine
shrink:
    LDX_M following
moveAhead:
    LDA_X 0
    INX
    STX source
    LDX_M dest
    STA_X 0
    INX
    STX dest
    LDX_M source
    CPX_M progEnd
    JC moveAhead
    JZ moveAhead
copyLine:
    LDX_M newEnd
    STX progEnd
    LDA lineLen
    JZ prompt
    LDX_M location
    STX dest
    LDX_M inputStart
copyInput:
    LDA_X 0
    INX
    STX source
    LDX_M dest
    STA_X 0
    INX
    STX dest
    LDX_M source
    CMPI 13
    JNZ copyInput
    JMP prompt
zero: DB 0

runBasic:
    LDX_M progEnd
    CPX program
    JZ noProgram
    LDX 0
    LDI 0
initVars:
    STA_X vars
    INX
    CPX 26
    JNZ initVars
    LDI 1
    STA running
    LDX program
dispatchLine:
    STX pcLine
    STX cursor
    LDA_X 0
    JZ prompt
    CALL readNumber
    CALL spaces
    JMP statement
nextLine:
    LDA running
    JZ prompt
    LDX_M pcLine
    STX cursor
    CALL scanNext
    JMP dispatchLine

statement:
    ; 入力待ちの文字の後ろにある Esc でも停止できる
    LDA $C021
    ANDI 4
    JNZ breakKey
    ${commandTable("stmt", {
      REM: "nextLine", END: "prompt", STOP: "prompt", PRINT: "printStmt",
      LET: "assign", INPUT: "inputStmt", GOTO: "gotoStmt", GOSUB: "gosubStmt",
      RETURN: "returnStmt", IF: "ifStmt", POKE: "pokeStmt", CLS: "clearStmt",
      FOR: "forStmt", NEXT: "nextStmt",
    })}
assign:
    CALL variableIndex
    STA variable
    CALL advance
    CMPI '='
    JNZ syntax
    CALL advance
    CALL expression
    PUSH
    LDA variable
    TAX
    POP
    STA_X vars
    JMP finishStmt
variableIndex:
    CALL spaces
    SUBI 'A'
    CMPI 26
    JNC syntax
    RET
finishStmt:
    CALL endStmt
    JMP nextLine
endStmt:
    CALL spaces
    JZ validEnd
    CMPI 13
    JNZ syntax
validEnd:
    RET
clearStmt:
    CALL cls
    JMP finishStmt
inputStmt:
    CALL variableIndex
    STA variable
    CALL advance
    CALL endStmt
    LDI '?'
    CALL putc
    LDI ' '
    CALL putc
    CALL getline
    LDX buffer
    STX cursor
    CALL readNumber
    CPX 256
    JNC rangeError
    LDA variable
    TAX
    LDA number
    STA_X vars
    JMP finishStmt

printStmt:
    CALL spaces
    JZ printEnd
    CMPI 13
    JZ printEnd
    CMPI '"'
    JNZ printExpr
    LDX_M cursor
quoteLoop:
    INX
    LDA_X 0
    JZ syntax
    CMPI 13
    JZ syntax
    CMPI '"'
    JZ closeQuote
    CALL putc
    JMP quoteLoop
closeQuote:
    INX
    STX cursor
    JMP printMore
printExpr:
    CALL expression
    CALL print8
printMore:
    CALL spaces
    CMPI ','
    JNZ checkSemi
    LDI 32
    CALL putc
    JMP printSep
checkSemi:
    CMPI ';'
    JNZ printEnd
printSep:
    CALL advance
    JZ nextLine
    CMPI 13
    JZ nextLine
    JMP printStmt
printEnd:
    CALL cr
    JMP finishStmt

pokeStmt:
    CALL readAddress
    STX address
    CALL spaces
    CMPI ','
    JNZ syntax
    CALL advance
    CALL expression
    LDX_M address
    STA_X 0
    JMP finishStmt

; 16bit の基点に 8bit 式を足す。PEEK の入れ子でも基点はスタックに残る。
readAddress:
    CALL readNumber
    PUSHX
    CALL spaces
    CMPI '+'
    JZ plusOffset
    POPX
    RET
plusOffset:
    CALL advance
    CALL expression
    STA offset
    POPX
    STX base
    LDA base
    ADD offset
    STA base
    LDA base+1
    ADC zero
    STA base+1
    LDX_M base
    RET

; FOR のスタックには変数番号、上限、刻み幅、FOR 行のポインタを積む。
forStmt:
    LDA running
    JZ syntax
    CALL variableIndex
    STA variable
    CALL advance
    CMPI '='
    JNZ syntax
    CALL advance
    CALL expression
    PUSH
    LDA variable
    TAX
    POP
    STA_X vars
    LDX toWord
    CALL match
    JZ syntax
    CALL expression
    STA ceiling
    LDI 1
    STA stride
    LDX stepWord
    CALL match
    JZ forReady
    CALL expression
    CMPI 0
    JZ rangeError
    STA stride
forReady:
    CALL endStmt
    LDA variable
    TAX
    LDA ceiling
    CMP_X vars
    JC skipLoop
    LDX_M loopSP
    CPX loops+160
    JNC outOfSpace
    LDA variable
    STA_X 0
    LDA ceiling
    STA_X 1
    LDA stride
    STA_X 2
    LDA pcLine
    STA_X 3
    LDA pcLine+1
    STA_X 4
    ADX 5
    STX loopSP
    JMP nextLine
skipLoop:
    LDI 1
    STA depth
skipBody:
    LDX_M pcLine
    STX cursor
    CALL scanNext
    STX cursor
    STX pcLine
    LDA_X 0
    JZ syntax
    CALL readNumber
    CALL spaces
    LDX forWord
    CALL match
    JZ skipNext
    LDA depth
    INC
    JZ outOfSpace
    STA depth
    JMP skipBody
skipNext:
    LDX nextWord
    CALL match
    JZ skipBody
    LDA depth
    DEC
    STA depth
    JNZ skipBody
    JMP nextLine

nextStmt:
    LDX_M loopSP
    CPX loops
    JZ syntax
    ADX -5
    STX token
    LDA_X 0
    STA variable
    LDA_X 1
    STA ceiling
    LDA_X 2
    STA stride
    CALL spaces
    CMPI 13
    JZ increment
    CALL variableIndex
    CMP variable
    JNZ syntax
    CALL advance
    CALL endStmt
increment:
    LDA variable
    TAX
    LDA_X vars
    ADD stride
    STA_X vars
    JC endLoop
    LDA ceiling
    CMP_X vars
    JC endLoop
    LDX_M token
    LDA_X 3
    STA pcLine
    LDA_X 4
    STA pcLine+1
    JMP nextLine
endLoop:
    LDX_M token
    STX loopSP
    JMP nextLine
toWord: DB "TO",0
stepWord: DB "STEP",0
forWord: DB "FOR",0
nextWord: DB "NEXT",0

; 比較結果を <, =, > のビット (1,2,4) に変換
ifStmt:
    CALL expression
    PUSH
    CALL spaces
    CMPI '='
    JZ equal
    CMPI '<'
    JZ less
    CMPI '>'
    JNZ syntax
    CALL advance
    CMPI '='
    JZ greaterEqual
    LDI 4
    JMP condition
greaterEqual:
    LDI 6
    JMP consumeRel
less:
    CALL advance
    CMPI '='
    JZ lessEqual
    CMPI '>'
    JZ notEqual
    LDI 1
    JMP condition
lessEqual:
    LDI 3
    JMP consumeRel
notEqual:
    LDI 5
    JMP consumeRel
equal:
    LDI 2
consumeRel:
    PUSH
    CALL advance
    POP
condition:
    STA relation
    CALL expression
    STA right
    POP
    CMP right
    JC isLess
    JZ isEqual
    LDI 4
    JMP testMask
isLess:
    LDI 1
    JMP testMask
isEqual:
    LDI 2
testMask:
    AND relation
    JZ nextLine
    LDX thenWord
    CALL match
    JZ syntax
    CALL spaces
    CMPI '0'
    JC statement
    CMPI '9'+1
    JNC statement
gotoStmt:
    CALL readNumber
    STX target
    CALL endStmt
    CALL findLine
    JZ noLine
    LDI 1
    STA running
    LDX_M location
    JMP dispatchLine
thenWord: DB "THEN",0

gosubStmt:
    LDA running
    JZ syntax
    LDX_M gosubSP
    CPX returns+128
    JNC outOfSpace
    LDA pcLine
    STA_X 0
    LDA pcLine+1
    STA_X 1
    ADX 2
    STX gosubSP
    JMP gotoStmt
returnStmt:
    LDA running
    JZ syntax
    LDX_M gosubSP
    CPX returns
    JZ syntax
    ADX -2
    STX gosubSP
    LDA_X 0
    STA pcLine
    LDA_X 1
    STA pcLine+1
    JMP nextLine

; expression -> term ((+|-) term)*。スタックで左辺と演算子を退避。
expression:
    CALL term
exprLoop:
    PUSH
    CALL spaces
    CMPI '+'
    JZ sumOp
    CMPI '-'
    JNZ exprDone
sumOp:
    PUSH
    CALL advance
    CALL term
    STA right
    POP
    CMPI '+'
    JZ plus
    POP
    SUB right
    JMP exprLoop
plus:
    POP
    ADD right
    JMP exprLoop
exprDone:
    POP
    RET
term:
    CALL factor
termLoop:
    PUSH
    CALL spaces
    CMPI '*'
    JZ multiplyOp
    CMPI '/'
    JNZ exprDone
multiplyOp:
    PUSH
    CALL advance
    CALL factor
    STA right
    POP
    CMPI '*'
    JZ multiply
    LDA right
    JZ divZero
    POP
    LDX 0
divide:
    CMP right
    JC quotient
    SUB right
    INX
    JMP divide
quotient:
    TXA
    JMP termLoop
multiply:
    POP
    STA left
    LDA right
    TAX
    LDI 0
    CPX 0
    JZ termLoop
product:
    ADD left
    DEX
    JNZ product
    JMP termLoop
factor:
    CALL spaces
    CMPI '('
    JZ group
    CMPI '-'
    JZ negative
    CMPI '0'
    JC syntax
    CMPI '9'+1
    JC literal
    ; PEEK(アドレス) または 1 文字の変数
    CMPI 'P'
    JNZ lookup
    LDA_X 1
    CMPI 'E'
    JNZ lookup
    LDA_X 2
    CMPI 'E'
    JNZ syntax
    LDA_X 3
    CMPI 'K'
    JNZ syntax
    ADX 4
    STX cursor
    CALL spaces
    CMPI '('
    JNZ syntax
    CALL advance
    CALL readAddress
    LDA_X 0
    JMP closeGroup
lookup:
    CALL variableIndex
    TAX
    LDA_X vars
    PUSH
    CALL advance
    POP
    RET
literal:
    CALL readNumber
    CPX 256
    JNC rangeError
    TXA
    RET
negative:
    CALL advance
    CALL factor
    NOT
    INC
    RET
group:
    CALL advance
    CALL expression
closeGroup:
    PUSH
    CALL spaces
    CMPI ')'
    JNZ syntax
    CALL advance
    POP
    RET

breakKey:
    LDI 3
    STA $C022
    LDX breakMsg
    JMP error
syntax:
    LDX syntaxMsg
    JMP error
rangeError:
    LDX rangeMsg
    JMP error
noLine:
    LDX lineMsg
    JMP error
outOfSpace:
    LDX memoryMsg
    JMP error
divZero:
    LDX divMsg
    JMP error
breakMsg:  DB "BREAK",13,0
syntaxMsg: DB "?SYNTAX",13,0
rangeMsg:  DB "?OUT OF RANGE",13,0
lineMsg:   DB "?UNDEFINED LINE",13,0
memoryMsg: DB "?OUT OF MEMORY",13,0
divMsg:    DB "?DIVISION BY ZERO",13,0
`;

const DOS_SOURCE = DOS_CODE + BASIC_CODE;
