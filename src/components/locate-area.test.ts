import { describe, expect, it } from "vitest";
import {
  decodeMvtLayerPolygons,
  findFeatureAtPoint,
  geolocationErrorMessage,
  lngLatToTile,
  locateAreaFromPmtiles,
  pointInGeometry,
  resolveLocatedArea,
} from "./locate-area.ts";

const SQUARE = [
  [
    [120.5, 16.4],
    [120.6, 16.4],
    [120.6, 16.5],
    [120.5, 16.5],
    [120.5, 16.4],
  ],
];

describe("pointInGeometry", () => {
  it("matches points inside a polygon and excludes points outside or in holes", () => {
    const polyWithHole = {
      type: "Polygon",
      coordinates: [
        SQUARE[0],
        [
          [120.54, 16.44],
          [120.56, 16.44],
          [120.56, 16.46],
          [120.54, 16.46],
          [120.54, 16.44],
        ],
      ],
    };
    expect(
      pointInGeometry({ longitude: 120.52, latitude: 16.42 }, polyWithHole),
    ).toBe(true);
    expect(
      pointInGeometry({ longitude: 120.55, latitude: 16.45 }, polyWithHole),
    ).toBe(false);
    expect(
      pointInGeometry({ longitude: 121.0, latitude: 14.5 }, polyWithHole),
    ).toBe(false);
    // Point directly left of the polygon at the same latitude (even crossings)
    // and point on the top horizontal edge stay outside.
    expect(
      pointInGeometry({ longitude: 120.4, latitude: 16.45 }, polyWithHole),
    ).toBe(false);
    expect(
      pointInGeometry({ longitude: 120.55, latitude: 16.5 }, polyWithHole),
    ).toBe(false);
  });

  it("supports MultiPolygon geometries across non-first islands", () => {
    const island = [
      [
        [121.0, 14.4],
        [121.1, 14.4],
        [121.1, 14.5],
        [121.0, 14.5],
        [121.0, 14.4],
      ],
    ];
    const multi = {
      type: "MultiPolygon",
      coordinates: [SQUARE, island],
    };
    expect(pointInGeometry({ longitude: 120.55, latitude: 16.45 }, multi)).toBe(
      true,
    );
    expect(pointInGeometry({ longitude: 121.05, latitude: 14.45 }, multi)).toBe(
      true,
    );
  });
});

describe("findFeatureAtPoint", () => {
  it("skips Manila SubMun polygons when excludeSubMun is true", () => {
    const features = [
      {
        geometry: { type: "Polygon", coordinates: SQUARE },
        properties: { geo_level: "SubMun", adm4_en: "Sampaloc" },
      },
      {
        geometry: { type: "Polygon", coordinates: SQUARE },
        properties: { geo_level: "Bgy", adm4_en: "Barangay 395" },
      },
    ];
    expect(
      findFeatureAtPoint({ longitude: 120.55, latitude: 16.45 }, features, true)
        ?.properties?.adm4_en,
    ).toBe("Barangay 395");
  });
});

