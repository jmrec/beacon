import { PMTiles } from "pmtiles";
import { repairMojibake } from "#/lib/mojibake.ts";
import { tileIdToPsgc } from "#/lib/psgc.ts";
import { cityNameFor, provinceNameFor } from "./benguet-map.ts";
import { canBeHomeArea, type HomeArea } from "./home-area.ts";
import {
  resolveNationalUtilityIds,
  utilitiesByMunicipalityTileId,
} from "./national-map.ts";
import type { AreaLabels } from "./sheet.ts";

export interface PolygonFeatureLike {
  geometry?: {
    type?: string;
    coordinates?: unknown;
  } | null;
  properties?: Record<string, unknown> | null;
}

function pointInRing(
  lng: number,
  lat: number,
  ring: readonly unknown[],
): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if (!Array.isArray(a) || !Array.isArray(b)) continue;
    const xi = a[0];
    const yi = a[1];
    const xj = b[0];
    const yj = b[1];
    if (
      typeof xi !== "number" ||
      typeof yi !== "number" ||
      typeof xj !== "number" ||
      typeof yj !== "number"
    ) {
      continue;
    }
    const intersects =
      yi > lat !== yj > lat &&
      lng < ((xj - xi) * (lat - yi)) / (yj - yi || Number.EPSILON) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function pointInPolygonRings(
  lng: number,
  lat: number,
  rings: readonly unknown[],
): boolean {
  if (rings.length === 0 || !Array.isArray(rings[0])) return false;
  if (!pointInRing(lng, lat, rings[0])) return false;
  for (let i = 1; i < rings.length; i++) {
    const hole = rings[i];
    if (Array.isArray(hole) && pointInRing(lng, lat, hole)) return false;
  }
  return true;
}

export function pointInGeometry(
  coords: { longitude: number; latitude: number },
  geometry: PolygonFeatureLike["geometry"],
): boolean {
  if (!geometry?.coordinates || !Array.isArray(geometry.coordinates)) {
    return false;
  }
  const { longitude: lng, latitude: lat } = coords;
  if (geometry.type === "Polygon") {
    return pointInPolygonRings(lng, lat, geometry.coordinates);
  }
  if (geometry.type === "MultiPolygon") {
    for (const poly of geometry.coordinates) {
      if (Array.isArray(poly) && pointInPolygonRings(lng, lat, poly)) {
        return true;
      }
    }
  }
  return false;
}

export function findFeatureAtPoint<T extends PolygonFeatureLike>(
  coords: { longitude: number; latitude: number },
  features: readonly T[],
  excludeSubMun = false,
): T | null {
  for (const feature of features) {
    if (excludeSubMun && feature.properties?.geo_level === "SubMun") continue;
    if (pointInGeometry(coords, feature.geometry)) return feature;
  }
  return null;
}

export interface LocatedAreaResolution {
  homeArea: HomeArea;
  utilityId: string | undefined;
}

export function geolocationErrorMessage(error: unknown): string {
  if (error && typeof error === "object") {
    const candidate = error as { code?: unknown; message?: unknown };
    if (candidate.code === 1) {
      return "Location access was denied. Enable it in your browser settings.";
    }
    if (candidate.code === 3) {
      return "Location timed out. Try again or check your device's location services.";
    }
    if (candidate.code === 2) {
      return "Location unavailable. Check that Location Services are enabled for your browser in device/OS settings.";
    }
    if (typeof candidate.message === "string" && candidate.message.length > 0) {
      return candidate.message;
    }
  }
  return "Couldn't get your location. Check your device's location services.";
}

class ProtoReader {
  private pos = 0;
  private readonly view: DataView;

  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  get eof(): boolean {
    return this.pos >= this.bytes.length;
  }

  varint(): bigint {
    let result = 0n;
    let shift = 0n;
    while (this.pos < this.bytes.length) {
      const byte = this.bytes[this.pos++] ?? 0;
      result |= BigInt(byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) return result;
      shift += 7n;
    }
    return result;
  }

  field(): { fieldNumber: number; wireType: number } {
    const key = this.varint();
    return {
      fieldNumber: Number(key >> 3n),
      wireType: Number(key & 7n),
    };
  }

  bytesField(): Uint8Array {
    const length = Number(this.varint());
    const end = Math.min(this.pos + length, this.bytes.length);
    const slice = this.bytes.subarray(this.pos, end);
    this.pos = end;
    return slice;
  }

  float32(): number {
    const value = this.view.getFloat32(this.pos, true);
    this.pos += 4;
    return value;
  }

  float64(): number {
    const value = this.view.getFloat64(this.pos, true);
    this.pos += 8;
    return value;
  }

