/**
 * Relais vers l'extension GrowthOS (0.13.0+) pour la veille Google exécutée dans ce Chrome.
 * Même canal postMessage que le connecteur de prospection (bridge.js), actions erep-* seulement.
 * L'extension ne reçoit aucun jeton GrowthOS : cette page lit les requêtes en attente sur l'API,
 * les confie à l'extension, récupère les résultats lus, les envoie à l'API puis les acquitte.
 */
const CHANNEL = 'growthos-pagesjaunes-device-v1';

export type ErepOutcome = {
  status: 'completed' | 'awaiting_user' | 'failed';
  results: { url: string; title?: string; snippet?: string; position: number }[];
  message?: string | null; pages?: number;
};
export type ErepTask = {
  runId: string; stepIndex: number; query: string; depth: number;
  state: 'pending' | 'reading' | 'awaiting_user' | 'ready'; acked: boolean; note: string | null; outcome: ErepOutcome | null;
};
export type ErepRun = { batchId: string; status: 'permission_required' | 'running' | 'finished' | 'cancelled' | 'expired'; createdAt: number; nextAt: number | null; tasks: ErepTask[] };
export type ErepAction = 'erep-begin' | 'erep-get' | 'erep-ack' | 'erep-cancel' | 'erep-show';

export function erepCommand(action: ErepAction, payload?: object, timeoutMs = 6000): Promise<{ erepRun: ErepRun | null; version?: string }> {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined') { reject(new Error('Navigateur requis')); return; }
    if (/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)) { reject(new Error('Disponible sur ordinateur, dans Chrome avec l’extension GrowthOS.')); return; }
    const requestId = crypto.randomUUID();
    const timer = window.setTimeout(() => {
      window.removeEventListener('message', listener);
      reject(new Error('Extension GrowthOS non détectée : installez la version 0.13.0 ou plus récente, puis actualisez la page.'));
    }, timeoutMs);
    function listener(event: MessageEvent) {
      if (event.source !== window || event.origin !== window.location.origin) return;
      const m = event.data;
      if (!m || m.channel !== CHANNEL || m.direction !== 'from-extension' || m.requestId !== requestId) return;
      window.clearTimeout(timer);
      window.removeEventListener('message', listener);
      if (!m.ok) { reject(new Error(m.error || 'Extension indisponible')); return; }
      resolve({ erepRun: m.erepRun ?? null, version: m.version });
    }
    window.addEventListener('message', listener);
    window.postMessage({ channel: CHANNEL, direction: 'to-extension', requestId, action, payload }, window.location.origin);
  });
}