describe("resolveLocatedArea", () => {
  it("resolves barangay, labels, and switches utility from coordinates", () => {
    const result = resolveLocatedArea({
      coords: { longitude: 120.55, latitude: 16.45 },
      barangayFeatures: [
        {
          geometry: { type: "Polygon", coordinates: SQUARE },
          properties: {
            adm4_psgc: 1430300001,
            adm4_en: "Session Road Area",
            adm3_psgc: 1430300000,
          },
        },
      ],
      cityFeatures: [
        {
          geometry: { type: "Polygon", coordinates: SQUARE },
          properties: {
            adm3_psgc: 1430300000,
            adm3_en: "City of Baguio",
            adm2_en: "Benguet",
          },
        },
      ],
      currentUtilityId: "aleco",
    });

    expect(result).toEqual({
      homeArea: {
        pcode: "1430300001",
        labels: {
          primary: "Session Road Area",
          secondary: "City of Baguio, Benguet",
        },
        utilityId: "beneco",
      },
      utilityId: "beneco",
    });
  });

  it("falls back to city when no barangay matches", () => {
    const result = resolveLocatedArea({
      coords: { longitude: 120.55, latitude: 16.45 },
      barangayFeatures: [],
      cityFeatures: [
        {
          geometry: { type: "Polygon", coordinates: SQUARE },
          properties: {
            adm3_psgc: 1430300000,
            adm3_en: "City of Baguio",
            adm2_en: "Benguet",
          },
        },
      ],
      currentUtilityId: "aleco",
    });

    expect(result).toEqual({
      homeArea: {
        pcode: "1430300000",
        labels: {
          primary: "City of Baguio",
          secondary: "Benguet",
        },
        utilityId: "beneco",
      },
      utilityId: "beneco",
    });
  });

  it("returns null when point is outside all features", () => {
    expect(
      resolveLocatedArea({
        coords: { longitude: 0, latitude: 0 },
        barangayFeatures: [
          {
            geometry: { type: "Polygon", coordinates: SQUARE },
            properties: { adm4_psgc: 1430300001, adm4_en: "Session Road Area" },
          },
        ],
        cityFeatures: [],
        currentUtilityId: "beneco",
      }),
    ).toBeNull();
  });

  it("retains currentUtilityId when a municipality is shared by multiple utilities", () => {
    // 0305405000 (Candaba) is served by both meralco and pelco-i.
    const result = resolveLocatedArea({
      coords: { longitude: 120.55, latitude: 16.45 },
      barangayFeatures: [],
      cityFeatures: [
        {
          geometry: { type: "Polygon", coordinates: SQUARE },
          properties: { adm3_psgc: 305405000, adm3_en: "Candaba" },
        },
      ],
      currentUtilityId: "pelco-i",
    });
    expect(result?.utilityId).toBe("pelco-i");
    expect(result?.homeArea.utilityId).toBe("pelco-i");
  });

  it("skips Manila SubMun polygons inside resolveLocatedArea", () => {
    const result = resolveLocatedArea({
      coords: { longitude: 120.55, latitude: 16.45 },
      barangayFeatures: [
        {
          geometry: { type: "Polygon", coordinates: SQUARE },
          properties: {
            geo_level: "SubMun",
            adm4_psgc: 1380601001,
            adm4_en: "Sampaloc",
          },
        },
        {
          geometry: { type: "Polygon", coordinates: SQUARE },
          properties: {
            geo_level: "Bgy",
            adm4_psgc: 1380601395,
            adm4_en: "Barangay 395",
          },
        },
      ],
      cityFeatures: [],
      currentUtilityId: "meralco",
    });
    expect(result?.homeArea.pcode).toBe("1380601395");
    expect(result?.homeArea.labels.primary).toBe("Barangay 395");
  });

  it("zero-pads leading-zero numeric PSGCs and falls back to barangay adm3_psgc for names", () => {
    const result = resolveLocatedArea({
      coords: { longitude: 120.55, latitude: 16.45 },
      barangayFeatures: [
        {
          geometry: { type: "Polygon", coordinates: SQUARE },
          properties: {
            adm4_psgc: 500503002,
            adm4_en: "Alobo",
            adm3_psgc: 500503000,
          },
        },
      ],
      cityFeatures: [],
      cityNames: { "0500503000": "Daraga" },
      provinceNames: { "0500500000": "Albay" },
      currentUtilityId: "beneco",
    });
    expect(result).toEqual({
      homeArea: {
        pcode: "0500503002",
        labels: {
          primary: "Alobo",
          secondary: "Daraga, Albay",
        },
        utilityId: "aleco",
      },
      utilityId: "aleco",
    });
  });
});

