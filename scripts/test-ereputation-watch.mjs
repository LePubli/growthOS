/**
 * Tests d'intégration de la veille e-réputation — lot 2.
 *
 * Prérequis : PostgreSQL 16, dépendances installées, API compilée
 *   pnpm --filter @workspace/api-server build
 * Lancement :
 *   EREP_POSTGRES_URL=postgresql://postgres:postgres@127.0.0.1:5432/postgres node scripts/test-ereputation-watch.mjs
 *
 * Un faux navigateur cloud (/erep-collect) et un faux Google Actualités (RSS)
 * locaux remplacent les sources réelles : aucun accès réseau externe.
 */
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

const root = resolve(fileURLToPath(import.meta.url), "../..");
const pg = createRequire(resolve(root, "lib/db/package.json"))("pg");
const jwt = createRequire(resolve(root, "artifacts/api-server/package.json"))("jsonwebtoken");

const adminUrl = process.env.EREP_POSTGRES_URL || process.env.SMOKE_POSTGRES_URL;
if (!adminUrl) {
  console.error("EREP_POSTGRES_URL (ou SMOKE_POSTGRES_URL) est requis : URL d'un PostgreSQL 16 jetable.");
  process.exit(2);
}
const dbName = `growthos_erep_${randomBytes(4).toString("hex")}`;
const dbUrl = (() => { const u = new URL(adminUrl); u.pathname = `/${dbName}`; return u.toString(); })();

async function availablePort() {
  const server = createServer();
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  await new Promise(r => server.close(r));
  return port;
}

const apiPort = await availablePort();
const base = `http://127.0.0.1:${apiPort}/api/v1`;
const setupToken = randomBytes(32).toString("hex");
const JWT_SECRET = randomBytes(48).toString("hex");
const workerPort = await availablePort();
const env = {
  ...process.env,
  EREP_SERP_GAP_MIN_MS: "0", EREP_SERP_GAP_MAX_MS: "0", // pas d’attente entre requêtes en test
  CLOUD_BROWSER_URL: `http://127.0.0.1:${workerPort}`,
  CLOUD_BROWSER_TOKEN: randomBytes(24).toString("hex"),
  EREP_GOOGLE_NEWS_RSS_URL: `http://127.0.0.1:${workerPort}/rss`,
  DATABASE_URL: dbUrl,
  JWT_SECRET,
  JWT_REFRESH_SECRET: randomBytes(48).toString("hex"),
  ENCRYPTION_KEY: randomBytes(32).toString("hex"),
  SETUP_TOKEN: setupToken,
  GROWTHOS_SMOKE_TEST: "true",
  ENABLE_OUTBOUND_EMAIL: "false",
  ALLOW_PUBLIC_REGISTRATION: "false",
  NODE_ENV: "production",
  PORT: String(apiPort),
};

let passed = 0;
function check(condition, message, detail) {
  if (!condition) throw new Error(`${message}${detail !== undefined ? ` — reçu : ${JSON.stringify(detail).slice(0, 600)}` : ""}`);
  passed++;
  console.log(`  ✓ ${message}`);
}

async function request(method, path, data, token) {
  const response = await fetch(base + path, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(data !== undefined ? { body: JSON.stringify(data) } : {}),
    signal: AbortSignal.timeout(15000),
  });
  const text = await response.text();
  let body; try { body = JSON.parse(text); } catch { body = text; }
  return { status: response.status, body };
}

const isoDay = (offsetDays = 0) => new Date(Date.now() + offsetDays * 86400000).toISOString().slice(0, 10);


// ── Faux navigateur cloud et faux Google Actualités (scénarios pilotés par le test).
const worker = { calls: [], phase: 1, delayMs: 250 };
const rssXml = items => `<?xml version="1.0"?><rss><channel>${items.map(i => `<item><title><![CDATA[${i.title}]]></title><link>${i.url}</link><pubDate>Sat, 28 Nov 2026 08:00:00 GMT</pubDate><source url="https://presse.example">${i.source}</source><description>&lt;b&gt;${i.title}&lt;/b&gt;</description></item>`).join("")}</channel></rss>`;
const serpFor = phase => phase === 1
  ? ["https://r1.example/a", "https://r2.example/b", "https://acme-lille.fr/", "https://r4.example/arnaque", "https://r5.example/e"]
  : ["https://r2.example/b", "https://r1.example/a", "https://acme-lille.fr/", "https://r6.example/nouveau", "https://r4.example/arnaque"];
