import { describe, expect, test } from "vitest";
import { decodeQr, type ImageAsset, type QrImage, scanForHandle, type ToPixels } from "./scan";
import { readRgbaPng } from "./test-png";

const fixture = (name: string) => readRgbaPng(new URL(`./fixtures/${name}`, import.meta.url));

const TELEGRAM_QR = fixture("telegram-elena.png");
const OTHER_QR = fixture("other-text.png");
const NO_CODE = fixture("no-code.png");

const PHOTO: ImageAsset = { base64: "aGVsbG8=", mimeType: "image/jpeg" };

const pixelsOf =
  (image: QrImage | null): ToPixels =>
  async () =>
    image;

describe("decodeQr", () => {
  test("reads the URL in a Telegram QR code", () => {
    expect(decodeQr(TELEGRAM_QR)).toBe("https://t.me/elena_tonx");
  });

  test("reads the text in any other QR code", () => {
    expect(decodeQr(OTHER_QR)).toBe("https://example.com/elena_tonx");
  });

  test("returns null for an image with no QR code", () => {
    expect(decodeQr(NO_CODE)).toBeNull();
  });
});

describe("scanForHandle", () => {
  test("a Telegram QR code gives its handle", async () => {
    expect(await scanForHandle(PHOTO, pixelsOf(TELEGRAM_QR))).toEqual({
      kind: "handle",
      handle: "elena_tonx",
    });
  });

  test("passes the asset to toPixels", async () => {
    const seen: ImageAsset[] = [];
    await scanForHandle(PHOTO, async (asset) => {
      seen.push(asset);
      return TELEGRAM_QR;
    });
    expect(seen).toEqual([{ base64: "aGVsbG8=", mimeType: "image/jpeg" }]);
  });

  test("a QR code with non-Telegram text is no_code", async () => {
    expect(await scanForHandle(PHOTO, pixelsOf(OTHER_QR))).toEqual({ kind: "no_code" });
  });

  test("an image with no QR code is no_code", async () => {
    expect(await scanForHandle(PHOTO, pixelsOf(NO_CODE))).toEqual({ kind: "no_code" });
  });

  test("a null asset is cancelled and never decoded", async () => {
    let calls = 0;
    const counting: ToPixels = async () => {
      calls++;
      return TELEGRAM_QR;
    };
    expect(await scanForHandle(null, counting)).toEqual({ kind: "cancelled" });
    expect(calls).toBe(0);
  });

  test("pixels that cannot be produced is failed", async () => {
    expect(await scanForHandle(PHOTO, pixelsOf(null))).toEqual({ kind: "failed" });
  });
});
