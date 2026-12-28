export function normalize(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export const normalizePlace = (value: string) =>
  normalize(value)
    .replace(/\b(?:city|municipality)\s+of\b/g, " ")
    .replace(/\b(city|municipality|barangay|brgy)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export function splitTopLevel(text: string, separators: RegExp): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === "(") depth++;
    if (char === ")") depth = Math.max(0, depth - 1);
    if (depth === 0) {
      const rest = text.slice(i);
      const match = separators.exec(rest);
      if (match && match.index === 0 && match[0].length > 0) {
        parts.push(current);
        current = "";
        i += match[0].length - 1;
        continue;
      }
    }
    current += char;
  }
  parts.push(current);
  return parts.map((part) => part.trim()).filter((part) => part.length > 0);
}

export function splitList(text: string): string[] {
  const parts: string[] = [];
  for (const piece of splitTopLevel(text, /^\s*[,;]\s*/)) {
    splitTopLevel(piece, /^(?:\s+and\s+|\s*&\s*)/i).forEach((word, i) => {
      const last = parts.length - 1;
      if (i > 0 && /^\d+$/.test(word) && /\d$/.test(parts[last])) {
        parts[last] += ` and ${word}`;
      } else {
        parts.push(word);
      }
    });
  }
  return parts
    .map((part) => part.replace(/^and\s+/i, "").replace(/[.\s]+$/g, ""))
    .filter((part) => part.length > 0);
}

/** Adds the comma missing in "A (x) B (y)". */
export function separateRunOns(text: string): string {
  let depth = 0;
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    out += char;
    if (char === "(") depth++;
    if (char !== ")") continue;
    depth = Math.max(0, depth - 1);
    if (depth === 0 && /^\s+[A-Za-z0-9]/.test(text.slice(i + 1))) out += ",";
  }
  return out;
}
