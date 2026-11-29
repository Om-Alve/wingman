// What to do next, read from the plugin's own state. Every sentence follows
// `apps/glasses/src/app/reduce.ts`: what each gesture does on each screen.

import { homeItemAt } from "../../../glasses/src/app/state";
import type { AppState } from "../sim/contract";

export type Control = "tap" | "double_tap" | "scroll_up" | "scroll_down" | "hold";

export interface Guide {
  text: string;
  /** The control that does it, lit on the controls. */
  next: Control | null;
}

export function guideFor(state: AppState): Guide {
  const { screen } = state;
  if (state.link === "unpaired") {
    return { text: "Tap to play the built-in sample conversation.", next: "tap" };
  }
  switch (screen.kind) {
    case "home": {
      const item = homeItemAt(state, screen.cursor);
      switch (item?.kind) {
        case undefined:
          return {
            text: "Hold to speak and say who you are meeting and what you want from it.",
            next: "hold",
          };
        case "staged":
        case "brief":
          return { text: "Tap to open the brief waiting on this line.", next: "tap" };
        case "debrief":
          return { text: "Tap to reopen the debrief you have not saved yet.", next: "tap" };
        case "recent":
          return { text: "Tap to see your recent conversations.", next: "tap" };
      }
      break;
    }
    case "recent":
      return {
        text: "Scroll through your recent conversations, then double tap to go home.",
        next: "double_tap",
      };
    case "listening":
      return screen.phase === "recording"
        ? { text: "The microphone is open. Let go of the hold to send the sentence.", next: "hold" }
        : { text: "Wait while your sentence is read. A double tap cancels.", next: null };
    case "researching":
      return { text: "Watch the research report in. The brief opens on its own.", next: null };
    case "brief":
      return { text: "Scroll to read the brief, then tap to start the conversation.", next: "tap" };
    case "live":
      if (screen.phase === "ending") {
        return { text: "Wait for the debrief. A double tap leaves without it.", next: null };
      }
      if (screen.phase === "starting") {
        return { text: "The conversation is starting. Wait for them to speak.", next: null };
      }
      if (screen.endArmedAtMs !== null) {
        return {
          text: "Double tap again within 3 seconds to end the conversation.",
          next: "double_tap",
        };
      }
      if (screen.view.kind === "brief") {
        return { text: "Scroll up past the brief to get back to the cues.", next: "scroll_up" };
      }
      return {
        text: "Read the cues as they speak. Double tap twice to end the conversation.",
        next: "double_tap",
      };
    case "wrapping":
      return { text: "The debrief is being written. It opens on its own.", next: null };
    case "debrief":
      return {
        text: "Scroll to read the debrief, then tap to preview the Notion writes.",
        next: "tap",
      };
    case "preview":
      if (screen.holdStartedAtMs !== null) {
        return { text: "Keep holding for 2 seconds, then let go to send.", next: "hold" };
      }
      return screen.cursor === 0
        ? {
            text: "Tap Send to start a 5-second undo, or scroll to switch writes off.",
            next: "tap",
          }
        : { text: "Tap to switch this write on or off, or scroll up to Send.", next: "scroll_up" };
    case "countdown":
      return { text: "Sending in 5 seconds. Any tap or scroll cancels it.", next: null };
  }
  return { text: "", next: null };
}