describe("geolocationErrorMessage", () => {
  const fallback =
    "Couldn't get your location. Check your device's location services.";

  it("formats denied, unavailable, timeout, and generic errors", () => {
    expect(geolocationErrorMessage({ code: 1, message: "" })).toBe(
      "Location access was denied. Enable it in your browser settings.",
    );
    expect(geolocationErrorMessage({ code: 2, message: "" })).toBe(
      "Location unavailable. Check that Location Services are enabled for your browser in device/OS settings.",
    );
    expect(geolocationErrorMessage({ code: 3, message: "" })).toBe(
      "Location timed out. Try again or check your device's location services.",
    );
    expect(geolocationErrorMessage(new Error("Custom failure"))).toBe(
      "Custom failure",
    );
    expect(geolocationErrorMessage(new Error(""))).toBe(fallback);
    expect(geolocationErrorMessage({ code: 99, message: "" })).toBe(fallback);
    expect(geolocationErrorMessage({ message: "Plain object failure" })).toBe(
      "Plain object failure",
    );
    expect(geolocationErrorMessage(null)).toBe(fallback);
    expect(geolocationErrorMessage(undefined)).toBe(fallback);
    expect(geolocationErrorMessage(42)).toBe(fallback);
    expect(geolocationErrorMessage("unexpected")).toBe(fallback);
  });
});

describe("lngLatToTile", () => {
  it("computes the Baguio tile at zoom 12", () => {
    expect(lngLatToTile(120.596, 16.412, 12)).toEqual({ x: 3420, y: 1858 });
  });
});

const textEncoder = new TextEncoder();

function varint(value: number | bigint): number[] {
  let rest = typeof value === "bigint" ? value : BigInt(value);
  const out: number[] = [];
  do {
    let byte = Number(rest & 0x7fn);
    rest >>= 7n;
    if (rest > 0n) byte |= 0x80;
    out.push(byte);
  } while (rest > 0n);
  return out;
}

function fieldVarint(fieldNumber: number, value: number | bigint): number[] {
  return [...varint((fieldNumber << 3) | 0), ...varint(value)];
}

function fieldBytes(
  fieldNumber: number,
  data: number[] | Uint8Array,
): number[] {
  const bytes = data instanceof Uint8Array ? Array.from(data) : data;
  return [...varint((fieldNumber << 3) | 2), ...varint(bytes.length), ...bytes];
}

type SyntheticValue =
  | string
  | number
  | boolean
  | { uint: number }
  | { sint: number };

function encodeValue(value: SyntheticValue): number[] {
  if (typeof value === "string") {
    return fieldBytes(1, Array.from(textEncoder.encode(value)));
  }
  if (typeof value === "number") return fieldVarint(4, value);
  if (typeof value === "boolean") return fieldVarint(7, value ? 1 : 0);
  if ("uint" in value) return fieldVarint(5, value.uint);
  return fieldVarint(6, zigzagEncode(value.sint));
}

function command(id: number, count: number): number {
  return (id & 0x7) | (count << 3);
}

function zigzagEncode(value: number): number {
  return value >= 0 ? value * 2 : -value * 2 - 1;
}

function encodeGeometry(rings: readonly (readonly [number, number][])[]) {
  let cursorX = 0;
  let cursorY = 0;
  const out: number[] = [];
  for (const ring of rings) {
    const first = ring[0] ?? [0, 0];
    out.push(...varint(command(1, 1)));
    out.push(...varint(zigzagEncode(first[0] - cursorX)));
    out.push(...varint(zigzagEncode(first[1] - cursorY)));
    cursorX = first[0];
    cursorY = first[1];
    if (ring.length > 1) {
      out.push(...varint(command(2, ring.length - 1)));
      for (const point of ring.slice(1)) {
        out.push(...varint(zigzagEncode(point[0] - cursorX)));
        out.push(...varint(zigzagEncode(point[1] - cursorY)));
        cursorX = point[0];
        cursorY = point[1];
      }
    }
    out.push(...varint(command(7, 1)));
  }
  return out;
}

interface SyntheticFeature {
  properties: Record<string, SyntheticValue>;
  rings: readonly (readonly [number, number][])[];
}