const fakeWorker = createServer(async (req, res) => {
  let raw = ""; for await (const c of req) raw += c;
  const send = (status, value) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(typeof value === "string" ? value : JSON.stringify(value)); };
  if (req.url.startsWith("/rss")) {
    const items = [{ title: "Acme Lille rachète un concurrent", url: "https://presse.example/acme-rachat", source: "La Voix" },
      { title: "Acme Lille : un litige avec un client", url: "https://presse.example/acme-litige", source: "Nord Éclair" }];
    if (worker.phase >= 2) items.push({ title: "Acme Lille récompensée", url: "https://presse.example/acme-prix", source: "La Voix" });
    res.writeHead(200, { "Content-Type": "application/rss+xml" }); res.end(rssXml(items)); return;
  }
  if (req.headers["x-worker-token"] !== env.CLOUD_BROWSER_TOKEN) { send(401, { error: "Accès refusé" }); return; }
  const input = JSON.parse(raw || "{}");
  worker.calls.push(input);
  await delay(worker.delayMs);
  if (req.url !== "/erep-collect") { send(404, { error: "Action introuvable" }); return; }
  if (input.task === "serp" && worker.serpMode === "blocked") { send(200, { status: "awaiting_user", results: [], pages: 1, message: "La source demande votre consentement." }); return; }
  if (input.task === "serp" && worker.serpMode === "network") { send(502, { error: "Le navigateur n’a pas pu effectuer cette opération.", diagnostic: { code: "BROWSER_NETWORK", networkCode: "net::ERR_FAILED", host: "www.google.com" } }); return; }
  if (input.task === "serp" && worker.serpMode === "empty") { send(200, { status: "completed", results: [], pages: 1 }); return; }
  if (input.task === "serp") {
    const urls = serpFor(worker.phase).slice(0, input.depth);
    send(200, { status: "completed", pages: 1, results: urls.map((url, i) => ({ url, title: `Titre ${url}`, snippet: url.includes("arnaque") ? "Acme Lille arnaque signalée" : "Acme Lille", position: i + 1 })) });
    return;
  }
  if (input.source === "google_maps") {
    const reviews = [{ externalId: "g1", author: "Marie", rating: 5, date: "il y a 2 jours", text: "Excellent travail, je recommande", ownerResponse: false },
      { externalId: "g2", author: "Paul", rating: 1, date: "il y a 1 semaine", text: "Chantier abandonné", ownerResponse: true }];
    if (worker.phase >= 2) reviews.unshift({ externalId: "g3", author: "Lina", rating: 2, date: "il y a 1 heure", text: "Retard important", ownerResponse: false });
    send(200, { status: "completed", summary: { name: "Acme Lille", rating: 4.2, count: worker.phase >= 3 ? null : 128 }, reviews });
    return;
  }
  if (input.source === "pagesjaunes") {
    if (worker.phase === 1) send(200, { status: "awaiting_user", summary: null, reviews: [], message: "La source demande un contrôle de sécurité." });
    else send(200, { status: "completed", summary: { name: "Acme Lille", rating: 4, count: 3 }, reviews: [{ externalId: null, author: "Jean", rating: null, date: "12/11/2026", text: "Équipe sérieuse et professionnelle" }] });
    return;
  }
  send(400, { error: "Tâche inconnue" });
});
await new Promise(r => fakeWorker.listen(workerPort, "127.0.0.1", r));

async function waitRun(campaignId, token, done = s => !["queued", "running"].includes(s)) {
  const deadline = Date.now() + 30000;
  for (;;) {
    const runs = (await request("GET", `/ereputation/campaigns/${campaignId}/watch/runs`, undefined, token)).body;
    if (Array.isArray(runs) && runs[0] && done(runs[0].status)) return runs[0];
    if (Date.now() > deadline) throw new Error("La veille ne s'est pas terminée : " + JSON.stringify(runs?.[0]).slice(0, 400));
    await delay(200);
  }
}

let api;
let apiLog = "";
const admin = new pg.Client({ connectionString: adminUrl });
await admin.connect();
await admin.query(`CREATE DATABASE ${dbName}`);
const db = new pg.Client({ connectionString: dbUrl });

