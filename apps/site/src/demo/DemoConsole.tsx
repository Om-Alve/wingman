import {
  ArrowCounterClockwiseIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  ChatsCircleIcon,
  CursorClickIcon,
  EyeglassesIcon,
  HandGrabbingIcon,
  HandTapIcon,
  type Icon,
  LightbulbIcon,
  MagnifyingGlassIcon,
  MicrophoneIcon,
  NotionLogoIcon,
} from "@phosphor-icons/react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { LENS_HEIGHT, LENS_WIDTH, LensView } from "../lens";
import { media } from "../media";
import type {
  ActivityEvent,
  ActivitySource,
  Demo,
  DemoSnapshot,
  HeardLine,
  LensInput,
  SavedWrite,
} from "../sim/contract";
import { useDemo, useDemoSnapshot } from "../sim/react";
import { Button } from "../ui/Button";
import { Container } from "../ui/Container";
import { cn } from "../ui/cn";
import { Kbd } from "../ui/Kbd";
import { SectionHeading } from "../ui/SectionHeading";
import { type Control, guideFor } from "./guide";

/** The live demo: the glasses, the controls, and what happens off the lens. */
export function DemoConsole() {
  const demo = useDemo();
  const snapshot = useDemoSnapshot();
  return <DemoSection demo={demo} snapshot={snapshot} />;
}

export function DemoSection({ demo, snapshot }: { demo: Demo; snapshot: DemoSnapshot }) {
  const controls = useControls(demo);
  const guide = guideFor(snapshot.state);

  const onKeyDown = (e: ReactKeyboardEvent) => {
    const target = e.target as HTMLElement;
    if (target.closest("input, textarea, [data-own-keys]") || e.metaKey || e.ctrlKey || e.altKey) {
      return;
    }
    const press = KEYS[e.key === "d" ? "D" : e.key];
    if (press === undefined) return;
    e.preventDefault();
    if (e.repeat) return;
    if (press === "hold") controls.holdStart();
    else controls.press(press);
  };
  const onKeyUp = (e: ReactKeyboardEvent) => {
    if (e.key === " ") controls.holdEnd();
  };

  return (
    <section id="demo" aria-labelledby="demo-title" className="py-24 md:py-32">
      <Container>
        <SectionHeading
          id="demo-title"
          title="Try it on the lens"
          lede="Say who you are meeting, read the brief, have the conversation and save what you learned, with the controls the glasses have."
        />
        {/* biome-ignore lint/a11y/noStaticElementInteractions: the console takes the ring's keys while anything in it has focus */}
        <div
          onKeyDown={onKeyDown}
          onKeyUp={onKeyUp}
          className="mt-12 grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]"
        >
          <div className="flex min-w-0 flex-col gap-5">
            <GuideLine text={guide.text} notice={snapshot.state.notice} />
            <Stage snapshot={snapshot} controls={controls} />
            <Controls
              controls={controls}
              next={guide.next}
              micOpen={snapshot.micOpen}
              demo={demo}
            />
          </div>
          <OffLens snapshot={snapshot} />
        </div>
        <div className="mt-6 flex flex-col gap-4 border-t border-line pt-5 md:flex-row md:items-center md:justify-between">
          <p className="max-w-[72ch] text-sm leading-relaxed text-ink-3">
            The plugin's reducer and screens are the real ones. The relay, the research, the other
            person and Notion are a scripted stand-in, the same one the plugin's tests use.
          </p>
          <Button
            variant="secondary"
            onClick={() => {
              controls.holdEnd();
              demo.reset();
            }}
            className="min-h-11 shrink-0 self-start md:self-auto"
          >
            <ArrowCounterClockwiseIcon size={16} weight="bold" aria-hidden />
            Reset
          </Button>
        </div>
      </Container>
    </section>
  );
}

const KEYS: Record<string, Control | undefined> = {
  Enter: "tap",
  D: "double_tap",
  ArrowUp: "scroll_up",
  ArrowDown: "scroll_down",
  " ": "hold",
};

interface Controls {
  press(input: Exclude<LensInput, "hold_start" | "hold_end">): void;
  holdStart(): void;
  holdEnd(): void;
  holding: boolean;
  /** The last control used, with a counter so the same one twice flashes twice. */
  flash: { control: Control; n: number } | null;
}

