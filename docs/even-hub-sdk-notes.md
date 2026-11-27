# Even Hub SDK notes (G2 plugin, Vite + TypeScript)

Researched 2026-11-25. Versions: `@evenrealities/even_hub_sdk` 0.0.16, `@evenrealities/evenhub-simulator` 0.9.5, `@evenrealities/evenhub-cli` 0.2.0.

## Sources and trust order

| Tag | Source | Trust |
| --- | --- | --- |
| `[dts]` | `even_hub_sdk-0.0.16/package/dist/index.d.ts` (tarball from `npm pack`) | Highest. All signatures below are copied from it. |
| `[sdk-readme]` | `even_hub_sdk-0.0.16/package/README.md` | High |
| `[sim-readme]` | `evenhub-simulator-0.9.5/package/README.md`, plus `--help` output of the 0.9.5 binary | High |
| `[cli-readme]` | `evenhub-cli-0.2.0/package/README.md`, `main.js` (manifest zod schema), `--help` output, `evenhub init` output | High |
| `[docs:X]` | `https://hub.evenrealities.com/docs/...` page X (fetched 2026-11-25) | Medium. Some pages lag the SDK. |

Tarballs were extracted under `/private/var/folders/4w/mkzvkfmx46gbh1y1zn4mqcpw0000gn/T/opencode/evenhub-research/`.

## Spec assumptions that do not hold

These are statements in `spec.md` that the SDK, docs, or tools contradict or only partly support.

1. **"Long Press (Hold)" as a single gesture.** It exists, but as two events: `LONG_PRESS_EVENT = 9` on press start and `LONG_PRESS_RELEASE_EVENT = 10` on release `[dts]`. There is no "held for 2 s" event. "HOLD R1 2s: SEND" must be built by the app: record a timestamp on 9, compare on 10 (or run a timer started on 9). Requires Even App 2.2.9+ (SDK README says 0.0.15 raised the floor to 2.2.10) `[sdk-readme]`.
2. **Hold is not guaranteed to reach the app.** "The OS claims tap then long press for its own menu. A tap followed by a sustained press raises the contextual menu ... Treat the pair as an enhancement, not the only path to a feature." `[docs:build/device-apis]`. Every HOLD action in the control map needs a non-hold fallback (tap, or a contextual menu item via `menuObject`).
3. **"SWIPE" (Screen 2 `[SWIPE: ✕]`, Screen 3 `[SWIPE: CANCEL]`).** There is no left/right swipe. Input gestures are click, double click, scroll up (`SCROLL_TOP_EVENT`), scroll down (`SCROLL_BOTTOM_EVENT`), long press, long press release `[dts]`. "Swipe" can only mean scroll up or scroll down.
4. **Long press source.** Spec implies hold works on R1 and temple alike. The SDK says long-press `sysEvent` payloads preserve `eventSource` (0.0.15 changelog) `[sdk-readme]`. The docs say "`eventSource` is absent on them" `[docs:build/device-apis]`. Do not rely on distinguishing ring vs temple for long press.
5. **"Beta builds keep the WebSocket alive on locked iOS phones (and auto-reconnect on Android)."** Docs: iOS WebSocket "typically holds"; Android "typically dropped if suspended. Handle the close event; reconnect on relaunch." `[docs:build/background-lifecycle]`. The FAQ is stricter: "Can I make network calls while backgrounded? No. WebView is suspended on background" and "Can I receive push notifications? No. Plugins are foreground-only" `[docs:reference/faq]`. Nothing auto-reconnects. The app must reconnect itself.
6. **Mic capture across background.** `audioControl(true, ...)` capture "Stops if the WebView is suspended. Re-enable on foreground" `[docs:build/background-lifecycle]`.
7. **Image container size.** The spec's "288×144 greyscale status indicator" is exactly the per-container maximum (width 20..288, height 20..144) `[dts]`. It holds, but there is no headroom; you cannot make a larger image container.
8. **Lists are not updatable in place.** "No in-place updates. Changing a list means rebuilding the whole page." `[docs:build/display]`. Pending-intro lists must use `rebuildPageContainer`, which flickers on hardware.

Things the spec assumes that **do** hold: `captureImageFromCamera` exists (phone camera only; G2 has no camera). `shutDownPageContainer(1)` is the correct root exit. `setLocalStorage` exists. `FOREGROUND_EXIT_EVENT`, `SYSTEM_EXIT_EVENT`, `ABNORMAL_EXIT_EVENT` exist with those exact names. Canvas is 576 x 288. Mic is 16 kHz PCM.

## Observed on the simulator

Unit 1.1 ran `apps/glasses/scripts/sim-smoke.mjs` against simulator 0.9.5 and logged every raw event. Where these rows disagree with sections 3 and 8 below, these rows are what the simulator does. Hardware is still unverified.