try {
  console.log(`\nGrowthOS — e-réputation lot 2 « veille » (base jetable ${dbName})`);
  api = spawn("node", ["artifacts/api-server/dist/index.mjs"], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
  api.stdout.on("data", c => { apiLog = (apiLog + c).slice(-12000); });
  api.stderr.on("data", c => { apiLog = (apiLog + c).slice(-12000); });
  const deadline = Date.now() + 90000;
  for (;;) {
    try { if ((await request("GET", "/setup/status")).status === 200) break; } catch { /* démarrage */ }
    if (Date.now() > deadline) throw new Error("L'API n'a pas démarré (migrations ?)");
    await delay(500);
  }
  const boot = await request("POST", "/setup/bootstrap", {
    setupToken, companyName: "Agence veille test", email: "admin@veille.invalid", password: "LocalOnlyPassword#123456",
  });
  check(boot.status === 201 && boot.body.accessToken, "Administrateur de recette créé", boot.body);
  const token = boot.body.accessToken;
  const me = jwt.decode(token);
  await db.connect();
  const otherTenant = (await db.query(`INSERT INTO tenants (name, slug) VALUES ('Agence concurrente', $1) RETURNING id`, [`concurrente-${randomUUID()}`])).rows[0].id;
  const otherToken = jwt.sign({ userId: randomUUID(), tenantId: otherTenant, email: "autre@veille.invalid", role: "admin" }, JWT_SECRET, { expiresIn: "15m" });

  // ── Schéma
  const tables = (await db.query(`SELECT table_name FROM information_schema.tables WHERE table_name LIKE 'erep_%'`)).rows.map(r => r.table_name);
  check(["erep_watch_settings", "erep_watch_runs", "erep_serp_snapshots", "erep_serp_collections", "erep_reviews", "erep_review_stats", "erep_mentions"].every(t => tables.includes(t)), "Tables de veille créées", tables);

  // ── Campagne entité et réglages
  const campaign = (await request("POST", "/ereputation/campaigns", { name: "Veille Acme", targetType: "B2B", targetName: "Acme Lille",
    targetUrl: "https://www.acme-lille.fr", subjectLocation: "Lille", keywords: ["acme lille avis"] }, token)).body;
  const cid = campaign.id;
  const overview0 = (await request("GET", `/ereputation/campaigns/${cid}/watch`, undefined, token)).body;
  check(overview0.settings.configured === false && overview0.settings.frequency === "daily" && overview0.cloudConfigured === true, "Réglages par défaut : quotidien, navigateur configuré", overview0.settings);
  check(overview0.queries[0] === '"Acme Lille"' && overview0.queries.includes('"Acme Lille" Lille') && overview0.queries.includes("acme lille avis")
    && overview0.queries.some(q => q.includes("site:trustpilot.com")), "Requêtes générées : nom exact, lieu, mots-clés, sites d'avis", overview0.queries);
  check(Object.values(overview0.profiles).every(v => v === false), "Aucun profil navigateur détecté au départ", overview0.profiles);
  check((await request("GET", `/ereputation/campaigns/${cid}/watch`, undefined, otherToken)).status === 404, "Autre agence : veille inaccessible");

  for (const [body, label] of [
    [{ mapsUrl: "https://maps.app.goo.gl/abc" }, "lien Maps raccourci refusé"],
    [{ pagesjaunesUrl: "https://evil.example/pros/1" }, "fiche PagesJaunes d'un autre site refusée"],
    [{ rssFeeds: ["https://127.0.0.1/flux"] }, "flux RSS sur adresse IP refusé"],
    [{ rssFeeds: ["http://presse.example/rss"] }, "flux RSS non HTTPS refusé"],
    [{ dailyDepth: 500 }, "profondeur hors bornes refusée"],
    [{ engines: ["yahoo"] }, "moteur inconnu refusé"],
  ]) check((await request("PUT", `/ereputation/campaigns/${cid}/watch`, body, token)).status === 400, `Réglages : ${label}`);

  const saved = await request("PUT", `/ereputation/campaigns/${cid}/watch`, { engines: ["google_search"], frequency: "daily",
    mapsUrl: "https://www.google.com/maps/place/Acme+Lille/@50.6,3.0", pagesjaunesUrl: "https://www.pagesjaunes.fr/pros/123456", newsEnabled: true }, token);
  check(saved.status === 200 && saved.body.settings.configured && saved.body.settings.mapsUrl.includes("/maps/place/"), "Réglages enregistrés", saved.body);
  const parisHour = d => Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Paris", hour: "2-digit", hourCycle: "h23" }).formatToParts(new Date(d)).find(p => p.type === "hour").value);
  check(parisHour(saved.body.settings.nextRunAt) >= 3 && parisHour(saved.body.settings.nextRunAt) < 6, "Prochaine veille planifiée la nuit (3 h – 6 h, heure de Paris)", saved.body.settings.nextRunAt);
  const weeklyDay = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Paris", weekday: "short" }).format(new Date(saved.body.settings.nextWeeklyAt));
  check(weeklyDay === "Sun", "Veille hebdomadaire planifiée le dimanche", saved.body.settings.nextWeeklyAt);

  // ── Passage sans profil navigateur : seules les sources sans navigateur sont lues
  const run0 = await request("POST", `/ereputation/campaigns/${cid}/watch/run`, {}, token);
  check(run0.status === 202 && run0.body.status === "queued", "Veille mise en file (202)", run0.body);
  const done0 = await waitRun(cid, token);
  const skipped = done0.steps.filter(s => s.status === "skipped");
  check(done0.status === "completed" && skipped.length === done0.steps.filter(s => s.type === "serp" || s.type === "reviews").length
    && skipped.every(s => /Aucun profil navigateur/.test(s.message)), "Sans profil : étapes navigateur ignorées avec explication, presse lue", done0.steps);
  check(worker.calls.length === 0, "Sans profil : aucun appel au navigateur", worker.calls.length);
  await db.query(`DELETE FROM erep_mentions WHERE campaign_id = $1`, [cid]);

  // ── Profils navigateur de l'agence (créés côté prospection)
  for (const source of ["google_search", "google_maps", "pagesjaunes"])
    await db.query(`INSERT INTO cloud_browser_profiles (tenant_id, created_by, source, label) VALUES ($1, $2, $3, $3)`, [me.tenantId, me.userId, source]);

  // ── Passage 1 : référence
  const r1 = await request("POST", `/ereputation/campaigns/${cid}/watch/run`, {}, token);
  check(r1.status === 202, "Passage 1 lancé");
  check((await request("POST", `/ereputation/campaigns/${cid}/watch/run`, {}, token)).status === 409, "Une seule veille active par campagne (409)");
  const done1 = await waitRun(cid, token);
  check(done1.status === "awaiting_user" && done1.steps.find(s => s.source === "pagesjaunes").status === "awaiting_user", "Contrôle de sécurité PagesJaunes : passage en attente de l'humain", done1.steps);
  check(done1.stats.baseline === true && done1.stats.completed >= 3, "Passage 1 : marqué comme référence", done1.stats);
  const serpCall = worker.calls.find(c => c.task === "serp");
  check(serpCall && serpCall.depth === 20 && serpCall.tenantId === me.tenantId && serpCall.source === "google_search", "Navigateur appelé avec le profil de l'agence et le top 20 quotidien", serpCall);
  check(!worker.calls.some(c => c.source === "bing"), "Moteur désactivé (Bing) non interrogé");
  const tracking = (await db.query(`SELECT keyword, position FROM erep_serp_tracking WHERE campaign_id = $1 AND keyword = '"Acme Lille"'`, [cid])).rows;
  check(tracking.length === 1 && tracking[0].position === 3, "Position du site de la cible enregistrée dans le suivi SERP (3)", tracking);
  const stats1 = (await db.query(`SELECT source, rating::float AS rating, review_count FROM erep_review_stats WHERE campaign_id = $1`, [cid])).rows;
  check(stats1.length === 1 && stats1[0].rating === 4.2 && stats1[0].review_count === 128, "Note et volume Google Maps enregistrés", stats1);
  const mentions1 = (await request("GET", `/ereputation/campaigns/${cid}/mentions`, undefined, token)).body;
  check(mentions1.counts.total > 0 && mentions1.mentions.every(m => m.baseline), "Passage 1 : mentions créées comme référence", mentions1.counts);
  check(mentions1.mentions.some(m => m.kind === "review" && m.sentiment === "neg") && mentions1.mentions.some(m => m.kind === "news" && m.title.includes("Nord Éclair")), "Avis 1 étoile négatif et article de presse dans le fil", mentions1.mentions.map(m => [m.kind, m.title, m.sentiment]));
  check(mentions1.mentions.some(m => m.kind === "serp" && m.sentiment === "neg" && m.url.includes("arnaque")), "Résultat SERP négatif repéré (« arnaque »)");

  // ── Reprise après contrôle de sécurité
  const serpBefore = worker.calls.filter(c => c.task === "serp").length, pjBefore = worker.calls.filter(c => c.source === "pagesjaunes").length;
  const resumed = await request("POST", `/ereputation/watch/runs/${done1.id}/resume`, {}, token);
  check(resumed.status === 200 && resumed.body.status === "queued", "Reprise de la veille en attente", resumed.body);
  worker.phase = 2;
  const done1b = await waitRun(cid, token);
  check(done1b.id === done1.id && done1b.status === "completed" && done1b.steps.every(s => s.status === "completed"), "Après reprise : toutes les étapes terminées", done1b.steps.map(s => [s.source, s.status]));
  check(worker.calls.filter(c => c.task === "serp").length === serpBefore && worker.calls.filter(c => c.source === "pagesjaunes").length === pjBefore + 1, "Reprise : seule l'étape en attente est rejouée");
  check((await request("POST", `/ereputation/watch/runs/${done1.id}/resume`, {}, otherToken)).status === 404, "Autre agence : reprise refusée");

  // ── Passage 2 : détection des nouveautés
  const r2 = await request("POST", `/ereputation/campaigns/${cid}/watch/run`, { depth: 50 }, token);
  check(r2.status === 202 && r2.body.depth === 50, "Passage 2 lancé en profondeur 50");
  const done2 = await waitRun(cid, token);
  const step = done2.steps.find(s => s.type === "serp" && s.query === '"Acme Lille"');
  check(done2.status === "completed" && step.newItems === 1 && step.dropped === 1 && step.moved === 3, "SERP : 1 nouveau résultat, 1 disparu, 3 déplacés", step);
  const maps2 = done2.steps.find(s => s.source === "google_maps");
  check(maps2.newItems === 1 && maps2.items === 3, "Avis Maps : 1 nouvel avis, pas de doublon", maps2);
  const reviewsCount = (await db.query(`SELECT COUNT(*)::int AS n FROM erep_reviews WHERE campaign_id = $1 AND source = 'google_maps'`, [cid])).rows[0].n;
  check(reviewsCount === 3, "Avis Maps stockés sans doublon (3)", reviewsCount);
  const latest = (await request("GET", `/ereputation/campaigns/${cid}/watch/serp`, undefined, token)).body;
  const exact = latest.filter(r => r.query === '"Acme Lille"');
  check(exact.find(r => r.url.includes("r6")).is_new === true && exact.find(r => r.url.includes("r1")).previous_position === 1 && exact.find(r => r.url.includes("r1")).position === 2,
    "Relevé SERP : nouveau résultat signalé et position précédente fournie", exact);
  const mentions2 = (await request("GET", `/ereputation/campaigns/${cid}/mentions?status=new`, undefined, token)).body;
  const fresh = mentions2.mentions.filter(m => !m.baseline);
  check(fresh.some(m => m.url === "https://r6.example/nouveau") && fresh.some(m => m.kind === "review" && /Retard/.test(m.excerpt)) && fresh.some(m => m.kind === "news" && /récompensée/.test(m.title)),
    "Fil : nouveautés SERP, avis et presse distinguées de la référence", fresh.map(m => [m.kind, m.title]));
  check(mentions2.counts.newSinceBaseline === fresh.length, "Compteur des nouveautés depuis la référence", mentions2.counts);
  const reviewsApi = (await request("GET", `/ereputation/campaigns/${cid}/reviews`, undefined, token)).body;
  check(reviewsApi.stats.length === 2 && reviewsApi.reviews.length === 4, "Synthèse des avis : Maps et PagesJaunes", reviewsApi.stats);
  const sentimentLogs = (await db.query(`SELECT COUNT(*)::int AS n FROM erep_sentiment_logs WHERE campaign_id = $1`, [cid])).rows[0].n;
  check(sentimentLogs >= 7, "Avis et articles alimentent la composante mentions du score", sentimentLogs);
  const dash = (await request("GET", `/ereputation/campaigns/${cid}/dashboard`, undefined, token)).body;
  check(dash.reputationScore !== null && dash.scoreBreakdown.serp !== null && dash.scoreBreakdown.sentiment !== null, "Score calculé à partir des mesures de veille", dash.scoreBreakdown);

  // ── Qualification
  const target = fresh[0];
  const q = await request("PATCH", `/ereputation/mentions/${target.id}`, { status: "qualified" }, token);
  check(q.status === 200 && q.body.status === "qualified", "Mention qualifiée");
  check((await request("PATCH", `/ereputation/mentions/${target.id}`, { status: "ignored" }, otherToken)).status === 404, "Autre agence : qualification refusée");
  check((await request("PATCH", `/ereputation/mentions/${target.id}`, { status: "supprimée" }, token)).status === 400, "Statut de mention inconnu refusé");

  // ── Relevé vide réussi, nombre d'avis illisible, captcha sans mesure fictive
  worker.phase = 3; worker.serpMode = "empty";
  await request("POST", `/ereputation/campaigns/${cid}/watch/run`, {}, token);
  const done3 = await waitRun(cid, token);
  const empty = done3.steps.find(s => s.type === "serp" && s.query === '"Acme Lille"');
  check(done3.status === "completed" && empty.items === 0 && empty.dropped === 5, "Relevé vide réussi : enregistré, les 5 résultats précédents comptés disparus", empty);
  const latestEmpty = (await request("GET", `/ereputation/campaigns/${cid}/watch/serp`, undefined, token)).body.filter(r => r.query === '"Acme Lille"');
  check(latestEmpty.length === 1 && latestEmpty[0].url === null && latestEmpty[0].result_count === 0, "Dernier relevé affiché : vide, pas l'ancien", latestEmpty);
  const statsNull = (await request("GET", `/ereputation/campaigns/${cid}/reviews`, undefined, token)).body.stats.find(x => x.source === "google_maps");
  check(statsNull.rating === 4.2 && statsNull.review_count === null, "Nombre d'avis illisible conservé « inconnu » (pas 0)", statsNull);
  worker.serpMode = "blocked";
  const serpCallsBlocked = worker.calls.filter(c => c.task === "serp").length;
  const trackingBefore = (await db.query(`SELECT COUNT(*)::int AS n FROM erep_serp_tracking WHERE campaign_id = $1`, [cid])).rows[0].n;
  const scoreBefore = (await request("GET", `/ereputation/campaigns/${cid}/dashboard`, undefined, token)).body.scoreBreakdown.serp;
  await request("POST", `/ereputation/campaigns/${cid}/watch/run`, {}, token);
  const blocked = await waitRun(cid, token);
  const trackingAfter = (await db.query(`SELECT COUNT(*)::int AS n FROM erep_serp_tracking WHERE campaign_id = $1`, [cid])).rows[0].n;
  const collections = (await db.query(`SELECT COUNT(*)::int AS n FROM erep_serp_collections WHERE run_id = $1`, [blocked.id])).rows[0].n;
  const scoreAfter = (await request("GET", `/ereputation/campaigns/${cid}/dashboard`, undefined, token)).body.scoreBreakdown.serp;
  check(blocked.status === "awaiting_user" && trackingAfter === trackingBefore && collections === 0 && scoreAfter === scoreBefore,
    "Captcha / consentement : aucune mesure SERP ni position fictive, score inchangé", { status: blocked.status, trackingBefore, trackingAfter, collections, scoreBefore, scoreAfter });
  const blockedSerp = blocked.steps.filter(x => x.type === "serp");
  check(blockedSerp.length > 1 && worker.calls.filter(c => c.task === "serp").length === serpCallsBlocked + 1 && blockedSerp.every(x => x.status === "awaiting_user"),
    "Consentement : une seule requête Google tentée, les suivantes attendent la vérification", { calls: worker.calls.filter(c => c.task === "serp").length - serpCallsBlocked, steps: blockedSerp });
  check((await request("POST", `/ereputation/watch/runs/${blocked.id}/cancel`, {}, token)).status === 200, "Veille en attente annulée");

  // ── Source injoignable (net::ERR_FAILED) : un seul essai par passage, message explicite
  worker.serpMode = "network";
  const serpCallsNetwork = worker.calls.filter(c => c.task === "serp").length;
  await request("POST", `/ereputation/campaigns/${cid}/watch/run`, {}, token);
  const unreachable = await waitRun(cid, token);
  const netSerp = unreachable.steps.filter(x => x.type === "serp");
  check(worker.calls.filter(c => c.task === "serp").length === serpCallsNetwork + 1 && netSerp.every(x => x.status === "failed")
    && /www\.google\.com.*ERR_FAILED/.test(netSerp[0].message) && netSerp.slice(1).every(x => /^Non tentée : Google était inaccessible/.test(x.message))
    && unreachable.steps.some(x => x.type !== "serp" && x.status === "completed") && unreachable.status === "partial",
    "Réseau : 1 essai Google au lieu d'un par requête, motif lisible, autres sources lues", { calls: worker.calls.filter(c => c.task === "serp").length - serpCallsNetwork, status: unreachable.status, steps: netSerp });
  worker.serpMode = undefined;

  // ── Mode PC : les requêtes Google attendent Chrome sur le poste de l'agence
  const runTs = code => new Promise((resolveRun, rejectRun) => {
    const child = spawn("node", ["--import", "tsx", "--input-type=module", "-e",
      `import {watchService} from './src/lib/plugin-ereputation/WatchService.ts'; import {pool} from '@workspace/db'; console.log(${code}); await pool.end(); process.exit(0);`],
    { cwd: resolve(root, "artifacts/api-server"), env: { ...env, CLOUD_BROWSER_URL: "" }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = ""; child.stdout.on("data", c => { out += c; }); child.stderr.on("data", c => { err += c; });
    child.on("exit", code => code === 0 ? resolveRun(out.trim().split("\n").pop()) : rejectRun(new Error("Script en échec : " + (out + err).slice(-800))));
  });
  check((await request("PUT", `/ereputation/campaigns/${cid}/watch`, { googleMode: "chrome" }, token)).status === 400, "Mode Google inconnu refusé");
  const deviceSaved = await request("PUT", `/ereputation/campaigns/${cid}/watch`, { googleMode: "device" }, token);
  check(deviceSaved.status === 200 && deviceSaved.body.settings.googleMode === "device", "Mode Google « PC » enregistré", deviceSaved.body.settings);
  const serpCallsDevice = worker.calls.filter(c => c.task === "serp").length;
  await request("POST", `/ereputation/campaigns/${cid}/watch/run`, {}, token);
  const onDevice = await waitRun(cid, token);
  const deviceSteps = onDevice.steps.map((x, i) => ({ ...x, index: i })).filter(x => x.type === "serp");
  check(onDevice.status === "awaiting_device" && worker.calls.filter(c => c.task === "serp").length === serpCallsDevice
    && deviceSteps.every(x => x.status === "awaiting_device" && x.deviceSince) && onDevice.steps.some(x => x.type !== "serp" && x.status === "completed")
    && onDevice.stats.awaitingDevice === deviceSteps.length && /attendent le PC/.test(onDevice.message),
    "Mode PC : aucune requête Google depuis le cloud, les autres sources sont lues", { status: onDevice.status, message: onDevice.message, steps: onDevice.steps.map(x => [x.source, x.status]) });
  const tasks = (await request("GET", `/ereputation/watch/device-tasks`, undefined, token)).body.tasks;
  check(tasks.length === deviceSteps.length && tasks[0].runId === onDevice.id && tasks[0].query === deviceSteps[0].query && tasks[0].depth === 20
    && tasks[0].campaignName === "Veille Acme" && Date.parse(tasks[0].expiresAt) - Date.parse(tasks[0].since) === 24 * 3600_000,
    "Liste des requêtes en attente du PC (requête, profondeur, échéance 24 h)", tasks[0]);
  check((await request("GET", `/ereputation/watch/device-tasks`, undefined, otherToken)).body.tasks.length === 0, "Autre agence : aucune requête en attente visible");
  check((await request("GET", `/ereputation/campaigns/${cid}/watch`, undefined, token)).body.deviceTasks === deviceSteps.length, "Vue veille : nombre de requêtes en attente du PC");

  const [d0, d1, d2, ...rest] = deviceSteps;
  const deviceResults = [
    { url: "https://r1.example/a", title: "Acme Lille", snippet: "Acme Lille", position: 1 },
    { url: "javascript:alert(1)", title: "piège", position: 2 },
    { url: "https://user:pass@r9.example/", title: "identifiants", position: 3 },
    { url: "https://r7.example/pc", title: "Lu sur le PC", snippet: "Acme Lille arnaque", position: 4 },
    { url: "https://r8.example/x", title: "Position invalide", position: 0 },
  ];
  const sent = await request("POST", `/ereputation/watch/device-tasks/result`, { runId: onDevice.id, stepIndex: d0.index, query: d0.query, status: "completed", results: deviceResults }, token);
  check(sent.status === 200 && sent.body.step.status === "completed" && sent.body.step.via === "device" && sent.body.step.items === 2,
    "Résultat du PC enregistré, liens dangereux ou mal formés écartés un à un", sent.body);
  const pcSnapshots = (await db.query(`SELECT url FROM erep_serp_snapshots WHERE run_id = $1 AND query = $2 ORDER BY position`, [onDevice.id, d0.query])).rows.map(r => r.url);
  check(pcSnapshots.join() === "https://r1.example/a,https://r7.example/pc", "Relevé du PC stocké comme un relevé cloud", pcSnapshots);
  check((await request("POST", `/ereputation/watch/device-tasks/result`, { runId: onDevice.id, stepIndex: d0.index, query: d0.query, status: "completed", results: [] }, token)).status === 409, "Requête déjà traitée : second envoi refusé (409)");
  check((await request("POST", `/ereputation/watch/device-tasks/result`, { runId: onDevice.id, stepIndex: d1.index, query: "autre requête", status: "completed", results: [] }, token)).status === 404, "Requête ne correspondant pas à l'étape refusée (404)");
  check((await request("POST", `/ereputation/watch/device-tasks/result`, { runId: onDevice.id, stepIndex: d1.index, query: d1.query, status: "completed", results: [] }, otherToken)).status === 404, "Autre agence : envoi refusé");
  check((await request("POST", `/ereputation/watch/device-tasks/result`, { runId: onDevice.id, stepIndex: d1.index, status: "completed" }, token)).status === 400, "Corps incomplet refusé (400)");
  const captcha = await request("POST", `/ereputation/watch/device-tasks/result`, { runId: onDevice.id, stepIndex: d1.index, query: d1.query, status: "awaiting_user" }, token);
  check(captcha.status === 200 && captcha.body.step.status === "awaiting_device" && /vérification sur le PC/.test(captcha.body.step.message), "Contrôle Google non validé sur le PC : la requête reste en attente du PC", captcha.body);
  const failedPc = await request("POST", `/ereputation/watch/device-tasks/result`, { runId: onDevice.id, stepIndex: d2.index, query: d2.query, status: "failed", message: "Aucun résultat organique Google reconnu." }, token);
  check(failedPc.status === 200 && failedPc.body.step.status === "failed" && failedPc.body.runStatus === "awaiting_device", "Échec de lecture sur le PC : étape en échec, passage toujours en attente", failedPc.body);

  // Expiration : une requête en attente depuis plus de 24 h passe en échec.
  await db.query(`UPDATE erep_watch_runs SET steps = jsonb_set(steps, $2::text[], to_jsonb(to_char((NOW() - INTERVAL '25 hours') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))) WHERE id = $1`, [onDevice.id, `{${d1.index},deviceSince}`]);
  check(await runTs("await watchService.expireDeviceTasks()") === "1", "Expiration : 1 requête de plus de 24 h");
  const expiredStep = (await db.query(`SELECT steps->$2::int AS s FROM erep_watch_runs WHERE id = $1`, [onDevice.id, d1.index])).rows[0].s;
  check(expiredStep.status === "failed" && /24 h/.test(expiredStep.message), "Requête expirée : échec avec message clair", expiredStep);
  for (const x of rest) {
    const r = await request("POST", `/ereputation/watch/device-tasks/result`, { runId: onDevice.id, stepIndex: x.index, query: x.query, status: "completed",
      results: [{ url: "https://acme-lille.fr/", title: "Acme", position: 1 }] }, token);
    if (r.status !== 200) throw new Error("Envoi du PC refusé : " + JSON.stringify(r.body));
  }
  const finished = (await request("GET", `/ereputation/campaigns/${cid}/watch/runs`, undefined, token)).body.find(r => r.id === onDevice.id);
  check(finished.status === "partial" && finished.finishedAt && finished.stats.awaitingDevice === 0 && finished.stats.completed >= rest.length + 1,
    "Dernière requête reçue : passage clôturé (bilan recalculé)", { status: finished.status, stats: finished.stats });
  check((await request("GET", `/ereputation/watch/device-tasks`, undefined, token)).body.tasks.length === 0, "Plus aucune requête en attente du PC");

  // Une source cloud attend une vérification (PagesJaunes) pendant que Google attend le PC.
  worker.phase = 1;
  await request("POST", `/ereputation/campaigns/${cid}/watch/run`, {}, token);
  const mixed = await waitRun(cid, token);
  const mixedSerp = mixed.steps.map((x, i) => ({ ...x, index: i })).filter(x => x.type === "serp");
  check(mixed.status === "awaiting_user" && mixedSerp.every(x => x.status === "awaiting_device"), "Vérification cloud et requêtes du PC en attente en même temps", mixed.steps.map(x => [x.source, x.status]));
  // 12 envois simultanés de la même requête (pool de 10 connexions) : un seul accepté, l'API reste disponible.
  const burst = await Promise.all(Array.from({ length: 12 }, () => request("POST", `/ereputation/watch/device-tasks/result`,
    { runId: mixed.id, stepIndex: mixedSerp[0].index, query: mixedSerp[0].query, status: "completed", results: [{ url: "https://r1.example/a", title: "Acme", position: 1 }] }, token)));
  check(burst.filter(r => r.status === 200).length === 1 && burst.filter(r => r.status === 409).length === 11, "Envois simultanés : un seul enregistré, les autres refusés (409), aucun blocage du pool", burst.map(r => r.status));
  for (const x of mixedSerp.slice(1)) await request("POST", `/ereputation/watch/device-tasks/result`, { runId: mixed.id, stepIndex: x.index, query: x.query, status: "completed", results: [] }, token);
  const mixedAfter = (await request("GET", `/ereputation/campaigns/${cid}/watch/runs`, undefined, token)).body.find(r => r.id === mixed.id);
  check(mixedAfter.status === "awaiting_user" && mixedAfter.stats.awaitingDevice === 0 && mixedAfter.stats.completed === mixed.stats.completed + mixedSerp.length,
    "Résultats du PC pris en compte dans le bilan malgré la vérification cloud en attente", mixedAfter.stats);
  check((await request("POST", `/ereputation/watch/runs/${mixed.id}/cancel`, {}, token)).status === 200, "Passage mixte annulé");
  worker.phase = 3;

  // Une nouvelle veille remplace les requêtes encore en attente de la précédente.
  await request("POST", `/ereputation/campaigns/${cid}/watch/run`, {}, token);
  const older = await waitRun(cid, token);
  await request("POST", `/ereputation/campaigns/${cid}/watch/run`, {}, token);
  const newer = await waitRun(cid, token, s => s === "awaiting_device");
  const olderAfter = (await request("GET", `/ereputation/campaigns/${cid}/watch/runs`, undefined, token)).body.find(r => r.id === older.id);
  check(newer.id !== older.id && olderAfter.steps.filter(x => x.type === "serp").every(x => x.status === "skipped" && /plus récente/.test(x.message)) && olderAfter.status === "completed",
    "Nouvelle veille : les requêtes en attente de la précédente sont remplacées", { older: olderAfter.status, steps: olderAfter.steps.map(x => [x.source, x.status]) });
  check((await request("GET", `/ereputation/watch/device-tasks`, undefined, token)).body.tasks.every(t => t.runId === newer.id), "Seules les requêtes de la dernière veille restent à exécuter");
  check((await request("POST", `/ereputation/watch/runs/${newer.id}/cancel`, {}, token)).status === 200, "Veille en attente du PC annulable");
  check((await request("GET", `/ereputation/watch/device-tasks`, undefined, token)).body.tasks.length === 0, "Veille annulée : plus de requête proposée au PC");
  await request("PUT", `/ereputation/campaigns/${cid}/watch`, { googleMode: "cloud" }, token);

  // ── La prospection a la priorité sur le navigateur partagé
  const profile = (await db.query(`SELECT id FROM cloud_browser_profiles WHERE tenant_id = $1 AND source = 'google_search'`, [me.tenantId])).rows[0].id;
  const job = (await db.query(`INSERT INTO cloud_browser_jobs (tenant_id, created_by, profile_id, query, status) VALUES ($1,$2,$3,'plombier lille','running') RETURNING id`, [me.tenantId, me.userId, profile])).rows[0].id;
  const before = worker.calls.length;
  await request("POST", `/ereputation/campaigns/${cid}/watch/run`, {}, token);
  await delay(1500);
  const waiting = (await request("GET", `/ereputation/campaigns/${cid}/watch/runs`, undefined, token)).body[0];
  check(waiting.status === "queued" && /prospection/.test(waiting.message) && worker.calls.length === before && new Date(waiting.notBefore) > new Date(),
    "Prospection en cours : la veille attend sans appeler le navigateur", waiting);
  const cancelled = await request("POST", `/ereputation/watch/runs/${waiting.id}/cancel`, {}, token);
  check(cancelled.status === 200 && cancelled.body.status === "cancelled", "Veille en file annulée");
  await db.query(`DELETE FROM cloud_browser_jobs WHERE id = $1`, [job]);

  // ── Planificateur : veille due mise en file avec la profondeur hebdomadaire le dimanche
  await db.query(`UPDATE erep_watch_settings SET next_run_at = NOW() - INTERVAL '1 minute', next_weekly_at = NOW() - INTERVAL '1 minute' WHERE campaign_id = $1`, [cid]);
  await new Promise((resolveRun, rejectRun) => {
    const child = spawn("node", ["--import", "tsx", "--input-type=module", "-e",
      "import {watchService} from './src/lib/plugin-ereputation/WatchService.ts'; import {pool} from '@workspace/db'; console.log(await watchService.scheduleDue()); await pool.end(); process.exit(0);"],
    { cwd: resolve(root, "artifacts/api-server"), env: { ...env, CLOUD_BROWSER_URL: "" }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = ""; child.stdout.on("data", c => { out += c; }); child.stderr.on("data", c => { err += c; });
    child.on("exit", code => code === 0 && out.trim().endsWith("1") ? resolveRun() : rejectRun(new Error("Planificateur en échec : " + (out + err).slice(-800))));
  });
  const scheduled = (await db.query(`SELECT kind, depth, status FROM erep_watch_runs WHERE campaign_id = $1 ORDER BY created_at DESC LIMIT 1`, [cid])).rows[0];
  const next = (await db.query(`SELECT next_run_at > NOW() AS future, next_weekly_at > NOW() AS weekly_future FROM erep_watch_settings WHERE campaign_id = $1`, [cid])).rows[0];
  check(scheduled.kind === "weekly" && scheduled.depth === 50 && scheduled.status === "queued" && next.future && next.weekly_future, "Planificateur : veille hebdomadaire top 50 mise en file, prochains créneaux recalculés", { scheduled, next });
  await db.query(`UPDATE erep_watch_runs SET status = 'cancelled' WHERE campaign_id = $1 AND status = 'queued'`, [cid]);

  // ── Campagne en pause : pas de veille
  await request("POST", `/ereputation/campaigns/${cid}/status`, { status: "paused" }, token);
  check((await request("POST", `/ereputation/campaigns/${cid}/watch/run`, {}, token)).status === 409, "Campagne en pause : veille refusée");

  // ── Personne physique : requêtes du catalogue personnes
  const person = (await request("POST", "/ereputation/campaigns", { name: "Veille Albert", targetType: "B2C", targetName: "Albert Ducamps", subjectRole: "Dirigeant",
    mandateReference: "M-1", mandateSignatory: "Albert Ducamps", mandateSignedAt: isoDay(0), retentionUntil: isoDay(300) }, token)).body;
  const personQueries = (await request("GET", `/ereputation/campaigns/${person.id}/watch`, undefined, token)).body.queries;
  check(personQueries.includes('"Albert Ducamps" Dirigeant') && personQueries.some(q => q.includes("site:linkedin.com")) && personQueries.some(q => q.includes("site:societe.com"))
    && !personQueries.some(q => q.includes("trustpilot")), "Personne : requêtes réseaux sociaux et annuaires de dirigeants", personQueries);

  // ── Suppression : toute la veille part avec la campagne
  const removed = await request("DELETE", `/ereputation/campaigns/${cid}`, undefined, token);
  check(removed.status === 200, "Campagne supprimée");
  const left = (await db.query(`SELECT (SELECT COUNT(*) FROM erep_mentions WHERE campaign_id = $1) + (SELECT COUNT(*) FROM erep_reviews WHERE campaign_id = $1)
    + (SELECT COUNT(*) FROM erep_serp_snapshots WHERE campaign_id = $1) + (SELECT COUNT(*) FROM erep_serp_collections WHERE campaign_id = $1) + (SELECT COUNT(*) FROM erep_watch_runs WHERE campaign_id = $1)
    + (SELECT COUNT(*) FROM erep_watch_settings WHERE campaign_id = $1) AS n`, [cid])).rows[0].n;
  check(Number(left) === 0, "Suppression : réglages, passages, relevés, avis et mentions effacés", left);
  const history = (await request("GET", `/ereputation/campaigns/${cid}/history`, undefined, token)).body;
  check(history[0].changes.deletedData.before.watchMentions > 0, "Historique : volume de mentions supprimées tracé", history[0].changes.deletedData);

  console.log(`\n${passed} contrôles de veille e-réputation réussis.`);
} catch (error) {
  console.error(`\n✗ ${error.message}`);
  if (apiLog) console.error("\nJournal API (fin) :\n" + apiLog.split("\n").filter(l => /"level":(40|50)|Error/.test(l)).slice(-15).join("\n"));
  process.exitCode = 1;
} finally {
  api?.kill("SIGTERM");
  fakeWorker.close();
  await delay(500);
  await db.end().catch(() => undefined);
  await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`).catch(() => undefined);
  await admin.end();
}
