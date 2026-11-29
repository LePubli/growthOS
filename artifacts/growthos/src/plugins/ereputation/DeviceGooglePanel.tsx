import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Monitor, Loader2, Play, Square, ExternalLink, AlertTriangle } from 'lucide-react';
import { toast } from 'sonner';
import apiClient from '@/lib/api-client';
import { erepCommand, type ErepRun } from './erep-device';

/**
 * Veille e-réputation — mode Google « mon Chrome » (étape 3, 29/11/2026).
 * Les requêtes Google de la veille attendent ce PC (étape « en attente du PC »).
 * Cette carte les confie à l'extension, suit la lecture et envoie chaque résultat à l'API.
 * Un contrôle Google éventuel est validé par l'utilisateur dans l'onglet mis au premier plan.
 */
export interface DeviceTask { runId: string; stepIndex: number; campaignId: string; query: string; depth: number; since: string; expiresAt: string; message: string | null }

const card = { background: 'var(--card-bg)', borderColor: 'var(--card-border)' } as const;
const btn = 'px-3 py-2 rounded-lg text-sm font-medium inline-flex items-center gap-2';
const fmt = (v: string) => new Date(v).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Paris' });
const apiError = (e: unknown, fallback: string) => (e as { response?: { data?: { error?: string } }; message?: string })?.response?.data?.error || (e as Error)?.message || fallback;
const status = (e: unknown) => (e as { response?: { status?: number } })?.response?.status;

/** Envoie à l'API les résultats lus par l'extension, puis les acquitte (une fois enregistrés ou devenus inutiles). */
export async function syncErepRun(run: ErepRun | null, post: (body: object) => Promise<unknown>, ack: (t: { runId: string; stepIndex: number }) => Promise<unknown>,
  failures: Record<string, number> = {}): Promise<{ sent: number; errors: string[] }> {
  let sent = 0; const errors: string[] = [];
  for (const t of run?.tasks ?? []) {
    if (t.state !== 'ready' || t.acked || !t.outcome) continue;
    const key = `${t.runId}:${t.stepIndex}`;
    try {
      await post({ runId: t.runId, stepIndex: t.stepIndex, query: t.query, status: t.outcome.status, results: t.outcome.results ?? [], message: t.outcome.message ?? null });
      sent++;
    } catch (e) {
      // 404 / 409 : la requête n'attend plus le PC (déjà reçue, expirée, remplacée) ; 400 répété : refus définitif.
      const code = status(e);
      failures[key] = (failures[key] ?? 0) + 1;
      if (!(code === 404 || code === 409 || (code === 400 && failures[key] >= 2))) { errors.push(apiError(e, 'Envoi du résultat impossible')); continue; }
    }
    await ack({ runId: t.runId, stepIndex: t.stepIndex });
  }
  return { sent, errors };
}

