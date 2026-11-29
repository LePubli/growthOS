/* Page de l'extension pour la veille Google (agent 3) : autorisation google.com
   (geste utilisateur requis par Chrome), progression et arrêt. */
const el = (id) => document.getElementById(id);
const ORIGINS = ["https://www.google.com/*", "https://google.com/*", "https://www.google.fr/*", "https://google.fr/*"];
let erepRun = null;
async function send(action, payload = {}) {
  const r = await chrome.runtime.sendMessage({ action, payload });
  if (!r?.ok) throw Error(r?.error || "Connecteur indisponible.");
  return r;
}
const STATES = {
  pending: "En attente",
  reading: "Lecture en cours",
  awaiting_user: "Vérification Google à faire dans l'onglet",
  ready: "Lue · en attente d'envoi par GrowthOS",
};
function render(run) {
  erepRun = run;
  if (!run) {
    el("status").textContent = "Aucune requête Google en attente. Lancez-les depuis GrowthOS → Veille.";
    el("authorize").hidden = el("stop").hidden = el("focus").hidden = true;
    return;
  }
  const done = run.tasks.filter((t) => t.state === "ready").length;
  el("status").textContent = ({
    permission_required: "Autorisez la lecture de Google pour démarrer.",
    running: `Lecture en cours : ${done}/${run.tasks.length} requête(s) lue(s).`,
    finished: "Toutes les requêtes ont été lues. GrowthOS envoie les résultats.",
    cancelled: "Série arrêtée.",
    expired: "Série expirée : relancez depuis GrowthOS.",
  })[run.status] || run.status;
  el("authorize").hidden = run.status !== "permission_required";
  el("stop").hidden = !["running", "permission_required"].includes(run.status);
  el("focus").hidden = !run.tasks.some((t) => t.state === "awaiting_user");
  el("tasks").replaceChildren(...run.tasks.map((t) => {
    const card = document.createElement("article"), h = document.createElement("h3"), p = document.createElement("p");
    h.textContent = t.query;
    p.textContent = t.acked ? "Reçue par GrowthOS" : STATES[t.state] || t.state;
    if (t.outcome?.status === "completed") p.textContent += ` · ${t.outcome.results.length} résultat(s)`;
    else if (t.outcome?.message) p.textContent += " · " + t.outcome.message;
    else if (t.note) p.textContent += " · " + t.note;
    card.append(h, p);
    return card;
  }));
}
el("authorize").addEventListener("click", () => {
  if (!erepRun) return;
  // Demande faite pendant le clic, avant tout await (geste utilisateur exigé par Chrome).
  const request = chrome.permissions.request({ origins: ORIGINS });
  el("authorize").disabled = true;
  el("error").textContent = "";
  request
    .then((granted) => granted
      ? send("erep-authorized", { batchId: erepRun.batchId })
      : send("erep-denied", { batchId: erepRun.batchId }).then(() => { throw Error("Autorisation refusée : aucune requête Google ne sera lancée."); }))
    .then((r) => render(r.erepRun))
    .catch((e) => (el("error").textContent = e.message))
    .finally(() => (el("authorize").disabled = false));
});
el("focus").addEventListener("click", () =>
  send("erep-focus", { batchId: erepRun.batchId }).catch((e) => (el("error").textContent = e.message)));
el("stop").addEventListener("click", () =>
  send("erep-cancel", { batchId: erepRun.batchId }).then((r) => render(r.erepRun)).catch((e) => (el("error").textContent = e.message)));
const refresh = () => send("erep-get").then((r) => render(r.erepRun)).catch((e) => (el("error").textContent = e.message));
void refresh();
setInterval(refresh, 2000);
