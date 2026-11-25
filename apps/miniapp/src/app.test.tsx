import {
  type ContactDossier,
  FIXTURE_CONTACTS,
  type IntroSummary,
  type MeResponse,
} from "@backchannel/shared";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import { afterEach, expect, test, vi } from "vitest";
import type { Api } from "./api";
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

function fakeApi(options: { contacts?: ContactDossier[]; intros?: IntroSummary[] } = {}) {
  const codes = ["123456", "654321"];
  let issued = 0;
  return {
    me: vi.fn(async () => ME),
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
    listIntros: vi.fn(async () => ({ ok: true as const, intros: options.intros ?? [] })),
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

test("status list shows glasses, then Connected and Demo mode rows from the adapters", async () => {
  renderApp(fakeApi());
  const list = await screen.findByRole("list", { name: "Connected services" });
  const rows = within(list)
    .getAllByRole("listitem")
    .map((row) => Array.from(row.children).map((cell) => cell.textContent));
  expect(rows).toEqual([
    ["Glasses", "1 paired, last seen 5 min ago"],
    ["Telegram bot", "Connected"],
    ["Notion", "Demo mode"],
  ]);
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

test("Intros tab shows the literal status labels and refreshes", async () => {
  const intro = (id: string, status: IntroSummary["status"]): IntroSummary => ({
    id,
    personAName: "Elena Volkova",
    personBName: "Alex Chen",
    context: `context ${id}`,
    status,
    updatedAt: inMinutes(-90),
  });
  const api = fakeApi({
    intros: [
      intro("a", "PENDING_OPT_IN"),
      intro("b", "CONNECTED"),
      intro("c", "DECLINED"),
      intro("d", "DRAFT"),
    ],
  });
  renderApp(api);
  openTab("Intros");
  const list = await screen.findByRole("list", { name: "Intros" });
  const statuses = Array.from(list.querySelectorAll(".status")).map((el) => el.textContent);
  expect(statuses).toEqual(["Waiting for reply", "Connected", "Declined", "Draft"]);
  expect(within(list).getAllByText("Elena Volkova <-> Alex Chen")).toHaveLength(4);
  expect(within(list).getByText("context a")).toBeTruthy();
  expect(within(list).getAllByText("1 h ago")).toHaveLength(4);
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await waitFor(() => expect(api.listIntros).toHaveBeenCalledTimes(2));
});

test("Intros tab empty state", async () => {
  renderApp(fakeApi());
  openTab("Intros");
  expect(
    await screen.findByText('No intros yet. Say "Intro Elena to Alex" on your glasses.'),
  ).toBeTruthy();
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
