"use strict";

// NIC 2.0. 旧 GET のレジスタはそのまま。コマンド 2,3 は最大 255 B の窓を反復する。
// 実行に必要なものは発行時にコピーし、IRQ まで DMA アドレスを固定する。
const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
const NORTH_ORIGIN = "https://api.north.rip";
const MANAGED_HEADERS = new Set([
  "accept-charset", "accept-encoding", "connection", "content-length", "cookie", "cookie2", "date",
  "dnt", "expect", "host", "keep-alive", "origin", "referer", "set-cookie", "te", "trailer",
  "transfer-encoding", "upgrade", "via",
]);
const OVERRIDE_HEADERS = ["x-http-method", "x-http-method-override", "x-method-override"];
const NIC_ERRORS = [
  "", "NIC がオフです", "コマンドまたはメソッドが不正です", "DMA 範囲が不正です",
  "HTTP(S) URL が不正です", "ヘッダーまたは本文が不正です", "North の鍵が未設定です",
  "North の送信先または操作が許可されていません", "タイムアウト", "通信失敗。接続先と CORS を確認してください",
  "続きはありません", "HTTP エラー", "通信を中断しました",
];

class NIC {
  #key = "";
  #scope = "";
  #active = false;
  #stream = null;

  constructor(mem) {
    this.mem = mem;
    this.log = () => {};
    this.reset();
  }

