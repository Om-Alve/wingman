import {
  type ContactDossier,
  type ConversationDetail,
  type ConversationResponse,
  type ConversationSummary,
  type ConversationsResponse,
  FIXTURE_CONTACTS,
  type MeResponse,
  type PlaybookResponse,
  type ProfileResponse,
} from "@backchannel/shared";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import { afterEach, expect, test, vi } from "vitest";
import { type Api, type ApiFailure, type ApiResult, createApi } from "./api";
import { App, Root } from "./app";
import { browserPort, type TelegramPort } from "./telegram";

afterEach(cleanup);

const NOW = Date.parse("2026-11-25T12:00:00.000Z");
const clock = () => NOW;
const inMinutes = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();

const [ELENA, ALEX] = FIXTURE_CONTACTS as [ContactDossier, ContactDossier];

const ME: MeResponse = {
  ok: true,
  user: { uid: "tg:42", name: "Ada Wearer" },
  adapters: { crm: "fake", telegram: "live" },
  devices: { count: 1, lastSeenAtIso: inMinutes(-5) },
  botUsername: "backchannel_demo_bot",
};

const summary = (
  conversationId: string,
  personName: string,
  company: string,
  outcome: ConversationSummary["outcome"],
  minutesAgo: number,
): ConversationSummary => ({
  conversationId,
  personName,
  company,
  goal: `Goal with ${personName}`,
  outcome,
  atIso: inMinutes(-minutesAgo),
});

const TIM = summary("conv-tim", "Tim Cook", "Apple", "progress", 90);
const LISA = summary("conv-lisa", "Lisa Su", "AMD", "achieved", 30);
const MAYA = summary("conv-maya", "Maya Patel", "", "missed", 26 * 60);
const SAM = summary("conv-sam", "Sam Lee", "Even", "unclear", 3 * 24 * 60);

const TIM_DETAIL: ConversationDetail = {
  summary: TIM,
  minutes: 12,
  debrief: {
    conversationId: "conv-tim",
    outcome: "progress",
    recap: "He asked for the demo link and named his recruiter.",
    wentWell: ["Led with the glasses project", "Asked about the summer team"],
    improve: ["Make the ask before he looks away"],
    commitments: [
      { owner: "them", text: "Connect me with his recruiter" },
      { owner: "me", text: "Send the demo link tonight" },
    ],
    nextStep: "Email the recruiter on Monday",
    lessons: ["Lead with the project, not the resume"],
  },
  notionUrl: "https://www.notion.so/conv-tim",
};

const LISA_DETAIL: ConversationDetail = {
  summary: LISA,
  minutes: 0,
  debrief: {
    conversationId: "conv-lisa",
    outcome: "achieved",
    recap: "She agreed to a pilot.",
    wentWell: [],
    improve: [],
    commitments: [],
    nextStep: "",
    lessons: [],
  },
  notionUrl: null,
};

const PLAYBOOK: PlaybookResponse = {
  ok: true,
  lessons: [
    { text: "Lead with the project, not the resume", atIso: "2026-11-24T12:00:00.000Z" },
    { text: "Ask for the next step before leaving", atIso: null },
  ],
  notionUrl: "https://www.notion.so/playbook",
};

const PROFILE: ProfileResponse = {
  ok: true,
  profile: {
    name: "Ada Wearer",
    preview: "Builds apps for Even G2.\nShipped a Telegram bot.",
    notionUrl: null,
  },
};

const NOT_FOUND: ApiFailure = { ok: false, error: "not_found", status: 404 };

type FakeOptions = {
  contacts?: ContactDossier[];
  adapters?: MeResponse["adapters"];
  conversations?: ApiResult<ConversationsResponse>;
  details?: ConversationDetail[];
  playbook?: ApiResult<PlaybookResponse>;
  profile?: ApiResult<ProfileResponse>;
};

