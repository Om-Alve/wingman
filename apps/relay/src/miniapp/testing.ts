import { createHmac } from "node:crypto";

// Builds initData the way Telegram documents it, independently of validateInitData.
export function signInitData(fields: Record<string, string>, botToken: string): string {
  const dataCheckString = Object.keys(fields)
    .sort()
    .map((key) => `${key}=${fields[key]}`)
    .join("\n");
  const secretKey = createHmac("sha256", "WebAppData").update(botToken).digest();
  const hash = createHmac("sha256", secretKey).update(dataCheckString).digest("hex");
  return new URLSearchParams({ ...fields, hash }).toString();
}

export function telegramUserJson(user: {
  id: number;
  first_name: string;
  last_name?: string;
  username?: string;
}): string {
  return JSON.stringify({ ...user, language_code: "en", allows_write_to_pm: true });
}
