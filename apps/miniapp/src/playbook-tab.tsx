import type { MiniappProfile, PlaybookResponse } from "@backchannel/shared";
import type { Api } from "./api";
import { shortDate } from "./format";
import { fromServedResult, type Loadable, type Served, useLoadable } from "./loadable";
import type { TelegramPort } from "./telegram";
import { ExternalLink, NotServedNote } from "./ui";

type Props = { api: Api; telegram: TelegramPort };

type Playbook = Pick<PlaybookResponse, "lessons" | "notionUrl">;

const EMPTY_PLAYBOOK: Playbook = { lessons: [], notionUrl: null };

function Lessons({
  state,
  telegram,
}: {
  state: Loadable<Served<Playbook>>;
  telegram: TelegramPort;
}) {
  if (state.kind === "loading") return <p class="hint">Loading</p>;
  if (state.kind === "error") return <p class="error">{state.message}</p>;
  const { lessons, notionUrl } = state.data.kind === "served" ? state.data.data : EMPTY_PLAYBOOK;
  return (
    <>
      {lessons.length === 0 ? (
        <p class="hint">No lessons yet. They appear after your first debrief.</p>
      ) : (
        <ul class="rows" aria-label="Lessons">
          {lessons.map((lesson) => (
            <li class="row lesson" key={`${lesson.atIso}:${lesson.text}`}>
              <span class="row-text">{lesson.text}</span>
              {lesson.atIso !== null && <span class="hint">{shortDate(lesson.atIso)}</span>}
            </li>
          ))}
        </ul>
      )}
      {notionUrl !== null && (
        <ExternalLink url={notionUrl} label="Open in Notion" telegram={telegram} />
      )}
      {state.data.kind === "not_served" && <NotServedNote />}
    </>
  );
}

function Profile({
  state,
  telegram,
}: {
  state: Loadable<Served<MiniappProfile | null>>;
  telegram: TelegramPort;
}) {
  if (state.kind === "loading") return <p class="hint">Loading</p>;
  if (state.kind === "error") return <p class="error">{state.message}</p>;
  const profile = state.data.kind === "served" ? state.data.data : null;
  return (
    <>
      {profile === null ? (
        <p class="hint">No profile found. Add one in Notion.</p>
      ) : (
        <>
          <p class="contact-name profile-name">{profile.name}</p>
          <div class="quiet">{profile.preview}</div>
          {profile.notionUrl !== null && (
            <ExternalLink
              url={profile.notionUrl}
              label="Open profile in Notion"
              telegram={telegram}
            />
          )}
        </>
      )}
      {state.data.kind === "not_served" && <NotServedNote />}
    </>
  );
}

export function PlaybookTab({ api, telegram }: Props) {
  const playbook = useLoadable(async () =>
    fromServedResult(await api.getPlaybook(), ({ lessons, notionUrl }) => ({ lessons, notionUrl })),
  );
  const profile = useLoadable(async () =>
    fromServedResult(await api.getProfile(), (body) => body.profile),
  );
  return (
    <>
      <section class="card">
        <h2 class="section-title">Playbook</h2>
        <p class="lead">
          Lessons from your conversations. The coach reads these before every brief.
        </p>
        <Lessons state={playbook.state} telegram={telegram} />
      </section>
      <section class="card">
        <h2 class="section-title">Your profile</h2>
        <Profile state={profile.state} telegram={telegram} />
      </section>
    </>
  );
}