function fakeApi(options: FakeOptions = {}) {
  const codes = ["123456", "654321"];
  let issued = 0;
  const details = options.details ?? [];
  return {
    me: vi.fn(async () => ({ ...ME, adapters: options.adapters ?? ME.adapters })),
    createPairingCode: vi.fn(async () => ({
      ok: true as const,
      code: codes[issued++ % codes.length] ?? "000000",
      expiresAtIso: inMinutes(10),
    })),
    listContacts: vi.fn(async () => ({ ok: true as const, contacts: options.contacts ?? [] })),
    addContact: vi.fn(async (input: { name: string }) => ({
      ok: true as const,
      contact: { ...ELENA, id: "new-1", name: input.name },
    })),
    deleteContact: vi.fn(async () => ({ ok: true as const })),
    loadDemoContacts: vi.fn(async () => ({ ok: true as const, contacts: [ELENA, ALEX] })),
    listConversations: vi.fn(
      async (): Promise<ApiResult<ConversationsResponse>> =>
        options.conversations ?? { ok: true, conversations: [] },
    ),
    getConversation: vi.fn(async (id: string): Promise<ApiResult<ConversationResponse>> => {
      const conversation = details.find((detail) => detail.summary.conversationId === id);
      return conversation === undefined ? NOT_FOUND : { ok: true, conversation };
    }),
    getPlaybook: vi.fn(
      async (): Promise<ApiResult<PlaybookResponse>> =>
        options.playbook ?? { ok: true, lessons: [], notionUrl: null },
    ),
    getProfile: vi.fn(
      async (): Promise<ApiResult<ProfileResponse>> =>
        options.profile ?? { ok: true, profile: null },
    ),
  } satisfies Api;
}

function renderApp(api: Api, telegram: TelegramPort = browserPort()) {
  return render(<App api={api} telegram={telegram} clock={clock} />);
}

function openTab(name: string) {
  fireEvent.click(screen.getByRole("tab", { name }));
}

function type(label: string, value: string) {
  fireEvent.input(screen.getByLabelText(label), { target: { value } });
}

test("Pair tab shows the code grouped 3 and 3 and requests exactly one code on open", async () => {
  const api = fakeApi();
  renderApp(api);
  expect(await screen.findByText("123 456")).toBeTruthy();
  expect(screen.getByText("Expires in 10:00")).toBeTruthy();
  openTab("People");
  openTab("Pair");
  await screen.findByText("No people yet.");
  expect(api.createPairingCode).toHaveBeenCalledTimes(1);
});

test("New code requests another code", async () => {
  const api = fakeApi();
  renderApp(api);
  await screen.findByText("123 456");
  fireEvent.click(screen.getByRole("button", { name: "New code" }));
  expect(await screen.findByText("654 321")).toBeTruthy();
  expect(api.createPairingCode).toHaveBeenCalledTimes(2);
});

test("People tab submits the literal NewContactInput with the handle stripped of @", async () => {
  const api = fakeApi();
  renderApp(api);
  openTab("People");
  await screen.findByText("No people yet.");
  type("Name", "  Elena Volkova ");
  type("Company", "TonX");
  type("Role", "Head of Ecosystem");
  type("Telegram handle", "@elena_tonx");
  fireEvent.click(screen.getByRole("button", { name: "Add person" }));
  await waitFor(() => expect(api.addContact).toHaveBeenCalledTimes(1));
  expect(api.addContact).toHaveBeenCalledWith({
    name: "Elena Volkova",
    company: "TonX",
    role: "Head of Ecosystem",
    telegramHandle: "elena_tonx",
  });
  const list = await screen.findByRole("list", { name: "People" });
  expect(within(list).getByText("Elena Volkova")).toBeTruthy();
  expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("");
});

test("People tab blocks an empty name with an inline message", async () => {
  const api = fakeApi();
  renderApp(api);
  openTab("People");
  await screen.findByText("No people yet.");
  type("Name", "   ");
  type("Telegram handle", "abc");
  fireEvent.click(screen.getByRole("button", { name: "Add person" }));
  expect(await screen.findByText("Enter a name")).toBeTruthy();
  expect(screen.getByText("Use 5 to 32 letters, digits, or underscores, without @")).toBeTruthy();
  expect(screen.getByLabelText("Name").getAttribute("aria-invalid")).toBe("true");
  expect(api.addContact).not.toHaveBeenCalled();
});

