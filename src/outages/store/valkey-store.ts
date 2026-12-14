import type Valkey from "iovalkey";
import type { Advisory } from "../advisory/types.ts";
import {
  decodeAdvisory,
  decodeGap,
  decodePairSet,
  decodeResolution,
  encodeAdvisory,
  encodeGap,
  encodePairSet,
  encodeResolution,
} from "./codec.ts";
import {
  advisoryKey,
  indexScore,
  isExpired,
  isOpen,
  overlaps,
} from "./rules.ts";
import type {
  Gap,
  OutageStore,
  PairSet,
  SavedResolution,
  TimeRange,
} from "./types.ts";

export interface ValkeyOutageStoreOptions {
  client: Valkey;
  prefix?: string;
}

const RELEASE_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
end
return 0
`;

export class ValkeyOutageStore implements OutageStore {
  private readonly client: Valkey;
  private readonly prefix: string;

  constructor(options: ValkeyOutageStoreOptions) {
    this.client = options.client;
    this.prefix = options.prefix ?? "beacon:";
  }

  private key(name: string): string {
    return `${this.prefix}${name}`;
  }

  private advisoryKeyFor(id: string): string {
    return this.key(`advisory:${id}`);
  }

  async upsertAdvisories(advisories: readonly Advisory[]): Promise<void> {
    if (advisories.length === 0) return;
    const tx = this.client.multi();
    for (const advisory of advisories) {
      const id = advisoryKey(advisory);
      tx.set(this.advisoryKeyFor(id), encodeAdvisory(advisory));
      tx.zadd(this.key("advisories:index"), indexScore(advisory), id);
      if (isOpen(advisory)) tx.sadd(this.key("advisories:open"), id);
      else tx.srem(this.key("advisories:open"), id);
    }
    await this.exec(tx);
  }

  async listAdvisories(range: TimeRange): Promise<Advisory[]> {
    const ids = await this.client.zrangebyscore(
      this.key("advisories:index"),
      "-inf",
      range.to.getTime(),
    );
    const advisories = await this.loadAdvisories(ids);
    return advisories.filter((a) => overlaps(a, range));
  }

  async listOpenAdvisories(): Promise<Advisory[]> {
    const ids = await this.client.smembers(this.key("advisories:open"));
    return this.loadAdvisories(ids);
  }

  async savePairs(set: PairSet): Promise<void> {
    await this.client.set(this.key("pairs"), encodePairSet(set));
  }

  async loadPairs(): Promise<PairSet | null> {
    const json = await this.client.get(this.key("pairs"));
    return json ? decodePairSet(json) : null;
  }

  async extendCoverage(from: Date): Promise<void> {
    const current = await this.loadCoverageStart();
    if (!current || from < current) {
      await this.client.set(this.key("coverage:start"), from.toISOString());
    }
  }

  async loadCoverageStart(): Promise<Date | null> {
    const value = await this.client.get(this.key("coverage:start"));
    return value ? new Date(value) : null;
  }

  async recordGap(gap: Gap): Promise<void> {
    await this.client.zadd(this.key("gaps"), gap.at.getTime(), encodeGap(gap));
  }

  async listGaps(range: TimeRange): Promise<Gap[]> {
    const members = await this.client.zrangebyscore(
      this.key("gaps"),
      range.from.getTime(),
      range.to.getTime(),
    );
    return members.map(decodeGap);
  }

  async saveResolution(saved: SavedResolution): Promise<void> {
    await this.client.hset(
      this.key("resolutions"),
      saved.key,
      encodeResolution(saved),
    );
  }

  async loadResolutions(
    keys: readonly string[],
  ): Promise<Map<string, SavedResolution>> {
    const found = new Map<string, SavedResolution>();
    if (keys.length === 0) return found;
    const values = await this.client.hmget(this.key("resolutions"), ...keys);
    values.forEach((json, i) => {
      if (json) found.set(keys[i], decodeResolution(json));
    });
    return found;
  }

  async acquireLock(owner: string, ttlMs: number): Promise<boolean> {
    const result = await this.client.set(
      this.key("lock"),
      owner,
      "PX",
      ttlMs,
      "NX",
    );
    return result === "OK";
  }

  async releaseLock(owner: string): Promise<void> {
    await this.client.eval(RELEASE_SCRIPT, 1, this.key("lock"), owner);
  }

  async trim(before: Date): Promise<void> {
    const ids = await this.client.zrangebyscore(
      this.key("advisories:index"),
      "-inf",
      before.getTime(),
    );
    const advisories = await this.loadAdvisories(ids);
    const expired = advisories
      .filter((a) => isExpired(a, before))
      .map((a) => advisoryKey(a));
    const tx = this.client.multi();
    for (const id of expired) {
      tx.del(this.advisoryKeyFor(id));
      tx.zrem(this.key("advisories:index"), id);
      tx.srem(this.key("advisories:open"), id);
    }
    tx.zremrangebyscore(this.key("gaps"), "-inf", `(${before.getTime()}`);
    await this.exec(tx);
  }

  private async loadAdvisories(ids: string[]): Promise<Advisory[]> {
    if (ids.length === 0) return [];
    const values = await this.client.mget(
      ids.map((id) => this.advisoryKeyFor(id)),
    );
    return values.flatMap((json) => (json ? [decodeAdvisory(json)] : []));
  }

  private async exec(tx: ReturnType<Valkey["multi"]>): Promise<void> {
    const results = await tx.exec();
    const failed = results?.find(([error]) => error);
    if (failed?.[0]) throw failed[0];
  }
}
