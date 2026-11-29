import { ACCOUNT_LIMITS, type Account } from "@wingman/shared";
import type { FetchLike, Pairing } from "../pairing/pairing";
import {
  type AccountFailure,
  type AccountResult,
  type ConnectResult,
  disconnectNotion,
  disconnectTelegram,
  loadAccount,
  saveProfile,
  signUp,
  startNotionConnect,
  startTelegramConnect,
} from "./client";
import { accountView, awaitingConnect, CONNECT_POLL_MS, type ConnectService } from "./view";

export type AccountSection = {
  showSignedIn(pairing: Pairing): void;
  showSignedOut(message: string): void;
  // Fills the sign-up field with a name unless the wearer has typed one, so starting is one tap.
  suggestName(name: string): void;
  // Reads the account again, for whenever the relay may have changed it.
  refresh(): void;
};

export type AccountOptions = {
  relayUrl: string;
  fetchImpl: FetchLike;
  // Both keep or forget the pairing, move the glasses' connection, and then call back to show it.
  signIn(pairing: Pairing): Promise<void>;
  signOut(message: string): Promise<void>;
};

function find<T extends HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (element === null) throw new Error(`index.html has no ${selector}`);
  return element;
}

// A service the wearer connects by opening a link elsewhere: its panel, and how to start and end
// the connection.
type Service = {
  panel: HTMLElement;
  status: HTMLElement;
  connectButton: HTMLElement;
  disconnectButton: HTMLElement;
  pending: HTMLElement;
  asking: string;
  pendingText: string;
  start(pairing: Pairing, fetchImpl: FetchLike): Promise<ConnectResult>;
  disconnect(pairing: Pairing, fetchImpl: FetchLike): Promise<AccountResult>;
};

const SERVICES: readonly ConnectService[] = ["notion", "telegram"];

function findService(
  id: ConnectService,
  rest: Pick<Service, "asking" | "pendingText" | "start" | "disconnect">,
): Service {
  return {
    panel: find(`#${id}`),
    status: find(`#${id}-status`),
    connectButton: find(`#${id}-connect`),
    disconnectButton: find(`#${id}-disconnect`),
    pending: find(`#${id}-pending`),
    ...rest,
  };
}

function linkTo(url: string): HTMLAnchorElement {
  const link = document.createElement("a");
  link.href = url;
  link.textContent = url;
  link.target = "_blank";
  link.rel = "noopener";
  return link;
}

