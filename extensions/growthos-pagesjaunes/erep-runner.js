/* E-réputation (agent 3) — requêtes Google de la veille exécutées dans le Chrome de l'agence.
   Depuis le navigateur cloud (IP de datacenter), Google demande un contrôle que personne
   ne peut valider. Ici, la recherche s'ouvre dans un onglet en arrière-plan du Chrome de
   l'utilisateur ; un contrôle Google éventuel est mis au premier plan pour qu'il le
   traite lui-même (rien n'est contourné, cliqué ni rempli par l'extension).
   L'extension ne détient aucun jeton GrowthOS : la page GrowthOS ouverte lit les
   requêtes en attente sur l'API, les confie ici (erep-begin), récupère les résultats
   (erep-get), les envoie à l'API puis les acquitte (erep-ack). Les résultats restent
   dans chrome.storage jusqu'à cet acquittement. */
const EREP_KEY = "growthos_erep_run_v1";
const EREP_ALARM = "growthos-erep-queue";
// Réglages (modifiables par les tests) : espacement entre requêtes, attente d'un contrôle.
const EREP_GAP = { min: 20000, max: 40000 };
const EREP_LIMITS = { challengeMs: 10 * 60 * 1000, expiryMs: 24 * 60 * 60 * 1000, pagePauseMs: [1500, 3000], tasks: 50 };
const EREP_ORIGINS = ["https://www.google.com/*", "https://google.com/*", "https://www.google.fr/*", "https://google.fr/*"];
const EREP_HOSTS = new Set(["www.google.com", "google.com", "www.google.fr", "google.fr"]);
const EREP_WEB_ACTIONS = ["erep-begin", "erep-get", "erep-ack", "erep-cancel", "erep-show"];
let erepWorking = false;

const erepGet = async () => (await chrome.storage.local.get(EREP_KEY))[EREP_KEY] || null;
const erepSave = (run) => withStorageWrite(async () => {
  const previous = await erepGet();
  // Une série remplacée ou arrêtée entre-temps n'est jamais réécrite par un ancien passage.
  if (previous && previous.batchId !== run.batchId) return;
  if (previous?.status === "cancelled") run.status = "cancelled";
  if (previous) for (const t of run.tasks) {
    const old = previous.tasks.find((v) => v.runId === t.runId && v.stepIndex === t.stepIndex);
    if (old?.acked) { t.acked = true; delete t.outcome; }
  }
  await chrome.storage.local.set({ [EREP_KEY]: run });
});
/** Lecture-modification-écriture atomique de la série courante (acquittement, arrêt…). */
const erepUpdate = (batchId, change) => withStorageWrite(async () => {
  const run = await erepGet();
  if (!run || run.batchId !== batchId) throw Error("Série de requêtes Google introuvable dans ce Chrome.");
  const out = change(run);
  await chrome.storage.local.set({ [EREP_KEY]: run });
  return { run, out };
});
const erepActive = async (batchId) => { const r = await erepGet(); return r?.batchId === batchId && r.status === "running"; };
const erepReplace = (run) => withStorageWrite(() => chrome.storage.local.set({ [EREP_KEY]: run }));

function erepGoogleUrl(value) {
  try {
    const u = new URL(value);
    return u.protocol === "https:" && !u.username && !u.password && !u.port && EREP_HOSTS.has(u.hostname);
  } catch { return false; }
}
const erepSearchUrl = (query) =>
  "https://www.google.com/search?hl=fr&gl=fr&q=" + encodeURIComponent(query);
const erepGap = () => Math.round(EREP_GAP.min + (Math.max(EREP_GAP.min, EREP_GAP.max) - EREP_GAP.min) * Math.random());

/** Attente découpée : chaque appel d'API Chrome prolonge la vie du service worker (MV3). */
async function erepSleepUntil(until, batchId) {
  while (Date.now() < until) {
    await wait(Math.min(5000, Math.max(0, until - Date.now())));
    const run = await erepGet();
    if (run?.batchId !== batchId || run.status !== "running") return false;
  }
  return true;
}

