import { useState, type ReactNode } from "react";
import { CustomerProfileSheet } from "@/components/admin/CustomerProfileSheet";
import { useAuth } from "@/contexts/auth";
import { effectiveRole } from "@/lib/roleAccess";
import { cn } from "@/lib/utils";

/**
 * A client's name that opens their full profile (passes, booking history, fees, payments) in a
 * side panel. Use anywhere in the admin that lists people.
 */
export function ClientName({
  profileId,
  children,
  className,
}: {
  profileId: string | null | undefined;
  children: ReactNode;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const { profile } = useAuth();
  if (!profileId) return <span className={className}>{children}</span>;
  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen(true);
        }}
        className={cn("max-w-full truncate text-left underline-offset-2 hover:underline", className)}
        title="Open their profile"
      >
        {children}
      </button>
      {open ? (
        <CustomerProfileSheet
          customerId={profileId}
          open
          onOpenChange={(o) => {
            if (!o) setOpen(false);
          }}
          viewerRole={effectiveRole(profile)}
          variant="customer"
        />
      ) : null}
    </>
  );
}