function encodeLayer(
  name: string,
  features: readonly SyntheticFeature[],
  extent = 4096,
): number[] {
  const keys: string[] = [];
  const values: number[][] = [];
  const encodedFeatures = features.map((feature) => {
    const tags: number[] = [];
    for (const [key, value] of Object.entries(feature.properties)) {
      let keyIndex = keys.indexOf(key);
      if (keyIndex < 0) {
        keyIndex = keys.length;
        keys.push(key);
      }
      values.push(encodeValue(value));
      tags.push(...varint(keyIndex), ...varint(values.length - 1));
    }
    return [
      ...fieldBytes(2, tags),
      ...fieldVarint(3, 3),
      ...fieldBytes(4, encodeGeometry(feature.rings)),
    ];
  });
  const out: number[] = [
    ...fieldBytes(1, Array.from(textEncoder.encode(name))),
  ];
  for (const feature of encodedFeatures) out.push(...fieldBytes(2, feature));
  for (const key of keys) {
    out.push(...fieldBytes(3, Array.from(textEncoder.encode(key))));
  }
  for (const value of values) out.push(...fieldBytes(4, value));
  out.push(...fieldVarint(5, extent));
  out.push(...fieldVarint(15, 2));
  return out;
}

function encodeTile(layers: readonly { name: string; bytes: number[] }[]) {
  const out: number[] = [];
  for (const layer of layers) out.push(...fieldBytes(3, layer.bytes));
  return Uint8Array.from(out);
}

function tilePointLngLat(
  px: number,
  py: number,
  z: number,
  x: number,
  y: number,
) {
  const size = 2 ** z;
  const globalX = (x + px / 4096) / size;
  const globalY = (y + py / 4096) / size;
  return {
    longitude: globalX * 360 - 180,
    latitude:
      (Math.atan(Math.sinh(Math.PI * (1 - 2 * globalY))) * 180) / Math.PI,
  };
}

describe("decodeMvtLayerPolygons", () => {
  const target = { longitude: 120.596, latitude: 16.412 };
  const { x, y } = lngLatToTile(target.longitude, target.latitude, 12);

  const barangayLayer = encodeLayer("PH_Adm4_BgySubMuns", [
    {
      properties: {
        adm4_psgc: 1430300001,
        adm4_en: "Session Road Area",
        adm3_psgc: 1430300000,
      },
      rings: [
        [
          [200, 2400],
          [800, 2400],
          [800, 3000],
          [200, 3000],
        ],
        [
          [600, 2800],
          [600, 2900],
          [700, 2900],
          [700, 2800],
        ],
      ],
    },
    {
      properties: { adm4_en: "Two Islands", adm4_psgc: 1430300002 },
      rings: [
        [
          [100, 100],
          [300, 100],
          [300, 300],
          [100, 300],
        ],
        [
          [1000, 1000],
          [1200, 1000],
          [1200, 1200],
          [1000, 1200],
        ],
      ],
    },
  ]);
  const cityLayer = encodeLayer("PH_Adm3_MuniCities", [
    {
      properties: {
        adm3_psgc: 1430300000,
        adm3_en: "City of Baguio",
        adm2_en: "Benguet",
      },
      rings: [
        [
          [100, 2200],
          [900, 2200],
          [900, 3200],
          [100, 3200],
        ],
      ],
    },
  ]);
  const tile = encodeTile([
    { name: "PH_Adm4_BgySubMuns", bytes: barangayLayer },
    { name: "PH_Adm3_MuniCities", bytes: cityLayer },
    { name: "Other_Layer", bytes: encodeLayer("Other_Layer", []) },
  ]);

  it("decodes layers, properties, holes, and multipolygons", () => {
    const decoded = decodeMvtLayerPolygons(
      tile,
      ["PH_Adm4_BgySubMuns", "PH_Adm3_MuniCities", "Missing_Layer"],
      12,
      x,
      y,
    );
    expect(decoded.PH_Adm4_BgySubMuns).toHaveLength(2);
    expect(decoded.PH_Adm3_MuniCities).toHaveLength(1);
    expect(decoded.Missing_Layer).toEqual([]);

    const barangay = decoded.PH_Adm4_BgySubMuns?.[0];
    expect(barangay?.properties).toEqual({
      adm4_psgc: 1430300001,
      adm4_en: "Session Road Area",
      adm3_psgc: 1430300000,
    });
    expect(barangay?.geometry?.type).toBe("Polygon");
    expect(barangay?.geometry?.coordinates).toHaveLength(2);
    expect(pointInGeometry(target, barangay?.geometry)).toBe(true);
    expect(
      pointInGeometry(tilePointLngLat(650, 2850, 12, x, y), barangay?.geometry),
    ).toBe(false);

    const islands = decoded.PH_Adm4_BgySubMuns?.[1];
    expect(islands?.geometry?.type).toBe("MultiPolygon");
    expect(islands?.geometry?.coordinates).toHaveLength(2);
  });

  it("resolves decoded features to a HomeArea and serving utility", () => {
    const decoded = decodeMvtLayerPolygons(
      tile,
      ["PH_Adm4_BgySubMuns", "PH_Adm3_MuniCities"],
      12,
      x,
      y,
    );
    const result = resolveLocatedArea({
      coords: target,
      barangayFeatures: decoded.PH_Adm4_BgySubMuns ?? [],
      cityFeatures: decoded.PH_Adm3_MuniCities ?? [],
      currentUtilityId: "aleco",
    });
    expect(result).toEqual({
      homeArea: {
        pcode: "1430300001",
        labels: {
          primary: "Session Road Area",
          secondary: "City of Baguio, Benguet",
        },
        utilityId: "beneco",
      },
      utilityId: "beneco",
    });
  });
});

