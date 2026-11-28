import type { MentionedPerson } from "../live/memory-ledger";
import type { PersonFinding, PersonQuery, ResearchPort } from "../ports/research";
import { tidy } from "../text";
import { DEBRIEF_TEXT_LIMITS } from "./draft";

// Speech recognition hears a name someone refers the wearer to by sound, so "Sam McCandlish"
// can come out as "Sam McAndish". After the call each referral is looked up at the other
// person's company, and a spelling is corrected only when a hit there sounds like the name heard.

export type VerifiedPerson = {
  heard: string;
  // The spelling to use: the hit's when it matched, else the name as heard.
  name: string;
  context: string;
  status: "verified" | "corrected" | "unverified";
  role: string | null;
  url: string | null;
  // How closely the hit's name matched the name heard, from 0 to 1; 0 when unverified.
  similarity: number;
};

export type PersonSearch = (query: PersonQuery) => Promise<PersonFinding | null>;

export type VerifyInput = {
  people: readonly MentionedPerson[];
  company: string;
  research?: Pick<ResearchPort, "person"> | PersonSearch | null;
  timeoutMs?: number;
};

export const NAME_CHECK_LIMITS = { people: 3, timeoutMs: 4_000, roleChars: 60 } as const;

// --- Similarity -----------------------------------------------------------------------------

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  let previous = Array.from({ length: b.length + 1 }, (_, at) => at);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(
        (previous[j] ?? 0) + 1,
        (current[j - 1] ?? 0) + 1,
        (previous[j - 1] ?? 0) + cost,
      );
    }
    previous = current;
  }
  return previous[b.length] ?? Math.max(a.length, b.length);
}

function ratio(a: string, b: string): number {
  const longest = Math.max(a.length, b.length);
  return longest === 0 ? 1 : 1 - levenshtein(a, b) / longest;
}

const SOUNDEX_CODES: Readonly<Record<string, string>> = {
  b: "1",
  f: "1",
  p: "1",
  v: "1",
  c: "2",
  g: "2",
  j: "2",
  k: "2",
  q: "2",
  s: "2",
  x: "2",
  z: "2",
  d: "3",
  t: "3",
  l: "4",
  m: "5",
  n: "5",
  r: "6",
};

// American Soundex: the first letter, then up to three consonant classes. H and W do not part
// two letters of one class; a vowel does.
export function soundex(word: string): string {
  const letters = word.toLowerCase().replace(/[^a-z]/g, "");
  const first = letters.charAt(0);
  if (first === "") return "";
  let code = first.toUpperCase();
  let last = SOUNDEX_CODES[first] ?? "";
  for (const letter of letters.slice(1)) {
    const digit = SOUNDEX_CODES[letter];
    if (digit === undefined) {
      if (letter !== "h" && letter !== "w") last = "";
      continue;
    }
    if (digit !== last) code += digit;
    last = digit;
    if (code.length === 4) break;
  }
  return code.padEnd(4, "0");
}

// The consonants in order with repeats collapsed, so McAndish and McCandlish read mcndsh and
// mcndlsh.
export function consonantSkeleton(word: string): string {
  const letters = word.toLowerCase().replace(/[^a-z]/g, "");
  const consonants = `${letters.charAt(0)}${letters.slice(1).replace(/[aeiouy]/g, "")}`;
  return consonants.replace(/(.)\1+/g, "$1");
}

