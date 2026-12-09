// Meta Pixel events (ID 1593290155239247). The base code is in index.html.
// window.fbq?.() so nothing breaks if the pixel is blocked by an ad blocker or browser.

type Fbq = (command: "track", event: string, params?: Record<string, unknown>) => void;

function fbq(): Fbq | undefined {
  return typeof window !== "undefined" ? (window as unknown as { fbq?: Fbq }).fbq : undefined;
}

export function trackPageView() {
  fbq()?.("track", "PageView");
}

export function trackCompleteRegistration() {
  fbq()?.("track", "CompleteRegistration");
}

export function trackSchedule() {
  fbq()?.("track", "Schedule");
}

/** Once per purchase: the success page can be refreshed or reopened. */
export function trackPurchase(purchaseKey: string, valueZar: number) {
  if (!(valueZar > 0)) return;
  const key = `oneflow:pixel-purchase:${purchaseKey}`;
  try {
    if (localStorage.getItem(key)) return;
    localStorage.setItem(key, "1");
  } catch {
    // storage unavailable: still send
  }
  fbq()?.("track", "Purchase", { value: Math.round(valueZar * 100) / 100, currency: "ZAR" });
}
