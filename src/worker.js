// Static files in public/ are served by the assets binding; only /api/* reaches this code
// (see run_worker_first in wrangler.jsonc).
//
// /api/status    tells the app whether the photo and text estimate is set up
// /api/estimate  sends a photo or a description to Claude and returns its estimate as JSON
//
// Needs two secrets on the worker: ANTHROPIC_API_KEY and ACCESS_CODE (the code the app sends).
// Two rate limiters (wrangler.jsonc) cap wrong codes per IP and estimates per code; both are optional.
import Anthropic from "@anthropic-ai/sdk";
import { account, accountReady } from "./account.js";

const MODEL = "claude-haiku-5-5";
const MAX_IMAGE_BASE64 = 6_990_000;   // the API takes images up to 5 MB, which is about this much base64
const MAX_BODY = 7_500_000;
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];

const PROMPTS = {
  photo:
    "Du bist ein Ernährungsassistent. Das Foto zeigt eine Mahlzeit. Erkenne jedes einzelne Lebensmittel darauf und schätze die Menge in Gramm anhand von Tellergröße, Besteck, Verpackungen und typischen Portionen. Schätze dazu kcal, Eiweiß, Kohlenhydrate und Fett. Denk an versteckte Fette wie Öl, Butter, Dressing und Soßen. Namen auf Deutsch. In hinweis steht ein kurzer Satz, was auf dem Foto schwer zu schätzen war. Wenn kein Essen zu sehen ist, setze essen auf false und lass items leer.",
  label:
    "Das Foto zeigt die Nährwerttabelle oder Verpackung eines Lebensmittels. Lies die Nährwerte je 100 g oder 100 ml ab. kcal_100 in Kilokalorien, nicht in Kilojoule. portion_g ist die auf der Packung angegebene Portionsgröße in Gramm, sonst 100. name ist der Produktname oder die Art des Produkts. Wenn die Werte nicht sicher lesbar sind, setze lesbar auf false und alle Zahlen auf 0.",
  text:
    "Du bist ein Ernährungsassistent. Schätze für die folgende Mahlzeitbeschreibung realistische Nährwerte nach deutschen Durchschnittsportionen. Zerlege sie in einzelne Bestandteile. Namen auf Deutsch. Setze essen auf true, außer die Beschreibung enthält kein Essen. hinweis darf leer bleiben.",
};

const num = { type: "number" };
const ITEMS_SCHEMA = {
  type: "object",
  properties: {
    essen: { type: "boolean" },
    items: {
      type: "array",
      items: {
        type: "object",
        properties: { name: { type: "string" }, gramm: num, menge: { type: "string" }, kcal: num, protein: num, kohlenhydrate: num, fett: num },
        required: ["name", "gramm", "menge", "kcal", "protein", "kohlenhydrate", "fett"],
        additionalProperties: false,
      },
    },
    hinweis: { type: "string" },
  },
  required: ["essen", "items", "hinweis"],
  additionalProperties: false,
};
const LABEL_SCHEMA = {
  type: "object",
  properties: {
    lesbar: { type: "boolean" }, name: { type: "string" },
    kcal_100: num, protein_100: num, kohlenhydrate_100: num, fett_100: num,
    portion_g: num, portion_name: { type: "string" },
  },
  required: ["lesbar", "name", "kcal_100", "protein_100", "kohlenhydrate_100", "fett_100", "portion_g", "portion_name"],
  additionalProperties: false,
};

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

async function sameCode(given, expected) {
  // compare digests so the check takes the same time however much of the code matches
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([crypto.subtle.digest("SHA-256", enc.encode(given)), crypto.subtle.digest("SHA-256", enc.encode(expected))]);
  return crypto.subtle.timingSafeEqual(a, b);
}

