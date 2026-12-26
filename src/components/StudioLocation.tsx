import { useEffect, useState } from "react";
import { MapPin } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { cn } from "@/lib/utils";

/** Every class in this app is at Longkloof (Green Point books elsewhere for now). */
export const STUDIO_BRANCH = "Longkloof";
export const STUDIO_BRANCH_FULL = "One Flow Longkloof";
export const STUDIO_AREA = "Gardens";

let cachedAddress: string | null = null;
let addressPromise: Promise<string> | null = null;

/** Admin → Settings → Studio address. Loaded once per app session. */
export function loadStudioAddress(): Promise<string> {
  if (cachedAddress !== null) return Promise.resolve(cachedAddress);
  if (!addressPromise) {
    addressPromise = (async () => {
      const { data } = await supabase
        .from("studio_settings")
        .select("value")
        .eq("key", "studio_address")
        .maybeSingle();
      cachedAddress = String(data?.value ?? "").trim();
      return cachedAddress;
    })().catch(() => {
      addressPromise = null;
      return "";
    });
  }
  return addressPromise;
}

export function useStudioAddress(): string {
  const [address, setAddress] = useState(cachedAddress ?? "");
  useEffect(() => {
    let alive = true;
    void loadStudioAddress().then((a) => alive && setAddress(a));
    return () => {
      alive = false;
    };
  }, []);
  return address;
}

export function directionsUrl(address: string): string {
  const q = address
    ? `${STUDIO_BRANCH_FULL}, ${address}`
    : `${STUDIO_BRANCH_FULL}, Gardens, Cape Town`;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;
}

/** A small Google map of the studio (no key needed). */
export function mapEmbedUrl(address: string): string {
  const q = address
    ? `${STUDIO_BRANCH_FULL}, ${address}`
    : `${STUDIO_BRANCH_FULL}, Gardens, Cape Town`;
  return `https://www.google.com/maps?q=${encodeURIComponent(q)}&z=15&output=embed`;
}

/** The clear "@Longkloof" pill on class cards and the booking sheet. */
export function LocationPill({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full bg-[#252b23] px-2 py-0.5 text-[10px] font-bold tracking-wide text-white",
        className,
      )}
    >
      <MapPin className="h-3 w-3" aria-hidden />@{STUDIO_BRANCH}
    </span>
  );
}

/** Booking sheet: where the class is, with the address and a directions link. */
export function LocationBlock({ room }: { room?: string | null }) {
  const address = useStudioAddress();
  return (
    <div className="mt-5 rounded-xl border-2 border-[#252b23] bg-[#f4f2ee] px-3.5 py-3 text-left">
      <LocationPill />
      <p className="mt-1.5 text-sm font-semibold text-foreground">
        {STUDIO_BRANCH_FULL}, {STUDIO_AREA}
        {room?.trim() ? ` · ${room.trim()}` : ""}
      </p>
      {address ? <p className="text-xs text-muted-foreground">{address}</p> : null}
      <p className="mt-1 text-xs font-medium text-[#8a5a20]">Not Green Point / De Waterkant.</p>
      <a
        href={directionsUrl(address)}
        target="_blank"
        rel="noreferrer"
        className="mt-2 inline-flex text-xs font-semibold text-[#3d4f36] underline underline-offset-2"
      >
        Get directions
      </a>
    </div>
  );
}

const ACK_KEY = "oneflow:longkloof-location-ack";

export function hasAcknowledgedLocation(): boolean {
  try {
    return localStorage.getItem(ACK_KEY) === "1";
  } catch {
    return false;
  }
}

export function rememberLocationAcknowledged() {
  try {
    localStorage.setItem(ACK_KEY, "1");
  } catch {
    // ignore
  }
}