  skip(wireType: number): void {
    if (wireType === 0) {
      this.varint();
    } else if (wireType === 1) {
      this.pos += 8;
    } else if (wireType === 2) {
      this.bytesField();
    } else if (wireType === 5) {
      this.pos += 4;
    } else {
      this.pos = this.bytes.length;
    }
    if (this.pos > this.bytes.length) this.pos = this.bytes.length;
  }
}

const decoder = new TextDecoder();

function decodeValue(bytes: Uint8Array): unknown {
  const reader = new ProtoReader(bytes);
  let value: unknown;
  while (!reader.eof) {
    const { fieldNumber, wireType } = reader.field();
    if (fieldNumber === 1 && wireType === 2) {
      value = decoder.decode(reader.bytesField());
    } else if (fieldNumber === 2 && wireType === 5) {
      value = reader.float32();
    } else if (fieldNumber === 3 && wireType === 1) {
      value = reader.float64();
    } else if (fieldNumber === 4 && wireType === 0) {
      value = Number(BigInt.asIntN(64, reader.varint()));
    } else if (fieldNumber === 5 && wireType === 0) {
      value = Number(reader.varint());
    } else if (fieldNumber === 6 && wireType === 0) {
      const raw = reader.varint();
      value = Number((raw >> 1n) ^ -(raw & 1n));
    } else if (fieldNumber === 7 && wireType === 0) {
      value = reader.varint() !== 0n;
    } else {
      reader.skip(wireType);
    }
  }
  return value;
}

function decodePackedUint32(bytes: Uint8Array): number[] {
  const reader = new ProtoReader(bytes);
  const values: number[] = [];
  while (!reader.eof) values.push(Number(reader.varint()));
  return values;
}

function zigzag(value: number): number {
  return value % 2 === 0 ? value / 2 : -(value + 1) / 2;
}

function tilePointToLngLat(
  px: number,
  py: number,
  extent: number,
  z: number,
  tileX: number,
  tileY: number,
): [number, number] {
  const size = 2 ** z;
  const globalX = (tileX + px / extent) / size;
  const globalY = (tileY + py / extent) / size;
  const longitude = globalX * 360 - 180;
  const latitude =
    (Math.atan(Math.sinh(Math.PI * (1 - 2 * globalY))) * 180) / Math.PI;
  return [longitude, latitude];
}

function ringArea2(ring: readonly [number, number][]): number {
  let area = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const a = ring[i] ?? [0, 0];
    const b = ring[i + 1] ?? [0, 0];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area;
}

function decodePolygonGeometry(
  commands: readonly number[],
  extent: number,
  z: number,
  tileX: number,
  tileY: number,
): PolygonFeatureLike["geometry"] | null {
  const rings: [number, number][][] = [];
  let current: [number, number][] | null = null;
  let cursorX = 0;
  let cursorY = 0;
  let i = 0;

  while (i < commands.length) {
    const command = (commands[i++] ?? 0) & 0x7;
    const count = (commands[i - 1] ?? 0) >>> 3;
    if (command === 1 || command === 2) {
      for (let n = 0; n < count; n++) {
        if (i + 1 >= commands.length) break;
        cursorX += zigzag(commands[i++] ?? 0);
        cursorY += zigzag(commands[i++] ?? 0);
        if (command === 1) {
          if (current && current.length > 0) rings.push(current);
          current = [[cursorX, cursorY]];
        } else {
          current ??= [];
          current.push([cursorX, cursorY]);
        }
      }
    } else if (command === 7 && current && current.length > 0) {
      const first = current[0] ?? [0, 0];
      const last = current[current.length - 1] ?? [0, 0];
      if (first[0] !== last[0] || first[1] !== last[1]) {
        current.push([first[0], first[1]]);
      }
      rings.push(current);
      current = null;
    }
  }
  if (current && current.length > 0) {
    const first = current[0] ?? [0, 0];
    const last = current[current.length - 1] ?? [0, 0];
    if (first[0] !== last[0] || first[1] !== last[1]) {
      current.push([first[0], first[1]]);
    }
    rings.push(current);
  }

  const polygons: [number, number][][][] = [];
  let polygon: [number, number][][] | null = null;
  for (const ring of rings) {
    const area = ringArea2(ring);
    if (area === 0) continue;
    // MVT tiles use screen coordinates (y grows downward), where exterior
    // rings are clockwise and therefore have a positive signed area.
    if (area > 0) {
      polygon = [];
      polygons.push(polygon);
    } else if (!polygon) {
      continue;
    }
    polygon?.push(
      ring.map(([px, py]) =>
        tilePointToLngLat(px, py, extent, z, tileX, tileY),
      ),
    );
  }

  if (polygons.length === 0) return null;
  if (polygons.length === 1) {
    return { type: "Polygon", coordinates: polygons[0] };
  }
  return { type: "MultiPolygon", coordinates: polygons };
}