function useControls(demo: Demo): Controls {
  const [holding, setHolding] = useState(false);
  const [flash, setFlash] = useState<Controls["flash"]>(null);
  const held = useRef(false);
  const count = useRef(0);
  const mark = (control: Control) => {
    count.current += 1;
    setFlash({ control, n: count.current });
  };

  const holdEnd = useCallback(() => {
    if (!held.current) return;
    held.current = false;
    setHolding(false);
    demo.input("hold_end");
  }, [demo]);

  // A hold never outlives the page losing focus: the release would never arrive.
  useEffect(() => {
    window.addEventListener("blur", holdEnd);
    return () => window.removeEventListener("blur", holdEnd);
  }, [holdEnd]);

  return {
    press(input) {
      mark(input);
      demo.input(input);
    },
    holdStart() {
      if (held.current) return;
      held.current = true;
      setHolding(true);
      mark("hold");
      demo.input("hold_start");
    },
    holdEnd,
    holding,
    flash,
  };
}

function GuideLine({ text, notice }: { text: string; notice: string | null }) {
  const reduce = useReducedMotion() ?? false;
  return (
    <div
      className="flex min-h-14 items-center gap-3 rounded-control border border-lens-dim bg-[#13201a] px-4 py-3"
      aria-live="polite"
    >
      <LightbulbIcon size={18} weight="bold" aria-hidden className="shrink-0 text-lens" />
      <AnimatePresence mode="wait" initial={false}>
        <motion.p
          key={text}
          initial={{ opacity: 0, y: reduce ? 0 : 4 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0 }}
          transition={{ duration: reduce ? 0 : 0.25 }}
          className="flex-1 text-[15px] leading-snug text-ink"
        >
          {text}
        </motion.p>
      </AnimatePresence>
      {notice ? (
        <span className="hidden shrink-0 font-mono text-[13px] text-lens sm:inline">{notice}</span>
      ) : null}
    </div>
  );
}

const rectStyle = (r: { x: number; y: number; width: number; height: number }) => {
  const g2 = media.even.g2Front;
  return {
    left: `${(r.x / g2.width) * 100}%`,
    top: `${(r.y / g2.height) * 100}%`,
    width: `${(r.width / g2.width) * 100}%`,
    height: `${(r.height / g2.height) * 100}%`,
  };
};

function Stage({ snapshot, controls }: { snapshot: DemoSnapshot; controls: Controls }) {
  const g2 = media.even.g2Front;
  const lit = snapshot.page.containers.length > 0;
  return (
    <div className="rounded-panel border border-line bg-surface p-4 sm:p-6">
      <div className="relative mx-auto w-[86%] max-w-[460px]">
        {g2.src ? (
          <img
            src={g2.src}
            width={g2.width}
            height={g2.height}
            alt={g2.alt}
            draggable={false}
            className="relative block h-auto w-full select-none brightness-[1.3] contrast-[1.05]"
          />
        ) : (
          <div style={{ aspectRatio: `${g2.width} / ${g2.height}` }} />
        )}
        <div className="absolute" style={rectStyle(g2.hud)}>
          <LensView
            page={snapshot.page}
            className="h-full w-full"
            style={{ mixBlendMode: "screen" }}
            label="The display in the glasses"
          />
        </div>
      </div>
      <figure className="mt-5">
        <div
          className={cn(
            "relative border bg-black transition-[border-color] duration-500",
            controls.holding ? "border-lens" : lit ? "border-lens-dim/60" : "border-line",
          )}
        >
          <LensView page={snapshot.page} className="w-full" style={{ mixBlendMode: "screen" }} />
          {snapshot.micOpen ? (
            <span className="absolute top-2 right-2 inline-flex items-center gap-1.5 rounded-control border border-lens/60 bg-black/80 px-2 py-1 font-mono text-[12px] text-lens">
              <span className="size-1.5 rounded-full bg-lens motion-safe:animate-pulse" />
              mic open
            </span>
          ) : null}
        </div>
        <figcaption className="mt-2 font-mono text-[13px] text-ink-3 tabular-nums">
          The wearer's view, {LENS_WIDTH} x {LENS_HEIGHT}
        </figcaption>
      </figure>
    </div>
  );
}

interface Spec {
  control: Exclude<Control, "hold">;
  label: string;
  key: string;
  icon: Icon;
}

const PRESSES: Spec[] = [
  { control: "tap", label: "Tap", key: "Enter", icon: HandTapIcon },
  { control: "double_tap", label: "Double tap", key: "D", icon: CursorClickIcon },
  { control: "scroll_up", label: "Scroll up", key: "↑", icon: ArrowUpIcon },
  { control: "scroll_down", label: "Scroll down", key: "↓", icon: ArrowDownIcon },
];

const controlBase =
  "relative flex min-h-12 w-full select-none items-center gap-2 overflow-hidden rounded-control border px-3 " +
  "text-left text-sm font-medium transition-[border-color,background-color] duration-200 " +
  "[-webkit-touch-callout:none]";

