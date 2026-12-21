import { Image, Skeleton, sx } from "@supadrive/ui";
import { IconFile } from "@tabler/icons-react";
import { useEffect, useState } from "react";

import type { SpaceEntry } from "../../../shared/product-types";
import { app } from "../styles/app.stylex";
import {
  cachedSpaceThumbnail,
  requestSpaceThumbnail,
  thumbnailRetryDelayMs,
} from "./thumbnail-cache";

export function SpaceFileThumbnail({
  entry,
  filespaceID,
  variant,
}: {
  entry: SpaceEntry;
  filespaceID: string;
  variant: "list" | "gallery";
}) {
  const cached = cachedSpaceThumbnail(filespaceID, entry);
  const [source, setSource] = useState<string | null>(cached ?? null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let canceled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;
    const cached = cachedSpaceThumbnail(filespaceID, entry);
    setSource(cached ?? null);
    if (cached) { setLoading(false); return; }
    setLoading(true);
    const attempt = () => {
      if (document.hidden) {
        retry = setTimeout(attempt, thumbnailRetryDelayMs(attempts));
        return;
      }
      attempts += 1;
      void requestSpaceThumbnail(filespaceID, entry).then((thumbnail) => {
        if (canceled) {
          return;
        }
        if (thumbnail) {
          setSource(thumbnail);
          setLoading(false);
          return;
        }
        setLoading(false);
        if (/\.(mov|mp4|m4v|avi|mkv|webm|jpe?g|png|heic|heif|gif|webp|tiff?|pdf)$/i.test(entry.path)) {
          retry = setTimeout(attempt, thumbnailRetryDelayMs(attempts));
        }
      });
    };
    attempt();

    return () => {
      canceled = true;
      if (retry) {
        clearTimeout(retry);
      }
    };
  }, [entry.path, entry.sizeBytes, entry.contentVersion, filespaceID]);

  return (
    <div {...sx(variant === "list" ? app.thumbList : app.thumbGallery)}>
      {source ? (
        <Image
          accessibilityRole="presentation"
          aspectRatio="auto"
          borderRadius="small"
          inlineSize="auto"
          loading="lazy"
          maxBlockSize="fill"
          objectFit="contain"
          onError={() => setSource(null)}
          src={source}
        />
      ) : loading ? (
        <Skeleton sx={app.fill} />
      ) : (
        <IconFile {...sx(variant === "list" ? app.iconMuted : app.galleryIcon)} />
      )}
    </div>
  );
}
