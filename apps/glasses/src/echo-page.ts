import { DISPLAY } from "@backchannel/shared";
import type { PageSpec } from "./display/page-spec";
import type { InputType } from "./input/input";

export const HEADER_ID = 1;
export const BODY_ID = 2;
const HEADER_HEIGHT = 48;

export const READY_TEXT = "Ready. Tap, scroll, or hold.";

export function echoPage(body: string): PageSpec {
  return {
    captureId: BODY_ID,
    texts: [
      {
        id: HEADER_ID,
        name: "header",
        x: 0,
        y: 0,
        width: DISPLAY.width,
        height: HEADER_HEIGHT,
        content: "BACKCHANNEL",
      },
      {
        id: BODY_ID,
        name: "body",
        x: 0,
        y: HEADER_HEIGHT,
        width: DISPLAY.width,
        height: DISPLAY.height - HEADER_HEIGHT,
        content: body,
      },
    ],
  };
}

export function lastInputText(type: InputType, count: number): string {
  return `Last input: ${type} (#${count})`;
}
