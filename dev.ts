// Local preview: `deno run --allow-net --allow-read --allow-write dev.ts`, then open http://localhost:8123
// Serves the site and imitates the GitHub API calls for saving events, which are written to data/ on disk.
// Any token is accepted, except "bad".
const site = new URL("./", import.meta.url);
const TYPES: Record<string, string> = { html: "text/html", js: "text/javascript", css: "text/css", json: "application/json", svg: "image/svg+xml" };

const sha = async (bytes: Uint8Array<ArrayBuffer>) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-1", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");

async function api(req: Request, path: string) {
  if (req.headers.get("authorization") === "Bearer bad") return new Response("{}", { status: 401 });
  if (path === "contents/data/events.json") {
    const url = new URL("data/events.json", site);
    const bytes = await Deno.readFile(url);
    if (req.method === "GET") return Response.json({ sha: await sha(bytes), content: btoa(String.fromCharCode(...bytes)) });
    const body = await req.json();
    if (body.sha !== await sha(bytes)) return new Response("{}", { status: 409 });
    await Deno.writeFile(url, Uint8Array.from(atob(body.content), (c) => c.charCodeAt(0)));
    return Response.json({});
  }
  return new Response("{}", { status: 404 });
}

Deno.serve({ port: 8123, hostname: "localhost" }, async (req) => {
  const { pathname } = new URL(req.url);
  const match = pathname.match(/^\/api\/repos\/[^/]+\/[^/]+\/(.+)$/);
  if (match) return api(req, match[1]);
  const name = pathname === "/" ? "index.html" : pathname.slice(1);
  if (!/^([\w-]+|data\/[\w-]+|data\/daily\/[\d-]+)\.(html|js|css|svg|json)$/.test(name)) return new Response("Not found", { status: 404 });
  try {
    return new Response(await Deno.readFile(new URL(name, site)), {
      headers: { "content-type": TYPES[name.split(".")[1]], "cache-control": "no-store" },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
});
