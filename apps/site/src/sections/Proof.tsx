import { media } from "../media";
import { Container } from "../ui/Container";
import { Reveal } from "../ui/Reveal";
import { SectionHeading } from "../ui/SectionHeading";
import { TextLink } from "../ui/TextLink";
import { bottom } from "./bottom/content";
import { Figure } from "./bottom/Figure";

const { brief, cue, spacing, undo } = bottom.proof;
const ring = media.even.r1Ring;

export function Proof() {
  return (
    <section id="proof" aria-labelledby="proof-title" className="py-20 md:py-28">
      <Container>
        <SectionHeading
          id="proof-title"
          title="Timed on scripted runs, limits included"
          lede={
            <>
              These numbers come from the{" "}
              <TextLink href={bottom.links.demoScript} plain>
                demo script's known limits
              </TextLink>
              , with what they leave out listed below them.
            </>
          }
        />

        <Reveal className="mt-10 md:mt-14">
          <div className="grid grid-cols-1 gap-x-10 gap-y-8 border-t border-line pt-8 md:grid-cols-12 md:items-end md:pt-10">
            <Figure
              size="xl"
              value={brief.value}
              unit={brief.unit}
              label={brief.label}
              className="min-w-0 md:col-span-8"
            />
            <Figure
              value={cue.value}
              unit={cue.unit}
              label={cue.label}
              className="border-t border-line pt-6 md:col-span-4 md:border-t-0 md:pt-0"
            />
          </div>
        </Reveal>

        <div className="mt-10 grid grid-cols-1 gap-px border-y border-line bg-line md:mt-14 md:grid-cols-12">
          <Reveal className="relative flex min-h-[20rem] flex-col justify-between bg-ground py-8 md:col-span-5 md:py-10 md:pr-10">
            <Figure value={undo.value} unit={undo.unit} label={undo.label} />
            {ring.src ? (
              <div
                className="mt-6 w-40 self-end md:w-[48%]"
                style={{ aspectRatio: `${ring.width} / ${ring.height}` }}
              >
                <img
                  src={ring.src}
                  width={ring.width}
                  height={ring.height}
                  alt={ring.alt}
                  loading="lazy"
                  decoding="async"
                  className="size-full object-contain drop-shadow-[0_24px_30px_rgba(0,0,0,0.65)]"
                />
              </div>
            ) : null}
          </Reveal>

          <Reveal
            className="flex flex-col gap-10 bg-ground py-8 md:col-span-7 md:py-10 md:pl-10"
            delay={0.08}
          >
            <Figure value={spacing.value} unit={spacing.unit} label={spacing.label} />
            <div className="border-t border-line pt-6">
              <h3 className="text-xl font-semibold tracking-tight text-ink md:text-2xl">
                What these numbers do not show
              </h3>
              <ul className="mt-4 flex max-w-[58ch] flex-col gap-3 leading-relaxed text-ink-2">
                {bottom.limits.map((limit) => (
                  <li key={limit} className="border-l border-line-strong pl-4">
                    {limit}
                  </li>
                ))}
              </ul>
            </div>
          </Reveal>
        </div>
      </Container>
    </section>
  );
}
