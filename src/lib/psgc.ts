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
  "03301": "0305400000", // Angeles -> Pampanga
  "03314": "0307100000", // Olongapo -> Zambales
  "04312": "0405600000", // Lucena -> Quezon
  "06310": "0603000000", // Iloilo City -> Iloilo
  "07306": "0702200000", // Cebu City -> Cebu
  "07311": "0702200000", // Lapu-Lapu -> Cebu
  "07313": "0702200000", // Mandaue -> Cebu
  "08316": "0803700000", // Tacloban -> Leyte
  "09317": "0907300000", // Zamboanga City -> Zamboanga del Sur
  "10305": "1004300000", // Cagayan de Oro -> Misamis Oriental
  "10309": "1003500000", // Iligan -> Lanao del Norte
  "11307": "1102400000", // Davao City -> Davao del Sur
  "12308": "1206300000", // General Santos -> South Cotabato
  "14303": "1401100000", // Baguio -> Benguet
  "16304": "1600200000", // Butuan -> Agusan del Norte
  "17315": "1705300000", // Puerto Princesa -> Palawan
  "18302": "1804500000", // Bacolod -> Negros Occidental (NIR)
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