function Flash({ n }: { n: number }) {
  const reduce = useReducedMotion() ?? false;
  return (
    <motion.span
      key={n}
      aria-hidden
      className="pointer-events-none absolute inset-0 bg-lens"
      initial={{ opacity: 0.3 }}
      animate={{ opacity: 0 }}
      transition={{ duration: reduce ? 0.2 : 0.6 }}
    />
  );
}

function Controls({
  controls,
  next,
  micOpen,
  demo,
}: {
  controls: Controls;
  next: Control | null;
  micOpen: boolean;
  demo: Demo;
}) {
  const ring = media.even.r1Ring;
  const holdNext = next === "hold" || controls.holding;
  return (
    <div className="grid grid-cols-1 gap-4 rounded-panel border border-line bg-surface p-4 sm:p-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
        <legend className="mb-2 flex items-center gap-2 text-sm text-ink-2">
          {ring.src ? (
            <img src={ring.src} alt="" width={24} height={24} className="size-6 object-contain" />
          ) : null}
          The temple, or the R1 ring
        </legend>
        <div className="grid grid-cols-2 gap-2">
          {PRESSES.map((spec) => {
            const Glyph = spec.icon;
            const lit = next === spec.control;
            return (
              <button
                key={spec.control}
                type="button"
                data-ring={spec.control}
                aria-keyshortcuts={
                  spec.key === "↑" ? "ArrowUp" : spec.key === "↓" ? "ArrowDown" : spec.key
                }
                onClick={() => controls.press(spec.control)}
                onKeyDown={(e) => {
                  // The console's own key handler presses it, so the button's click is not a second press.
                  if (e.key === "Enter" || e.key === " ") e.stopPropagation();
                }}
                className={cn(
                  controlBase,
                  lit
                    ? "border-lens bg-[#13201a] text-ink hover:bg-[#182a1f]"
                    : "border-line-strong bg-surface-2 text-ink-2 hover:text-ink",
                )}
              >
                {controls.flash?.control === spec.control ? <Flash n={controls.flash.n} /> : null}
                <Glyph
                  size={15}
                  weight="bold"
                  aria-hidden
                  className={lit ? "text-lens" : "text-ink-3"}
                />
                <span className="relative flex-1 whitespace-nowrap">{spec.label}</span>
                <Kbd className="relative">{spec.key}</Kbd>
              </button>
            );
          })}
        </div>
        <button
          type="button"
          data-ring="hold"
          aria-keyshortcuts="Space"
          aria-pressed={controls.holding}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.currentTarget.focus();
            controls.holdStart();
          }}
          onPointerUp={controls.holdEnd}
          onPointerCancel={controls.holdEnd}
          onPointerLeave={controls.holdEnd}
          onContextMenu={(e) => e.preventDefault()}
          onClick={(e) => e.preventDefault()}
          style={{ touchAction: "none", WebkitUserSelect: "none" }}
          className={cn(
            controlBase,
            "min-h-14",
            holdNext
              ? "border-lens bg-[#13201a] text-ink hover:bg-[#182a1f]"
              : "border-line-strong bg-surface-2 text-ink-2 hover:text-ink",
          )}
        >
          {controls.flash?.control === "hold" ? <Flash n={controls.flash.n} /> : null}
          <HandGrabbingIcon
            size={15}
            weight="bold"
            aria-hidden
            className={holdNext ? "text-lens" : "text-ink-3"}
          />
          <span className="relative flex-1">
            {controls.holding ? "Holding, let go to stop" : "Hold to speak"}
          </span>
          <Kbd className="relative">Space</Kbd>
        </button>
      </fieldset>
      <MicField demo={demo} open={micOpen && controls.holding} />
    </div>
  );
}

