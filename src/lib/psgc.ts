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

const NCR_DISTRICTS: Record<string, string> = {
  "13806": "1303900000", // Manila (and its SubMun districts)
  "13805": "1307400000", // Mandaluyong
  "13807": "1307400000", // Marikina
  "13812": "1307400000", // Pasig
  "13813": "1307400000", // Quezon City
  "13814": "1307400000", // San Juan
  "13801": "1307500000", // Caloocan
  "13804": "1307500000", // Malabon
  "13809": "1307500000", // Navotas
  "13816": "1307500000", // Valenzuela
  "13802": "1307600000", // Las Pinas
  "13803": "1307600000", // Makati
  "13808": "1307600000", // Muntinlupa
  "13810": "1307600000", // Paranaque
  "13811": "1307600000", // Pasay
  "13815": "1307600000", // Taguig
  "13817": "1307600000", // Pateros
};

export function tilePsgcFor(code: string): string {
  if (/^19066\d{5}$/.test(code)) return `09066${code.slice(5)}`;
  return code;
}

export function provinceTilePcodes(muniPcode: string): string[] {
  const normalized = normalizeLegacyPcode(muniPcode);
  if (!normalized || !isPsgc(normalized)) return [];
  const district = NCR_DISTRICTS[normalized.slice(0, 5)];
  if (district) return [district];
  const province = pcodeAtLevel(normalized, "province");
  if (!province) return [];
  const cityPcode = pcodeAtLevel(normalized, "city") ?? normalized;
  if (HUC_PROVINCE[normalized.slice(0, 5)]) {
    const tileProvince = tilePsgcFor(province);
    const tileCity = tilePsgcFor(cityPcode);
    return tileProvince === tileCity
      ? [tileProvince]
      : [tileProvince, tileCity];
  }
  return [tilePsgcFor(province)];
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
