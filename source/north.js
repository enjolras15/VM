"use strict";

const NORTH_SOURCE = `; North / ホームタイムライン    VM-8 NIC 2.0
; 「North 接続」で読み取り用キーを設定し、実行。
; キーはソースに書かない。$C019 の bit 0 でブラウザに付与を依頼。
; Enter / N 次の投稿、上下でスクロール、R 再取得、Esc 終了
; data.items[] を読みながら表示。次ページは nextCursor を使う。
    ORG $1000
rx:       EQU $4000
content:  EQU $5000   ; UTF-8 本文用バッファ 8 KiB
contentEnd: EQU $7000
puts:     EQU $E006
getkey:   EQU $E009
cls:      EQU $E00C
print8:   EQU $E018
start:
    SEI
    LDS $E000
    LDI 0
    STA query
    STA pageNo
loadPage:
    LDA pageNo
    INC
    STA pageNo
    LDI 0
    STA $C010
    STA $C004
    STA number
    STA $C018        ; GET
    LDX 0
    STX $C076        ; 本文なし
    CALL cls
    LDI 11
    STA $C002
    LDX loading
    CALL puts
    LDX url
    STX $C012
    LDI LO(cursorEnd-url)
    STA $C014
    LDI HI(cursorEnd-url)
    STA $C078
    LDX accept
    STX $C070
    LDX acceptEnd-accept
    STX $C072
    LDX rx
    STX $C015
    LDX 15000
    STX $C01E
    LDI 1
    STA $C019
    LDI 2             ; 拡張 HTTP
    CALL transfer
    LDI 0
    STA cursor
    LDX_M $C01A
    CPX 200
    JNZ httpError

; data と items を探す。キーの並びや他のフィールドは問わない。
    CALL token
    CMPI '{'
    JNZ malformed
root:
    CALL field
    JZ malformed
    LDX kData
    CALL match
    JZ data
    CALL skip
    JMP root
data:
    CALL token
    CMPI '{'
    JNZ malformed
findItems:
    CALL field
    JZ malformed
    LDX kItems
    CALL match
    JZ array
    CALL checkCursor
    JMP findItems
checkCursor:
    LDX kCursor
    CALL match
    JNZ skip
    LDX cursorEnd-1
    STX limit
    LDX cursor
    JMP readString
array:
    CALL token
    CMPI '['
    JNZ malformed
nextItem:
    CALL token
    CMPI ','
    JNZ checkItem
    CALL token
checkItem:
    CMPI ']'
    JZ endPage
    CMPI '{'
    JNZ malformed
    LDA number
    INC
    STA number
    LDI 0
    STA repost
    STA handle
    STA content
    STA via
    CALL post
    JMP show

; 投稿。再投稿時は retweetOf の著者と本文を優先する。
post:
    CALL field
    JZ postEnd
    LDX kAuthor
    CALL match
    JZ author
    LDX kText
    CALL match
    JZ textField
    LDX kRepost
    CALL match
    JNZ skipField
    LDA repost
    JNZ skipField
    CALL token
    CMPI '{'
    JNZ skipReady
    LDI 1
    STA repost
    CALL post
    LDI 2
    STA repost
    JMP post
textField:
    LDA repost
    CMPI 2
    JZ skipField
    LDX contentEnd-1
    STX limit
    LDX content
    CALL readString
    JMP post
author:
    CALL token
    CMPI '{'
    JNZ skipReady
authorField:
    CALL field
    JZ post
    LDX kHandle
    CALL match
    JNZ skipAuthor
    LDA repost
    CMPI 1
    JZ original
    LDX handleEnd-1
    STX limit
    LDX handle
    JMP takeName
original:
    LDX viaEnd-1
    STX limit
    LDX via
takeName:
    CALL readString
    JMP authorField
skipAuthor:
    CALL skip
    JMP authorField
skipReady:
    CALL skipValue
    JMP post
skipField:
    CALL skip
    JMP post
postEnd:
    RET

; 文字 ROM で見出し、UTF-8 で本文。長い本文は上下キーで送る。
show:
    LDI 0
    STA $C004
    STA $C008
    CALL cls
    LDI 11
    STA $C002
    LDX title
    CALL puts
    LDA pageNo
    CALL print8
    LDX postNo
    CALL puts
    LDA number
    CALL print8
    LDX line2
    CALL puts
    LDI 14
    STA $C002
    LDA via
    JZ own
    LDX via
    CALL puts
    LDX shared
    CALL puts
own:
    LDX handle
    CALL puts
    LDX $1700
    STX $C000
    LDI 7
    STA $C002
    LDX controls
    CALL puts
    LDX content
    LDA content
    JNZ display
    LDX noText
display:
    STX $C00C
    LDX 0
    STX $C008
    LDI 3
    STA $C006
    LDI 19
    STA $C007
    LDI 15
    STA $C00E
    LDI 2
    STA $C00F
    LDI 10            ; 文字 + UTF-8 領域、カーソルなし
    STA $C004
waitKey:
    CALL getkey
    CMPI 27
    JZ quit
    CMPI 13
    JZ advance
    CMPI 17
    JZ up
    CMPI 18
    JZ down
    ANDI $DF
    CMPI 'N'
    JZ advance
    CMPI 'R'
    JZ start
    JMP waitKey
up:
    LDX_M $C008
    JZ waitKey
    DEX
    STX $C008
    JMP waitKey
down:
    LDX_M $C008
    CPX_M $C00A
    JNC waitKey
    INX
    STX $C008
    JMP waitKey
advance:
    LDI 0
    STA $C004
    CALL cls
    LDX loading
    CALL puts
    JMP nextItem
endPage:
    CALL field
    JZ endData
    CALL checkCursor
    JMP endPage
endData:
    LDI 0
    STA $C010
    LDA cursor
    JZ lastPage
    CALL cls
    LDX more
    CALL puts
moreKey:
    CALL getkey
    CMPI 27
    JZ quit
    CMPI 13
    JZ nextPage
    ANDI $DF
    CMPI 'R'
    JZ start
    CMPI 'N'
    JNZ moreKey
nextPage:
    LDI '?'
    STA query
    JMP loadPage
lastPage:
    LDA number
    JZ empty
    LDX finished
    JMP stop
empty:
    LDX noPosts
    JMP stop
quit:
    LDI 0
    STA $C010
    LDX closed
    JMP stop
malformed:
    LDI 0
    STA $C010
    LDX invalid
    JMP stop
netError:
    LDA $C01D
    CMPI 1
    JZ disabled
    CMPI 6
    JZ unlinked
    CMPI 8
    JZ timeout
    LDX transport
    JMP stop
disabled:
    LDX off
    JMP stop
unlinked:
    LDX needKey
    JMP stop
timeout:
    LDX slow
    JMP stop
httpError:
    CPX 401
    JZ unauthorized
    CPX 403
    JZ forbidden
    CPX 429
    JZ limited
    LDX badStatus
    JMP stop
unauthorized:
    LDX badKey
    JMP stop
forbidden:
    LDX badScope
    JMP stop
limited:
    LDX rateLimit
stop:
    LDI 0
    STA $C004
    CALL cls
    LDI 11
    STA $C002
    CALL puts
    HLT

; IRQ 8 で待機解除。割り込み禁止のまま WAI し、ベクタへは分岐しない。
transfer:
    PUSH
    LDI 8
    STA $C041
    POP
    STA $C010
waiting:
    LDA $C011
    CMPI 3
    JNZ complete
    WAI
    JMP waiting
complete:
    LDI 8
    STA $C040
    LDA $C011
    CMPI 1
    JNZ netError
    LDI 0
    STA position
    RET
; X を保持。受信窓の境界をまたぐ文字列も1バイトずつ読む。
pull:
    PUSHX
    LDA position
    CMP $C017
    JC have
    LDA $C01C
    JZ malformed
    LDI 3
    CALL transfer
    LDA $C017
    JZ malformed
    LDI 0
have:
    TAX
    INC
    STA position
    LDA_X rx
    POPX
    CMPI 0
    JZ malformed
    RET
token:
    CALL pull
    CMPI 33
    JC token
    RET

; 次のオブジェクトのキーを読む。閉じ括弧なら Z=1。
field:
    CALL token
    CMPI ','
    JNZ checkKey
    CALL token
checkKey:
    CMPI '}'
    JZ fieldEnd
    CMPI '"'
    JNZ malformed
    LDX keyEnd-1
    STX limit
    LDX key
    CALL string
    CALL token
    CMPI ':'
    JNZ malformed
    LDI 1
    RET
fieldEnd:
    LDI 0
    RET
match:
    STX candidate+1
    LDX 0
candidate:
    LDA_X 0
    CMP_X key
    JNZ unmatched
    CMPI 0
    JZ unmatched
    INX
    JMP candidate
unmatched:
    RET

; 未使用の値は、入れ子と文字列内の括弧を区別しながら読み飛ばす。
skip:
    CALL token
skipValue:
    CMPI '"'
    JZ skipQuoted
    CMPI '['
    JZ container
    CMPI '{'
    JZ container
scalar:
    CALL pull
    CMPI ','
    JZ rewind
    CMPI '}'
    JZ rewind
    CMPI ']'
    JNZ scalar
rewind:
    LDA position
    DEC
    STA position
    RET
container:
    LDI 1
    STA depth
scan:
    CALL pull
    CMPI '"'
    JZ quoted
    CMPI '{'
    JZ enter
    CMPI '['
    JZ enter
    CMPI '}'
    JZ leave
    CMPI ']'
    JNZ scan
leave:
    LDA depth
    DEC
    STA depth
    JNZ scan
    RET
enter:
    LDA depth
    INC
    JZ malformed
    STA depth
    JMP scan
quoted:
    CALL skipQuoted
    JMP scan
skipQuoted:
    CALL pull
    CMPI '"'
    JZ quoteEnd
    CMPI 92
    JNZ skipQuoted
    CALL pull
    JMP skipQuoted
quoteEnd:
    RET

; JSON 文字列を UTF-8 として上限まで格納する。エスケープと生の日本語に対応。
readString:
    CALL token
    CMPI '"'
    JNZ skipValue
string:
    CALL pull
    CMPI '"'
    JZ stringEnd
    CMPI 92
    JNZ append
    CALL pull
    CMPI 'u'
    JZ unicode
    CMPI 'n'
    JZ newline
    CMPI 'r'
    JZ newline
    CMPI 't'
    JZ space
    CMPI 'f'
    JZ space
    CMPI 'b'
    JNZ append
space:
    LDI 32
    JMP append
newline:
    LDI 10
append:
    CALL emit
    JMP string
stringEnd:
    LDI 0
    STA_X 0
    RET
emit:
    CPX_M limit
    JNC full
    STA_X 0
    INX
full:
    RET
unicode:
    CALL hexByte
    STA high
    CALL hexByte
    STA low
    LDA high
    JNZ multi
    LDA low
    JZ space
    CMPI 128
    JC append
multi:
    LDA high
    CMPI 8
    JC two
    CMPI $D8
    JC three
    CMPI $E0
    JC pair
three:
    LDA high
    SHR
    SHR
    SHR
    SHR
    ORI $E0
    CALL emit
    LDA high
    ANDI 15
    SHL
    SHL
    ORI $80
    JMP middle
two:
    LDA high
    SHL
    SHL
    ORI $C0
middle:
    STA tmp
    LDA low
    SHR
    SHR
    SHR
    SHR
    SHR
    SHR
    OR tmp
    CALL emit
tail:
    LDA low
    ANDI 63
    ORI $80
    JMP append
; UTF-16 サロゲート対を 4 バイトへ変換する。
pair:
    CMPI $DC
    JNC malformed
    CALL pull
    CMPI 92
    JNZ malformed
    CALL pull
    CMPI 'u'
    JNZ malformed
    CALL hexByte
    CMPI $DC
    JC malformed
    CMPI $E0
    JNC malformed
    ANDI 3
    STA tailHigh
    LDA low
    STA tailLow
    CALL hexByte
    STA low
    LDA high
    ANDI 3
    STA tmp
    LDA tailLow
    CMPI $C0
    JC noCarry
    LDA tmp
    INC
    STA tmp
noCarry:
    LDA tmp
    ORI $F0
    CALL emit
    LDA tailLow
    SHR
    SHR
    ADDI 16
    ANDI 63
    ORI $80
    CALL emit
    LDA tailLow
    ANDI 3
    SHL
    SHL
    OR tailHigh
    SHL
    SHL
    ORI $80
    JMP middle
hexByte:
    CALL hexDigit
    SHL
    SHL
    SHL
    SHL
    STA digits
    CALL hexDigit
    OR digits
    RET
hexDigit:
    CALL pull
    CMPI '0'
    JC malformed
    CMPI '9'+1
    JC digit
    ANDI $DF
    CMPI 'A'
    JC malformed
    CMPI 'F'+1
    JNC malformed
    SUBI 7
digit:
    SUBI '0'
    RET

; North のホーム用カーソルは URL セーフ。初回は query の 0 で URL が終わる。
url: DB "https://api.north.rip/2/timelines/home"
query: DB 0,"cursor="
cursor: DS 2049
cursorEnd:
accept: DB "Accept: application/json"
acceptEnd:
loading:   DB 13,"  NORTH  /  Loading home timeline ...",0
title:     DB "  NORTH    /    HOME       PAGE ",0
postNo:    DB "    #",0
line2:     DB 13,"  @",0
shared:    DB "     reposted by @",0
controls:  DB "  [Enter/N] Next    [Up/Down] Scroll    [R] Reload    [Esc] Close",0
noText:    DB "(No text)",0
more:      DB "  NORTH  /  [Enter] Next page   [R] Reload   [Esc] Close",0
finished:  DB "  NORTH  /  End of the home timeline.",0
noPosts:   DB "  NORTH  /  No posts on your home timeline.",0
closed:    DB "  NORTH  /  Closed.",0
invalid:   DB "  NORTH  /  Unexpected JSON or incomplete response.",0
off:       DB "  NORTH  /  NIC OFF. Open North settings to connect.",0
needKey:   DB "  NORTH  /  Set a read key in North settings.",0
slow:      DB "  NORTH  /  Request timed out.",0
transport: DB "  NORTH  /  NIC error. Check the log.",0
badStatus: DB "  NORTH  /  HTTP error. Check status at $C01A.",0
badKey:    DB "  NORTH  /  HTTP 401. Check your API key.",0
badScope:  DB "  NORTH  /  HTTP 403. Check posts.read access.",0
rateLimit: DB "  NORTH  /  HTTP 429. Try again later.",0
kData:     DB "data",0
kItems:    DB "items",0
kCursor:   DB "nextCursor",0
kText:     DB "text",0
kAuthor:   DB "author",0
kHandle:   DB "handle",0
kRepost:   DB "retweetOf",0
position: DB 0
number:   DB 0
pageNo:   DB 0
depth:    DB 0
repost:   DB 0
high:     DB 0
low:      DB 0
tmp:      DB 0
tailLow:  DB 0
tailHigh: DB 0
digits:   DB 0
limit:    DW 0
key:      DS 32
keyEnd:
handle:   DS 64
handleEnd:
via:      DS 64
viaEnd:`;
