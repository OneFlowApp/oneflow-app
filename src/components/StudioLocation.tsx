import { useEffect, useState } from "react";
import { MapPin } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { cn } from "@/lib/utils";

/** Every class in this app is at Longkloof (Green Point books elsewhere for now). */
export const STUDIO_BRANCH = "Longkloof";
export const STUDIO_BRANCH_FULL = "One Flow Longkloof";
export const STUDIO_AREA = "Gardens";
/** The studio's Google Maps pin, used for every "Get directions" link. */
export const STUDIO_MAPS_URL = "https://maps.app.goo.gl/xpHo77vzFpU2eLCZ9";

type StudioPlace = { address: string; photoUrl: string };
let cachedPlace: StudioPlace | null = null;
let placePromise: Promise<StudioPlace> | null = null;

/** Admin → Settings: studio address and studio photo. Loaded once per app session. */
export function loadStudioPlace(): Promise<StudioPlace> {
  if (cachedPlace) return Promise.resolve(cachedPlace);
  if (!placePromise) {
    placePromise = (async () => {
      const { data } = await supabase
        .from("studio_settings")
        .select("key, value")
        .in("key", ["studio_address", "studio_photo_url"]);
      const get = (k: string) => String(data?.find((r) => r.key === k)?.value ?? "").trim();
      cachedPlace = { address: get("studio_address"), photoUrl: get("studio_photo_url") };
      return cachedPlace;
    })().catch(() => {
      placePromise = null;
      return { address: "", photoUrl: "" };
    });
  }
  return placePromise;
}

/** Forget the cached place after an admin changes it. */
export function resetStudioPlaceCache() {
  cachedPlace = null;
  placePromise = null;
}

export function useStudioPlace(): StudioPlace {
  const [place, setPlace] = useState<StudioPlace>(cachedPlace ?? { address: "", photoUrl: "" });
  useEffect(() => {
    let alive = true;
    void loadStudioPlace().then((p) => alive && setPlace(p));
    return () => {
      alive = false;
    };
  }, []);
  return place;
}

export function useStudioAddress(): string {
  return useStudioPlace().address;
}

export function directionsUrl(_address?: string): string {
  return STUDIO_MAPS_URL;
}

/** Where the class is, as one line: "One Flow Longkloof · Mat Room". */
export function studioPlaceLabel(room?: string | null): string {
  const r = room?.trim();
  return r && r !== "One Flow Studio" ? `${STUDIO_BRANCH_FULL} · ${r}` : STUDIO_BRANCH_FULL;
}

/** Already-loaded studio place (for click handlers that can't wait). */
export function cachedStudioPlace(): StudioPlace | null {
  return cachedPlace;
}

/** A small Google map of the studio (no key needed). */
export function mapEmbedUrl(address: string): string {
  const q = address
    ? `${STUDIO_BRANCH_FULL}, ${address}`
    : `${STUDIO_BRANCH_FULL}, Gardens, Cape Town`;
  return `https://www.google.com/maps?q=${encodeURIComponent(q)}&z=15&output=embed`;
}

/** The clear "@Longkloof" pill on class cards and the booking sheet. */
export function LocationPill({ className, asLink }: { className?: string; asLink?: boolean }) {
  const cls = cn(
    "inline-flex items-center gap-0.5 rounded-full bg-[#252b23] px-1.5 py-[1px] text-[9px] font-semibold tracking-wide text-white",
    className,
  );
  const inner = (
    <>
      <MapPin className="h-2.5 w-2.5" aria-hidden />@{STUDIO_BRANCH}
    </>
  );
  if (!asLink) return <span className={cls}>{inner}</span>;
  return (
    <a
      href={STUDIO_MAPS_URL}
      target="_blank"
      rel="noreferrer"
      onClick={(e) => e.stopPropagation()}
      aria-label={`${STUDIO_BRANCH_FULL} on Google Maps`}
      className={cn(cls, "active:opacity-80")}
    >
      {inner}
    </a>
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