| Simulator action | Arrives as |
| --- | --- |
| `click` | `sysEvent: { eventSource: 1 }` with no `eventType`. It does not arrive on the capturing container. |
| `double_click` | `sysEvent: { eventType: 3, eventSource: 1 }` |
| `up` | `textEvent: { containerID, containerName, eventType: 1 }` |
| `down` | `textEvent: { containerID, containerName, eventType: 2 }` |
| `long_press` | `sysEvent: { eventType: 9 }` with no `eventSource` |
| `long_press_release` | `sysEvent: { eventType: 10 }` with no `eventSource` |

- `toInput` in `apps/glasses/src/input/input.ts` reads `eventType` from whichever of `textEvent`, `listEvent`, or `sysEvent` is present and treats a missing value as a tap.
- A capturing text box that does not overflow still delivers scroll events. The simulator plays a short bounce that clips the text, so a screenshot taken straight after a scroll can catch a shifted frame. The driver waits for two identical frames.
- `shutDownPageContainer(1)` blanks the lens with no confirmation dialog. A scripted run cannot continue after a double tap on the root page.
- The `[backchannel] ready` console line appears about 1 s after launch.
- `GET /api/console?since_id=N` is exclusive and ids start at 0. Omit the parameter to read every entry.
- Bridge `setLocalStorage` and `getLocalStorage` work within one simulator session. The values are lost when the simulator restarts. The WebView's `window.localStorage` survives a restart (unit 2.3).
- The simulator logs nothing to the console when a WebSocket connection is refused.
- Simulator 0.9.5 rejects `captureImageFromCamera` with `unknown variant`. The bridge methods it accepts are `getUserInfo`, `getGlassesInfo`, `setLocalStorage`, `getLocalStorage`, `createStartUpPageContainer`, `rebuildPageContainer`, `updateImageRawData`, `textContainerUpgrade`, `shutDownPageContainer`, and `audioControl`. The camera, album, location, and IMU calls can only be tested on a phone (unit 6.1g).
- `audioControl(true)` returns true and delivers 100 ms frames of 3,200 bytes from the host microphone. The SDK itself logs every audio event to the console (unit 4.2g).
- With `RUST_LOG=debug` the simulator logs each bridge call it receives, for example `TextContainerUpgrade container_id=Some(2)`. The smoke test reads that log to prove an update was a text upgrade and not a rebuild.

## 1. Bootstrapping

```ts
// [dts]
declare function waitForEvenAppBridge(): Promise<EvenAppBridge>;
declare class EvenAppBridge {
    static getInstance(): EvenAppBridge;
    get ready(): boolean;
    callEvenApp(method: EvenAppMethod | string, params?: any): Promise<any>;
    // ...
}
```

- `waitForEvenAppBridge()` resolves when the bridge fires the `evenAppBridgeReady` DOM event (`BridgeEvent.BridgeReady = "evenAppBridgeReady"`) `[dts]`.
- Runtime requirement: "Even App WebView with `window.flutter_inappwebview.callHandler`". In a plain browser, calls fail with "Flutter handler not available" `[sdk-readme]`. The simulator provides the host.
- `createStartUpPageContainer` "must be called when starting a custom app; afterwards use `rebuildPageContainer`" (translated from the Chinese doc comment) `[dts]`. Docs: "Called exactly once at startup" `[docs:build/page-lifecycle]`.
- Launch source is pushed once after load; register early `[sdk-readme]`:

```ts
// [dts]
type LaunchSource = 'appMenu' | 'glassesMenu';
onLaunchSource(callback: (source: LaunchSource) => void): () => void;
```

Minimal startup sequence:

1. `const bridge = await waitForEvenAppBridge()`.
2. `bridge.onEvenHubEvent(cb)` (and `onLaunchSource` if needed) before anything else.
3. `await bridge.createStartUpPageContainer(new CreateStartUpPageContainer({...}))`. Check `=== StartUpPageCreateResult.success` (0).
4. Then use `textContainerUpgrade`, `rebuildPageContainer`, `updateImageRawData`, `audioControl`.

## 2. Display model

### Canvas

576 x 288 px per eye. Origin top-left. 4-bit greyscale (16 levels of green). Black is off/transparent. `[docs:build/display]`, `[docs:reference/faq]`. Simulator glasses screenshot is also 576×288 `[sim-readme]`.

### Page limits

| Limit | Value | Source |
| --- | --- | --- |
| `containerTotalNum` | 1 to 12 | `[dts]` CreateStartUpPageContainer comment, `[sdk-readme]` |
| `textObject` count | max 8 | `[dts]` |
| `imageObject` count | max 4 | `[dts]` |
| Image + other | "At most 4 image containers and 8 other containers per page (mix freely)" | `[docs:build/display]` |
| Event capture | "Exactly one container should use `isEventCapture: 1`" | `[sdk-readme]` |
| `containerName` | max 16 chars, unique per page | `[docs:build/display]` |
| `containerID` | unique per page | `[docs:build/display]` |
| `zOrderIndex` | all containers or none; unique; larger is in front | `[sdk-readme]` |
| `menuObject.menuItems` | max 10; `itemID` non-zero, unique uint32; `itemName` max 32 UTF-8 bytes | `[dts]`, `[sdk-readme]` |
| Text content on create / rebuild | 1,000 chars | `[docs:build/display]` |
| Text content on `textContainerUpgrade` | 2,000 chars | `[docs:build/display]` |
| Text container bytes (simulator) | 999 bytes | `[sim-readme]` v0.7.1 |
| Full-screen text capacity | roughly 400 to 500 chars | `[docs:build/display]` |
| List items | 20 per list; 64 chars per item (docs); simulator caps item text at 63 bytes | `[docs:build/display]`, `[sim-readme]` v0.7.3 |
| Image container size | width 20..288, height 20..144 | `[dts]` |
| `textColor` (brightness) | 0..4, default 4 | `[dts]` |
| `borderWidth` / `borderColor` / `borderRadius` / `paddingLength` | 0..5 / 0..15 / 0..10 / 0..32 | `[docs:build/display]` |