test("Load demo people shows only when the list is empty", async () => {
  const api = fakeApi();
  renderApp(api);
  openTab("People");
  fireEvent.click(await screen.findByRole("button", { name: "Load demo people" }));
  const list = await screen.findByRole("list", { name: "People" });
  expect(within(list).getByText("Alex Chen")).toBeTruthy();
  expect(within(list).getByText("@elena_tonx")).toBeTruthy();
  expect(within(list).getByText("TonX, Head of Ecosystem")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Load demo people" })).toBe(null);
  expect(api.loadDemoContacts).toHaveBeenCalledTimes(1);

  cleanup();
  renderApp(fakeApi({ contacts: [ALEX] }));
  openTab("People");
  await screen.findByText("Alex Chen");
  expect(screen.queryByRole("button", { name: "Load demo people" })).toBe(null);
});

test("deleting a person asks to confirm first", async () => {
  const api = fakeApi({ contacts: [ELENA, ALEX] });
  renderApp(api);
  openTab("People");
  fireEvent.click(await screen.findByRole("button", { name: "Delete Elena Volkova" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(api.deleteContact).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Delete Elena Volkova" }));
  fireEvent.click(screen.getByRole("button", { name: "Yes, delete" }));
  await waitFor(() => expect(screen.queryByText("Elena Volkova")).toBe(null));
  expect(api.deleteContact).toHaveBeenCalledWith("elena-volkova");
  expect(screen.getByText("Alex Chen")).toBeTruthy();
});

test("Scan QR prefills the handle from a scanned t.me link", async () => {
  renderApp(fakeApi(), browserPort({ scanResult: "https://t.me/elena_tonx" }));
  openTab("People");
  fireEvent.click(await screen.findByRole("button", { name: "Scan QR" }));
  const handle = screen.getByLabelText("Telegram handle") as HTMLInputElement;
  await waitFor(() => expect(handle.value).toBe("elena_tonx"));
});

test("Scan QR says so when the code has no handle, and hides without scanner support", async () => {
  renderApp(fakeApi(), browserPort({ scanResult: "https://example.com/badge/42" }));
  openTab("People");
  fireEvent.click(await screen.findByRole("button", { name: "Scan QR" }));
  expect(await screen.findByText("No Telegram handle in that code")).toBeTruthy();

  cleanup();
  renderApp(fakeApi(), browserPort());
  openTab("People");
  await screen.findByText("No people yet.");
  expect(screen.queryByRole("button", { name: "Scan QR" })).toBe(null);
});

test("without initData a production build only asks to open the bot", () => {
  const connect = vi.fn(() => fakeApi());
  render(
    <Root telegram={browserPort()} isDev={false} devName="Ada" connect={connect} clock={clock} />,
  );
  expect(screen.getByText("Open this page from the Backchannel bot in Telegram.")).toBeTruthy();
  expect(screen.queryByRole("tablist")).toBe(null);
  expect(connect).not.toHaveBeenCalled();
});

test("Root connects with the tma scheme in Telegram and the dev scheme in dev builds", async () => {
  const connect = vi.fn(() => fakeApi());
  render(
    <Root
      telegram={browserPort({ initData: "user=%7B%7D&hash=ff" })}
      isDev={false}
      devName="Ada"
      connect={connect}
      clock={clock}
    />,
  );
  await screen.findByText("123 456");
  cleanup();
  render(
    <Root telegram={browserPort()} isDev={true} devName="Ada" connect={connect} clock={clock} />,
  );
  await screen.findByText("123 456");
  expect(connect.mock.calls).toEqual([["tma user=%7B%7D&hash=ff"], ["dev Ada"]]);
});

const TALKS_EMPTY =
  "No conversations yet. On your glasses, say who you are about to talk to and what you want.";
const LESSONS_EMPTY = "No lessons yet. They appear after your first debrief.";
const PROFILE_EMPTY = "No profile found. Add one in Notion.";
const NOT_SERVED = "Not available on this relay yet";
const PROFILE_HINT = "Add your profile in Notion so briefs are about you.";

test("tabs are Pair, Talks, Playbook, People in that order", () => {
  renderApp(fakeApi());
  expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
    "Pair",
    "Talks",
    "Playbook",
    "People",
  ]);
});

test("status list orders glasses, the coach sources, the rest, then unknown keys", async () => {
  renderApp(
    fakeApi({
      adapters: {
        telegram: "live",
        ocr: "live",
        calendar: "fake",
        crm: "fake",
        stt: "live",
        llm: "live",
        social: "fake",
        research: "live",
        profile: "fake",
      },
    }),
  );
  const list = await screen.findByRole("list", { name: "Connected services" });
  const rows = within(list)
    .getAllByRole("listitem")
    .map((row) => Array.from(row.children).map((cell) => cell.textContent));
  expect(rows).toEqual([
    ["Glasses", "1 paired, last seen 5 min ago"],
    ["Your profile, Notion", "Demo mode"],
    ["Web research, Exa", "Connected"],
    ["X posts", "Demo mode"],
    ["AI", "Connected"],
    ["Voice", "Connected"],
    ["Notion writes", "Demo mode"],
    ["Google Calendar", "Demo mode"],
    ["Telegram bot", "Connected"],
    ["ocr", "Connected"],
  ]);
  expect(screen.getByText(PROFILE_HINT)).toBeTruthy();
});

test("the profile hint shows only when the profile source is in demo mode", async () => {
  renderApp(fakeApi({ adapters: { profile: "live", crm: "fake" } }));
  await screen.findByText("Your profile, Notion");
  expect(screen.queryByText(PROFILE_HINT)).toBe(null);

  cleanup();
  renderApp(fakeApi({ adapters: { crm: "fake" } }));
  await screen.findByText("Notion writes");
  expect(screen.queryByText(PROFILE_HINT)).toBe(null);
});

test("Talks lists person and company, goal, the literal outcome label, and the time", async () => {
  renderApp(fakeApi({ conversations: { ok: true, conversations: [LISA, TIM, MAYA, SAM] } }));
  openTab("Talks");
  const list = await screen.findByRole("list", { name: "Conversations" });
  const rows = within(list)
    .getAllByRole("button")
    .map((row) => Array.from(row.querySelectorAll("span span")).map((cell) => cell.textContent));
  expect(rows).toEqual([
    ["Lisa Su, AMD", "Goal with Lisa Su", "Got it", "30 min ago"],
    ["Tim Cook, Apple", "Goal with Tim Cook", "Progress", "1 h ago"],
    ["Maya Patel", "Goal with Maya Patel", "Missed", "yesterday"],
    ["Sam Lee, Even", "Goal with Sam Lee", "Unclear", "3 days ago"],
  ]);
});

test("opening a talk shows every debrief section, and Back returns to the list", async () => {
  const openLink = vi.fn();
  const api = fakeApi({
    conversations: { ok: true, conversations: [LISA, TIM] },
    details: [TIM_DETAIL, LISA_DETAIL],
  });
  renderApp(api, browserPort({ openLink }));
  openTab("Talks");
  fireEvent.click(await screen.findByText("Tim Cook, Apple"));
  await screen.findByText("He asked for the demo link and named his recruiter.");
  expect(api.getConversation).toHaveBeenCalledWith("conv-tim");
  expect(screen.queryByRole("list", { name: "Conversations" })).toBe(null);

  const panel = screen.getByRole("tabpanel");
  const sections = Array.from(panel.querySelectorAll(".detail-section")).map((section) => [
    section.querySelector("h3")?.textContent,
    ...Array.from(section.querySelectorAll("p, li")).map((item) => item.textContent),
  ]);
  expect(sections).toEqual([
    ["Recap", "He asked for the demo link and named his recruiter."],
    ["Went well", "Led with the glasses project", "Asked about the summer team"],
    ["Do differently", "Make the ask before he looks away"],
    ["Promised", "Me: Send the demo link tonight", "Them: Connect me with his recruiter"],
    ["Next step", "Email the recruiter on Monday"],
    ["Added to playbook", "Lead with the project, not the resume"],
  ]);
  expect(screen.getByRole("heading", { name: "Tim Cook, Apple" })).toBeTruthy();
  expect(
    Array.from(panel.querySelectorAll(".detail-meta span")).map((cell) => cell.textContent),
  ).toEqual(["Progress", "12 min", "1 h ago"]);

  const link = screen.getByRole("link", { name: "Open in Notion" });
  expect(link.getAttribute("href")).toBe("https://www.notion.so/conv-tim");
  fireEvent.click(link);
  expect(openLink).toHaveBeenCalledWith("https://www.notion.so/conv-tim");

  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  const list = await screen.findByRole("list", { name: "Conversations" });
  expect(within(list).getByText("Lisa Su, AMD")).toBeTruthy();
  expect(api.listConversations).toHaveBeenCalledTimes(1);

  fireEvent.click(within(list).getByText("Lisa Su, AMD"));
  await screen.findByText("She agreed to a pilot.");
  expect(
    Array.from(screen.getByRole("tabpanel").querySelectorAll(".detail-section h3")).map(
      (title) => title.textContent,
    ),
  ).toEqual(["Recap"]);
  expect(screen.getByText("Under a minute")).toBeTruthy();
  expect(screen.queryByRole("link", { name: "Open in Notion" })).toBe(null);
});

test("outside Telegram the Notion link is a normal new-tab link", async () => {
  renderApp(fakeApi({ conversations: { ok: true, conversations: [TIM] }, details: [TIM_DETAIL] }));
  openTab("Talks");
  fireEvent.click(await screen.findByText("Tim Cook, Apple"));
  const link = await screen.findByRole("link", { name: "Open in Notion" });
  expect([link.getAttribute("href"), link.getAttribute("target")]).toEqual([
    "https://www.notion.so/conv-tim",
    "_blank",
  ]);
});

test("Talks empty state", async () => {
  renderApp(fakeApi());
  openTab("Talks");
  expect(await screen.findByText(TALKS_EMPTY)).toBeTruthy();
  expect(screen.queryByText(NOT_SERVED)).toBe(null);
});

test("Playbook shows the lead sentence, dated lessons, the Notion link, and the profile", async () => {
  renderApp(fakeApi({ playbook: PLAYBOOK, profile: PROFILE }));
  openTab("Playbook");
  expect(
    screen.getByText("Lessons from your conversations. The coach reads these before every brief."),
  ).toBeTruthy();
  const list = await screen.findByRole("list", { name: "Lessons" });
  const rows = within(list)
    .getAllByRole("listitem")
    .map((row) => Array.from(row.children).map((cell) => cell.textContent));
  expect(rows).toEqual([
    ["Lead with the project, not the resume", "Nov 24, 2026"],
    ["Ask for the next step before leaving"],
  ]);
  expect(screen.getByRole("link", { name: "Open in Notion" }).getAttribute("href")).toBe(
    "https://www.notion.so/playbook",
  );
  await screen.findByText("Ada Wearer");
  expect(screen.getByText(/Builds apps for Even G2\./).textContent).toBe(
    "Builds apps for Even G2.\nShipped a Telegram bot.",
  );
  expect(screen.queryByText(PROFILE_EMPTY)).toBe(null);
});

test("Playbook empty states for lessons and profile", async () => {
  renderApp(fakeApi());
  openTab("Playbook");
  expect(await screen.findByText(LESSONS_EMPTY)).toBeTruthy();
  expect(await screen.findByText(PROFILE_EMPTY)).toBeTruthy();
  expect(screen.queryByRole("link")).toBe(null);
  expect(screen.queryByText(NOT_SERVED)).toBe(null);
});

test("a 404 from an endpoint the relay does not serve renders the empty state and a note", async () => {
  renderApp(fakeApi({ conversations: NOT_FOUND, playbook: NOT_FOUND, profile: NOT_FOUND }));
  openTab("Talks");
  expect(await screen.findByText(TALKS_EMPTY)).toBeTruthy();
  expect(screen.getAllByText(NOT_SERVED)).toHaveLength(1);
  expect(document.querySelector(".error")).toBe(null);

  openTab("Playbook");
  expect(await screen.findByText(LESSONS_EMPTY)).toBeTruthy();
  expect(await screen.findByText(PROFILE_EMPTY)).toBeTruthy();
  expect(screen.getAllByText(NOT_SERVED)).toHaveLength(3);
  expect(document.querySelector(".error")).toBe(null);
});

test("other failures on the coach endpoints render the error banner", async () => {
  const failure: ApiFailure = { ok: false, error: "http_500", status: 500 };
  renderApp(fakeApi({ conversations: failure, playbook: failure, profile: failure }));
  openTab("Talks");
  expect(await screen.findByText("Something went wrong (http_500). Try again.")).toBeTruthy();
  expect(screen.queryByText(TALKS_EMPTY)).toBe(null);
  openTab("Playbook");
  await waitFor(() =>
    expect(screen.getAllByText("Something went wrong (http_500). Try again.")).toHaveLength(3),
  );
  expect(screen.queryByText(NOT_SERVED)).toBe(null);
});

test("against today's relay every tab requests only its own endpoints", async () => {
  const served: Readonly<Record<string, unknown>> = {
    "GET /miniapp/api/me": ME,
    "POST /miniapp/api/pairing-code": { ok: true, code: "123456", expiresAtIso: inMinutes(10) },
    "GET /miniapp/api/contacts": { ok: true, contacts: [] },
  };
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = served[`${init?.method ?? "GET"} ${String(input)}`];
    return body === undefined
      ? new Response(JSON.stringify({ ok: false, error: "not_found" }), { status: 404 })
      : new Response(JSON.stringify(body), { status: 200 });
  });
  renderApp(createApi({ baseUrl: "", authHeader: "dev Ada", fetchImpl }));
  for (const name of ["Talks", "Playbook", "People"]) openTab(name);
  await screen.findByText("No people yet.");
  await waitFor(() => expect(screen.getAllByText(NOT_SERVED)).toHaveLength(3));
  const requested = fetchImpl.mock.calls.map(([input, init]) => `${init?.method} ${input}`);
  expect(requested.sort()).toEqual([
    "GET /miniapp/api/contacts",
    "GET /miniapp/api/conversations",
    "GET /miniapp/api/me",
    "GET /miniapp/api/playbook",
    "GET /miniapp/api/profile",
    "POST /miniapp/api/pairing-code",
  ]);
});