async function erepTab(run) {
  if (run.tabId) {
    try { await chrome.tabs.get(run.tabId); return run.tabId; } catch { delete run.tabId; }
  }
  const tab = await chrome.tabs.create({ url: "about:blank", active: false });
  run.tabId = tab.id;
  return tab.id;
}
async function erepState(tabId) {
  const tab = await chrome.tabs.get(tabId);
  // Page de consentement (consent.google.*) : hors permissions, donc détectée par l'adresse.
  if (/^https:\/\/consent\.(?:google|youtube)\./.test(tab.url || "")) return { url: tab.url, consent: true, challenge: false };
  if (!erepGoogleUrl(tab.url)) return { url: tab.url, foreign: true };
  return (await drInject(tabId, erepPageCheck)) || { url: tab.url };
}
async function erepFocus(tabId) {
  const tab = await chrome.tabs.update(tabId, { active: true });
  try { if (tab?.windowId !== undefined && chrome.windows?.update) await chrome.windows.update(tab.windowId, { focused: true }); }
  catch { /* fenêtre indisponible : l'onglet reste actif */ }
}
const erepNote = (state) => state.challenge
  ? "Google demande une vérification : l'onglet Google est ouvert au premier plan, validez-la puis la lecture reprend."
  : "Google demande votre consentement : l'onglet Google est ouvert au premier plan, répondez puis la lecture reprend.";

/** Lit le top N d'une requête dans l'onglet (pages suivantes comprises). */
async function erepRead(run, task) {
  const tabId = await erepTab(run);
  const results = [];
  let url = task.nextUrl || erepSearchUrl(task.query), pages = 0;
  const maxPages = Math.ceil(task.depth / 10) + 1;
  for (const r of task.partial || []) results.push(r);
  while (url && pages < maxPages && results.length < task.depth) {
    // Arrêt demandé entre deux pages : aucune nouvelle requête Google.
    if (!(await erepActive(run.batchId))) return { stopped: true };
    await chrome.tabs.update(tabId, { url, active: false });
    await waitTab(tabId, 25000);
    await wait(1200);
    pages++;
    if (!(await erepActive(run.batchId))) return { stopped: true };
    const state = await erepState(tabId);
    if (state.challenge || state.consent) {
      // Reprise au même endroit après la vérification faite par l'utilisateur.
      task.partial = results; task.nextUrl = url;
      return { waiting: true, message: erepNote(state) };
    }
    if (state.foreign) return { status: "failed", results, message: "L'onglet Google a été dirigé vers un autre site : relancez la requête depuis GrowthOS." };
    const read = (await drInject(tabId, serpResults)) || [];
    if (!read.length) {
      if (state.empty || results.length) break;
      return { status: "failed", results, message: "Aucun résultat organique Google reconnu sur la page affichée dans Chrome (structure inattendue)." };
    }
    for (const item of read) {
      if (results.length >= task.depth) break;
      if (!results.some((r) => r.url === item.url)) results.push({ ...item, position: results.length + 1 });
    }
    url = state.next && erepGoogleUrl(state.next) && new URL(state.next).pathname === "/search" ? state.next : null;
    if (url) await wait(EREP_LIMITS.pagePauseMs[0] + Math.floor(Math.random() * (EREP_LIMITS.pagePauseMs[1] - EREP_LIMITS.pagePauseMs[0])));
  }
  delete task.partial; delete task.nextUrl;
  return { status: "completed", results: results.slice(0, task.depth), pages };
}

