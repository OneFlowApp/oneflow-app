// After a new version goes live, a page that was already open still asks for the old
// version's code files, which no longer exist. Netlify then sends back the app's page
// instead, and the browser fails with "'text/html' is not a valid JavaScript MIME type"
// (or "Failed to fetch dynamically imported module"). A reload picks up the new version.

const KEY = "oneflow:stale-build-reload";

export function isStaleBuildError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error ?? "");
  return /MIME type|dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS/i.test(
    msg,
  );
}

/** Reload once to fetch the latest version. Returns false if we already tried in the last 30s. */
export function reloadForNewVersion(): boolean {
  try {
    const last = Number(sessionStorage.getItem(KEY) ?? 0);
    if (Date.now() - last < 30_000) return false;
    sessionStorage.setItem(KEY, String(Date.now()));
  } catch {
    // storage unavailable: still reload
  }
  window.location.reload();
  return true;
}
