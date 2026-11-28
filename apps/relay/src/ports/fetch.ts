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
