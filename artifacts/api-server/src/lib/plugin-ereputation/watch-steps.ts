/**
 * E-réputation — limitation des essais d'une veille (correctif du 28/11/2026).
 *
 * Une veille enchaîne plusieurs étapes navigateur sur la même source (une requête
 * Google par mot-clé, etc.). Quand la source est injoignable (erreur réseau,
 * moteur Chromium en échec) ou demande une vérification humaine (consentement,
 * contrôle de sécurité), rejouer immédiatement les étapes suivantes ne fait que
 * répéter la même erreur et solliciter inutilement la source.
 *
 * Règle : après un échec technique (HTTP ≥ 500 du worker) ou une attente humaine,
 * les étapes navigateur restantes de la même source ne sont pas tentées dans ce
 * passage. Elles prennent le même statut (« failed » ou « awaiting_user ») avec un
 * message explicite, afin que « Reprendre » les relance toutes ensemble.
 * Aucun contrôle de sécurité n'est contourné.
 */
export type DeferrableStep = {
  type: string; source: string; status: string; message?: string | null; finishedAt?: string;
};

export const BROWSER_STEP_TYPES = new Set(["serp", "reviews"]);

/** Vrai si l'erreur rend la source inutilisable pour le reste du passage. */
export function sourceUnavailable(error: unknown): boolean {
  const status = (error as { status?: unknown })?.status;
  return typeof status === "number" && status >= 500;
}

/**
 * Reporte les étapes navigateur en attente de la même source.
 * Renvoie le nombre d'étapes reportées (aucun appel navigateur pour elles).
 */
export function deferSameSource(steps: DeferrableStep[], failed: DeferrableStep, label: string, now = new Date()): number {
  if (!BROWSER_STEP_TYPES.has(failed.type) || !["failed", "awaiting_user"].includes(failed.status)) return 0;
  const reason = String(failed.message || "").slice(0, 200);
  const message = failed.status === "awaiting_user"
    ? `Non tentée : ${label} attend la vérification demandée à l’étape précédente. Elle sera relancée avec « Reprendre ».`
    : `Non tentée : ${label} était inaccessible à l’étape précédente${reason ? ` (${reason})` : ""}. Elle sera relancée avec « Reprendre » ou à la prochaine veille.`;
  let count = 0;
  for (const step of steps) {
    if (step === failed || step.status !== "pending" || step.source !== failed.source || !BROWSER_STEP_TYPES.has(step.type)) continue;
    step.status = failed.status;
    step.message = message.slice(0, 300);
    step.finishedAt = now.toISOString();
    count++;
  }
  return count;
}

/**
 * Délai entre deux requêtes SERP d'un même moteur (correctif du 29/11/2026).
 * Des requêtes rapprochées déclenchent une page intermédiaire (Bing) ou un
 * contrôle de sécurité (Google). Le délai est tiré entre min et max (20 à 40 s par
 * défaut), réglable par EREP_SERP_GAP_MIN_MS / EREP_SERP_GAP_MAX_MS (0 = désactivé).
 */
export function serpGapMs(env: Record<string, string | undefined> = process.env, random: () => number = Math.random): number {
  const read = (v: string | undefined, d: number) => { const n = Number(v); return v !== undefined && v !== "" && Number.isFinite(n) && n >= 0 ? Math.min(n, 300_000) : d; };
  const min = read(env.EREP_SERP_GAP_MIN_MS, 20_000), max = Math.max(min, read(env.EREP_SERP_GAP_MAX_MS, 40_000));
  return Math.round(min + (max - min) * random());
}

/** Temps restant à attendre avant la prochaine requête du moteur, d'après la fin de la précédente. */
export function serpWaitMs(lastFinishedAt: number | undefined, gap: number, now = Date.now()): number {
  if (!lastFinishedAt || gap <= 0) return 0;
  return Math.max(0, lastFinishedAt + gap - now);
}

/**
 * Requêtes Google exécutées par Chrome sur le PC de l'agence (29/11/2026).
 *
 * Depuis le navigateur cloud (IP de datacenter, navigateur sans écran), Google
 * renvoie un contrôle de sécurité que personne ne peut valider. En mode « device »,
 * les étapes SERP Google ne partent pas dans le cloud : elles passent
 * « awaiting_device » et attendent que GrowthOS soit ouvert dans Chrome sur le PC
 * (extension GrowthOS). Le PC renvoie les résultats lus ; un contrôle Google est
 * alors résolu par l'utilisateur lui-même dans son propre navigateur.
 * Une étape non exécutée en 24 h passe « failed » avec un message clair.
 */
