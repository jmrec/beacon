import type { Clock } from "./types.ts";

export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }
}
