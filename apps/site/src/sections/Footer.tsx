import { Container } from "../ui/Container";
import { bottom } from "./bottom/content";

const quiet =
  "rounded-[2px] text-ink-2 underline-offset-4 transition-colors duration-200 hover:text-ink hover:underline active:opacity-70";

export function Footer() {
  return (
    <footer className="border-t border-line">
      <Container className="py-10 text-sm md:py-12">
        <div className="flex flex-col gap-6 md:flex-row md:items-center md:justify-between">
          <div className="flex flex-col gap-2 md:flex-row md:items-baseline md:gap-5">
            <a
              href="#top"
              className="self-start rounded-[2px] text-base font-medium tracking-tight text-ink"
            >
              {bottom.name}
            </a>
            <p className="max-w-[60ch] text-ink-2">{bottom.summary}</p>
          </div>
          <a
            href={bottom.links.repo}
            target="_blank"
            rel="noreferrer"
            className={`${quiet} shrink-0 self-start md:self-auto`}
          >
            View on GitHub
          </a>
        </div>

        <p className="mt-8 border-t border-line pt-6 text-[13px] text-ink-3">
          The images of the Even G2 and the R1 ring, and the lens typeface, belong to Even
          Realities.
        </p>
      </Container>
    </footer>
  );
}
