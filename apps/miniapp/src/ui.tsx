import type { TelegramPort } from "./telegram";

type Props = { url: string; label: string; telegram: TelegramPort };

export function ExternalLink({ url, label, telegram }: Props) {
  const { openLink } = telegram;
  const onClick =
    openLink === null
      ? undefined
      : (event: MouseEvent) => {
          event.preventDefault();
          openLink(url);
        };
  return (
    <a class="link" href={url} target="_blank" rel="noopener noreferrer" onClick={onClick}>
      {label}
    </a>
  );
}

export function NotServedNote() {
  return <p class="note">Not available on this relay yet</p>;
}