export const DEVICE_TTL_MS = 24 * 3600_000;
export const DEVICE_SOURCES = new Set(["google_search"]);

export type SummaryStep = DeferrableStep & {
  items?: number; newItems?: number; dropped?: number; moved?: number; deviceSince?: string; via?: string;
};

/** Vrai si cette étape doit être exécutée par le PC plutôt que par le navigateur cloud. */
export function runsOnDevice(step: { type: string; source: string }, googleMode: string | undefined): boolean {
  return googleMode === "device" && step.type === "serp" && DEVICE_SOURCES.has(step.source);
}

/** Met une étape en attente du PC (sans appel au navigateur cloud). */
export function awaitDevice(step: SummaryStep, now = new Date()): void {
  step.status = "awaiting_device";
  step.message = "En attente du PC : ouvrez GrowthOS dans Chrome (extension GrowthOS) pour exécuter cette requête Google.";
  step.deviceSince = step.deviceSince ?? now.toISOString();
  delete step.finishedAt;
}

/**
 * Le passage en cours garde ses étapes en mémoire ; le PC peut en terminer une entre
 * deux enregistrements. Avant chaque écriture, les étapes « awaiting_device » de la
 * mémoire reprennent la version enregistrée si le PC (ou l'expiration) l'a modifiée.
 */
export function mergeDeviceSteps(memory: SummaryStep[], stored: SummaryStep[] | null | undefined): number {
  if (!Array.isArray(stored)) return 0;
  let merged = 0;
  memory.forEach((step, i) => {
    const saved = stored[i];
    if (step.status !== "awaiting_device" || !saved || saved.type !== step.type || saved.source !== step.source) return;
    // « pending » enregistré = mise en attente pas encore écrite : la mémoire fait foi.
    if (saved.status === "pending" || (saved.status === step.status && saved.message === step.message)) return;
    for (const key of Object.keys(step)) delete (step as Record<string, unknown>)[key];
    Object.assign(step, saved);
    merged++;
  });
  return merged;
}

/** Passe en échec les étapes en attente du PC depuis plus de 24 h. */
export function expireDeviceSteps(steps: SummaryStep[], now = new Date(), ttl = DEVICE_TTL_MS): number {
  let count = 0;
  for (const step of steps) {
    if (step.status !== "awaiting_device") continue;
    const since = Date.parse(step.deviceSince ?? "");
    if (Number.isFinite(since) && now.getTime() - since < ttl) continue;
    step.status = "failed";
    step.message = "Requête Google non exécutée : GrowthOS n'a pas été ouvert dans Chrome sur le PC dans les 24 h. Elle sera reprise à la prochaine veille (ou « Reprendre »).";
    step.finishedAt = now.toISOString();
    count++;
  }
  return count;
}

/** Remplace les étapes encore en attente du PC quand une veille plus récente est lancée. */
export function supersedeDeviceSteps(steps: SummaryStep[], now = new Date()): number {
  let count = 0;
  for (const step of steps) {
    if (step.status !== "awaiting_device") continue;
    step.status = "skipped";
    step.message = "Remplacée par une veille plus récente : la requête Google sera exécutée par celle-ci.";
    step.finishedAt = now.toISOString();
    count++;
  }
  return count;
}

/** Bilan d'un passage : compteurs, statut et message affiché. */
export function summarizeSteps(steps: SummaryStep[], baseline: boolean) {
  const count = (s: string) => steps.filter(x => x.status === s).length;
  const sum = (k: "items" | "newItems" | "dropped" | "moved") => steps.reduce((n, s) => n + (s[k] ?? 0), 0);
  const stats = {
    steps: steps.length, completed: count("completed"), awaitingUser: count("awaiting_user"), awaitingDevice: count("awaiting_device"),
    failed: count("failed"), skipped: count("skipped"),
    items: sum("items"), newItems: sum("newItems"), dropped: sum("dropped"), moved: sum("moved"), baseline,
  };
  const status = stats.awaitingUser ? "awaiting_user" : stats.awaitingDevice ? "awaiting_device"
    : stats.failed && !stats.completed ? "failed" : stats.failed ? "partial"
    : !stats.completed && stats.skipped ? "failed" : "completed";
  const message = status === "awaiting_user" ? "Une source demande une vérification dans le navigateur cloud, puis « Reprendre »."
    : status === "awaiting_device" ? `${stats.awaitingDevice} requête(s) Google attendent le PC : ouvrez GrowthOS dans Chrome pour les exécuter.`
    : status === "failed" ? "Aucune source n'a pu être lue : voir le détail des étapes." : null;
  return { stats, status, message };
}