const nameTokens = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z\s'-]/g, " ")
    .replace(/['-]/g, "")
    .split(/\s+/)
    .filter((token) => token !== "");

// How alike two name words are, from 0 to 1: by spelling, or by consonants when they sound alike.
// A first name may also be shortened, as Sam for Samuel.
function wordScore(heard: string, found: string, mayShorten: boolean): number {
  const shortened =
    mayShorten &&
    Math.min(heard.length, found.length) >= 3 &&
    (heard.startsWith(found) || found.startsWith(heard));
  if (heard === found || shortened) return heard === found ? 1 : 0.9;
  const spelled = ratio(heard, found);
  if (soundex(heard) !== soundex(found)) return spelled;
  return Math.max(spelled, ratio(consonantSkeleton(heard), consonantSkeleton(found)));
}

const SAME_WORD_MIN = 0.75;

// How closely a found name matches one heard, from 0 to 1, or null when it is someone else.
// The first and last names must each match on their own: the same first name with an unrelated
// surname is a different person.
export function nameSimilarity(heard: string, found: string): number | null {
  const heardTokens = nameTokens(heard);
  const foundTokens = nameTokens(found);
  if (heardTokens.length < 2 || foundTokens.length < 2) return null;
  const first = wordScore(heardTokens[0] ?? "", foundTokens[0] ?? "", true);
  const last = wordScore(heardTokens.at(-1) ?? "", foundTokens.at(-1) ?? "", false);
  if (first < SAME_WORD_MIN || last < SAME_WORD_MIN) return null;
  return Math.round(((first + last) / 2) * 100) / 100;
}

// --- Matching a search hit ------------------------------------------------------------------

const COMPANY_SUFFIX = /\b(?:inc|llc|ltd|limited|corp|corporation|co|company|plc|gmbh)\b/g;

const plainText = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

function atCompany(hit: PersonFinding, company: string): boolean {
  const wanted = plainText(company).replace(COMPANY_SUFFIX, "").replace(/\s+/g, " ").trim();
  if (wanted === "") return false;
  const haystack = ` ${plainText(`${hit.headline} ${hit.finding.title} ${hit.finding.text}`)} `;
  return haystack.includes(` ${wanted} `);
}

const NAME_RUN = /\b[A-Z][a-zA-Z'-]+(?: [A-Z][a-zA-Z'-]+){1,2}\b/g;

// The capitalised runs in the hit's title and headline, as in "Tim Cook - CEO - Apple", that
// sound most like the name heard.
function bestName(heard: string, hit: PersonFinding): { name: string; similarity: number } | null {
  let best: { name: string; similarity: number } | null = null;
  for (const name of `${hit.finding.title} ${hit.headline}`.match(NAME_RUN) ?? []) {
    const similarity = nameSimilarity(heard, name);
    if (similarity !== null && (best === null || similarity > best.similarity)) {
      best = { name, similarity };
    }
  }
  return best;
}

function unverified(person: MentionedPerson): VerifiedPerson {
  return {
    heard: person.name,
    name: person.name,
    context: person.context,
    status: "unverified",
    role: null,
    url: null,
    similarity: 0,
  };
}

function checkHit(
  person: MentionedPerson,
  company: string,
  hit: PersonFinding | null,
): VerifiedPerson {
  if (hit === null || !atCompany(hit, company)) return unverified(person);
  const match = bestName(person.name, hit);
  if (match === null) return unverified(person);
  const same = nameTokens(match.name).join(" ") === nameTokens(person.name).join(" ");
  const headline = tidy(hit.headline, NAME_CHECK_LIMITS.roleChars);
  return {
    heard: person.name,
    name: match.name,
    context: person.context,
    status: same ? "verified" : "corrected",
    role: headline === "" ? null : headline,
    url: /^https?:\/\//i.test(hit.finding.url) ? hit.finding.url : null,
    similarity: match.similarity,
  };
}

// --- Lookup ---------------------------------------------------------------------------------

function searchOf(research: VerifyInput["research"]): PersonSearch | null {
  if (research === null || research === undefined) return null;
  if (typeof research === "function") return research;
  return (query) => research.person(query);
}

// Looks up at most three people at once, all within timeoutMs, and never throws: a person whose
// lookup fails, times out, or finds someone else comes back unverified, spelled as heard.
export async function verifyMentionedPeople({
  people,
  company,
  research,
  timeoutMs = NAME_CHECK_LIMITS.timeoutMs,
}: VerifyInput): Promise<VerifiedPerson[]> {
  const search = searchOf(research);
  if (search === null || company.trim() === "") return people.map(unverified);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  const lookUp = async (person: MentionedPerson): Promise<VerifiedPerson> => {
    if (nameTokens(person.name).length < 2) return unverified(person);
    try {
      const hit = await Promise.race([
        Promise.resolve().then(() => search({ name: person.name, company })),
        deadline,
      ]);
      return checkHit(person, company, hit);
    } catch {
      return unverified(person);
    }
  };
  try {
    const checked = await Promise.all(people.slice(0, NAME_CHECK_LIMITS.people).map(lookUp));
    return [...checked, ...people.slice(NAME_CHECK_LIMITS.people).map(unverified)];
  } finally {
    clearTimeout(timer);
  }
}

// One debrief line: who to contact, what they do, what about, and who sent the wearer.
export function draftReferralFollowUp(
  person: VerifiedPerson,
  counterpartName: string,
  goal: string,
): string {
  const detail = person.role ?? (person.context === "" ? null : person.context);
  const unsure = person.status === "unverified" ? "spelling unconfirmed" : null;
  const notes = [detail === null ? null : tidy(detail, NAME_CHECK_LIMITS.roleChars), unsure]
    .filter((note) => note !== null)
    .join(", ");
  const who = notes === "" ? person.name : `${person.name} (${notes})`;
  const about = goal.trim() === "" ? "" : ` about ${goal.trim()}`;
  const referrer =
    counterpartName.trim() === "" ? "" : `; mention ${counterpartName.trim()} sent you`;
  return tidy(`Reach out to ${who}${about}${referrer}.`, DEBRIEF_TEXT_LIMITS.nextStep);
}
