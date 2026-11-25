import { parseTelegramHandle } from "@backchannel/shared";
import jsQR from "jsqr";

export type QrImage = { data: Uint8ClampedArray; width: number; height: number };
export type ImageAsset = { base64: string; mimeType: string };
export type ToPixels = (asset: ImageAsset) => Promise<QrImage | null>;

export type ScanResult =
  | { kind: "handle"; handle: string }
  | { kind: "no_code" }
  | { kind: "cancelled" }
  | { kind: "failed" };

export function decodeQr(image: QrImage): string | null {
  return jsQR(image.data, image.width, image.height)?.data ?? null;
}

// A null asset is how the bridge reports a closed camera or a denied permission.
export async function scanForHandle(
  asset: ImageAsset | null,
  toPixels: ToPixels,
): Promise<ScanResult> {
  if (asset === null) return { kind: "cancelled" };
  const pixels = await toPixels(asset);
  if (pixels === null) return { kind: "failed" };
  const text = decodeQr(pixels);
  const handle = text === null ? null : parseTelegramHandle(text);
  return handle === null ? { kind: "no_code" } : { kind: "handle", handle };
}
