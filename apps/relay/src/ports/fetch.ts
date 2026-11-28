import { Agent, request } from "node:https";

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

// The global fetch drops an idle connection after four seconds, and turns are further apart
// than that, so every call would pay for a new TLS handshake. This agent keeps its connections
// until the server closes them. Four sockets cover parallel decide+match calls (plus an
// overlapping pre-endpoint pair) and 4-way brief grounding without queueing behind a 2-socket cap.
export function createKeptAliveFetch(maxSockets = 4): Fetch {
  const agent = new Agent({ keepAlive: true, maxSockets });
  return (url, init) =>
    new Promise((resolve, reject) => {
      const outgoing = request(
        url,
        {
          method: init.method ?? "GET",
          headers: Object.fromEntries(new Headers(init.headers).entries()),
          agent,
          ...(init.signal === null || init.signal === undefined ? {} : { signal: init.signal }),
        },
        (incoming) => {
          const chunks: Buffer[] = [];
          incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
          incoming.on("error", reject);
          incoming.on("end", () => {
            const body = Buffer.concat(chunks);
            resolve(
              new Response(body.byteLength === 0 ? null : body, {
                status: incoming.statusCode ?? 502,
              }),
            );
          });
        },
      );
      outgoing.on("error", reject);
      outgoing.end(typeof init.body === "string" ? init.body : undefined);
    });
}

// A failed reading says why. transport marks a request whose connection timed out or broke, as
// against an HTTP error or an answer that could not be read.
export type Reading<T> = { ok: true; value: T } | { ok: false; reason: string; transport?: true };

export function describeError(error: unknown): string {
  return error instanceof Error ? error.constructor.name : typeof error;
}

type PostRequest = { headers: Record<string, string>; body: unknown; timeoutMs: number };

// POSTs a JSON body and reads the JSON answer, giving up after timeoutMs.
export function postJson<T>(
  fetchImpl: Fetch,
  url: string,
  request: PostRequest,
  read: (answer: unknown) => Reading<T>,
): Promise<Reading<T>> {
  return postForText(fetchImpl, url, request, (body) => read(JSON.parse(body)));
}

// POSTs a JSON body and reads the answer's text, giving up after timeoutMs.
export async function postForText<T>(
  fetchImpl: Fetch,
  url: string,
  request: PostRequest,
  read: (body: string) => Reading<T>,
): Promise<Reading<T>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), request.timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...request.headers },
      body: JSON.stringify(request.body),
      signal: controller.signal,
    });
    if (!response.ok) return { ok: false, reason: `HTTP ${response.status}` };
    return read(await response.text());
  } catch (error) {
    if (controller.signal.aborted) {
      return { ok: false, reason: `timed out after ${request.timeoutMs} ms`, transport: true };
    }
    // A SyntaxError came from reading an answer over a working connection.
    const reason = `request failed: ${describeError(error)}`;
    return error instanceof SyntaxError
      ? { ok: false, reason }
      : { ok: false, reason, transport: true };
  } finally {
    clearTimeout(timer);
  }
}

// Opens count kept-alive connections to url before the first request needs one. Never fails.
export function warmSockets(fetchImpl: Fetch, url: string, count: number): void {
  for (let slot = 0; slot < count; slot++) {
    void fetchImpl(url, { method: "GET" })
      .then((response) => response.arrayBuffer())
      .catch(() => undefined);
  }
}