async function erepProcess() {
  if (erepWorking) return;
  erepWorking = true;
  try {
    for (;;) {
      const run = await erepGet();
      if (!run || run.status !== "running") break;
      if (Date.now() - run.createdAt > EREP_LIMITS.expiryMs) { run.status = "expired"; await erepSave(run); break; }
      // La prospection garde la priorité sur Chrome : nouvel essai à la prochaine alarme.
      if (busy) break;
      const waiting = run.tasks.find((t) => t.state === "awaiting_user");
      if (waiting) {
        let state = {};
        try { state = run.tabId ? await erepState(run.tabId) : { closed: true }; } catch { state = { closed: true }; }
        if (!state.closed && (state.challenge || state.consent) && Date.now() - waiting.challengeSince < EREP_LIMITS.challengeMs) break;
        if (state.closed || state.challenge || state.consent) {
          Object.assign(waiting, { state: "ready", acked: false, outcome: { status: "awaiting_user", results: [],
            message: state.closed ? "Onglet Google fermé avant la fin de la vérification : relancez depuis GrowthOS."
              : "Vérification Google non effectuée dans les 10 minutes : relancez depuis GrowthOS." } });
          delete waiting.partial; delete waiting.nextUrl;
        } else waiting.state = "pending"; // Vérification faite : la lecture reprend.
        await erepSave(run);
        continue;
      }
      const task = run.tasks.find((t) => t.state === "pending" || t.state === "reading");
      if (!task) {
        run.status = "finished";
        await erepSave(run);
        await chrome.alarms.clear?.(EREP_ALARM);
        break;
      }
      if (run.nextAt && Date.now() < run.nextAt && !(await erepSleepUntil(run.nextAt, run.batchId))) break;
      if (!(await chrome.permissions.contains({ origins: EREP_ORIGINS }))) {
        run.status = "permission_required";
        await erepSave(run);
        break;
      }
      const fresh = await erepGet();
      if (fresh?.batchId !== run.batchId || fresh.status !== "running" || busy) break;
      const current = fresh.tasks.find((t) => t.runId === task.runId && t.stepIndex === task.stepIndex);
      current.state = "reading";
      await erepSave(fresh);
      let outcome;
      busy = true;
      try { outcome = await erepRead(fresh, current); }
      catch (error) {
        let open = true;
        try { if (fresh.tabId) await chrome.tabs.get(fresh.tabId); else open = false; } catch { open = false; }
        outcome = { status: "failed", results: [], message: open ? "Lecture Google interrompue dans Chrome : relancez depuis GrowthOS." : "Onglet Google fermé pendant la lecture : relancez depuis GrowthOS." };
        if (!open) delete fresh.tabId;
      } finally { busy = false; }
      const latest = await erepGet();
      if (outcome.stopped || latest?.batchId !== fresh.batchId || latest.status !== "running") break;
      const entry = latest.tasks.find((t) => t.runId === task.runId && t.stepIndex === task.stepIndex);
      latest.tabId = fresh.tabId;
      if (outcome.waiting) {
        Object.assign(entry, { state: "awaiting_user", challengeSince: Date.now(), note: outcome.message, partial: current.partial, nextUrl: current.nextUrl });
        await erepSave(latest);
        if (latest.tabId) await erepFocus(latest.tabId).catch(() => {});
        break;
      }
      Object.assign(entry, { state: "ready", acked: false, outcome: { ...outcome, readAt: Date.now() } });
      delete entry.partial; delete entry.nextUrl; delete entry.note;
      latest.nextAt = Date.now() + erepGap();
      await erepSave(latest);
    }
  } finally { erepWorking = false; }
}

function erepValidTasks(tasks) {
  return Array.isArray(tasks) && tasks.length > 0 && tasks.length <= EREP_LIMITS.tasks && tasks.every((t) =>
    UUID.test(t?.runId || "") && Number.isInteger(t.stepIndex) && t.stepIndex >= 0 && t.stepIndex <= 500 &&
    typeof t.query === "string" && t.query.trim() && t.query.length <= 400 &&
    Number.isInteger(t.depth) && t.depth >= 10 && t.depth <= 100) &&
    new Set(tasks.map((t) => t.runId + ":" + t.stepIndex)).size === tasks.length;
}
const erepPublic = (run) => run && {
  batchId: run.batchId, status: run.status, createdAt: run.createdAt, nextAt: run.nextAt || null,
  tasks: run.tasks.map((t) => ({ runId: t.runId, stepIndex: t.stepIndex, query: t.query, depth: t.depth, state: t.state,
    acked: !!t.acked, note: t.note || null, outcome: t.acked ? null : t.outcome || null })),
};
const erepOpenPage = () => chrome.tabs.create({ url: chrome.runtime.getURL("erep.html"), active: true });
async function erepStart(run) {
  run.status = "running";
  await erepSave(run);
  await chrome.alarms.create(EREP_ALARM, { periodInMinutes: 0.5 });
  void erepProcess();
}