function MicField({ demo, open }: { demo: Demo; open: boolean }) {
  const id = useId();
  const help = useId();
  const [text, setText] = useState(demo.defaultUtterance);
  const change = (value: string) => {
    setText(value);
    demo.setUtterance(value);
  };
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-2 rounded-control border p-3 transition-[border-color] duration-300",
        open ? "border-lens" : "border-line",
      )}
    >
      <label htmlFor={id} className="inline-flex items-center gap-2 text-sm font-medium text-ink">
        <MicrophoneIcon
          size={15}
          weight="bold"
          aria-hidden
          className={open ? "text-lens" : "text-ink-3"}
        />
        {open ? "The microphone is open" : "What the glasses hear on the next hold"}
      </label>
      <textarea
        id={id}
        rows={3}
        value={text}
        aria-describedby={help}
        onChange={(e) => change(e.target.value)}
        spellCheck={false}
        className="w-full resize-none rounded-control border border-line-strong bg-ground px-3 py-2 font-mono text-[13px] leading-relaxed text-ink focus:border-lens-dim"
      />
      <div className="flex flex-wrap gap-1.5">
        {demo.utterances.map((u) => (
          <button
            key={u}
            type="button"
            onClick={() => change(u)}
            aria-pressed={u === text}
            title={u}
            className={cn(
              "min-h-9 max-w-full truncate rounded-control border px-2.5 text-left text-[13px]",
              u === text
                ? "border-lens-dim text-ink"
                : "border-line text-ink-3 hover:border-line-strong hover:text-ink-2",
            )}
          >
            {u}
          </button>
        ))}
      </div>
      <p id={help} className="text-[13px] leading-snug text-ink-3">
        No real microphone is opened. A hold plays this sentence as if you said it.
      </p>
    </div>
  );
}

type Tab = "conversation" | "activity" | "notion";

const TABS: { id: Tab; label: string; icon: Icon }[] = [
  { id: "conversation", label: "Conversation", icon: ChatsCircleIcon },
  { id: "activity", label: "Activity", icon: MagnifyingGlassIcon },
  { id: "notion", label: "Notion", icon: NotionLogoIcon },
];

function OffLens({ snapshot }: { snapshot: DemoSnapshot }) {
  const [tab, setTab] = useState<Tab>("activity");
  const base = useId();
  const live = snapshot.screen === "live";
  const saved = snapshot.saved.length;
  // Follow the story: the conversation while it is live, Notion when a write lands.
  useEffect(() => {
    if (live) setTab("conversation");
  }, [live]);
  useEffect(() => {
    if (saved > 0) setTab("notion");
  }, [saved]);

  const counts: Record<Tab, number> = {
    conversation: snapshot.heard.length,
    activity: snapshot.activity.length,
    notion: snapshot.saved.length,
  };

  return (
    <div className="flex min-h-[28rem] min-w-0 flex-col rounded-panel border border-line bg-surface lg:h-[calc(100vh-8rem)] lg:max-h-[52rem]">
      <div role="tablist" aria-label="Off the lens" className="flex border-b border-line px-2">
        {TABS.map(({ id, label, icon: Glyph }, i) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`${base}-${id}`}
            aria-selected={tab === id}
            aria-controls={`${base}-${id}-panel`}
            tabIndex={tab === id ? 0 : -1}
            data-own-keys
            onClick={() => setTab(id)}
            onKeyDown={(e) => {
              if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
              const step = e.key === "ArrowRight" ? 1 : -1;
              const nextTab = TABS[(i + step + TABS.length) % TABS.length];
              if (nextTab) {
                setTab(nextTab.id);
                document.getElementById(`${base}-${nextTab.id}`)?.focus();
              }
            }}
            className={cn(
              "-mb-px inline-flex min-h-12 flex-1 items-center justify-center gap-1.5 border-b-2 px-2 text-sm font-medium",
              tab === id
                ? "border-lens text-ink"
                : "border-transparent text-ink-3 hover:text-ink-2",
            )}
          >
            <Glyph size={15} weight="bold" aria-hidden />
            {label}
            {counts[id] > 0 ? (
              <span className="font-mono text-[12px] text-ink-3 tabular-nums">{counts[id]}</span>
            ) : null}
          </button>
        ))}
      </div>
      <div
        role="tabpanel"
        id={`${base}-${tab}-panel`}
        aria-labelledby={`${base}-${tab}`}
        className="relative min-h-0 flex-1"
      >
        {tab === "conversation" ? <Conversation lines={snapshot.heard} /> : null}
        {tab === "activity" ? <Activity events={snapshot.activity} /> : null}
        {tab === "notion" ? <Saved writes={snapshot.saved} /> : null}
      </div>
    </div>
  );
}

/** A scroller that stays on the newest entry unless the visitor scrolled up. */
function useFollow(length: number) {
  const ref = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when an entry is added
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [length]);
  const onScroll = () => {
    const el = ref.current;
    if (el) following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  };
  return { ref, onScroll };
}

const scroller =
  "max-h-[32rem] overflow-y-auto overscroll-contain p-3 lg:absolute lg:inset-0 lg:max-h-none";

function Empty({ text }: { text: string }) {
  return <p className="max-w-[40ch] p-5 text-sm leading-relaxed text-ink-2">{text}</p>;
}

const SPEAKER: Record<HeardLine["speaker"], string> = {
  me: "You",
  them: "Them",
  unknown: "Someone",
};

