// Lens text carries what the other person said and what the coach suggested. Outside dev
// builds the console gets the screen kind only.
export function screenLogLine(
  kind: string,
  text: Record<string, string>,
  logText: boolean,
): string {
  return logText ? `[wingman] screen ${kind} ${JSON.stringify(text)}` : `[wingman] screen ${kind}`;
}