export default function DeviceGooglePanel({ campaignId, enabled }: { campaignId: string; enabled: boolean }) {
  const qc = useQueryClient();
  const tasks = useQuery({
    queryKey: ['erep-watch', campaignId, 'device-tasks'], enabled,
    queryFn: async () => ((await apiClient.get('/ereputation/watch/device-tasks', { params: { campaignId } })) as { tasks: DeviceTask[] }).tasks,
    refetchInterval: 30_000,
  });
  const [run, setRun] = useState<ErepRun | null>(null);
  const [extension, setExtension] = useState<'unknown' | 'ok' | 'missing'>('unknown');
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const failures = useRef<Record<string, number>>({});
  const syncing = useRef(false);

  const refresh = useCallback(async () => {
    if (syncing.current) return;
    syncing.current = true;
    try {
      const { erepRun } = await erepCommand('erep-get');
      setExtension('ok');
      setRun(erepRun);
      const { sent, errors } = await syncErepRun(erepRun,
        body => apiClient.post('/ereputation/watch/device-tasks/result', body),
        t => erepCommand('erep-ack', { batchId: erepRun!.batchId, ...t }), failures.current);
      setError(errors[0] ?? null);
      if (sent) for (const key of ['erep-watch', 'erep-score', 'erep-alerts']) qc.invalidateQueries({ queryKey: [key, campaignId] });
    } catch (e) {
      if (/non détectée|ordinateur/.test((e as Error).message)) setExtension('missing');
      else setError((e as Error).message);
    } finally { syncing.current = false; }
  }, [campaignId, qc]);

  // Suivi de la série en cours (y compris lancée depuis un autre onglet) et envoi des résultats.
  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;
    void refresh();
    const timer = window.setInterval(() => void refresh(), 3000);
    return () => window.clearInterval(timer);
  }, [enabled, refresh]);

  const pending = tasks.data ?? [];
  const live = run && ['running', 'permission_required'].includes(run.status) ? run : null;
  const start = async () => {
    setStarting(true); setError(null);
    try {
      const batch = pending.slice(0, 50).map(t => ({ runId: t.runId, stepIndex: t.stepIndex, query: t.query, depth: t.depth }));
      const { erepRun } = await erepCommand('erep-begin', { batchId: crypto.randomUUID(), tasks: batch }, 10000);
      setRun(erepRun);
      toast.success(erepRun?.status === 'permission_required' ? 'Autorisez Google dans la page de l’extension qui vient de s’ouvrir' : 'Requêtes Google lancées dans ce Chrome');
    } catch (e) { setError((e as Error).message); }
    finally { setStarting(false); }
  };
  const stop = async () => { try { setRun((await erepCommand('erep-cancel', { batchId: live!.batchId })).erepRun); } catch (e) { setError((e as Error).message); } };
  const show = async () => { try { await erepCommand('erep-show', { batchId: run!.batchId }); } catch (e) { setError((e as Error).message); } };

  const done = live?.tasks.filter(t => t.state === 'ready').length ?? 0;
  const challenge = live?.tasks.find(t => t.state === 'awaiting_user');
  return (
    <section className="rounded-xl border p-5 space-y-3" style={card} aria-label="Requêtes Google sur ce PC">
      <div className="flex flex-wrap items-center gap-3">
        <Monitor size={18} style={{ color: 'var(--accent, #2563EB)' }} />
        <h2 className="font-semibold" style={{ color: 'var(--text-primary)' }}>Exécuter les requêtes Google sur ce PC</h2>
        <span className="text-sm" style={{ color: 'var(--text-secondary)' }}>{pending.length} requête(s) en attente du PC</span>
        <span className="ml-auto flex gap-2">
          {live ? <>
            <button onClick={show} className={`${btn} border`} style={{ borderColor: 'var(--card-border)', color: 'var(--text-primary)' }}><ExternalLink size={14} /> Suivi dans l’extension</button>
            <button onClick={stop} className={`${btn} border`} style={{ borderColor: 'var(--card-border)', color: 'var(--text-secondary)' }}><Square size={14} /> Arrêter</button>
          </> : <button onClick={start} disabled={!pending.length || starting || extension === 'missing'} className={`${btn} text-white`}
            style={{ background: 'var(--accent, #2563EB)', opacity: !pending.length || extension === 'missing' ? 0.6 : 1 }}>
            {starting ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />} Exécuter sur ce PC</button>}
        </span>
      </div>
      <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
        Les recherches s’ouvrent dans un onglet en arrière-plan de Chrome, une toutes les 20 à 40 secondes. Gardez cette page ouverte : elle envoie les résultats à GrowthOS.
        {pending[0] ? ` Échéance de la plus ancienne : ${fmt(pending[0].expiresAt)}.` : ''}
      </p>
      {extension === 'missing' && <p className="text-xs flex items-center gap-1.5" style={{ color: '#D97706' }}><AlertTriangle size={13} /> Extension GrowthOS 0.13.0 non détectée dans ce navigateur : installez-la, puis actualisez la page.</p>}
      {live && <p className="text-sm" role="status" style={{ color: 'var(--text-primary)' }}>
        {live.status === 'permission_required' ? 'Autorisez Google dans la page de l’extension pour démarrer.' : `${done}/${live.tasks.length} requête(s) lue(s)`}
        {challenge ? ' · Google demande une vérification : validez-la dans l’onglet Google ouvert au premier plan, la lecture reprendra seule.' : ''}
      </p>}
      {error && <p className="text-xs" role="alert" style={{ color: '#DC2626' }}>{error}</p>}
    </section>
  );
}
