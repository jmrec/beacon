const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

// Windows-1252 decoded the bytes 0x80-0x9F as these codepoints instead of the
// Latin-1 control characters, so map both forms back to the original byte.
const CP1252_TO_BYTE = new Map<number, number>([
  [0x20ac, 0x80],
  [0x201a, 0x82],
  [0x0192, 0x83],
  [0x201e, 0x84],
  [0x2026, 0x85],
  [0x2020, 0x86],
  [0x2021, 0x87],
  [0x02c6, 0x88],
  [0x2030, 0x89],
  [0x0160, 0x8a],
  [0x2039, 0x8b],
  [0x0152, 0x8c],
  [0x017d, 0x8e],
  [0x2018, 0x91],
  [0x2019, 0x92],
  [0x201c, 0x93],
  [0x201d, 0x94],
  [0x2022, 0x95],
  [0x2013, 0x96],
  [0x2014, 0x97],
  [0x02dc, 0x98],
  [0x2122, 0x99],
  [0x0161, 0x9a],
  [0x203a, 0x9b],
  [0x0153, 0x9c],
  [0x017e, 0x9e],
  [0x0178, 0x9f],
]);

function byteValue(char: string): number {
  const code = char.charCodeAt(0);
  if (code <= 0xff) return code;
  return CP1252_TO_BYTE.get(code) ?? -1;
}

export function repairMojibake(value: string): string {
  if (!/[\u00c2\u00c3\u00e2]/.test(value)) return value;

  let result = "";
  let changed = false;
  let i = 0;
  while (i < value.length) {
    const lead = value.charCodeAt(i);
    if (lead === 0xc2 || lead === 0xc3 || lead === 0xe2) {
      const length = lead === 0xe2 ? 3 : 2;
      if (i + length <= value.length) {
        const bytes = new Uint8Array(length);
        bytes[0] = lead;
        let valid = true;
        for (let j = 1; j < length; j++) {
          const next = byteValue(value[i + j]);
          if (next < 0x80 || next > 0xbf) {
            valid = false;
            break;
          }
          bytes[j] = next;
        }
        if (valid) {
          try {
            result += utf8Decoder.decode(bytes);
            i += length;
            changed = true;
            continue;
          } catch {
            // Not valid UTF-8; leave the candidate sequence untouched.
          }
        }
      }
    }
    result += value[i];
    i += 1;
  }
  return changed ? result : value;
}
