// Workerd's generated runtime types declare `Body.json<T>()` without the DOM
// overload's `unknown` default, so existing `response.json()` calls in the
// Node test suite would infer `unknown`. Restore the DOM-compatible overload.
interface Body {
  // biome-ignore lint/suspicious/noExplicitAny: mirrors the DOM Body.json() default
  json(): Promise<any>;
}