// The phone page's account section. Relay text only ever goes in as textContent.
export function mountAccount(options: AccountOptions): AccountSection {
  const { fetchImpl } = options;
  const section = find("#account");
  const status = find("#account-status");
  const signedOutPanel = find("#signed-out");
  const signedInPanel = find("#signed-in");
  const signupForm = find<HTMLFormElement>("#signup-form");
  const signupName = find<HTMLInputElement>("#signup-name");
  const signupButton = find<HTMLButtonElement>("#signup-submit");
  const profileForm = find<HTMLFormElement>("#profile-form");
  const nameField = find<HTMLInputElement>("#profile-name");
  const aboutTyped = find("#about-typed");
  const aboutField = find<HTMLTextAreaElement>("#profile-about");
  const aboutNotion = find("#about-notion");
  const aboutNotionLink = find<HTMLAnchorElement>("#about-notion-link");
  const services: Record<ConnectService, Service> = {
    notion: findService("notion", {
      asking: "Asking Notion...",
      pendingText:
        "Finish connecting in Notion, then come back here. If Notion did not open, tap or copy this link: ",
      start: startNotionConnect,
      disconnect: disconnectNotion,
    }),
    telegram: findService("telegram", {
      asking: "Asking Telegram...",
      pendingText:
        "Press Start in Telegram, then come back here. If Telegram did not open, tap or copy this link: ",
      start: startTelegramConnect,
      disconnect: disconnectTelegram,
    }),
  };
  const usage = find("#usage");
  const signOutButton = find("#sign-out");
  const signOutConfirm = find("#sign-out-confirm");

  signupName.maxLength = ACCOUNT_LIMITS.nameChars;
  nameField.maxLength = ACCOUNT_LIMITS.nameChars;
  aboutField.maxLength = ACCOUNT_LIMITS.profileChars;

  let pairing: Pairing | null = null;
  let account: Account | null = null;
  // One connect is awaited at a time; starting another stops waiting for the first.
  let connect: {
    service: ConnectService;
    startedAtMs: number;
    poll: ReturnType<typeof setInterval>;
  } | null = null;
  let suggestedName = "";

  const offerName = () => {
    if (signupName.value === "") signupName.value = suggestedName;
  };

  const say = (message: string) => {
    status.textContent = message;
  };

  const run = (work: Promise<void>) => {
    void work.catch((error: unknown) => say(String(error)));
  };

  const askSignOut = (asking: boolean) => {
    signOutButton.hidden = asking;
    signOutConfirm.hidden = !asking;
  };

  const draw = () => {
    section.classList.toggle("signed-out", pairing === null);
    signedOutPanel.hidden = pairing !== null;
    signedInPanel.hidden = pairing === null;
    const view = account === null ? null : accountView(account);
    profileForm.hidden = view === null;
    const profileUrl = view?.profileUrl ?? null;
    aboutTyped.hidden = profileUrl !== null;
    aboutNotion.hidden = profileUrl === null;
    if (profileUrl !== null) aboutNotionLink.href = profileUrl;
    for (const id of SERVICES) {
      const service = services[id];
      const shown = view?.[id] ?? null;
      service.panel.hidden = shown === null;
      service.status.textContent = shown?.text ?? "";
      service.connectButton.hidden = shown?.action !== "connect";
      service.disconnectButton.hidden = shown?.action !== "disconnect";
      service.pending.hidden = connect?.service !== id;
    }
    usage.textContent = view?.usage ?? "";
  };

  const stopWaiting = () => {
    if (connect !== null) clearInterval(connect.poll);
    connect = null;
  };

  const show = (next: Pairing | null, message: string) => {
    stopWaiting();
    pairing = next;
    account = null;
    askSignOut(false);
    if (next === null) offerName();
    say(message);
    draw();
  };

  const fail = async (failure: AccountFailure) => {
    if (failure.signedOut) await options.signOut(failure.message);
    else say(failure.message);
  };

  // A reply for a session the wearer has since left is dropped. The fields are filled only when
  // asked, so a reload never replaces what the wearer is typing.
  const settle = async (session: Pairing, result: AccountResult, fill: boolean, done: string) => {
    if (pairing !== session) return;
    if (!result.ok) return fail(result);
    account = result.account;
    if (fill) {
      nameField.value = account.name;
      aboutField.value = account.profile;
    }
    say(done);
    draw();
  };

  const refresh = async () => {
    const session = pairing;
    if (session === null) return;
    const result = await loadAccount(session, fetchImpl);
    await settle(session, result, account === null, "");
    if (
      connect !== null &&
      !awaitingConnect(connect.service, connect.startedAtMs, Date.now(), account)
    ) {
      stopWaiting();
      draw();
    }
  };

  const start = async () => {
    say("Setting up...");
    const result = await signUp(options.relayUrl, signupName.value, fetchImpl);
    if (!result.ok) return say(result.message);
    signupName.value = "";
    await options.signIn({ relayUrl: result.relayUrl, deviceToken: result.deviceToken });
  };

  // A second tap while the first is on its way would make a second account.
  const startOnce = async () => {
    signupButton.disabled = true;
    await start().finally(() => {
      signupButton.disabled = false;
    });
  };

  const save = async () => {
    const session = pairing;
    if (session === null) return;
    say("Saving...");
    const update = { name: nameField.value, profile: aboutField.value };
    await settle(session, await saveProfile(session, update, fetchImpl), true, "Saved.");
  };

  // A plugin WebView may refuse window.open, so the page also shows the address as a link.
  const connectTo = async (id: ConnectService) => {
    const session = pairing;
    if (session === null) return;
    const service = services[id];
    say(service.asking);
    const result = await service.start(session, fetchImpl);
    if (pairing !== session) return;
    if (!result.ok) return fail(result);
    stopWaiting();
    connect = {
      service: id,
      startedAtMs: Date.now(),
      poll: setInterval(() => run(refresh()), CONNECT_POLL_MS),
    };
    service.pending.replaceChildren(service.pendingText, linkTo(result.url));
    say("");
    draw();
    window.open(result.url, "_blank");
  };

  const disconnectFrom = async (id: ConnectService) => {
    const session = pairing;
    if (session === null) return;
    say("Disconnecting...");
    await settle(session, await services[id].disconnect(session, fetchImpl), false, "");
  };

  signupForm.addEventListener("submit", (submit) => {
    submit.preventDefault();
    run(startOnce());
  });
  profileForm.addEventListener("submit", (submit) => {
    submit.preventDefault();
    run(save());
  });
  for (const id of SERVICES) {
    services[id].connectButton.addEventListener("click", () => run(connectTo(id)));
    services[id].disconnectButton.addEventListener("click", () => run(disconnectFrom(id)));
  }
  signOutButton.addEventListener("click", () => askSignOut(true));
  find("#sign-out-no").addEventListener("click", () => askSignOut(false));
  find("#sign-out-yes").addEventListener("click", () => run(options.signOut("Signed out.")));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") run(refresh());
  });

  return {
    showSignedIn: (next) => show(next, ""),
    showSignedOut: (message) => show(null, message),
    suggestName: (name) => {
      suggestedName = name.trim().slice(0, ACCOUNT_LIMITS.nameChars);
      if (pairing === null) offerName();
    },
    refresh: () => run(refresh()),
  };
}