function Conversation({ lines }: { lines: HeardLine[] }) {
  const follow = useFollow(lines.length + (lines.at(-1)?.text.length ?? 0));
  if (lines.length === 0) {
    return (
      <Empty text="Nothing has been said yet. Start a conversation from a brief with a tap." />
    );
  }
  return (
    <div
      ref={follow.ref}
      onScroll={follow.onScroll}
      data-own-keys
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region is read from the keyboard
      tabIndex={0}
      role="log"
      aria-label="The conversation"
      className={scroller}
    >
      <ol className="flex flex-col gap-3">
        {lines.map((line) => (
          <li key={line.id} className="flex flex-col gap-1.5">
            <span className="font-mono text-[12px] text-ink-3">{SPEAKER[line.speaker]}</span>
            <p className={cn("text-sm leading-relaxed", line.final ? "text-ink" : "text-ink-2")}>
              {line.text}
            </p>
            {line.cue ? (
              <p className="flex items-start gap-2 rounded-control border border-lens-dim/60 bg-[#13201a] px-3 py-2 text-[13px] leading-snug text-lens">
                <EyeglassesIcon size={14} weight="bold" aria-hidden className="mt-0.5 shrink-0" />
                <span>
                  <span className="sr-only">Cue on the lens: </span>
                  {line.cue.text}
                </span>
              </p>
            ) : null}
          </li>
        ))}
      </ol>
    </div>
  );
}

const SOURCES: Record<ActivitySource, { name: string; icon: Icon }> = {
  glasses: { name: "Glasses", icon: EyeglassesIcon },
  mic: { name: "Microphone", icon: MicrophoneIcon },
  research: { name: "Research", icon: MagnifyingGlassIcon },
  coach: { name: "Coach", icon: LightbulbIcon },
  notion: { name: "Notion", icon: NotionLogoIcon },
};

const clock = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

function Activity({ events }: { events: ActivityEvent[] }) {
  const follow = useFollow(events.length);
  const reduce = useReducedMotion() ?? false;
  if (events.length === 0) {
    return (
      <Empty text="Each step lands here: what you said, the research, the coach and Notion." />
    );
  }
  return (
    <div
      ref={follow.ref}
      onScroll={follow.onScroll}
      data-own-keys
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region is read from the keyboard
      tabIndex={0}
      role="log"
      aria-label="Activity"
      className={scroller}
    >
      <ol className="flex flex-col">
        {events.map((event) => {
          const source = SOURCES[event.source];
          const Glyph = source.icon;
          return (
            <motion.li
              key={event.id}
              initial={reduce ? false : { opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.35 }}
              className="border-b border-line/70 px-2 py-2.5 last:border-b-0"
            >
              <span className="flex items-center gap-1.5 text-[13px] text-ink-3">
                <Glyph size={14} weight="bold" aria-hidden />
                <span className="flex-1">{source.name}</span>
                <time
                  className="font-mono tabular-nums"
                  dateTime={new Date(event.at).toISOString()}
                >
                  {clock.format(event.at)}
                </time>
              </span>
              <span className="mt-0.5 block text-sm leading-snug text-ink">{event.title}</span>
              {event.detail ? (
                <span className="mt-1 block text-[13px] leading-relaxed whitespace-pre-wrap text-ink-2">
                  {event.detail}
                </span>
              ) : null}
            </motion.li>
          );
        })}
      </ol>
    </div>
  );
}

const DESTINATION: Record<SavedWrite["destination"], string> = {
  conversations: "Conversations",
  people: "People",
  playbook: "Playbook",
};

function Saved({ writes }: { writes: SavedWrite[] }) {
  const follow = useFollow(writes.length);
  if (writes.length === 0) {
    return <Empty text="Nothing is written to Notion until you send it from the save preview." />;
  }
  return (
    <div
      ref={follow.ref}
      onScroll={follow.onScroll}
      data-own-keys
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region is read from the keyboard
      tabIndex={0}
      role="log"
      aria-label="Written to Notion"
      className={scroller}
    >
      <ol className="flex flex-col gap-3">
        {writes.map((write) => (
          <li key={write.id} className="rounded-control border border-line p-3">
            <span className="flex items-center gap-1.5 font-mono text-[12px] text-ink-3">
              <NotionLogoIcon size={14} weight="bold" aria-hidden />
              {DESTINATION[write.destination]}
            </span>
            <p className="mt-1 text-sm font-medium text-ink">{write.title}</p>
            {write.lines.length > 0 ? (
              <ul className="mt-2 flex list-disc flex-col gap-1 pl-5 text-[13px] leading-relaxed text-ink-2">
                {write.lines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            ) : null}
          </li>
        ))}
      </ol>
    </div>
  );
}
