import { ArrowUpIcon } from "@phosphor-icons/react";
import { LinkButton } from "../ui/Button";
import { Container } from "../ui/Container";
import { Reveal } from "../ui/Reveal";
import { SectionHeading } from "../ui/SectionHeading";
import { TextLink } from "../ui/TextLink";
import { bottom } from "./bottom/content";
import { Terminal } from "./bottom/Terminal";

const { links } = bottom;

const docs = [
  { label: "View on GitHub", href: links.repo },
  { label: "Run it on real glasses", href: links.phoneSetup },
  { label: "Host a relay for many wearers", href: links.hosting },
  { label: "Read the demo script", href: links.demoScript },
];

export function RunIt() {
  return (
    <section id="run" aria-labelledby="run-title" className="pt-20 pb-16 md:pt-28 md:pb-20">
      <Container>
        <SectionHeading
          id="run-title"
          title="Run it yourself, with or without keys"
          lede={bottom.keysNote}
        />

        <div className="mt-10 grid grid-cols-1 gap-x-10 gap-y-8 md:mt-12 md:grid-cols-12">
          <Reveal className="min-w-0 md:col-span-8" delay={0.06}>
            <Terminal lines={bottom.quickstart} label="Terminal" />
            <p className="mt-4 max-w-[62ch] leading-relaxed text-ink-2">{bottom.sayLine}</p>
          </Reveal>
          <Reveal className="md:col-span-4 md:pt-1 lg:pl-4" delay={0.12}>
            <ul className="flex flex-col gap-3.5">
              {docs.map((d) => (
                <li key={d.label}>
                  <TextLink href={d.href}>{d.label}</TextLink>
                </li>
              ))}
            </ul>
            <LinkButton href="#demo" variant="secondary" className="mt-8">
              Try the live demo
              <ArrowUpIcon aria-hidden weight="bold" className="size-4" />
            </LinkButton>
          </Reveal>
        </div>
      </Container>
    </section>
  );
}
