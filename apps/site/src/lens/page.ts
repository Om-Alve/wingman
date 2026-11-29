import type { PageSpec } from "../../../glasses/src/display/page-spec";

interface Box {
  id: number;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  captures: boolean;
}

export interface Frame {
  borderWidth: number;
  borderColor: number;
  borderRadius: number;
  padding: number;
}

/** Text brightness on the lens, 0 (dimmest, still visible) to 4 (full). */
export type Brightness = 0 | 1 | 2 | 3 | 4;

export interface TextContainer extends Box {
  kind: "text";
  content: string;
  brightness: Brightness;
  frame?: Frame;
}

export interface ImageContainer extends Box {
  kind: "image";
  pixels: Uint8Array;
}

export type Container = TextContainer | ImageContainer;

export interface Page {
  screen: string;
  containers: Container[];
}

export function textContents(page: Page): string[] {
  return page.containers.flatMap((c) => (c.kind === "text" ? [c.content] : []));
}

/** The Wingman plugin's `render` returns a PageSpec of text boxes; this is the same page as the
 * lens renderer takes it. `screen` is the plugin's screen kind, such as "home" or "live". */
export function toPage(spec: PageSpec, screen: string): Page {
  return {
    screen,
    containers: spec.texts.map((box) => ({
      kind: "text" as const,
      id: box.id,
      name: box.name,
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      captures: box.id === spec.captureId,
      content: box.content,
      brightness: box.brightness ?? 4,
      ...(box.border === undefined
        ? {}
        : {
            frame: {
              borderWidth: box.border.width,
              borderColor: box.border.color,
              borderRadius: box.border.radius,
              padding: box.padding ?? 0,
            },
          }),
    })),
  };
}
