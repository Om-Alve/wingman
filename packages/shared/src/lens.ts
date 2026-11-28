// The G2 lens font has glyphs for printable ASCII only and drops every other character, and model
// output contains them. Accented letters lose their accent instead of vanishing, so a name stays
// readable. This file imports nothing, so the simulator scripts can load it with plain node.
const LENS_ASCII: ReadonlyArray<readonly [RegExp, string]> = [
  [/\s*[\u2014\u2015]\s*/g, " - "],
  [/[\u2018\u2019\u201a\u201b\u2032]/g, "'"],
  [/[\u201c\u201d\u201e\u201f\u2033]/g, '"'],
  [/[\u2010-\u2015\u2212]/g, "-"],
  [/\u2026/g, "..."],
  [/\s/g, " "],
  [/[^\x20-\x7e]/g, ""],
];

export function lensAscii(text: string): string {
  return LENS_ASCII.reduce(
    (out, [pattern, replacement]) => out.replace(pattern, replacement),
    text.normalize("NFD"),
  );
}
