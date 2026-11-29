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
