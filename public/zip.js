(() => {
  "use strict";
  const encoder = new TextEncoder();
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  function crc32(bytes) {
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }
  function asBytes(value, options = {}) {
    if (options.base64) {
      const binary = atob(String(value));
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return bytes;
    }
    if (value instanceof Uint8Array) return value;
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    return encoder.encode(String(value));
  }
  function u16(view, offset, value) { view.setUint16(offset, value, true); }
  function u32(view, offset, value) { view.setUint32(offset, value >>> 0, true); }
  function join(parts, length) {
    const out = new Uint8Array(length);
    let at = 0;
    for (const part of parts) { out.set(part, at); at += part.length; }
    return out;
  }
  class JSZipCompatible {
    constructor() { this.entries = []; }
    file(path, value, options = {}) {
      const name = String(path).replace(/\\/g, "/").replace(/^\/+/, "");
      if (!name || name.split("/").some(part => part === "..")) throw new Error("Geçersiz ZIP dosya yolu.");
      if (this.entries.some(entry => entry.name === name)) throw new Error("ZIP içinde aynı dosya yolu var: " + name);
      this.entries.push({ name, nameBytes: encoder.encode(name), data: asBytes(value, options) });
      return this;
    }
    async generateAsync(options = {}) {
      if (options.type && options.type !== "blob") throw new Error("Yalnızca Blob ZIP çıktısı desteklenir.");
      if (this.entries.length > 65535) throw new Error("ZIP içinde çok fazla dosya var.");
      const localParts = [];
      const centralParts = [];
      let localLength = 0;
      let centralLength = 0;
      const date = 0x0021; // 1980-01-01
      for (const entry of this.entries) {
        const data = entry.data;
        if (data.length > 0xFFFFFFFF || localLength > 0xFFFFFFFF) throw new Error("ZIP32 boyut sınırı aşıldı.");
        const crc = crc32(data);
        const local = new Uint8Array(30 + entry.nameBytes.length);
        const lv = new DataView(local.buffer);
        u32(lv, 0, 0x04034B50); u16(lv, 4, 20); u16(lv, 6, 0x0800);
        u16(lv, 8, 0); u16(lv, 10, 0); u16(lv, 12, date);
        u32(lv, 14, crc); u32(lv, 18, data.length); u32(lv, 22, data.length);
        u16(lv, 26, entry.nameBytes.length); u16(lv, 28, 0);
        local.set(entry.nameBytes, 30);
        localParts.push(local, data);
        const central = new Uint8Array(46 + entry.nameBytes.length);
        const cv = new DataView(central.buffer);
        u32(cv, 0, 0x02014B50); u16(cv, 4, 20); u16(cv, 6, 20);
        u16(cv, 8, 0x0800); u16(cv, 10, 0); u16(cv, 12, 0); u16(cv, 14, date);
        u32(cv, 16, crc); u32(cv, 20, data.length); u32(cv, 24, data.length);
        u16(cv, 28, entry.nameBytes.length); u16(cv, 30, 0); u16(cv, 32, 0);
        u16(cv, 34, 0); u16(cv, 36, 0); u32(cv, 38, 0); u32(cv, 42, localLength);
        central.set(entry.nameBytes, 46);
        centralParts.push(central);
        localLength += local.length + data.length;
        centralLength += central.length;
      }
      if (localLength > 0xFFFFFFFF || centralLength > 0xFFFFFFFF) throw new Error("ZIP32 boyut sınırı aşıldı.");
      const end = new Uint8Array(22);
      const ev = new DataView(end.buffer);
      u32(ev, 0, 0x06054B50); u16(ev, 4, 0); u16(ev, 6, 0);
      u16(ev, 8, this.entries.length); u16(ev, 10, this.entries.length);
      u32(ev, 12, centralLength); u32(ev, 16, localLength); u16(ev, 20, 0);
      const bytes = join([...localParts, ...centralParts, end], localLength + centralLength + end.length);
      return new Blob([bytes], { type: "application/zip" });
    }
  }
  window.JSZip = JSZipCompatible;
})();