Docs list `xPosition` 0..576, `yPosition` 0..288, `width` 0..576, `height` 0..288 `[docs:build/display]`.

### Container property types

All fields are optional in the type. Numeric booleans (`isEventCapture`, `isItemSelectBorderEn`) take 0 or 1.

```ts
// [dts]
declare class TextContainerProperty {
    xPosition?: number; yPosition?: number; width?: number; height?: number;
    borderWidth?: number; borderColor?: number; borderRadius?: number; paddingLength?: number;
    containerID?: number; containerName?: string; isEventCapture?: number;
    zOrderIndex?: number;
    content?: string;
    textColor?: number; // 0~4; omitted on create/rebuild = device default 4
    constructor(data?: Partial<TextContainerProperty>);
}
declare class ListContainerProperty {
    xPosition?: number; yPosition?: number; width?: number; height?: number;
    borderWidth?: number; borderColor?: number; borderRadius?: number; paddingLength?: number;
    containerID?: number; containerName?: string;
    itemContainer?: ListItemContainerProperty;
    isEventCapture?: number;
    zOrderIndex?: number;
    constructor(data?: Partial<ListContainerProperty>);
}
declare class ListItemContainerProperty {
    itemCount?: number; itemWidth?: number;
    isItemSelectBorderEn?: number; // 0/1
    itemName?: string[];
    constructor(data?: Partial<ListItemContainerProperty>);
}
declare class ImageContainerProperty {
    xPosition?: number; yPosition?: number;
    width?: number;  // 20~288
    height?: number; // 20~144
    containerID?: number; containerName?: string; zOrderIndex?: number;
    constructor(data?: Partial<ImageContainerProperty>);
}
declare class MenuItemProperty { itemName?: string; itemID?: number; }
declare class MenuContainerProperty { menuItems?: MenuItemProperty[]; }
```

Image containers have no border, padding, or `isEventCapture` fields `[dts]`. No background fill, alignment, font size, bold, or per-item list styling `[docs:build/display]`, `[docs:build/device-apis]`. Text wraps at container width; `\n` is a line break; a capturing text container that overflows is scrolled by firmware; glyphs outside the firmware font are dropped; no emoji `[docs:build/display]`, `[docs:reference/faq]`.

### Page operations

```ts
// [dts]
declare class CreateStartUpPageContainer {
    containerTotalNum?: number;          // 1~12
    listObject?: ListContainerProperty[];
    textObject?: TextContainerProperty[];   // max 8
    imageObject?: ImageContainerProperty[]; // max 4
    menuObject?: MenuContainerProperty;
    widgetId?: number;                   // injected by the bridge
    constructor(data?: Partial<CreateStartUpPageContainer>);
}
declare class RebuildPageContainer { /* same fields minus widgetId */ }
declare class TextContainerUpgrade {
    containerID?: number; containerName?: string;
    contentOffset?: number; contentLength?: number;
    content?: string;
    textColor?: number; // omitted = keep current brightness
    constructor(data?: Partial<TextContainerUpgrade>);
}
declare class ImageRawDataUpdate {
    containerID?: number; containerName?: string;
    imageData?: number[] | string | Uint8Array | ArrayBuffer;
    constructor(data?: Partial<ImageRawDataUpdate>);
}

createStartUpPageContainer(container: CreateStartUpPageContainer): Promise<StartUpPageCreateResult>;
rebuildPageContainer(container: RebuildPageContainer): Promise<boolean>;
textContainerUpgrade(container: TextContainerUpgrade): Promise<boolean>;
updateImageRawData(data: ImageRawDataUpdate): Promise<ImageRawDataUpdateResult>;

declare enum StartUpPageCreateResult { success = 0, invalid = 1, oversize = 2, outOfMemory = 3 }
declare enum ImageRawDataUpdateResult {
    success = "success", imageException = "imageException", imageSizeInvalid = "imageSizeInvalid",
    imageToGray4Failed = "imageToGray4Failed", sendFailed = "sendFailed"
}
```

Semantics:

