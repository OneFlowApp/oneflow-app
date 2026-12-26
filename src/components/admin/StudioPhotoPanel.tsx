import { useEffect, useRef, useState } from "react";
import { ImagePlus, Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { supabase } from "@/lib/supabase";
import { uploadChallengeImage } from "@/lib/uploadChallengeImage";
import { supabaseErrorMessage } from "@/lib/supabaseErrors";
import { resetStudioPlaceCache } from "@/components/StudioLocation";

const KEY = "studio_photo_url";

/** Admin → Settings: the studio photo members see in the "Heads up: this class is at Longkloof" pop-up. */
export function StudioPhotoPanel() {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void supabase
      .from("studio_settings")
      .select("value")
      .eq("key", KEY)
      .maybeSingle()
      .then(({ data }) => setUrl(String(data?.value ?? "").trim()));
  }, []);

  const save = async (value: string) => {
    const { error } = await supabase
      .from("studio_settings")
      .upsert({ key: KEY, value }, { onConflict: "key" });
    if (error) throw error;
    resetStudioPlaceCache();
    setUrl(value);
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    try {
      await save(await uploadChallengeImage(file));
      toast.success("Studio photo saved");
    } catch (e) {
      toast.error(supabaseErrorMessage(e, "Could not upload the photo"));
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      await save("");
      toast.success("Studio photo removed");
    } catch (e) {
      toast.error(supabaseErrorMessage(e, "Could not remove the photo"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-2xl border border-border bg-card p-5">
      <h3 className="font-display text-lg font-semibold">Studio photo</h3>
      <p className="mt-1 text-xs text-muted-foreground">
        Shown to members in the “Heads up: this class is at Longkloof” pop-up when they book. A wide
        photo of the entrance works best.
      </p>
      {url ? (
        <img
          src={url}
          alt="Studio"
          className="mt-4 h-44 w-full max-w-md rounded-xl border border-border object-cover"
        />
      ) : null}
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => void onFile(e.target.files?.[0])}
      />
      <div className="mt-4 flex flex-wrap gap-2">
        <Button type="button" onClick={() => fileRef.current?.click()} disabled={busy}>
          {busy ? (
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          ) : (
            <ImagePlus className="mr-2 h-4 w-4" />
          )}
          {url ? "Change photo" : "Upload photo"}
        </Button>
        {url ? (
          <Button type="button" variant="outline" onClick={() => void remove()} disabled={busy}>
            <Trash2 className="mr-2 h-4 w-4" />
            Remove
          </Button>
        ) : null}
      </div>
    </section>
  );
}