  get enabled() { return this.#active && !this.blocked; }
  set enabled(on) {
    this.#active = !!on;
    if (!on) this.clearNorth();
    this.sync();
  }
  get scope() { return this.#scope; }
  setNorth(input, scope = "home") {
    if (this.blocked) throw new Error("BIOS で NIC が無効です");
    const key = input.trim().replace(/^Bearer\s+/i, "");
    if (!/^(?:nth_live_[\w-]{32}|nth_oat_[\w.-]+)$/.test(key) || !["home", "read", "write"].includes(scope))
      throw new Error("North の API キーまたは OAuth アクセストークンを確認してください");
    this.clearNorth();
    this.#key = key;
    this.#scope = scope;
    this.enabled = true;
  }
  clearNorth() {
    this.#key = this.#scope = "";
    const pending = this.mem[0xC011] === STATUS.BUSY;
    this.reset();
    if (pending) this.finish(12);
  }
  sync() {
    this.mem[0xC079] = +this.enabled | (this.#key ? 2 : 0) | (this.#scope === "write" ? 4 : 0);
  }
  close() {
    const s = this.#stream;
    this.#stream = null;
    if (s) {
      clearTimeout(s.timer);
      s.control.abort();
      s.reader?.cancel().catch(() => {});
    }
  }
  reset() {
    this.close();
    const m = this.mem;
    m[0xC010] = m[0xC011] = m[0xC017] = 0;
    m.fill(0, 0xC01A, 0xC01E);
    m.fill(0, 0xC07A, 0xC07E);
    m[0xC040] &= ~IRQ.NIC;
    this.sync();
  }
  finish(error = 0) {
    const m = this.mem;
    if (error) {
      this.close();
      m[0xC017] = m[0xC01C] = 0;
      this.log("NIC  " + NIC_ERRORS[error]);
    }
    m[0xC01D] = error;
    m[0xC011] = error ? STATUS.ERROR : STATUS.DONE;
    m[0xC040] |= IRQ.NIC;
  }

  // ホスト側の鍵はゲストのヘッダー領域にコピーしない。ホスト名の前方一致も許さない。
  #authorize(url, method, headers) {
    if (!this.#key) throw 6;
    if (url.origin !== NORTH_ORIGIN || !url.pathname.startsWith("/2/") ||
        headers.has("authorization") || OVERRIDE_HEADERS.some(name => headers.has(name)) ||
        (this.#scope === "home" && (url.pathname !== "/2/timelines/home" || method !== "GET")) ||
        (this.#scope !== "write" && method !== "GET" && method !== "HEAD")) throw 7;
    headers.set("Authorization", "Bearer " + this.#key);
  }

  #requestOptions(legacy) {
    const m = this.mem;
    const method = legacy ? "GET" : HTTP_METHODS[m[0xC018]];
    if (!method || (!legacy && (m[0xC019] & ~1))) throw 2;
    const data = (ptr, len) => {
      const addr = wordAt(m, ptr);
      if (len && !canTransfer(addr, len)) throw 3;
      return m.slice(addr, addr + len);
    };
    const bytes = data(0xC012, m[0xC014] + (legacy ? 0 : m[0xC078] * 256));
    const decode = new TextDecoder("utf-8", { fatal: true });
    let url;
    try {
      const end = bytes.indexOf(0);
      url = new URL(decode.decode(end < 0 ? bytes : bytes.subarray(0, end)));
    } catch { throw 4; }
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw 4;
    const headers = new Headers();
    let body;
    if (!legacy) {
      const raw = data(0xC070, wordAt(m, 0xC072));
      try {
        for (const line of decode.decode(raw).split(/\r?\n/)) {
          if (!line) continue;
          const i = line.indexOf(":");
          const name = line.slice(0, i).toLowerCase();
          const value = line.slice(i + 1).trim();
          if (i < 1 || /[\0\r]/.test(line) || MANAGED_HEADERS.has(name) ||
              /^(?:access-control-request-|proxy-|sec-)/.test(name) ||
              (OVERRIDE_HEADERS.includes(name) && /(?:^|,)\s*(CONNECT|TRACE|TRACK)\s*(?:$|,)/i.test(value)))
            throw 5;
          headers.append(name, value);
        }
      } catch { throw 5; }
      const size = wordAt(m, 0xC076);
      if (size) {
        if (method === "GET" || method === "HEAD") throw 5;
        body = data(0xC074, size);
      }
      if (m[0xC019] & 1) this.#authorize(url, method, headers);
    }
    return { url, init: { method, headers, body, credentials: "omit", redirect: "error",
      referrerPolicy: "no-referrer", cache: "no-store" } };
  }

  async command(cmd) {
    const m = this.mem;
    if (cmd === 0) { this.reset(); return; }
    if (m[0xC011] === STATUS.BUSY) return;
    const legacy = cmd === 1;
    if (cmd !== 3) this.reset();
    m[0xC040] &= ~IRQ.NIC;
    m[0xC010] = cmd;
    m[0xC011] = STATUS.BUSY;
    m[0xC017] = m[0xC01C] = m[0xC01D] = 0;
    const rx = wordAt(m, 0xC015);
    if (!this.enabled) return this.finish(1);
    if (![1, 2, 3].includes(cmd)) return this.finish(2);
    if (!canTransfer(rx, 256)) return this.finish(3);
    if (cmd === 3 && !this.#stream) return this.finish(10);

    const s = this.#stream ??= { control: new AbortController(), total: 0 };
    const timeout = legacy ? 10000 : wordAt(m, 0xC01E) || 10000;
    s.timer = setTimeout(() => { if (s === this.#stream) this.finish(8); }, timeout);
    try {
      if (cmd !== 3) {
        const { url, init } = this.#requestOptions(legacy);
        const response = await fetch(url, { ...init, signal: s.control.signal });
        if (this.#stream !== s) return;
        m[0xC01A] = response.status & 255;
        m[0xC01B] = response.status >> 8;
        if (legacy && !response.ok) throw 11;
        s.reader = response.body?.getReader();
      }
      const data = new Uint8Array(256);
      let n = 0;
      while (s.reader && n < 255) {
        if (!s.rest?.length) {
          const { done, value } = await s.reader.read();
          if (this.#stream !== s) return;
          if (done) { s.reader = null; break; }
          s.rest = value;
        }
        const piece = s.rest.subarray(0, 255 - n);
        data.set(piece, n);
        n += piece.length;
        s.rest = s.rest.subarray(piece.length);
        // 拡張モードでは、遅い送信元で 255 B が揃うまで待つ必要はない。
        if (!legacy && n) break;
      }
      if (this.#stream !== s) return;
      m.set(data.subarray(0, n + 1), rx);
      m[0xC017] = n;
      s.total += n;
      for (let i = 0; i < 4; i++) m[0xC07A + i] = s.total >>> (8 * i);
      m[0xC01C] = Number(!legacy && !!s.reader);
      if (!m[0xC01C]) {
        this.log("NIC  HTTP " + wordAt(m, 0xC01A) + "  /  " + s.total + " bytes");
        this.close();
      }
      this.finish();
    } catch (error) {
      // ブラウザの例外には URL やヘッダー値が含まれ得る。
      if (this.#stream === s) this.finish(Number.isInteger(error) && NIC_ERRORS[error] ? error : 9);
    } finally {
      clearTimeout(s.timer);
    }
  }
}