| Call | Use | Notes |
| --- | --- | --- |
| `createStartUpPageContainer` | First page, once | Returns `StartUpPageCreateResult`. SDK validates z-order, menu, brightness first and returns `invalid` on violation `[sdk-readme]`. |
| `rebuildPageContainer` | Layout change | Full redraw, brief flicker on hardware. Omitting `menuObject` clears the custom menu; resend it every rebuild `[docs:build/page-lifecycle]`. |
| `textContainerUpgrade` | Text change | Flicker-free. `containerID` and `containerName` must match exactly; mismatch silently no-ops `[docs:build/page-lifecycle]`. |
| `updateImageRawData` | Image pixels | Required after creating an image container; images cannot be sent in the create call. No concurrent sends: await each one. Paced at 100 ms; full-screen refresh about 800 ms `[docs:build/display]`. |

Image data format: the `.d.ts` comment says pass `number[]` (preferred), base64 `string`, `Uint8Array`, or `ArrayBuffer`; `Uint8Array`/`ArrayBuffer` are converted to `number[]` in `toJson` `[dts]`. README sample comment: `imageData: [/* grayscale bytes */]` `[sdk-readme]`. SDK LZ4-compresses in transit automatically `[sdk-readme]`. Simulator 0.9.2 "Support SDK raw Gray8 and packed Gray4 image data while preserving encoded-image decoding"; 0.9.3 matches cover-resize and center-crop when image and container sizes differ `[sim-readme]`. See Unverified for the exact byte layout on hardware.

Image-first trick: put a full-screen text container with `content: ' '` and `isEventCapture: 1` behind the image to capture input `[docs:build/display]`.

## 3. Input events

### Delivery

```ts
// [dts]
onEvenHubEvent(callback: (event: EvenHubEvent) => void): () => void;

type EvenHubEvent = {
    listEvent?: List_ItemEvent;
    textEvent?: Text_ItemEvent;
    sysEvent?: Sys_ItemEvent;
    audioEvent?: AudioEventPayload;
    menuItemClickEvent?: MenuItemClickEvent;
    jsonData?: Record<string, any>;
};
```

Exactly one of the fields is normally set. Check each with `if` `[dts]`.

### Event types

```ts
// [dts]
declare enum OsEventTypeList {
    CLICK_EVENT = 0,
    SCROLL_TOP_EVENT = 1,
    SCROLL_BOTTOM_EVENT = 2,
    DOUBLE_CLICK_EVENT = 3,
    FOREGROUND_ENTER_EVENT = 4,
    FOREGROUND_EXIT_EVENT = 5,
    ABNORMAL_EXIT_EVENT = 6,
    SYSTEM_EXIT_EVENT = 7,
    IMU_DATA_REPORT = 8,
    LONG_PRESS_EVENT = 9,
    LONG_PRESS_RELEASE_EVENT = 10
}
declare enum EventSourceType {
    TOUCH_EVENT_FORM_DUMMY_NULL = 0,   // "FORM" typo is real
    TOUCH_EVENT_FROM_GLASSES_R = 1,
    TOUCH_EVENT_FROM_RING = 2,
    TOUCH_EVENT_FROM_GLASSES_L = 3
}
```

| Gesture | Event | Value | Arrives on |
| --- | --- | --- | --- |
| Tap (temple or R1) | `CLICK_EVENT` | 0 | capturing container: `textEvent` or `listEvent` |
| Swipe up | `SCROLL_TOP_EVENT` | 1 | capturing container |
| Swipe down | `SCROLL_BOTTOM_EVENT` | 2 | capturing container |
| Double tap | `DOUBLE_CLICK_EVENT` | 3 | capturing container |
| Long press start | `LONG_PRESS_EVENT` | 9 | `sysEvent`, always `[docs:build/device-apis]` |
| Long press end | `LONG_PRESS_RELEASE_EVENT` | 10 | `sysEvent`, always |
| Contextual menu pick | n/a | n/a | `menuItemClickEvent.itemID` |

**Long press exists** in SDK 0.0.16 (added 0.0.14). It is a start/release pair, not a timed hold. See "Spec assumptions that do not hold".

Docs on scroll naming: `SCROLL_TOP_EVENT` is "Swipe up / scroll reaches top boundary"; `SCROLL_BOTTOM_EVENT` is "Swipe down / scroll reaches bottom boundary" `[docs:build/device-apis]`. For a list container, firmware moves the highlight itself; read `currentSelectItemIndex`.

### Payload shapes

```ts
// [dts]
declare class List_ItemEvent {
    containerID?: number; containerName?: string;
    currentSelectItemName?: string; currentSelectItemIndex?: number;
    eventType?: OsEventTypeList;
}
declare class Text_ItemEvent {
    containerID?: number; containerName?: string;
    eventType?: OsEventTypeList;
}
declare class Sys_ItemEvent {
    eventType?: OsEventTypeList;
    eventSource?: EventSourceType;
    imuData?: IMU_Report_Data;      // { x?, y?, z? }
    systemExitReasonCode?: number;
}
declare class MenuItemClickEvent { itemID?: number; }
```

### Quirks

