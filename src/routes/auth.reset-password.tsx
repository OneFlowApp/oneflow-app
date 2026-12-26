import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { clearPasswordRecovery, supabase } from "@/lib/supabase";
import oneflowLogo from "@/assets/oneflow-logo.webp";

export const Route = createFileRoute("/auth/reset-password")({
  head: () => ({
    meta: [
      { title: "Reset password — One Flow" },
      { name: "description", content: "Set a new password for your One Flow account." },
    ],
  }),
  component: ResetPasswordPage,
});

type Gate = "loading" | "confirm" | "ready" | "invalid";

/** Supabase sends people back with ?error=… / #error=… when a link was already used or expired. */
function linkErrorInUrl(): boolean {
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  const query = new URLSearchParams(window.location.search);
  return Boolean(
    hash.get("error") || hash.get("error_code") || query.get("error") || query.get("error_code"),
  );
}

function readAuthTypeFromUrl(): string | null {
  const hashParams = new URLSearchParams(
    window.location.hash.startsWith("#") ? window.location.hash.slice(1) : window.location.hash,
  );
  const queryParams = new URLSearchParams(window.location.search);
  return hashParams.get("type") || queryParams.get("type");
}

export default function ResetPasswordPage() {
  const navigate = useNavigate();
  const [gate, setGate] = useState<Gate>("loading");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const sawPasswordRecovery = useRef(false);

  useEffect(() => {
    let alive = true;

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event) => {
      if (event === "PASSWORD_RECOVERY") {
        sawPasswordRecovery.current = true;
      }
    });

    (async () => {
      if (linkErrorInUrl()) {
        setGate("invalid");
        return;
      }

      // New-style link (?token_hash=…&type=recovery): nothing is used up until the member presses
      // Continue, so email scanners that open the link first can't spoil it.
      const tokenParams = new URLSearchParams(window.location.search);
      if (
        tokenParams.get("token_hash") &&
        (tokenParams.get("type") ?? "").toLowerCase() === "recovery"
      ) {
        setGate("confirm");
        return;
      }

      const hadRecoveryInUrl = (readAuthTypeFromUrl() ?? "").toLowerCase() === "recovery";

      const queryParams = new URLSearchParams(window.location.search);
      const code = queryParams.get("code");
      if (code) {
        const { error } = await supabase.auth.exchangeCodeForSession(code);
        if (!alive) return;
        if (error) {
          console.error(error);
          toast.error(error.message || "Could not verify this reset link.");
          setGate("invalid");
          return;
        }
        window.history.replaceState({}, "", "/auth/reset-password");
      }

      const fetchSession = async () => (await supabase.auth.getSession()).data.session;

      let session = await fetchSession();
      if (!session && (hadRecoveryInUrl || sawPasswordRecovery.current)) {
        await new Promise((r) => setTimeout(r, 150));
        if (!alive) return;
        session = await fetchSession();
      }

      if (!alive) return;

      if (!session) {
        setGate("invalid");
        return;
      }

      // Any signed-in session may set a new password here, but check it with the server first: a
      // sign-in saved on the phone can have run out, and then saving the password fails with
      // "Auth session missing".
      const { data: checked, error: checkErr } = await supabase.auth.getUser();
      if (!alive) return;
      if (checkErr || !checked.user) {
        setGate("invalid");
        return;
      }
      setGate("ready");
    })();

    return () => {
      alive = false;
      subscription.unsubscribe();
    };
  }, [navigate]);

  const [confirming, setConfirming] = useState(false);
  const confirmLink = async () => {
    const tokenHash = new URLSearchParams(window.location.search).get("token_hash");
    if (!tokenHash) {
      setGate("invalid");
      return;
    }
    setConfirming(true);
    const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: "recovery" });
    setConfirming(false);
    if (error) {
      setGate("invalid");
      return;
    }
    window.history.replaceState({}, "", "/auth/reset-password");
    setGate("ready");
  };

  const submit = async () => {
    if (!password.trim() || !confirm.trim()) {
      toast.error("Enter and confirm your new password.");
      return;
    }
    if (password !== confirm) {
      toast.error("Passwords do not match.");
      return;
    }
    if (password.length < 6) {
      toast.error("Password must be at least 6 characters.");
      return;
    }
    setSubmitting(true);
    const { error } = await supabase.auth.updateUser({ password });
    setSubmitting(false);
    if (error) {
      if (/session missing|not authenticated|jwt|expired/i.test(error.message ?? "")) {
        setGate("invalid");
        return;
      }
      toast.error(error.message || "Could not update password. Try again or request a new link.");
      return;
    }
    clearPasswordRecovery();
    toast.success("Password updated!");
    window.setTimeout(() => {
      navigate({ to: "/", replace: true });
    }, 2000);
  };

  return (
    <div className="flex min-h-[100dvh] flex-col items-center justify-center bg-background px-6 py-10">
      <img src={oneflowLogo} alt="One Flow" className="mb-6 h-14 w-auto" />
      <div className="w-full max-w-md rounded-2xl border border-border bg-card p-6 shadow-sm">
        <h1 className="font-display text-center text-xl font-semibold text-card-foreground">
          Set new password
        </h1>
        <p className="mt-1 text-center text-xs text-muted-foreground">
          Choose a password for your One Flow account.
        </p>

        {gate === "loading" ? (
          <div className="mt-10 flex flex-col items-center gap-3">
            <Loader2 className="h-8 w-8 animate-spin text-primary" aria-hidden />
            <p className="text-sm text-muted-foreground">Verifying reset link…</p>
          </div>
        ) : gate === "confirm" ? (
          <div className="mt-8 space-y-4 text-center">
            <p className="text-sm text-muted-foreground">
              Press continue to choose your new password.
            </p>
            <Button
              type="button"
              className="h-11 w-full text-base"
              disabled={confirming}
              onClick={() => void confirmLink()}
            >
              {confirming ? "Checking…" : "Continue"}
            </Button>
          </div>
        ) : gate === "invalid" ? (
          <div className="mt-8 space-y-4 text-center">
            <p className="text-sm text-muted-foreground">
              This reset link has expired or was already used. Request a new one from the sign-in
              page and open the newest email.
            </p>
            <Button type="button" className="w-full" onClick={() => navigate({ to: "/auth" })}>
              Back to sign in
            </Button>
          </div>
        ) : (
          <div className="mt-6 space-y-4">
            <div className="space-y-2">
              <Label htmlFor="reset-pw">New password</Label>
              <Input
                id="reset-pw"
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="At least 6 characters"
                className="h-11 bg-background"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="reset-confirm">Confirm password</Label>
              <Input
                id="reset-confirm"
                type="password"
                autoComplete="new-password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && void submit()}
                placeholder="Repeat password"
                className="h-11 bg-background"
              />
            </div>
            <Button
              type="button"
              onClick={() => void submit()}
              disabled={submitting}
              className="h-11 w-full text-base"
            >
              {submitting ? "Saving…" : "Update password"}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
