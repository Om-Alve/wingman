export type TelegramPort = {
  readonly initData: string;
  readonly userName: string | null;
  readonly canScanQr: boolean;
  readonly openLink: ((url: string) => void) | null;
  ready(): void;
  expand(): void;
  scanQr(): Promise<string | null>;
};

type WebAppUser = { first_name: string; last_name?: string };

type WebApp = {
  initData: string;
  initDataUnsafe: { user?: WebAppUser };
  platform: string;
  isVersionAtLeast(version: string): boolean;
  openLink(url: string): void;
  ready(): void;
  expand(): void;
  showScanQrPopup(params: { text?: string }, callback?: (text: string) => void): void;
  closeScanQrPopup(): void;
  onEvent(eventType: "scanQrPopupClosed", handler: () => void): void;
  offEvent(eventType: "scanQrPopupClosed", handler: () => void): void;
};

declare global {
  interface Window {
    Telegram?: { WebApp?: WebApp };
  }
}

const SCAN_QR_MIN_VERSION = "6.4";

function displayName(user: WebAppUser | undefined): string | null {
  if (!user) return null;
  return [user.first_name, user.last_name].filter(Boolean).join(" ") || null;
}

function webAppPort(webApp: WebApp): TelegramPort {
  const inTelegram = webApp.platform !== "unknown";
  return {
    initData: webApp.initData,
    userName: displayName(webApp.initDataUnsafe.user),
    canScanQr: inTelegram && webApp.isVersionAtLeast(SCAN_QR_MIN_VERSION),
    openLink: inTelegram ? (url) => webApp.openLink(url) : null,
    ready: () => webApp.ready(),
    expand: () => webApp.expand(),
    scanQr: () =>
      new Promise((resolve) => {
        const onClosed = () => {
          webApp.offEvent("scanQrPopupClosed", onClosed);
          resolve(null);
        };
        webApp.onEvent("scanQrPopupClosed", onClosed);
        webApp.showScanQrPopup({ text: "Scan a Telegram QR code or badge" }, (text) => {
          webApp.offEvent("scanQrPopupClosed", onClosed);
          webApp.closeScanQrPopup();
          resolve(text);
        });
      }),
  };
}

export type BrowserPortOptions = {
  initData?: string;
  userName?: string | null;
  scanResult?: string | null;
  openLink?: (url: string) => void;
};

export function browserPort(options: BrowserPortOptions = {}): TelegramPort {
  const scanResult = options.scanResult;
  return {
    initData: options.initData ?? "",
    userName: options.userName ?? null,
    canScanQr: scanResult !== undefined,
    openLink: options.openLink ?? null,
    ready: () => {},
    expand: () => {},
    scanQr: () => Promise.resolve(scanResult ?? null),
  };
}

export function telegramPort(): TelegramPort {
  const webApp = window.Telegram?.WebApp;
  return webApp ? webAppPort(webApp) : browserPort();
}