- **`eventType` may be `undefined` for a click.** Docs code handles `case OsEventTypeList.CLICK_EVENT: case undefined: // SDK normalizes 0 to undefined in some cases` `[docs:build/device-apis]`. Treat missing `eventType` on a text/list event as a click. Likewise treat a missing `currentSelectItemIndex` as 0 (protobuf default omission; same cause, inferred, see Unverified).
- Only one container per page captures events `[docs:build/device-apis]`.
- Simulator hardcodes `eventSource = 1` (`TOUCH_EVENT_FROM_GLASSES_R`), `imuData` null, ignores `systemExitReasonCode` `[sim-readme]` v0.6.1.
- Docs and SDK README disagree on whether long-press `sysEvent` carries `eventSource` (see spec assumption 4).
- A tap followed by a sustained press opens the OS contextual menu instead of reaching the app `[docs:build/device-apis]`.
- A rebuild mid-press still delivers `LONG_PRESS_RELEASE_EVENT` `[docs:build/device-apis]`.

## 4. Lifecycle events

Lifecycle events use the same enum: `FOREGROUND_ENTER_EVENT = 4`, `FOREGROUND_EXIT_EVENT = 5`, `ABNORMAL_EXIT_EVENT = 6`, `SYSTEM_EXIT_EVENT = 7` `[dts]`. The `.d.ts` describes `Sys_ItemEvent` as for "OS system-level events (e.g. entering foreground, exiting foreground)" and `Text_ItemEvent` as for "click / enter foreground / leave foreground" (translated) `[dts]`. Check `eventType` on every event kind, not only `sysEvent`. `Sys_ItemEvent.systemExitReasonCode?: number` exists; its values are undocumented.

```ts
// [dts]
shutDownPageContainer(exitMode?: number): Promise<boolean>;
// exitMode: 0 = exit immediately; 1 = pop up the foreground interaction layer, user decides whether to exit
declare class ShutDownContaniner { exitMode: number; }   // "Contaniner" typo is real
```

- Root page: always use `shutDownPageContainer(1)` (system exit-confirmation dialog). QA rejects silent mode-0 exits from root. Mode 0 is only for internal pages where the user already confirmed `[docs:build/page-lifecycle]`.
- Simulator `double_click` is described as "System double-tap: normally back, dismiss, or the exit dialog on a root page" `[docs:test/simulator]`.

Other bridge listeners `[dts]`:

```ts
onDeviceStatusChanged(callback: (status: DeviceStatus) => void): () => void;
onAppLocationChanged(callback: (location: AppLocation) => void): () => void;
```

## 5. Audio

```ts
// [dts]
declare enum AudioInputSource { Glasses = "glasses", Phone = "phone" }
declare enum AudioSpeakerRole { Self = "self", Other = "other", Unknown = "unknown" }
audioControl(isOpen: boolean, source?: AudioInputSource): Promise<boolean>;
declare class AudioEvent {
    audioPcm: Uint8Array;
    source: AudioInputSource;
    direction: number | null;      // raw glasses direction tag; null for phone mic
    speakerRole: AudioSpeakerRole; // app algorithm result
}
type AudioEventPayload = AudioEvent;
```

| Property | Value | Source |
| --- | --- | --- |
| Sample rate | 16,000 Hz | `[sim-readme]`, `[docs:build/device-apis]` |
| Format | signed 16-bit little-endian PCM | same |
| Channels | mono (both sources) | `[docs:build/device-apis]` |
| Frame | 100 ms per event = 3,200 bytes = 1,600 samples (stated for simulator; docs say it "matches what the device emits") | `[sim-readme]`, `[docs:test/simulator]` |
| Delivery | `event.audioEvent` in `onEvenHubEvent` | `[sdk-readme]` |
| Default source | `AudioInputSource.Glasses` | `[sdk-readme]` |

- Glasses mic requires `createStartUpPageContainer` to have run first; otherwise `audioControl` returns `false` `[sdk-readme]`.
- Stop with `audioControl(false)`.
- Permissions: `g2-microphone` (glasses), `phone-microphone` (phone) `[docs:build/device-apis]`.
- Simulator uses the host mic; pick a device with `--aid` (`--list-audio-input-devices` to list) `[sim-readme]`.
- Convert: `new Int16Array(audio.audioPcm.buffer, audio.audioPcm.byteOffset, audio.audioPcm.byteLength / 2)` (standard JS, little-endian host assumed).

## 6. Persistence, user, device

```ts
// [dts]
setLocalStorage(key: string, value: string): Promise<boolean>;
getLocalStorage(key: string): Promise<string>;
getUserInfo(): Promise<UserInfo>;          // { uid: number; name: string; avatar: string; country: string }
getDeviceInfo(): Promise<DeviceInfo | null>;
declare class DeviceInfo { readonly model: DeviceModel; readonly sn: string; status: DeviceStatus; }
declare enum DeviceModel { G1 = "g1", G2 = "g2", Ring1 = "ring1" }
declare class DeviceStatus {
    readonly sn: string; connectType: DeviceConnectType;
    isWearing?: boolean; batteryLevel?: number; isCharging?: boolean; isInCase?: boolean;
}
declare enum DeviceConnectType {
    None = "none", Connecting = "connecting", Connected = "connected",
    Disconnected = "disconnected", ConnectionFailed = "connectionFailed"
}
```

