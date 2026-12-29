export type AreaLevel = "barangay" | "city" | "province";

const PSGC = /^\d{10}$/;

export function isPsgc(code: string): boolean {
  return PSGC.test(code);
}

export function areaLevelOfPsgc(code: string): AreaLevel | null {
  if (!isPsgc(code)) return null;
  if (!code.endsWith("000")) return "barangay";
  if (!code.endsWith("00000")) return "city";
  return Number(code.slice(2, 5)) >= 300 ? "city" : "province";
}

export function normalizeLegacyPcode(
  code: string | undefined,
): string | undefined {
  if (!code) return undefined;
  if (PSGC.test(code)) return code;
  if (code === "PH14011") return "1401100000";
  if (code === "PH1401102") return "1430300000";
  let match = /^PH1401102(\d{3})$/.exec(code);
  if (match) return `1430300${match[1]}`;
  match = /^PH14011(\d{2})$/.exec(code);
  if (match) return `14011${match[1]}000`;
  match = /^PH14011(\d{2})(\d{3})$/.exec(code);
  if (match) return `14011${match[1]}${match[2]}`;
  return code;
}

const HUC_PROVINCE: Record<string, string> = {
  "14303": "1401100000",
  "04312": "0405600000",
  "07306": "0702200000",
  "07313": "0702200000",
};

export function pcodeAtLevel(
  code: string | undefined,
  level: AreaLevel,
): string | undefined {
  const normalized = normalizeLegacyPcode(code);
  if (!normalized || !isPsgc(normalized)) return undefined;
  const kind = areaLevelOfPsgc(normalized);
  if (level === "barangay") return kind === "barangay" ? normalized : undefined;
  if (level === "city") {
    if (kind === "province") return undefined;
    return `${normalized.slice(0, 7)}000`;
  }
  return (
    HUC_PROVINCE[normalized.slice(0, 5)] ?? `${normalized.slice(0, 5)}00000`
  );
}

export function psgcToTileId(code: string): number {
  return Number(code);
}

export function tileIdToPsgc(id: unknown): string {
  if (typeof id === "number" && Number.isFinite(id)) {
    return String(Math.trunc(id)).padStart(10, "0");
  }
  if (
    typeof id === "string" &&
    id.trim() !== "" &&
    Number.isFinite(Number(id))
  ) {
    return String(Math.trunc(Number(id))).padStart(10, "0");
  }
  return String(id ?? "");
}
