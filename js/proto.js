// Minimaler Protobuf-Leser für die Konfigurationsblöcke moderner Anki-Dateien.
// Liefert pro Feldnummer eine Liste roher Werte (Zahl für varint, Uint8Array für Längen-Felder,
// DataView-Ausschnitt für fixed32/64).

export function decode(bytes) {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const out = new Map();
  let pos = 0;
  const varint = () => {
    let result = 0, shift = 0, b;
    do {
      b = buf[pos++];
      result += (b & 0x7f) * 2 ** shift; // ohne Bit-Operatoren, damit auch > 32 Bit stimmen
      shift += 7;
    } while (b & 0x80);
    return result;
  };
  while (pos < buf.length) {
    const key = varint();
    const field = Math.floor(key / 8), wire = key & 7;
    let val;
    if (wire === 0) val = varint();
    else if (wire === 1) { val = { fixed64: buf.subarray(pos, pos + 8) }; pos += 8; }
    else if (wire === 2) { const len = varint(); val = buf.subarray(pos, pos + len); pos += len; }
    else if (wire === 5) { val = { fixed32: buf.subarray(pos, pos + 4) }; pos += 4; }
    else throw new Error('Unbekannter Protobuf-Typ ' + wire);
    if (!out.has(field)) out.set(field, []);
    out.get(field).push(val);
  }
  return out;
}

const td = new TextDecoder();

export function str(msg, field, fallback = '') {
  const v = msg.get(field)?.at(-1);
  return v instanceof Uint8Array ? td.decode(v) : fallback;
}

export function num(msg, field, fallback = 0) {
  const v = msg.get(field)?.at(-1);
  return typeof v === 'number' ? v : fallback;
}

export function bool(msg, field) {
  return num(msg, field, 0) !== 0;
}

export function sub(msg, field) {
  const v = msg.get(field)?.at(-1);
  return v instanceof Uint8Array ? decode(v) : null;
}

export function subs(msg, field) {
  return (msg.get(field) || []).filter((v) => v instanceof Uint8Array).map(decode);
}

function f32(bytes) {
  return new DataView(bytes.buffer, bytes.byteOffset, 4).getFloat32(0, true);
}

/** float-Feld (einzeln, fixed32) */
export function float(msg, field, fallback = 0) {
  const v = msg.get(field)?.at(-1);
  if (v && v.fixed32) return f32(v.fixed32);
  return fallback;
}

/** repeated float, gepackt (wire 2) oder einzeln (wire 5) */
export function floats(msg, field) {
  const res = [];
  for (const v of msg.get(field) || []) {
    if (v instanceof Uint8Array) {
      for (let i = 0; i + 4 <= v.length; i += 4) res.push(f32(v.subarray(i, i + 4)));
    } else if (v && v.fixed32) res.push(f32(v.fixed32));
  }
  return res;
}

/** Rundet float32-Artefakte (0.8700000047 -> 0.87) */
export function tidy(x, digits = 4) {
  return Math.round(x * 10 ** digits) / 10 ** digits;
}