- Values are strings only. JSON-encode objects yourself.
- Browser `localStorage` also works and "survives suspension, kill, and update. Cleared on uninstall"; IndexedDB works with undocumented quotas `[docs:reference/faq]`.
- Simulator does not emit status events; user and device profiles are hardcoded `[sim-readme]`.
- Location also exists: `getAppLocation(options?)`, `startAppLocationUpdates(options?)`, `stopAppLocationUpdates()` `[dts]`.
- IMU: `imuControl(isOpen: boolean, reportFrq?: ImuReportPace): Promise<boolean>`; samples arrive as `sysEvent` with `eventType === IMU_DATA_REPORT` `[dts]`.

## 7. Camera / image capture

`captureImageFromCamera` **exists** in 0.0.16 (added 0.0.11) `[dts]`, `[sdk-readme]`.

```ts
// [dts]
captureImageFromCamera(): Promise<AppImageAsset | null>;
pickImageFromAlbum(): Promise<AppImageAsset | null>;
interface AppImageAsset { path: string; name: string; mimeType: string; size: number; base64: string; }
```

- Uses the **phone** camera. The G2 has no camera `[docs:build/device-apis]`.
- Returns `null` on cancel or permission denial. Requires `camera` permission (`album` for the picker) `[docs:build/device-apis]`.
- Single-shot, single-select. Large JPEG base64 payloads: downscale before sending to an image container `[docs:build/device-apis]`.
- Simulator support for these calls: see Unverified.

## 8. Simulator

`evenhub-simulator --help` (0.9.5, run locally):

```
Usage: evenhub-simulator [OPTIONS] [targetUrl]
  -c, --config <CONFIG>           Path to config file (use --print-config-path to see the default)
  -g, --glow                      Enable glow effect on glasses display
      --no-glow                   Disable glow effect (overrides config)
  -b, --bounce <BOUNCE>           Bounce animation type [possible values: default, spring]
      --list-audio-input-devices  List available audio input devices
      --aid <AID>                 Choose the specified audio input device instead of default
      --no-aid                    Use default audio device (overrides config)
  -V, --version                   Print version
      --print-config-path         Print the default config file path and exit
      --automation-port <PORT>    Start automation HTTP server on this port (e.g. 9898)
      --completions <SHELL>       Print shell completion script
  -h, --help                      Print help
```

Default config path on this Mac: `/Users/om/Library/Application Support/evenhub/simulator.yaml` (from `--print-config-path`).

Launch against Vite:

```bash
npm run dev                                   # Vite on http://localhost:5173
evenhub-simulator http://localhost:5173 --automation-port 9898
RUST_LOG=debug evenhub-simulator http://localhost:5173   # log every bridge call
```

The npm package is a Node shim that `execFileSync`s a native binary from an optional dependency `@evenrealities/sim-<platform>-<arch>` `[sim-readme]` package.json. Observed locally: `npx -y @evenrealities/evenhub-simulator --help` failed with `evenhub-simulator: command not found`, and a local `npm i` did not create `node_modules/.bin/evenhub-simulator`. `node node_modules/@evenrealities/evenhub-simulator/bin/index.js --help` worked. Use a global install (`npm install -g @evenrealities/evenhub-simulator`, the documented path) or call the shim with `node` in a package script.

Inputs in the window: Up, Down, Click, Double Click, Long Press, Long Press Release, Context Menu `[sim-readme]`. Mic: real host audio input, emitted as `audioEvent` `[sim-readme]`.

Automation HTTP API (`--automation-port`, base `http://127.0.0.1:<PORT>`) `[sim-readme]`:

| Method | Endpoint | Result |
| --- | --- | --- |
| GET | `/api/ping` | `pong` |
| GET | `/api/screenshot/glasses` | 576×288 RGBA PNG of the framebuffer. Use `alpha > 0` as the lit-pixel test; brightness is in alpha `[docs:test/simulator]` |
| GET | `/api/screenshot/webview` | PNG of the webview |
| GET | `/api/console?since_id=N` | console output, uncaught errors, failed fetches; returns `{ entries, total }` `[docs:test/simulator]` |
| DELETE | `/api/console` | clear buffer |
| POST | `/api/input` | body `{ "action": "up" \| "down" \| "click" \| "double_click" \| "long_press" \| "long_press_release" \| "context_menu" }` |

Automation notes:

- Input is silently ignored until an event-capturing container exists. Wait for a ready log line (allow at least ~4 s) `[docs:test/simulator]`.
- `context_menu` toggles. `long_press` must be paired with `long_press_release` `[docs:test/simulator]`.
- No shutdown endpoint: kill the process `[docs:test/simulator]`.
- The simulator still opens a GUI window. There is no documented headless/no-window flag. "Headless" in the docs means driven over HTTP.
- In-window screenshot button writes an RGBA PNG to the CWD `[sim-readme]`.
- The webview is inspectable via right-click, Inspect Element `[docs:test/simulator]`.

