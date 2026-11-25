import {
  AudioEvent,
  type EvenHubEvent,
  List_ItemEvent,
  MenuItemClickEvent,
  OsEventTypeList,
  Sys_ItemEvent,
  Text_ItemEvent,
} from "@evenrealities/even_hub_sdk";
import { describe, expect, test } from "vitest";
import { toInput } from "./input";

const text = (eventType?: OsEventTypeList): EvenHubEvent => ({
  textEvent: new Text_ItemEvent({ containerID: 2, containerName: "body", eventType }),
});
const list = (eventType?: OsEventTypeList): EvenHubEvent => ({
  listEvent: new List_ItemEvent({ containerID: 2, containerName: "menu", eventType }),
});
const sys = (eventType?: OsEventTypeList): EvenHubEvent => ({
  sysEvent: new Sys_ItemEvent({ eventType, eventSource: 1 }),
});
const sysFrom = (eventSource?: number): EvenHubEvent => ({
  sysEvent: new Sys_ItemEvent({ eventSource }),
});

describe("toInput", () => {
  test.each([
    ["text click", text(OsEventTypeList.CLICK_EVENT), "tap"],
    ["text with undefined eventType", text(undefined), "tap"],
    ["list with undefined eventType", list(undefined), "tap"],
    ["sys with undefined eventType (simulator tap)", sys(undefined), "tap"],
    ["sys with no eventType from the ring", sysFrom(2), "tap"],
    ["sys with no eventType from the left temple", sysFrom(3), "tap"],
    ["text scroll top", text(OsEventTypeList.SCROLL_TOP_EVENT), "scroll_up"],
    ["text scroll bottom", text(OsEventTypeList.SCROLL_BOTTOM_EVENT), "scroll_down"],
    ["list scroll bottom", list(OsEventTypeList.SCROLL_BOTTOM_EVENT), "scroll_down"],
    ["text double click", text(OsEventTypeList.DOUBLE_CLICK_EVENT), "double_tap"],
    ["sys double click", sys(OsEventTypeList.DOUBLE_CLICK_EVENT), "double_tap"],
    ["sys long press", sys(OsEventTypeList.LONG_PRESS_EVENT), "hold_start"],
    ["sys long press release", sys(OsEventTypeList.LONG_PRESS_RELEASE_EVENT), "hold_end"],
    [
      "sys long press with no eventSource (simulator)",
      { sysEvent: new Sys_ItemEvent({ eventType: OsEventTypeList.LONG_PRESS_EVENT }) },
      "hold_start",
    ],
    ["sys foreground enter", sys(OsEventTypeList.FOREGROUND_ENTER_EVENT), "foreground_enter"],
    ["text foreground enter", text(OsEventTypeList.FOREGROUND_ENTER_EVENT), "foreground_enter"],
    ["text foreground exit", text(OsEventTypeList.FOREGROUND_EXIT_EVENT), "foreground_exit"],
    ["list foreground exit", list(OsEventTypeList.FOREGROUND_EXIT_EVENT), "foreground_exit"],
    ["text abnormal exit", text(OsEventTypeList.ABNORMAL_EXIT_EVENT), "exit"],
    ["sys system exit", sys(OsEventTypeList.SYSTEM_EXIT_EVENT), "exit"],
    ["list system exit", list(OsEventTypeList.SYSTEM_EXIT_EVENT), "exit"],
  ])("%s", (_, event, type) => {
    expect(toInput(event)).toEqual({ type });
  });

  test.each([
    ["sys IMU report", sys(OsEventTypeList.IMU_DATA_REPORT)],
    ["audio", { audioEvent: new AudioEvent({ audioPcm: new Uint8Array(4) }) }],
    ["menu click", { menuItemClickEvent: new MenuItemClickEvent({ itemID: 3 }) }],
    ["empty event", {}],
    ["sys with no eventType and no eventSource", sysFrom(undefined)],
    ["sys with no eventType and eventSource 0", sysFrom(0)],
  ])("%s maps to null", (_, event: EvenHubEvent) => {
    expect(toInput(event)).toBeNull();
  });
});
