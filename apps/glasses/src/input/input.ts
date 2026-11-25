import { type EvenHubEvent, OsEventTypeList } from "@evenrealities/even_hub_sdk";

export type InputType =
  | "tap"
  | "double_tap"
  | "scroll_up"
  | "scroll_down"
  | "hold_start"
  | "hold_end"
  | "foreground_enter"
  | "foreground_exit"
  | "exit";

export type Input = { type: InputType } | null;

const BY_EVENT_TYPE: ReadonlyMap<OsEventTypeList, InputType> = new Map([
  [OsEventTypeList.CLICK_EVENT, "tap"],
  [OsEventTypeList.SCROLL_TOP_EVENT, "scroll_up"],
  [OsEventTypeList.SCROLL_BOTTOM_EVENT, "scroll_down"],
  [OsEventTypeList.DOUBLE_CLICK_EVENT, "double_tap"],
  [OsEventTypeList.FOREGROUND_ENTER_EVENT, "foreground_enter"],
  [OsEventTypeList.FOREGROUND_EXIT_EVENT, "foreground_exit"],
  [OsEventTypeList.ABNORMAL_EXIT_EVENT, "exit"],
  [OsEventTypeList.SYSTEM_EXIT_EVENT, "exit"],
  [OsEventTypeList.LONG_PRESS_EVENT, "hold_start"],
  [OsEventTypeList.LONG_PRESS_RELEASE_EVENT, "hold_end"],
]);

export function toInput(event: EvenHubEvent): Input {
  const source = event.textEvent ?? event.listEvent ?? event.sysEvent;
  if (source === undefined) return null;
  // Protobuf omits a zero eventType, so a missing type is CLICK_EVENT. The simulator sends
  // taps as a sysEvent with only eventSource set.
  const type = BY_EVENT_TYPE.get(source.eventType ?? OsEventTypeList.CLICK_EVENT);
  return type === undefined ? null : { type };
}
