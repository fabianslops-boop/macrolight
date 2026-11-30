// Static files in public/ are served by the assets binding; only /api/* reaches this code
// (see run_worker_first in wrangler.jsonc).
//
// /api/status    tells the app whether the photo and text estimate is set up
// /api/estimate  sends a photo or a description to Claude and returns its estimate as JSON
//
// Needs two secrets on the worker: ANTHROPIC_API_KEY and ACCESS_CODE (the code the app sends).
import Anthropic from "@anthropic-ai/sdk";

const MODEL = "claude-haiku-5-5";
const MAX_IMAGE_BASE64 = 7_000_000;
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

async function estimate(request, env) {
  if (request.method !== "POST") return json({ error: "method" }, 405);
  if (!env.ANTHROPIC_API_KEY || !env.ACCESS_CODE) return json({ error: "not_configured" }, 503);
  if (!(await sameCode(request.headers.get("x-access-code") || "", env.ACCESS_CODE))) return json({ error: "bad_code" }, 401);

  let body;
  try { body = await request.json(); } catch { return json({ error: "bad_request" }, 400); }
  const kind = body && body.kind;
  if (!PROMPTS[kind]) return json({ error: "bad_request" }, 400);
  const note = typeof body.text === "string" ? body.text.slice(0, 1000).trim() : "";
  const image = body.image;
  if (kind !== "text") {
    if (!image || !IMAGE_TYPES.includes(image.media_type) || typeof image.data !== "string" || image.data.length > MAX_IMAGE_BASE64) return json({ error: "image_rejected" }, 400);
  } else if (!note) return json({ error: "bad_request" }, 400);

  const prompt = kind === "text" ? PROMPTS.text + "\n\nMahlzeit: " + note : PROMPTS[kind] + (note ? "\n\nHinweis vom Nutzer: " + note : "");
  const content = kind === "text" ? prompt : [
    { type: "image", source: { type: "base64", media_type: image.media_type, data: image.data } },
    { type: "text", text: prompt },
  ];

  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
  try {
    const response = await client.messages.create({
      model: MODEL,
      max_tokens: 4000,
      output_config: { effort: "low", format: { type: "json_schema", schema: kind === "label" ? LABEL_SCHEMA : ITEMS_SCHEMA } },
      messages: [{ role: "user", content }],
    });
    if (response.stop_reason === "refusal") return json({ error: "refused" }, 422);
    const text = response.content.filter(b => b.type === "text").map(b => b.text).join("");
    return json(JSON.parse(text));
  } catch (error) {
    if (error instanceof Anthropic.RateLimitError) return json({ error: "rate_limited" }, 429);
    if (error instanceof Anthropic.AuthenticationError) return json({ error: "bad_key" }, 502);
    if (error instanceof Anthropic.BadRequestError) return json({ error: "image_rejected" }, 400);
    if (error instanceof Anthropic.APIError) return json({ error: error.status === 529 ? "rate_limited" : "failed" }, 502);
    return json({ error: "failed" }, 502);
  }
}

// A daily calendar entry with an alarm: the iPhone shows "add to calendar" for text/calendar,
// and the calendar reminds even when the web app is closed. Only the time, dose and date come in, all validated.
function reminderIcs(url) {
  const t = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(url.searchParams.get("t") || "08:00");
  const g = Number(String(url.searchParams.get("g") || "5").replace(",", "."));
  const d = /^\d{8}$/.test(url.searchParams.get("d") || "") ? url.searchParams.get("d") : new Date().toISOString().slice(0, 10).replace(/-/g, "");
  if (!t || !(g > 0 && g <= 50)) return new Response("bad request", { status: 400 });
  const dose = String(Math.round(g * 10) / 10).replace(".", ",");
  const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Macrolight//DE", "CALSCALE:GREGORIAN", "BEGIN:VEVENT",
    "UID:macrolight-kreatin-" + d + "@macrolight", "DTSTAMP:" + new Date().toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z",
    "DTSTART:" + d + "T" + t[1] + t[2] + "00", "DURATION:PT5M", "RRULE:FREQ=DAILY",
    "SUMMARY:Kreatin nehmen (" + dose + " g)", "DESCRIPTION:In Macrolight abhaken.",
    "BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:Kreatin nehmen", "TRIGGER:PT0M", "END:VALARM",
    "END:VEVENT", "END:VCALENDAR"].join("\r\n");
  return new Response(ics, { headers: { "content-type": "text/calendar; charset=utf-8", "content-disposition": 'inline; filename="kreatin-erinnerung.ics"', "cache-control": "no-store" } });
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path === "/api/status") return json({ enabled: !!(env.ANTHROPIC_API_KEY && env.ACCESS_CODE) });
    if (path === "/api/estimate") return estimate(request, env);
    if (path === "/api/reminder.ics") return reminderIcs(new URL(request.url));
    if (path.startsWith("/api/")) return json({ error: "not_found" }, 404);
    return env.ASSETS.fetch(request);
  },
};
