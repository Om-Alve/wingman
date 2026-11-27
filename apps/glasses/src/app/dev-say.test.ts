import { describe, expect, it } from "vitest";
import { type DevSay, devSay, sayOnLink } from "./dev-say";
import type { LinkStatus } from "./state";

const SAY = "Tim Cook from Apple, I want an internship";

function sendsDuring(say: DevSay, links: LinkStatus[]): Array<string | null> {
  let current = say;
  return links.map((link) => {
    const step = sayOnLink(current, link);
    current = step.say;
    return step.send;
  });
}

const query = (search: string) => new URLSearchParams(search);

describe("the dev say query", () => {
  it("fires once, on the first online, and not while connecting", () => {
    const say = devSay(query(`?say=${encodeURIComponent(SAY)}`), true);
    expect(sendsDuring(say, ["connecting", "offline", "connecting", "online", "online"])).toEqual([
      null,
      null,
      null,
      SAY,
      null,
    ]);
  });

  it("reads ?stage= under its own key, apart from ?say=", () => {
    const params = query(`?stage=${encodeURIComponent(SAY)}`);
    expect(sendsDuring(devSay(params, true, "stage"), ["fixture"])).toEqual([SAY]);
    expect(sendsDuring(devSay(params, true), ["fixture"])).toEqual([null]);
  });

  it("does not fire again after the link drops and comes back", () => {
    const say = devSay(query(`?say=${encodeURIComponent(SAY)}`), true);
    expect(sendsDuring(say, ["online", "offline", "connecting", "online"])).toEqual([
      SAY,
      null,
      null,
      null,
    ]);
  });

  it("fires on the fixture link when that link is selected", () => {
    const say = devSay(query("?relay=fixture&say=Elena+from+TonX"), true);
    expect(sendsDuring(say, ["fixture", "fixture"])).toEqual(["Elena from TonX", null]);
  });

  it("never fires in a production build", () => {
    const say = devSay(query(`?say=${encodeURIComponent(SAY)}`), false);
    expect(say).toEqual({ kind: "spent" });
    expect(sendsDuring(say, ["connecting", "online", "fixture"])).toEqual([null, null, null]);
  });

  it("never fires without text", () => {
    expect(sendsDuring(devSay(query("?say=%20%20"), true), ["online"])).toEqual([null]);
    expect(sendsDuring(devSay(query("?code=123456"), true), ["online"])).toEqual([null]);
  });

  it("never fires while unpaired", () => {
    const say = devSay(query("?say=hello"), true);
    expect(sendsDuring(say, ["unpaired", "unpaired"])).toEqual([null, null]);
  });
});
