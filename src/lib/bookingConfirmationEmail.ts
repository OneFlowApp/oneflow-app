/** Send-email template for a new booking (customer or admin walk-in). */
import { formatStudioDateLong, formatStudioTime12Upper } from "@/lib/timezone";
import { bookingConfirmationTemplateForClassType } from "@/lib/allowedClassTypes";

export { bookingConfirmationTemplateForClassType };

/** Payload for send-email booking confirmation templates (`booking_confirmation_*`). */
export function bookingConfirmationEmailData(args: {
  className: string;
  startsAtIso: string;
  /** For the add-to-calendar link; one hour is assumed without it. */
  endsAtIso?: string | null;
  guideName?: string | null;
  location?: string | null;
  matAddon: boolean;
  towelAddon: boolean;
  /** Free or comp class: the email adds the honour-your-spot / fees note. */
  freeBooking?: boolean;
  /** Paid with the one-off free first class: cancelling means losing it. */
  welcomeComp?: boolean;
}): Record<string, unknown> {
  const date = formatStudioDateLong(args.startsAtIso);
  const time = formatStudioTime12Upper(args.startsAtIso);
  return {
    class_name: args.className,
    starts_at: args.startsAtIso,
    ends_at: args.endsAtIso ?? null,
    date,
    time,
    guide_name: args.guideName?.trim() || "Guide",
    location: args.location?.trim() || "One Flow Studio",
    mat_addon: args.matAddon,
    towel_addon: args.towelAddon,
    free_booking: args.freeBooking === true,
    welcome_comp: args.welcomeComp === true,
  };
}