describe("locateAreaFromPmtiles", () => {
  const target = { longitude: 120.596, latitude: 16.412 };
  const { x, y } = lngLatToTile(target.longitude, target.latitude, 12);
  const layer = encodeLayer("PH_Adm4_BgySubMuns", [
    {
      properties: {
        adm4_psgc: { uint: 1430300001 },
        adm4_en: "Session Road Area",
        adm3_psgc: { uint: 1430300000 },
      },
      rings: [
        [
          [200, 2400],
          [800, 2400],
          [800, 3000],
          [200, 3000],
        ],
      ],
    },
  ]);
  const cityLayer = encodeLayer("PH_Adm3_MuniCities", [
    {
      properties: {
        adm3_psgc: { uint: 1430300000 },
        adm3_en: "City of Baguio",
        adm2_en: "Benguet",
      },
      rings: [
        [
          [100, 2200],
          [900, 2200],
          [900, 3200],
          [100, 3200],
        ],
      ],
    },
  ]);
  const tile = encodeTile([
    { name: "PH_Adm4_BgySubMuns", bytes: layer },
    { name: "PH_Adm3_MuniCities", bytes: cityLayer },
  ]);
  const expected = {
    homeArea: {
      pcode: "1430300001",
      labels: {
        primary: "Session Road Area",
        secondary: "City of Baguio, Benguet",
      },
      utilityId: "beneco",
    },
    utilityId: "beneco",
  };

  it("decodes uint and sint values and preserves leading-zero PSGC codes", () => {
    const typedLayer = encodeLayer("PH_Adm4_BgySubMuns", [
      {
        properties: {
          adm4_psgc: { uint: 500503002 },
          adm4_en: "Alobo",
          adm3_psgc: { uint: 500503000 },
          delta: { sint: -42 },
        },
        rings: [
          [
            [200, 2400],
            [800, 2400],
            [800, 3000],
            [200, 3000],
          ],
        ],
      },
    ]);
    const typedTile = encodeTile([
      { name: "PH_Adm4_BgySubMuns", bytes: typedLayer },
    ]);
    const decoded = decodeMvtLayerPolygons(
      typedTile,
      ["PH_Adm4_BgySubMuns"],
      12,
      x,
      y,
    );
    const feature = decoded.PH_Adm4_BgySubMuns?.[0];
    expect(feature?.properties).toEqual({
      adm4_psgc: 500503002,
      adm4_en: "Alobo",
      adm3_psgc: 500503000,
      delta: -42,
    });
    const result = resolveLocatedArea({
      coords: target,
      barangayFeatures: decoded.PH_Adm4_BgySubMuns ?? [],
      cityFeatures: [],
      currentUtilityId: "beneco",
      cityNames: { "0500503000": "Daraga" },
      provinceNames: { "0500500000": "Albay" },
    });
    expect(result).toEqual({
      homeArea: {
        pcode: "0500503002",
        labels: {
          primary: "Alobo",
          secondary: "Daraga, Albay",
        },
        utilityId: "aleco",
      },
      utilityId: "aleco",
    });
  });

  it("reuses cached archives across calls and forwards the abort signal", async () => {
    let created = 0;
    const calls: Array<{
      z: number;
      x: number;
      y: number;
      signal: AbortSignal | undefined;
    }> = [];
    const controller = new AbortController();
    const createArchive = (url: string) => {
      created += 1;
      expect(url).toBe("https://example.test/reuse.pmtiles");
      return {
        getZxy: async (
          z: number,
          tileX: number,
          tileY: number,
          signal?: AbortSignal,
        ) => {
          calls.push({ z, x: tileX, y: tileY, signal });
          return { data: tile.slice().buffer };
        },
      };
    };
    const options = {
      pmtilesUrl: "https://example.test/reuse.pmtiles",
      currentUtilityId: "aleco",
      createArchive,
      signal: controller.signal,
    };
    const first = await locateAreaFromPmtiles(target, options);
    const second = await locateAreaFromPmtiles(target, options);
    expect(first).toEqual(expected);
    expect(second).toEqual(expected);
    expect(created).toBe(1);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual({
      z: 12,
      x,
      y,
      signal: controller.signal,
    });
  });

  it("returns null when the tile is missing or empty", async () => {
    const missing = await locateAreaFromPmtiles(target, {
      pmtilesUrl: "https://example.test/missing.pmtiles",
      currentUtilityId: "aleco",
      createArchive: () => ({
        getZxy: async () => undefined,
      }),
    });
    expect(missing).toBeNull();
    const empty = await locateAreaFromPmtiles(target, {
      pmtilesUrl: "https://example.test/empty.pmtiles",
      currentUtilityId: "aleco",
      createArchive: () => ({
        getZxy: async () => ({ data: new ArrayBuffer(0) }),
      }),
    });
    expect(empty).toBeNull();
  });

  it("returns null when the coordinates are outside decoded boundaries", async () => {
    const size = 2 ** 12;
    const globalX = (x + 3500 / 4096) / size;
    const globalY = (y + 500 / 4096) / size;
    const outside = {
      longitude: globalX * 360 - 180,
      latitude:
        (Math.atan(Math.sinh(Math.PI * (1 - 2 * globalY))) * 180) / Math.PI,
    };
    const result = await locateAreaFromPmtiles(outside, {
      pmtilesUrl: "https://example.test/outside.pmtiles",
      currentUtilityId: "aleco",
      createArchive: () => ({
        getZxy: async () => ({ data: tile.slice().buffer }),
      }),
    });
    expect(result).toBeNull();
  });

  it("evicts an archive after a transient failure and succeeds on retry", async () => {
    let created = 0;
    let attempts = 0;
    const options = {
      pmtilesUrl: "https://example.test/retry.pmtiles",
      currentUtilityId: "aleco",
      createArchive: () => {
        created += 1;
        return {
          getZxy: async () => {
            attempts += 1;
            if (attempts === 1) throw new Error("network down");
            return { data: tile.slice().buffer };
          },
        };
      },
    };
    await expect(locateAreaFromPmtiles(target, options)).rejects.toThrow(
      "Could not load boundary data for your location. Check your connection and try again.",
    );
    const result = await locateAreaFromPmtiles(target, options);
    expect(result).toEqual(expected);
    expect(created).toBe(2);
    expect(attempts).toBe(2);
  });

  it("propagates load errors distinctly from a null no-match", async () => {
    await expect(
      locateAreaFromPmtiles(target, {
        pmtilesUrl: "https://example.test/failure.pmtiles",
        currentUtilityId: "aleco",
        createArchive: () => ({
          getZxy: async () => {
            throw new Error("offline");
          },
        }),
      }),
    ).rejects.toThrow(
      "Could not load boundary data for your location. Check your connection and try again.",
    );
  });
});
