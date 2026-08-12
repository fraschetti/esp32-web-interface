// Resolves every [data-src]/[data-href] element to its real, cache-busted
// URL. index.html itself never carries the cache version baked in -- that
// would make it as expensive to serve as it was before this existed (see
// esp32-web-interface.ino's handleFileRead()/handleAssetLoader() for where
// that substitution moved to). Loaded with `defer` so the fetch starts early
// but doesn't run until the full DOM (including every data-src/data-href
// element below it) actually exists.
var CACHE_VERSION = "__CACHE_VERSION__";

document.querySelectorAll("[data-src]").forEach(function(el) {
  if (el.tagName === "SCRIPT") {
    // A <script> that starts life without a src and gets one assigned
    // dynamically defaults to async=true per spec -- browsers are then free
    // to execute same-priority scripts in whatever order their fetches
    // finish, not the order they appear. Several of these depend on an
    // earlier one having already run (namespace objects like `ui`/
    // `inverter` that later scripts call into), so force back to in-order
    // execution, matching classic <script src> tags' default behavior.
    el.async = false;
  }
  el.src = el.dataset.src + "?v=" + CACHE_VERSION;
});
document.querySelectorAll("[data-href]").forEach(function(el) {
  el.href = el.dataset.href + "?v=" + CACHE_VERSION;
});