Known differences from hardware `[sim-readme]`, `[docs:test/simulator]`:

- Font rendering and greyscale levels are not pixel-exact; `textColor` levels not photometrically matched.
- List focused-item positioning can differ.
- Image processing is faster and does not enforce hardware image-size limits. LZ4 path not exercised.
- Status events not emitted; user/device hardcoded.
- `eventSource` hardcoded to 1; `imuData` null; `systemExitReasonCode` ignored.
- Error handling for invalid inputs may differ.
- No backgrounding, real permissions, BLE timing, or performance fidelity.

## 9. CLI and packaging

`evenhub` and `eh` are the same program `[cli-readme]`. Commands from `--help`: `login`, `init`, `pack`, `qr`, `self-check`, `create`, `upload`, `update`, `ls`, `promote`, `delist`, `testers`, `rm`, `download`, `logout`. Every command accepts `--json`.

`evenhub init` output (0.2.0, run locally):

```json
{
  "package_id": "com.example.g2demo",
  "edition": "202601",
  "name": "G2 Demo",
  "version": "0.1.0",
  "min_app_version": "2.2.10",
  "min_sdk_version": "0.0.16",
  "entrypoint": "index.html",
  "permissions": [
    { "name": "network", "desc": "This app needs to access the network in order to ...", "whitelist": ["https://example.com"] },
    { "name": "location", "desc": "This app needs to access the location in order to ..." }
  ],
  "supported_languages": ["en"]
}
```

Manifest schema (zod schema in `main.js`) `[cli-readme]`:

| Field | Rule |
| --- | --- |
| `package_id` | regex `^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$` (no hyphens, no uppercase) |
| `edition` | enum; docs say must be `"202601"` |
| `name` | max 20 chars |
| `version` | `x.y.z` |
| `min_app_version` | optional `x.y.z`; CLI raises it to the SDK floor at pack time |
| `min_sdk_version` | required string |
| `entrypoint` | required; must exist in the build folder |
| `permissions` | array of `{ name, desc }`; `name` in `g2-microphone`, `phone-microphone`, `album`, `location`, `network`, `camera`; `desc` 1..300 chars; `network` also takes optional `whitelist: string[]` |
| `supported_languages` | subset of `en, de, fr, es, it, zh, ja, ko` |

`pack --help`:

```
Usage: evenhub pack [options] <manifest> <project>
  -o, --output <output>     The output file name (default: "out.ehpk")
  --no-ignore               Include hidden files (starting with '.')
  -c, --check               Check if the package id is available
  --sdk-ver <version>       SDK version built against; derive its npm minAppVersion floor (default: latest SDK)
  --enforce-manual-version  Stamp app.json's min_app_version even below the SDK floor
```

Use `evenhub pack app.json dist -o backchannel.ehpk --sdk-ver 0.0.16`.

`qr --help`:

```
Usage: evenhub qr [options]
  -u, --url <url>      The full URL; overrides other URL options
  -i, --ip <ip>        IP address or hostname
  -p, --port [port]    Port; omit its value to use the default port
  --path <path>        URL path
  --https / --http
  -e, --external       Open the QR image in an external viewer
  -s, --scale <scale>  External image scale (default: 4)
  --clear              Clear cached scheme, IP, port and path
```

`qr` is "the only command needed while sideloading through dev mode in the Even app" `[cli-readme]`. The phone must reach the dev server over LAN, so run Vite with `--host` (standard Vite flag) and point `qr` at the LAN IP.

## 10. Constraints

- **Network whitelist.** Every origin must be in the `network` permission `whitelist`, full origin, no wildcards. Anything else is blocked before leaving the WebView `[docs:build/networking]`.
- **CORS still applies.** The whitelist is not a CORS bypass. Servers must send `Access-Control-Allow-Origin` and handle preflight `[docs:build/networking]`. Route third-party APIs through your relay.
- **WebSocket.** Allowed, same whitelist rules. "Expect drops when the WebView backgrounds" `[docs:reference/faq]`. Android may suspend and lose in-memory state; iOS typically keeps running `[docs:build/background-lifecycle]`.
- **Foreground-only.** No push notifications to the plugin; no network while backgrounded `[docs:reference/faq]`. Persist state eagerly; re-arm mic and sockets on foreground.
- **System browser / deep links.** "TBD. Currently no `window.open(url, '_system')` equivalent" `[docs:reference/faq]`. This blocks the usual OAuth redirect flow. Pairing with a code from the relay's pair command avoids it.
- **No secrets in the `.ehpk`.** Anyone can extract it `[docs:ship/packaging]`.
- Practical `.ehpk` cap about 10 MB `[docs:reference/faq]`.
- No haptics, no audio output, no arbitrary pixel drawing `[docs:build/device-apis]`, `[docs:reference/faq]`.

## 11. Minimal `main.ts`