function decodeFeature(
  bytes: Uint8Array,
  keys: readonly string[],
  values: readonly unknown[],
  extent: number,
  z: number,
  tileX: number,
  tileY: number,
): PolygonFeatureLike | null {
  const reader = new ProtoReader(bytes);
  let type = 0;
  const tags: number[] = [];
  const geometry: number[] = [];
  while (!reader.eof) {
    const { fieldNumber, wireType } = reader.field();
    if (fieldNumber === 2 && wireType === 2) {
      tags.push(...decodePackedUint32(reader.bytesField()));
    } else if (fieldNumber === 2 && wireType === 0) {
      tags.push(Number(reader.varint()));
    } else if (fieldNumber === 3 && wireType === 0) {
      type = Number(reader.varint());
    } else if (fieldNumber === 4 && wireType === 2) {
      geometry.push(...decodePackedUint32(reader.bytesField()));
    } else if (fieldNumber === 4 && wireType === 0) {
      geometry.push(Number(reader.varint()));
    } else {
      reader.skip(wireType);
    }
  }
  if (type !== 3) return null;
  const decoded = decodePolygonGeometry(geometry, extent, z, tileX, tileY);
  if (!decoded) return null;
  const properties: Record<string, unknown> = {};
  for (let i = 0; i + 1 < tags.length; i += 2) {
    const key = keys[tags[i] ?? -1];
    if (key === undefined) continue;
    properties[key] = values[tags[i + 1] ?? -1];
  }
  return { geometry: decoded, properties };
}

interface DecodedLayer {
  name: string;
  keys: string[];
  values: unknown[];
  extent: number;
  features: Uint8Array[];
}

function decodeLayer(bytes: Uint8Array): DecodedLayer {
  const reader = new ProtoReader(bytes);
  const layer: DecodedLayer = {
    name: "",
    keys: [],
    values: [],
    extent: 4096,
    features: [],
  };
  while (!reader.eof) {
    const { fieldNumber, wireType } = reader.field();
    if (fieldNumber === 1 && wireType === 2) {
      layer.name = decoder.decode(reader.bytesField());
    } else if (fieldNumber === 2 && wireType === 2) {
      layer.features.push(reader.bytesField());
    } else if (fieldNumber === 3 && wireType === 2) {
      layer.keys.push(decoder.decode(reader.bytesField()));
    } else if (fieldNumber === 4 && wireType === 2) {
      layer.values.push(decodeValue(reader.bytesField()));
    } else if (fieldNumber === 5 && wireType === 0) {
      layer.extent = Number(reader.varint());
    } else {
      reader.skip(wireType);
    }
  }
  return layer;
}

export function decodeMvtLayerPolygons(
  bytes: Uint8Array,
  layerNames: readonly string[],
  z: number,
  x: number,
  y: number,
): Record<string, PolygonFeatureLike[]> {
  const result: Record<string, PolygonFeatureLike[]> = {};
  for (const name of layerNames) result[name] = [];
  const reader = new ProtoReader(bytes);
  while (!reader.eof) {
    const { fieldNumber, wireType } = reader.field();
    if (fieldNumber === 3 && wireType === 2) {
      const layer = decodeLayer(reader.bytesField());
      if (!layerNames.includes(layer.name)) continue;
      const target = result[layer.name] ?? [];
      result[layer.name] = target;
      for (const featureBytes of layer.features) {
        const feature = decodeFeature(
          featureBytes,
          layer.keys,
          layer.values,
          layer.extent,
          z,
          x,
          y,
        );
        if (feature) target.push(feature);
      }
    } else {
      reader.skip(wireType);
    }
  }
  return result;
}

export function lngLatToTile(
  longitude: number,
  latitude: number,
  zoom: number,
): { x: number; y: number } {
  const size = 2 ** zoom;
  const clampedLatitude = Math.max(
    -85.05112878,
    Math.min(85.05112878, latitude),
  );
  const latRad = (clampedLatitude * Math.PI) / 180;
  const rawX = Math.floor(((longitude + 180) / 360) * size);
  const rawY = Math.floor(
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) *
      size,
  );
  const clamp = (value: number) => Math.min(Math.max(value, 0), size - 1);
  return { x: clamp(rawX), y: clamp(rawY) };
}

type PmtilesArchive = Pick<PMTiles, "getZxy">;

const archives = new Map<string, PmtilesArchive>();
const BOUNDARY_LOAD_ERROR =
  "Could not load boundary data for your location. Check your connection and try again.";

function isAbortError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error as { name?: unknown }).name === "AbortError"
  );
}