// a rate limiter that is not bound (local dev) lets everything through
async function allowed(limiter, key) {
  if (!limiter || typeof limiter.limit !== "function") return true;
  try { return (await limiter.limit({ key })).success; } catch { return true; }
}
async function digest(text) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].slice(0, 12).map(b => b.toString(16).padStart(2, "0")).join("");
}
// the first bytes have to match the type the app says it sends
function imageMatches(type, data) {
  let head;
  try { head = atob(data.slice(0, 24)); } catch { return false; }
  const b = i => head.charCodeAt(i);
  if (type === "image/jpeg") return b(0) === 0xff && b(1) === 0xd8;
  if (type === "image/png") return head.startsWith("\x89PNG");
  if (type === "image/gif") return head.startsWith("GIF8");
  if (type === "image/webp") return head.startsWith("RIFF") && head.slice(8, 12) === "WEBP";
  return false;
}
const clampNum = (v, max) => { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(0, Math.round(n * 10) / 10)) : 0; };
const clampStr = (v, max) => String(v == null ? "" : v).slice(0, max);
// the answer only ever carries the fields the app shows, in sane ranges
function tidy(kind, o) {
  if (kind === "label") return {
    lesbar: !!o.lesbar, name: clampStr(o.name, 80), kcal_100: clampNum(o.kcal_100, 900), protein_100: clampNum(o.protein_100, 100),
    kohlenhydrate_100: clampNum(o.kohlenhydrate_100, 100), fett_100: clampNum(o.fett_100, 100), portion_g: clampNum(o.portion_g, 2000), portion_name: clampStr(o.portion_name, 40),
  };
  return {
    essen: !!o.essen, hinweis: clampStr(o.hinweis, 200),
    items: (Array.isArray(o.items) ? o.items : []).slice(0, 20).map(i => ({
      name: clampStr(i.name, 80), gramm: clampNum(i.gramm, 3000), menge: clampStr(i.menge, 60), kcal: clampNum(i.kcal, 5000),
      protein: clampNum(i.protein, 500), kohlenhydrate: clampNum(i.kohlenhydrate, 800), fett: clampNum(i.fett, 500),
    })),
  };
}

async function estimate(request, env) {
  if (request.method !== "POST") return json({ error: "method" }, 405);
  if (!env.ANTHROPIC_API_KEY || !env.ACCESS_CODE) return json({ error: "not_configured" }, 503);
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  const given = request.headers.get("x-access-code") || "";
  if (!(await sameCode(given, env.ACCESS_CODE))) {
    // wrong codes count per IP, so guessing the code takes forever
    if (!(await allowed(env.CODE_FAIL_LIMIT, ip))) return json({ error: "too_many" }, 429);
    return json({ error: "bad_code" }, 401);
  }
  if (!(await allowed(env.ESTIMATE_LIMIT, await digest(given)))) return json({ error: "too_many" }, 429);
  const length = Number(request.headers.get("content-length") || 0);
  if (length > MAX_BODY) return json({ error: "image_rejected" }, 413);

  let body;
  try { body = await request.json(); } catch { return json({ error: "bad_request" }, 400); }
  const kind = body && body.kind;
  if (!PROMPTS[kind]) return json({ error: "bad_request" }, 400);
  const note = typeof body.text === "string" ? body.text.slice(0, 1000).trim() : "";
  const image = body.image;
  if (kind !== "text") {
    if (!image || !IMAGE_TYPES.includes(image.media_type) || typeof image.data !== "string" || image.data.length > MAX_IMAGE_BASE64 || !imageMatches(image.media_type, image.data)) return json({ error: "image_rejected" }, 400);
  } else if (!note) return json({ error: "bad_request" }, 400);

  const prompt = kind === "text" ? PROMPTS.text + "\n\nMahlzeit: " + note : PROMPTS[kind] + (note ? "\n\nHinweis vom Nutzer: " + note : "");
  const content = kind === "text" ? prompt : [
    { type: "image", source: { type: "base64", media_type: image.media_type, data: image.data } },
    { type: "text", text: prompt },
  ];

  // a stuck connection ends after 30 s instead of the SDK's default ten minutes
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, timeout: 30_000, maxRetries: 1 });
  try {
    const response = await client.messages.create({
      model: MODEL,
      max_tokens: 1500,
      output_config: { effort: "low", format: { type: "json_schema", schema: kind === "label" ? LABEL_SCHEMA : ITEMS_SCHEMA } },
      messages: [{ role: "user", content }],
    });
    if (response.stop_reason === "refusal") return json({ error: "refused" }, 422);
    if (response.stop_reason === "max_tokens") return json({ error: "too_long" }, 502);
    const text = response.content.filter(b => b.type === "text").map(b => b.text).join("");
    console.log(JSON.stringify({ kind, status: 200, input_tokens: response.usage?.input_tokens, output_tokens: response.usage?.output_tokens }));
    return json(tidy(kind, JSON.parse(text)));
  } catch (error) {
    // only metadata goes to the log, never the photo or the text
    console.log(JSON.stringify({ kind, error: error?.constructor?.name, status: error?.status }));
    if (error instanceof Anthropic.APIConnectionTimeoutError) return json({ error: "timeout" }, 504);
    if (error instanceof Anthropic.RateLimitError) return json({ error: "rate_limited" }, 429);
    if (error instanceof Anthropic.AuthenticationError) return json({ error: "bad_key" }, 502);
    if (error instanceof Anthropic.BadRequestError) return json({ error: "image_rejected" }, 400);
    if (error instanceof Anthropic.APIError) return json({ error: error.status === 529 ? "overloaded" : "failed" }, 502);
    return json({ error: "failed" }, 502);
  }
}

