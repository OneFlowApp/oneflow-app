import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "@tanstack/react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { getRouter } from "./router";
import { queryClient } from "./lib/queryClient";
import { trackPageView } from "./lib/metaPixel";
import { reloadForNewVersion } from "./lib/staleBuild";
import "./styles.css";

// A new version went live while this page was open: reload to get it.
window.addEventListener("vite:preloadError", (event) => {
  if (reloadForNewVersion()) event.preventDefault();
});

const router = getRouter();

// Keep the app's page on the phone so it opens without waiting for Netlify (public/sw.js).
// When a newer version has been fetched in the background, the next tap to another screen
// loads it, so nobody stays on an old version for long.
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  let newVersionReady = false;
  navigator.serviceWorker.addEventListener("message", (event) => {
    if (event.data === "oneflow:new-version") newVersionReady = true;
  });
  router.subscribe("onBeforeNavigate", ({ toLocation, pathChanged }) => {
    if (newVersionReady && pathChanged) window.location.assign(toLocation.href);
  });
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch((err) => console.warn("service worker", err));
  });
}

// Meta Pixel: the app loads once, so count each move to a new screen (the first is in index.html).
// Admin screens are staff, not visitors, so they send nothing.
router.subscribe("onResolved", ({ pathChanged, fromLocation, toLocation }) => {
  if (pathChanged && fromLocation && !toLocation.pathname.startsWith("/admin")) trackPageView();
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