Assembled only from signatures in `index.d.ts`. Classes are instantiated with `new` because each model class declares a `toJson()` method, so a bare object literal does not satisfy the parameter type.

```ts
import {
  waitForEvenAppBridge,
  CreateStartUpPageContainer,
  TextContainerProperty,
  ListContainerProperty,
  ListItemContainerProperty,
  TextContainerUpgrade,
  StartUpPageCreateResult,
  OsEventTypeList,
} from '@evenrealities/even_hub_sdk';

const TEXT_ID = 1;
const TEXT_NAME = 'header';
const LIST_ID = 2;
const LIST_NAME = 'menu';

async function main(): Promise<void> {
  const bridge = await waitForEvenAppBridge();

  bridge.onEvenHubEvent((event) => {
    if (event.listEvent) {
      const e = event.listEvent;
      const type = e.eventType ?? OsEventTypeList.CLICK_EVENT;
      const index = e.currentSelectItemIndex ?? 0;
      console.log('list', type, index, e.currentSelectItemName);
      if (type === OsEventTypeList.CLICK_EVENT) {
        void bridge.textContainerUpgrade(new TextContainerUpgrade({
          containerID: TEXT_ID,
          containerName: TEXT_NAME,
          content: `Selected: ${e.currentSelectItemName ?? index}`,
        }));
      } else if (type === OsEventTypeList.DOUBLE_CLICK_EVENT) {
        void bridge.shutDownPageContainer(1);
      }
    } else if (event.textEvent) {
      console.log('text', event.textEvent.eventType ?? OsEventTypeList.CLICK_EVENT);
    } else if (event.sysEvent) {
      console.log('sys', event.sysEvent.eventType, event.sysEvent.eventSource);
    } else if (event.audioEvent) {
      console.log('audio bytes', event.audioEvent.audioPcm.length);
    }
  });

  const result = await bridge.createStartUpPageContainer(new CreateStartUpPageContainer({
    containerTotalNum: 2,
    textObject: [new TextContainerProperty({
      xPosition: 0, yPosition: 0, width: 576, height: 60,
      containerID: TEXT_ID, containerName: TEXT_NAME,
      content: 'BACKCHANNEL', isEventCapture: 0,
    })],
    listObject: [new ListContainerProperty({
      xPosition: 0, yPosition: 70, width: 576, height: 210,
      containerID: LIST_ID, containerName: LIST_NAME,
      isEventCapture: 1,
      itemContainer: new ListItemContainerProperty({
        itemCount: 3,
        itemName: ['Next up', 'Pending intros', 'Scan QR'],
        isItemSelectBorderEn: 1,
      }),
    })],
  }));

  if (result !== StartUpPageCreateResult.success) {
    console.error('createStartUpPageContainer failed', result);
    return;
  }

  await bridge.textContainerUpgrade(new TextContainerUpgrade({
    containerID: TEXT_ID,
    containerName: TEXT_NAME,
    content: 'BACKCHANNEL · RADAR',
  }));
}

void main();
```

Not compiled in this research pass. It uses only exported names listed in the `.d.ts` export statement.

## Unverified

- **Exact image byte layout on hardware.** Whether `imageData` must be raw 4-bit packed, raw 8-bit grey, or an encoded PNG/BMP file. The `.d.ts` says "grayscale bytes"; the simulator accepts Gray8, packed Gray4, and encoded images; docs say the simulator decodes payloads "as a normal (uncompressed) image file". Test on hardware.
- **Default of `shutDownPageContainer()` with no argument.** The `ShutDownContaniner` class defaults `exitMode` to 0 (seen in minified `dist/index.js`); the bridge method's default was not traced. Always pass the argument.
- **Which event kind carries lifecycle events** (`FOREGROUND_*`, `*_EXIT_EVENT`) in practice: `sysEvent` vs `textEvent`/`listEvent`. The `.d.ts` comments mention both. Handle all three.
- **`systemExitReasonCode` values.** Undocumented.
- **Missing `currentSelectItemIndex` for index 0.** Inferred from the docs' "SDK normalizes 0 to undefined" note about `eventType`; not confirmed for the index field.
- **Long-press `eventSource`.** SDK README says preserved; docs say absent.
- **Audio frame size on hardware.** 100 ms / 3,200 bytes is stated for the simulator; docs claim it matches the device.
- **Whether the simulator implements `captureImageFromCamera`, `pickImageFromAlbum`, location, and `setLocalStorage`/`getLocalStorage`.** Not stated in the simulator README.
- **Google OAuth failing inside the WebView** (spec section 5). Not stated in the docs read. Only the lack of a system-browser `window.open` equivalent is documented.
- **List max items in the SDK.** 20 comes from docs and simulator changelog, not the `.d.ts`.
- **Whether `npx evenhub-simulator` works on other machines.** It failed here; the cause (missing bin link) was not investigated.
- **Exact list highlight / scroll behaviour on hardware.** Simulator warns it differs.
- The open-source app index at `https://github.com/pangoleen/awesome-even-realities-g2` was not read in this pass.