// A daily calendar entry with an alarm: the iPhone shows "add to calendar" for text/calendar,
// and the calendar reminds even when the web app is closed. Only the time, dose and date come in, all validated.
// One fixed UID with a SEQUENCE from the time, so importing again replaces the series instead of adding a second one.
function realDate(d) {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(d || "");
  if (!m) return false;
  const y = +m[1], mo = +m[2], da = +m[3], x = new Date(Date.UTC(y, mo - 1, da));
  return y >= 2024 && y <= 2100 && x.getUTCMonth() === mo - 1 && x.getUTCDate() === da;
}
function reminderIcs(request, url) {
  if (request.method !== "GET" && request.method !== "HEAD") return new Response("method", { status: 405 });
  const t = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(url.searchParams.get("t") || "08:00");
  const g = Number(String(url.searchParams.get("g") || "5").replace(",", "."));
  const d = url.searchParams.get("d");
  if (!t || !(g > 0 && g <= 50) || !realDate(d)) return new Response("bad request", { status: 400 });
  const dose = String(Math.round(g * 10) / 10).replace(".", ",");
  const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Macrolight//DE", "CALSCALE:GREGORIAN", "BEGIN:VEVENT",
    "UID:macrolight-kreatin@macrolight", "SEQUENCE:" + Math.floor(Date.now() / 1000 - 1.79e9), "DTSTAMP:" + new Date().toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z",
    "DTSTART:" + d + "T" + t[1] + t[2] + "00", "DURATION:PT5M", "RRULE:FREQ=DAILY",
    "SUMMARY:Kreatin nehmen (" + dose + " g)", "DESCRIPTION:In Macrolight abhaken.",
    "BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:Kreatin nehmen", "TRIGGER:PT0M", "END:VALARM",
    "END:VEVENT", "END:VCALENDAR"].join("\r\n");
  return new Response(ics, { headers: { "content-type": "text/calendar; charset=utf-8", "content-disposition": 'inline; filename="kreatin-erinnerung.ics"', "cache-control": "private, max-age=300" } });
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path === "/api/status") return new Response(JSON.stringify({ enabled: !!(env.ANTHROPIC_API_KEY && env.ACCESS_CODE), account: accountReady(env) }), { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "private, max-age=60" } });
    if (path === "/api/estimate") return estimate(request, env);
    if (path === "/api/reminder.ics") return reminderIcs(request, new URL(request.url));
    if (/^\/api\/(auth\/|me$|sync$|logout$|account\/)/.test(path)) return account(request, env, new URL(request.url), allowed);
    if (path.startsWith("/api/")) return json({ error: "not_found" }, 404);
    return env.ASSETS.fetch(request);
  },
};