async function erepAction(action, payload = {}) {
  if (action === "erep-get") {
    const run = await erepGet();
    if (run?.status === "running") void erepProcess();
    return { ok: true, erepRun: erepPublic(run) };
  }
  if (action === "erep-begin") {
    if (!UUID.test(payload.batchId || "") || !erepValidTasks(payload.tasks)) throw Error("Série de requêtes Google invalide.");
    const old = await erepGet();
    if (old?.batchId === payload.batchId) return { ok: true, erepRun: erepPublic(old) };
    if (old && ["running", "permission_required"].includes(old.status)) throw Error("Une série de requêtes Google est déjà en cours dans ce Chrome.");
    if (old?.tasks.some((t) => t.state === "ready" && !t.acked)) throw Error("Synchronisez d'abord les résultats Google précédents dans GrowthOS.");
    const run = {
      batchId: payload.batchId, createdAt: Date.now(), status: "permission_required", nextAt: 0,
      ...(old?.tabId ? { tabId: old.tabId } : {}),
      tasks: payload.tasks.map((t) => ({ runId: t.runId, stepIndex: t.stepIndex, query: t.query.trim(), depth: t.depth, state: "pending", acked: false })),
    };
    await erepReplace(run);
    // Autorisation google.com demandée une seule fois, depuis la page de l'extension (geste utilisateur).
    if (await chrome.permissions.contains({ origins: EREP_ORIGINS })) await erepStart(run);
    else await erepOpenPage();
    return { ok: true, erepRun: erepPublic(await erepGet()) };
  }
  if (action === "erep-ack") {
    // Seule la tâche acquittée change, sur la version la plus récente de la série.
    const { run } = await erepUpdate(payload.batchId, (current) => {
      const task = current.tasks.find((t) => t.runId === payload.runId && t.stepIndex === payload.stepIndex);
      if (!task || task.state !== "ready") throw Error("Résultat Google non disponible.");
      task.acked = true;
      delete task.outcome;
    });
    return { ok: true, erepRun: erepPublic(run) };
  }
  if (action === "erep-cancel") {
    const { run } = await erepUpdate(payload.batchId, (current) => { current.status = "cancelled"; });
    await chrome.alarms.clear?.(EREP_ALARM);
    return { ok: true, erepRun: erepPublic(run) };
  }
  const run = await erepGet();
  if (!run || run.batchId !== payload.batchId) throw Error("Série de requêtes Google introuvable dans ce Chrome.");
  if (action === "erep-show") { await erepOpenPage(); return { ok: true, erepRun: erepPublic(run) }; }
  if (action === "erep-authorized") {
    if (run.status !== "permission_required") return { ok: true, erepRun: erepPublic(run) };
    if (!(await chrome.permissions.contains({ origins: EREP_ORIGINS }))) throw Error("Autorisez Google pour démarrer.");
    await erepStart(run);
    return { ok: true, erepRun: erepPublic(await erepGet()) };
  }
  if (action === "erep-denied") {
    const { run: updated } = await erepUpdate(payload.batchId, (current) => {
      for (const t of current.tasks.filter((t) => t.state === "pending"))
        Object.assign(t, { state: "ready", acked: false, outcome: { status: "awaiting_user", results: [], message: "Autorisation Google refusée dans Chrome." } });
      current.status = "finished";
    });
    return { ok: true, erepRun: erepPublic(updated) };
  }
  if (action === "erep-focus") {
    if (!run.tabId) throw Error("Aucun onglet Google ouvert.");
    await erepFocus(run.tabId);
    return { ok: true };
  }
  throw Error("Action de veille inconnue.");
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (!String(message?.action || "").startsWith("erep-")) return false;
  const own = sender.url?.startsWith(chrome.runtime.getURL(""));
  let origin = "";
  try { origin = new URL(sender.url).origin; } catch { /* origine inconnue */ }
  if (!own && (origin !== "https://agile.le-publicitaire.fr" || !EREP_WEB_ACTIONS.includes(message.action))) {
    reply({ ok: false, error: "Origine non autorisée" });
    return false;
  }
  erepAction(message.action, message.payload || {})
    .then(reply)
    .catch((e) => reply({ ok: false, error: String(e?.message || e) }));
  return true;
});
chrome.alarms.onAlarm.addListener((alarm) => { if (alarm.name === EREP_ALARM) void erepProcess(); });
chrome.runtime.onStartup?.addListener(() => void erepProcess());