export async function locateAreaFromPmtiles(
  coords: { longitude: number; latitude: number },
  options: {
    pmtilesUrl: string;
    currentUtilityId: string;
    zoom?: number;
    signal?: AbortSignal;
    createArchive?: (url: string) => PmtilesArchive;
  },
): Promise<LocatedAreaResolution | null> {
  const zoom = options.zoom ?? 12;
  const tile = lngLatToTile(coords.longitude, coords.latitude, zoom);
  let archive = archives.get(options.pmtilesUrl);
  try {
    if (!archive) {
      archive = options.createArchive
        ? options.createArchive(options.pmtilesUrl)
        : new PMTiles(options.pmtilesUrl);
      archives.set(options.pmtilesUrl, archive);
    }
    const response = await archive.getZxy(zoom, tile.x, tile.y, options.signal);
    if (!response?.data || response.data.byteLength === 0) {
      return null;
    }
    const bytes =
      response.data instanceof Uint8Array
        ? response.data
        : new Uint8Array(response.data);
    const layers = decodeMvtLayerPolygons(
      bytes,
      ["PH_Adm4_BgySubMuns", "PH_Adm3_MuniCities"],
      zoom,
      tile.x,
      tile.y,
    );
    return resolveLocatedArea({
      coords,
      barangayFeatures: layers.PH_Adm4_BgySubMuns ?? [],
      cityFeatures: layers.PH_Adm3_MuniCities ?? [],
      currentUtilityId: options.currentUtilityId,
    });
  } catch (error) {
    if (isAbortError(error)) throw error;
    archives.delete(options.pmtilesUrl);
    throw new Error(BOUNDARY_LOAD_ERROR);
  }
}

function textProp(
  props: Record<string, unknown> | null | undefined,
  key: string,
): string | undefined {
  const val = props?.[key];
  if (val == null) return undefined;
  const text = repairMojibake(String(val)).trim();
  return text.length > 0 ? text : undefined;
}

export function resolveLocatedArea({
  coords,
  barangayFeatures,
  cityFeatures,
  currentUtilityId,
  cityNames,
  provinceNames,
}: {
  coords: { longitude: number; latitude: number };
  barangayFeatures: readonly PolygonFeatureLike[];
  cityFeatures: readonly PolygonFeatureLike[];
  currentUtilityId: string;
  cityNames?: Record<string, string>;
  provinceNames?: Record<string, string>;
}): LocatedAreaResolution | null {
  const barangay = findFeatureAtPoint(coords, barangayFeatures, true);
  const city = findFeatureAtPoint(coords, cityFeatures, false);
  const bProps = barangay?.properties ?? null;
  const cProps = city?.properties ?? null;

  const barangayPcode =
    bProps?.adm4_psgc != null ? tileIdToPsgc(bProps.adm4_psgc) : undefined;
  const cityPcode =
    cProps?.adm3_psgc != null
      ? tileIdToPsgc(cProps.adm3_psgc)
      : bProps?.adm3_psgc != null
        ? tileIdToPsgc(bProps.adm3_psgc)
        : undefined;

  const utilityProps = cProps ?? bProps;
  const candidateUtilities = utilityProps
    ? resolveNationalUtilityIds(utilityProps, "city", undefined)
    : [];
  const fallbackUtilities =
    candidateUtilities.length > 0 || !cityPcode
      ? candidateUtilities
      : (utilitiesByMunicipalityTileId().get(Number(cityPcode)) ?? []);
  const utilityId = fallbackUtilities.includes(currentUtilityId)
    ? currentUtilityId
    : fallbackUtilities[0];

  const cityLabel =
    textProp(cProps, "adm3_en") ??
    textProp(bProps, "adm3_en") ??
    cityNameFor(cityPcode, cityNames);
  const provinceLabel =
    textProp(cProps, "adm2_en") ??
    textProp(bProps, "adm2_en") ??
    provinceNameFor(cityPcode ?? barangayPcode, provinceNames);

  if (barangayPcode && canBeHomeArea(barangayPcode)) {
    const primary = textProp(bProps, "adm4_en");
    if (primary) {
      const secondary = [cityLabel, provinceLabel].filter(Boolean).join(", ");
      const labels: AreaLabels = {
        primary,
        ...(secondary ? { secondary } : {}),
      };
      return {
        homeArea: {
          pcode: barangayPcode,
          labels,
          ...(utilityId ? { utilityId } : {}),
        },
        utilityId,
      };
    }
  }

  if (cityPcode && canBeHomeArea(cityPcode) && cityLabel) {
    const labels: AreaLabels = {
      primary: cityLabel,
      ...(provinceLabel ? { secondary: provinceLabel } : {}),
    };
    return {
      homeArea: {
        pcode: cityPcode,
        labels,
        ...(utilityId ? { utilityId } : {}),
      },
      utilityId,
    };
  }

  return null;
}
