import { createIsomorphicFn } from "@tanstack/react-start";
import { getCookie } from "@tanstack/react-start/server";
import { useSyncExternalStore } from "react";

export const START_PAGES = [
  { value: "summary", to: "/summary", label: "Summary" },
  { value: "map", to: "/map", label: "Map" },
  { value: "outages", to: "/outages", label: "Outages" },
  { value: "uptime", to: "/uptime", label: "Uptime" },
  { value: "feeders", to: "/feeders", label: "Feeders" },
] as const;

export type StartPage = (typeof START_PAGES)[number]["value"];
export type StartPath = (typeof START_PAGES)[number]["to"];

export const DEFAULT_START_PAGE: StartPage = "summary";

// A cookie, not localStorage, so the server can redirect "/" before rendering.
export const START_COOKIE = "beacon-start";
const CHANGE = "beacon:start-page-change";
const YEAR_S = 60 * 60 * 24 * 365;

export function parseStartPage(raw: string | null | undefined): StartPage {
  return START_PAGES.find((p) => p.value === raw)?.value ?? DEFAULT_START_PAGE;
}

export function startPath(page: StartPage): StartPath {
  return START_PAGES.find((p) => p.value === page)?.to ?? "/summary";
}

/** One cookie's value from a `document.cookie` / `Cookie` header string. */
export function cookieValue(header: string, name: string): string | undefined {
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return decodeURIComponent(rest.join("="));
  }
  return undefined;
}

export const readStartPage = createIsomorphicFn()
  .server(() => parseStartPage(getCookie(START_COOKIE)))
  .client(() => parseStartPage(cookieValue(document.cookie, START_COOKIE)));

export function saveStartPage(page: StartPage) {
  // biome-ignore lint/suspicious/noDocumentCookie: a plain first-party preference cookie
  document.cookie = `${START_COOKIE}=${page}; Path=/; Max-Age=${YEAR_S}; SameSite=Lax`;
  window.dispatchEvent(new Event(CHANGE));
}

function subscribe(onChange: () => void) {
  window.addEventListener(CHANGE, onChange);
  return () => window.removeEventListener(CHANGE, onChange);
}

export function useStartPage(): StartPage {
  return useSyncExternalStore(
    subscribe,
    () => parseStartPage(cookieValue(document.cookie, START_COOKIE)),
    () => DEFAULT_START_PAGE,
  );
}
