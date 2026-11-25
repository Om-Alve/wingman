import type { ImageAsset, QrImage } from "./scan";

// Keeps jsQR from scanning a full-resolution phone photo inside the WebView.
const MAX_SIDE = 1280;

// The SDK does not say whether base64 already carries a data URL prefix, so accept both.
function dataUrl(asset: ImageAsset): string {
  return asset.base64.startsWith("data:")
    ? asset.base64
    : `data:${asset.mimeType};base64,${asset.base64}`;
}

export async function browserPixels(asset: ImageAsset): Promise<QrImage | null> {
  const image = new Image();
  image.src = dataUrl(asset);
  const decoded = await image.decode().then(
    () => true,
    () => false,
  );
  if (!decoded || image.naturalWidth === 0 || image.naturalHeight === 0) return null;
  const scale = Math.min(1, MAX_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
  const width = Math.max(1, Math.round(image.naturalWidth * scale));
  const height = Math.max(1, Math.round(image.naturalHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (context === null) return null;
  context.drawImage(image, 0, 0, width, height);
  return { data: context.getImageData(0, 0, width, height).data, width, height };
}
