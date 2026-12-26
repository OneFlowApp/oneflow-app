import { createClient, type User } from "@supabase/supabase-js";

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string;

// Password reset links arrive as ...#access_token=...&type=recovery. Supabase reads and clears
// that from the address bar as soon as the app starts, and announces PASSWORD_RECOVERY once,
// usually before the reset page has loaded. Note it here, first thing, so the page can't miss it.
const RECOVERY_KEY = "oneflow:password-recovery";
const RECOVERY_WINDOW_MS = 60 * 60 * 1000;

function markPasswordRecovery() {
  try {
    sessionStorage.setItem(RECOVERY_KEY, String(Date.now()));
  } catch {
    // storage unavailable: the page still checks the address bar itself
  }
}

let emailLinkError: string | null = null;

if (typeof window !== "undefined") {
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  const query = new URLSearchParams(window.location.search);
  if ((hash.get("type") || query.get("type") || "").toLowerCase() === "recovery")
    markPasswordRecovery();
  // An email link that was already used or expired comes back as #error=…&error_code=otp_expired,
  // often on the home page rather than the page it was meant for. Note it so the app can say so.
  if (hash.get("error_code") || query.get("error_code")) {
    emailLinkError = (
      hash.get("error_description") ||
      query.get("error_description") ||
      ""
    ).replace(/\+/g, " ");
    if (!emailLinkError) emailLinkError = "expired";
  }
}

/** Set when this page was opened from an email link that had already expired or been used. */
export function takeEmailLinkError(): string | null {
  const e = emailLinkError;
  emailLinkError = null;
  return e;
}

/** True if this tab opened a password reset link in the last hour and hasn't finished it. */
export function isPasswordRecoveryPending(): boolean {
  try {
    const at = Number(sessionStorage.getItem(RECOVERY_KEY) ?? 0);
    return at > 0 && Date.now() - at < RECOVERY_WINDOW_MS;
  } catch {
    return false;
  }
}

export function clearPasswordRecovery() {
  try {
    sessionStorage.removeItem(RECOVERY_KEY);
  } catch {
    // ignore
  }
}

export const supabase = createClient(supabaseUrl, supabaseAnonKey);

let cachedUser: User | null = null;
let getUserPromise: Promise<User | null> | null = null;

/** Keep getUser()'s cache aligned with wherever we resolve session first (avoid /admin gate vs React auth mismatch). */
export function syncCachedAuthUser(user: User | null) {
  cachedUser = user;
}

supabase.auth.onAuthStateChange((event, session) => {
  if (event === "PASSWORD_RECOVERY") markPasswordRecovery();
  cachedUser = session?.user ?? null;
});

/**
 * Cached auth lookup: avoids a round-trip on every caller once the session is known.
 */
export async function getUser(): Promise<User | null> {
  if (cachedUser) return cachedUser;
  if (!getUserPromise) {
    getUserPromise = supabase.auth
      .getUser()
      .then(({ data: { user } }) => {
        cachedUser = user;
        return user;
      })
      .finally(() => {
        getUserPromise = null;
      });
  }
  return getUserPromise;
}
