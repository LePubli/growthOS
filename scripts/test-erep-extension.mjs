// Veille e-réputation — requêtes Google exécutées par l'extension dans le Chrome de l'agence (29/11/2026).
// Lancement : node scripts/test-erep-extension.mjs (aucun accès réseau, Chrome simulé).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { webcrypto } from "node:crypto";

const root = new URL("../extensions/growthos-pagesjaunes/", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
let checks = 0;
const ok = (value, label) => { assert.ok(value, label); checks++; console.log("  ✓ " + label); };

// 1. Lecteur partagé : copie exacte du lecteur du navigateur cloud.
const worker = readFileSync(new URL("../workers/cloud-browser/erep.mjs", import.meta.url), "utf8");
const body = (src, start, end) => src.slice(src.indexOf(start), src.indexOf(end, src.indexOf(start))).trim();
const workerReader = body(worker, "export function serpResults(){", "export function mapsReviews(").replace("export function", "function");
const extReader = body(read("erep-serp.js"), "function serpResults(){", "/* Contrôle de sécurité");
ok(workerReader === extReader, "Lecteur Google de l'extension identique à celui du navigateur cloud (liens /url?q= décodés)");

// 2. Manifeste et pont.
const manifest = JSON.parse(read("manifest.json"));
ok(manifest.version === "0.13.0", "Version 0.13.0");
ok(!manifest.host_permissions.some((h) => /google/.test(h)) && manifest.optional_host_permissions.includes("https://www.google.com/*"),
  "Google reste une permission facultative (aucune permission permanente ajoutée)");
const bridge = read("bridge.js");
ok(["erep-begin", "erep-get", "erep-ack", "erep-cancel", "erep-show"].every((a) => bridge.includes(`'${a}'`)) && !bridge.includes("'erep-authorized'") && /erepRun: response\?\.erepRun/.test(bridge),
  "Pont GrowthOS : actions de veille relayées, autorisation réservée à la page de l'extension");
const workflow = readFileSync(new URL("../.github/workflows/growthos-extension-release.yml", import.meta.url), "utf8");
ok(["erep-serp.js", "erep-runner.js", "erep.html", "erep-ui.js"].every((f) => new RegExp(`zip[\\s\\S]*${f.replace(".", "\\.")}`).test(workflow)) && workflow.includes("test-erep-extension.mjs"),
  "ZIP publié : fichiers de veille inclus et test exécuté");

// 3. Chrome simulé.
const listeners = [], alarms = [], storage = {}, tabs = new Map(), events = [];
let next = 1, granted = false;
const google = { challenge: false, consent: false, empty: false, pages: {}, fail: false };
const copy = (v) => (v === undefined ? undefined : structuredClone(v));
const chrome = {
  runtime: {
    getURL: (p) => "chrome-extension://unit/" + p,
    getManifest: () => ({ version: "0.13.0" }),
    onMessage: { addListener: (f) => listeners.push(f) },
    onStartup: { addListener: () => {} },
  },
  sidePanel: { setPanelBehavior: async () => {} },
  storage: { local: { get: async (k) => ({ [k]: copy(storage[k]) }), set: async (v) => Object.assign(storage, copy(v)) } },
  alarms: { create: async () => {}, clear: async () => {}, onAlarm: { addListener: (f) => alarms.push(f) } },
  permissions: { contains: async ({ origins }) => granted && origins.every((o) => /google\.(com|fr)/.test(o)) },
  windows: { update: async (id, d) => events.push(["window", id, d]) },
  tabs: {
    create: async (d) => { const t = { ...d, id: next++, status: "complete", windowId: 7 }; tabs.set(t.id, t); events.push(["create", t.url, d.active]); return copy(t); },
    get: async (id) => { if (!tabs.has(id)) throw Error("Unknown tab"); return copy(tabs.get(id)); },
    update: async (id, d) => { if (!tabs.has(id)) throw Error("Unknown tab"); Object.assign(tabs.get(id), d); events.push(["update", id, d]); if (d.url && google.onNavigate) await google.onNavigate(d.url); return copy(tabs.get(id)); },
    remove: async (id) => tabs.delete(id),
    query: async () => [],
    onActivated: { addListener: () => {} },
  },
  scripting: {
    executeScript: async (d) => {
      const tab = tabs.get(d.target.tabId);
      const u = new URL(tab.url), start = Number(u.searchParams.get("start") || 0);
      if (d.func?.name === "erepPageCheck") {
        const nextUrl = google.pages[u.searchParams.get("q")]?.[start / 10 + 1] ? `https://www.google.com/search?q=${encodeURIComponent(u.searchParams.get("q"))}&start=${start + 10}` : null;
        return [{ result: { url: tab.url, challenge: google.challenge, consent: google.consent, empty: google.empty, next: nextUrl } }];
      }
      if (d.func?.name === "serpResults") {
        if (google.fail) throw Error("Injection impossible");
        return [{ result: (google.pages[u.searchParams.get("q")]?.[start / 10] || []).map((n) => ({ url: `https://site${n}.example/`, title: `Résultat ${n}`, snippet: "Acme" })) }];
      }
      return [{ result: null }];
    },
  },
};
const context = vm.createContext({ chrome, URL, crypto: webcrypto, Date, console, setTimeout: (f) => setTimeout(f, 0), clearTimeout, AbortController, Promise, structuredClone,
  fetch: async () => { throw Error("Aucun réseau en test"); } });
context.importScripts = (...paths) => { for (const p of paths) vm.runInContext(read(p), context); };
vm.runInContext(read("background.js"), context);
vm.runInContext("EREP_GAP.min = 0; EREP_GAP.max = 0; EREP_LIMITS.pagePauseMs = [0, 1];", context);
const own = { url: "chrome-extension://unit/erep.html" }, web = { url: "https://agile.le-publicitaire.fr/ereputation" };
function send(action, payload = {}, sender = web) {
  return new Promise((resolve, reject) => {
    let answered = false;
    for (const f of listeners) if (f({ action, payload }, sender, (r) => { answered = true; resolve(r); })) answered = true;
    if (!answered) reject(Error("Aucun écouteur pour " + action));
  });
}
const id = (n) => "20000000-0000-4000-8000-" + String(n).padStart(12, "0");
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const batch = (n, tasks) => ({ batchId: id(n), tasks });
const get = async () => (await send("erep-get")).erepRun;
const settle = async (until = (r) => r.status === "finished") => {
  for (let i = 0; i < 400; i++) { const r = await get(); if (until(r)) return r; await new Promise((res) => setTimeout(res, 2)); }
  throw Error("La série ne s'est pas terminée : " + JSON.stringify(await get()).slice(0, 400));
};
const tick = async () => { for (const f of alarms) f({ name: "growthos-erep-queue" }); await new Promise((r) => setTimeout(r, 5)); };

google.pages = { '"Acme Lille"': [range(1, 10), range(11, 25)], '"Acme Lille" avis': [range(30, 33)] };
const tasks = [
  { runId: id(10), stepIndex: 0, query: '"Acme Lille"', depth: 20 },
  { runId: id(10), stepIndex: 1, query: '"Acme Lille" avis', depth: 20 },
];
ok((await send("erep-begin", batch(1, tasks), { url: "https://evil.example/" })).ok === false, "Autre site que GrowthOS : refusé");
ok((await send("erep-begin", batch(1, [{ ...tasks[0], depth: 500 }]))).ok === false && (await send("erep-begin", batch(1, [tasks[0], tasks[0]]))).ok === false
  && (await send("erep-begin", { batchId: "x", tasks })).ok === false, "Série invalide refusée (profondeur, doublon, identifiant)");
const begun = await send("erep-begin", batch(1, tasks));
ok(begun.ok && begun.erepRun.status === "permission_required" && events.some((e) => e[0] === "create" && e[1].endsWith("erep.html") && e[2] === true)
  && ![...tabs.values()].some((t) => /google/.test(t.url)), "Sans autorisation : page de l'extension ouverte, aucun onglet Google");
ok((await send("erep-authorized", { batchId: id(1) }, web)).ok === false, "La page web ne peut pas autoriser à la place de l'utilisateur");
ok((await send("erep-authorized", { batchId: id(1) }, own)).ok === false, "Autorisation Google manquante : rien ne démarre");
granted = true;
ok((await send("erep-authorized", { batchId: id(1) }, own)).erepRun.status === "running", "Autorisation donnée : la série démarre");
let run = await settle();
const [first, second] = run.tasks;
ok(first.outcome.status === "completed" && first.outcome.results.length === 20 && first.outcome.results[19].position === 20 && first.outcome.pages === 2,
  "Top 20 lu sur deux pages, positions 1 à 20");
ok(second.outcome.results.length === 4 && second.outcome.results[0].url === "https://site30.example/", "Requête suivante lue dans le même onglet");
const googleTabs = [...tabs.values()].filter((t) => /google\.com\/search/.test(t.url));
ok(googleTabs.length === 1 && events.filter((e) => e[0] === "update" && e[2].url).every((e) => e[2].active === false), "Un seul onglet Google, toujours en arrière-plan");
ok(vm.runInContext("EREP_GAP.min = 20000; EREP_GAP.max = 40000; const g = [erepGap(), erepGap(), erepGap()]; EREP_GAP.min = 0; EREP_GAP.max = 0; g", context).every((g) => g >= 20000 && g <= 40000),
  "20 à 40 s entre deux requêtes Google");
ok((await send("erep-begin", batch(2, tasks))).ok === false, "Résultats non envoyés à GrowthOS : pas d'écrasement par une nouvelle série");
ok((await send("erep-ack", { batchId: id(1), runId: id(10), stepIndex: 0 })).erepRun.tasks[0].outcome === null, "Accusé GrowthOS : résultat retiré du stockage local");
await send("erep-ack", { batchId: id(1), runId: id(10), stepIndex: 1 });

// 4. Contrôle Google : onglet au premier plan, reprise après validation par l'utilisateur.
google.pages['"Acme"'] = [range(40, 45)];
google.challenge = true;
await send("erep-begin", batch(3, [{ runId: id(11), stepIndex: 3, query: '"Acme"', depth: 10 }]));
run = await settle((r) => r.tasks[0].state === "awaiting_user");
ok(/vérification/.test(run.tasks[0].note) && events.some((e) => e[0] === "update" && e[2].active === true) && events.some((e) => e[0] === "window" && e[2].focused),
  "Contrôle Google : lecture suspendue, onglet et fenêtre mis au premier plan pour l'utilisateur");
await tick();
ok((await get()).tasks[0].state === "awaiting_user", "Contrôle toujours affiché : l'extension attend sans rien cliquer");
google.challenge = false;
await tick();
run = await settle();
ok(run.tasks[0].outcome.status === "completed" && run.tasks[0].outcome.results.length === 6, "Contrôle validé par l'utilisateur : la lecture reprend et aboutit");
await send("erep-ack", { batchId: id(3), runId: id(11), stepIndex: 3 });

// 5. Délai de vérification dépassé, page illisible, onglet fermé.
google.consent = true;
vm.runInContext("EREP_LIMITS.challengeMs = 0;", context);
await send("erep-begin", batch(4, [{ runId: id(12), stepIndex: 0, query: '"Acme"', depth: 10 }]));
await settle((r) => r.tasks[0].state === "awaiting_user");
await tick();
run = await settle();
ok(run.tasks[0].outcome.status === "awaiting_user" && /10 minutes/.test(run.tasks[0].outcome.message), "Vérification non faite à temps : renvoyée « à faire » à GrowthOS");
await send("erep-ack", { batchId: id(4), runId: id(12), stepIndex: 0 });
google.consent = false;
google.pages['"Inconnu"'] = [[]];
await send("erep-begin", batch(5, [{ runId: id(13), stepIndex: 0, query: '"Inconnu"', depth: 10 }]));
run = await settle();
ok(run.tasks[0].outcome.status === "failed" && /Aucun résultat organique/.test(run.tasks[0].outcome.message), "Page sans résultat reconnu : échec explicite, pas de relevé vide");
await send("erep-ack", { batchId: id(5), runId: id(13), stepIndex: 0 });
google.empty = true;
await send("erep-begin", batch(6, [{ runId: id(14), stepIndex: 0, query: '"Inconnu"', depth: 10 }]));
run = await settle();
ok(run.tasks[0].outcome.status === "completed" && run.tasks[0].outcome.results.length === 0, "Aucun document trouvé par Google : relevé vide réussi");
await send("erep-ack", { batchId: id(6), runId: id(14), stepIndex: 0 });
google.empty = false;

// 6. Priorité à la prospection, arrêt.
vm.runInContext("busy = true;", context);
await send("erep-begin", batch(7, [{ runId: id(15), stepIndex: 0, query: '"Acme"', depth: 10 }]));
await tick();
ok((await get()).tasks[0].state === "pending", "Collecte de prospection en cours : la veille attend son tour");
const cancelled = await send("erep-cancel", { batchId: id(7) });
vm.runInContext("busy = false;", context);
await tick();
ok(cancelled.erepRun.status === "cancelled" && (await get()).tasks[0].state === "pending", "Série arrêtée : plus aucune lecture");
// Arrêt pendant une requête de plusieurs pages : aucune page suivante demandée à Google.
google.pages['"Long"'] = [range(50, 59), range(60, 69), range(70, 79)];
google.onNavigate = async (url) => { if (url.includes("Long") && !url.includes("start=")) await send("erep-cancel", { batchId: id(9) }); };
await send("erep-begin", batch(9, [{ runId: id(17), stepIndex: 0, query: '"Long"', depth: 30 }]));
await new Promise((r) => setTimeout(r, 20));
google.onNavigate = null;
ok((await get()).status === "cancelled" && !events.some((e) => e[0] === "update" && /Long.*start=/.test(e[2].url || "")) && !vm.runInContext("busy", context),
  "Arrêt pendant la lecture : pages suivantes non demandées, Chrome libéré");
// Acquittement concurrent : seule la tâche acquittée change, sur la dernière version stockée.
ok(/erep-ack[\s\S]{0,200}erepUpdate\(payload\.batchId/.test(read("erep-runner.js")), "Acquittement appliqué sous verrou à la dernière version de la série");
ok((await send("erep-begin", batch(8, [{ runId: id(16), stepIndex: 0, query: '"Acme"', depth: 10 }]))).ok, "Nouvelle série possible après un arrêt");
ok((await send("device-get")).ok === true, "Exécuteur de prospection toujours disponible (écouteurs séparés)");

console.log(`✓ Veille Google sur le PC : ${checks} contrôles (lecteur partagé, autorisation, onglet en arrière-plan, contrôle Google laissé à l'utilisateur)`);
