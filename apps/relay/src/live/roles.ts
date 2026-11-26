import type { SpeakerRole } from "@backchannel/shared";
import type { SegmentSpan } from "../ports/stt";

// 16 kHz, 16-bit, mono PCM.
const BYTES_PER_SECOND = 32_000;
// Recognisers finalise speech within seconds, so older frames can no longer be asked about.
const KEEP_SECONDS = 60;

export type RoleFrame = { role: SpeakerRole; startSec: number; endSec: number };

// The role of each frame one recognition stream was sent, on that stream's clock.
export type RoleLog = { frames: readonly RoleFrame[]; endSec: number };

export const EMPTY_ROLE_LOG: RoleLog = { frames: [], endSec: 0 };

export type RoleCounts = Record<SpeakerRole, number>;

export const NO_ROLES: RoleCounts = { self: 0, other: 0, unknown: 0 };

export function logFrame(log: RoleLog, role: SpeakerRole, bytes: number): RoleLog {
  const endSec = log.endSec + bytes / BYTES_PER_SECOND;
  const frame = { role, startSec: log.endSec, endSec };
  return {
    frames: [...log.frames.filter((kept) => kept.endSec > endSec - KEEP_SECONDS), frame],
    endSec,
  };
}

// The most common role wins. A tie, or no frames at all, says nothing.
export function majorityRole(roles: readonly SpeakerRole[]): SpeakerRole {
  const counts = countRoles(NO_ROLES, roles);
  const ranked = (Object.entries(counts) as Array<[SpeakerRole, number]>).sort(
    (a, b) => b[1] - a[1],
  );
  const [first, second] = ranked;
  if (first === undefined || first[1] === 0 || (second !== undefined && second[1] === first[1])) {
    return "unknown";
  }
  return first[0];
}

export function countRoles(counts: RoleCounts, roles: readonly SpeakerRole[]): RoleCounts {
  const next = { ...counts };
  for (const role of roles) next[role] += 1;
  return next;
}

// Without times from the recogniser, a segment is everything heard since the last final one.
function framesOf(log: RoleLog, span: SegmentSpan | null): readonly RoleFrame[] {
  if (span === null) return log.frames;
  return log.frames.filter((frame) => frame.endSec > span.startSec && frame.startSec < span.endSec);
}

export function segmentRole(log: RoleLog, span: SegmentSpan | null): SpeakerRole {
  return majorityRole(framesOf(log, span).map((frame) => frame.role));
}

// A final segment uses up the frames it covers.
export function afterFinal(log: RoleLog, span: SegmentSpan | null): RoleLog {
  return {
    frames: span === null ? [] : log.frames.filter((frame) => frame.endSec > span.endSec),
    endSec: log.endSec,
  };
}
