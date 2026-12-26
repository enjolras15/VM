"use strict";

const $ = id => document.getElementById(id);
const editor = $("source");
const sourceTabs = new Map();
let selected = null;
let serial = 0;
let markedLine = null;

function selectSource(tab) {
  if (selected) {
    selected.x = editor.scrollLeft;
    selected.y = editor.scrollTop;
    selected.start = editor.selectionStart;
    selected.end = editor.selectionEnd;
    selected.element.classList.remove("active");
  }
  selected = tab;
  tab.element.classList.add("active");
  const files = $("files");
  const x = tab.element.offsetLeft - files.offsetLeft;
  if (x < files.scrollLeft || x + tab.element.offsetWidth > files.scrollLeft + files.clientWidth)
    files.scrollLeft = x;
  editor.value = tab.text;
  editor.readOnly = !!tab.system;
  editor.setSelectionRange(tab.start ?? 0, tab.end ?? 0);
  editor.scrollLeft = tab.x ?? 0;
  editor.scrollTop = tab.y ?? 0;
  updateCode();
  updateControls();
}

function openSource(name, code, system = null) {
  for (const tab of sourceTabs.values()) {
    if (tab.name === name && tab.text === code) { selectSource(tab); return; }
  }
  const id = ++serial;
  const element = document.createElement("div");
  element.className = "tab";
  const tab = { id, element, name: name || "untitled-" + id + ".asm", text: code, system };
  const title = document.createElement("button");
  title.textContent = tab.name;
  title.onclick = () => selectSource(tab);
  const close = document.createElement("button");
  close.textContent = "×";
  close.className = "close";
  close.setAttribute("aria-label", tab.name + " を閉じる");
  close.onclick = () => {
    if (tab.dirty && !confirm(tab.name + " の編集内容を破棄して閉じますか？")) return;
    sourceTabs.delete(id);
    element.remove();
    if (!sourceTabs.size) openSource("", "");
    else if (selected === tab) selectSource([...sourceTabs.values()].at(-1));
  };
  element.append(title, close);
  sourceTabs.set(id, tab);
  $("files").append(element);
  selectSource(tab);
}

function alignCode() {
  const pre = $("highlight");
  pre.style.width = editor.clientWidth + "px";
  pre.style.height = editor.clientHeight + "px";
  pre.scrollLeft = editor.scrollLeft;
  pre.scrollTop = editor.scrollTop;
  $("line-numbers").style.transform = "translateY(" + -editor.scrollTop + "px)";
}

function cursorPosition() {
  const before = editor.value.slice(0, editor.selectionStart);
  const line = before.split("\n").length;
  $("line-col").textContent = (editor.readOnly ? "参照専用   " : "") +
    line + " 行  " + (before.length - before.lastIndexOf("\n")) + " 列";
}

function colorCode(code) {
  // 記号も含め、表示する文字列はすべて HTML エスケープする。
  const re = /"[^"\n]*"|'[^'\n]*'|;[^\n]*|\$[\da-f]+|%[01]+|\b(?:0x[\da-f]+|\d+)\b|\b[a-z_]\w*:?|[&<>]/gi;
  return code.replace(re, raw => {
      const token = raw.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
      const upper = token.toUpperCase();
      let cls;
      if (token[0] === ";") cls = "comment";
      else if (token.endsWith(":")) cls = "label";
      else if (Object.hasOwn(OP, upper) || ["DB","DW","DS","ORG","EQU","UTF8"].includes(upper)) cls = "mnemonic";
      else if (/^['"$%\d]/.test(token)) cls = "literal";
      else return token;
      return '<span class="' + cls + '">' + token + "</span>";
    });
}

function updateCode() {
  markedLine = null;
  const text = editor.value;
  $("highlight").innerHTML = colorCode(text) + "\n";
  const numbers = $("line-numbers");
  numbers.replaceChildren();
  const count = text.split("\n").length;
  for (let n = 1; n <= count; n++) {
    const item = document.createElement("div");
    item.textContent = n;
    item.title = "ブレークポイントを切り替える";
    numbers.append(item);
  }
  selected.program = null;
  try {
    selected.program = assembleProgram(text);
    $("size").textContent = "$" + hex(selected.program.start) + "   " + selected.program.bytes.length + " B";
  } catch (error) {
    $("size").textContent = "Line " + (error.line ?? "?");
    numbers.children[error.line - 1]?.classList.add("error");
  }
  cursorPosition();
  alignCode();
  markBreakpoint();
}

function markBreakpoint() {
  const numbers = $("line-numbers");
  numbers.querySelector(".break")?.classList.remove("break");
  const n = selected?.program?.lines.get(breakpoint);
  if (n) numbers.children[n - 1]?.classList.add("break");
}

function markExecution(addr, scroll = false) {
  const n = selected?.program?.lines.get(addr);
  const line = $("line-numbers").children[n - 1];
  if (markedLine !== line) {
    markedLine?.classList.remove("current");
    line?.classList.add("current");
    markedLine = line;
  }
  if (scroll && line) {
    const y = line.offsetTop;
    if (y < editor.scrollTop || y + line.offsetHeight + 20 > editor.scrollTop + editor.clientHeight)
      editor.scrollTop = Math.max(0, y - editor.clientHeight / 3);
  }
}

$("line-numbers").onclick = e => {
  const line = Number(e.target.textContent);
  if (!selected.program) return notice("ソースのエラーを直してから設定してください", true);
  for (const [addr, n] of selected.program.lines) {
    if (n === line) { setBreakpoint(addr === breakpoint ? -1 : addr); return; }
  }
  notice("命令が書かれた行を選んでください", true);
};
editor.oninput = () => {
  selected.text = editor.value;
  selected.dirty = true;
  selected.element.firstChild.textContent = selected.name + " *";
  updateCode();
};
editor.onscroll = alignCode;
document.addEventListener("selectionchange", () => {
  if (document.activeElement === editor) cursorPosition();
});
editor.onkeydown = e => {
  if (e.key === "Tab" && !e.shiftKey && !editor.readOnly) {
    e.preventDefault();
    editor.setRangeText("    ", editor.selectionStart, editor.selectionEnd, "end");
    editor.dispatchEvent(new Event("input"));
  }
};
new ResizeObserver(alignCode).observe(editor);

document.querySelector(".add").onclick = () => { openSource("", ""); editor.focus(); };
$("examples").onchange = e => {
  const id = e.target.value;
  if (id === "bios") openSource("bios.asm", BIOS_SOURCE.trim(), "bios");
  else if (id === "dos") openSource("dos.asm", DOS_SOURCE.trim(), "dos");
  else if (DEMOS[id]) openSource(id + ".asm", DEMOS[id]);
  e.target.value = "";
};
