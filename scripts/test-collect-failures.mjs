// Correctif du 28/11/2026 — collecte Google/Bing : essais bornés, erreurs explicites,
// résultats du connecteur Chrome tolérés. Lancement : node scripts/test-collect-failures.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const ts = require('typescript');
const source = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
function loadTs(path, dependencies = {}) {
  const code = ts.transpileModule(source(path), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} };
  new Function('require', 'module', 'exports', code)(id => dependencies[id] || require(id), module, module.exports);
  return module.exports;
}
let checks = 0; const ok = (value, label) => { assert.ok(value, label); checks++; };

// 1. Veille : une source injoignable n'est tentée qu'une fois par passage.
const { deferSameSource, sourceUnavailable, serpGapMs, serpWaitMs } = loadTs('artifacts/api-server/src/lib/plugin-ereputation/watch-steps.ts');
const steps = () => [
  { type: 'serp', source: 'google_search', status: 'failed', message: 'Chromium a interrompu la navigation (www.google.com) sans cause plus précise (net::ERR_FAILED).' },
  ...['q2', 'q3', 'q4', 'q5', 'q6', 'q7'].map(query => ({ type: 'serp', source: 'google_search', query, status: 'pending' })),
  { type: 'serp', source: 'bing', status: 'pending' },
  { type: 'news', source: 'google_news', status: 'pending' },
];
let s = steps();
ok(deferSameSource(s, s[0], 'Google') === 6, '6 requêtes Google restantes reportées au lieu de 6 nouveaux échecs');
ok(s.slice(1, 7).every(x => x.status === 'failed' && /Non tentée : Google était inaccessible.*ERR_FAILED.*Reprendre/.test(x.message)), 'Message explicite avec le motif et « Reprendre »');
ok(s[7].status === 'pending' && s[8].status === 'pending', 'Bing et Google Actualités restent tentés');
s = steps(); s[0].status = 'awaiting_user'; s[0].message = 'La source demande votre consentement.';
ok(deferSameSource(s, s[0], 'Google') === 6 && s[1].status === 'awaiting_user' && /attend la vérification/.test(s[1].message), 'Consentement : étapes suivantes en attente, aucune répétition sur la page bloquée');
s = steps(); s[0].status = 'completed';
ok(deferSameSource(s, s[0], 'Google') === 0, 'Étape réussie : rien n’est reporté');
ok(sourceUnavailable({ status: 502 }) && !sourceUnavailable({ status: 400 }) && !sourceUnavailable({ status: 423 }) && !sourceUnavailable(new Error('x')), 'Seuls les échecs techniques (≥ 500) rendent la source indisponible');

// 1 bis. Espacement des requêtes d'un même moteur (20 à 40 s par défaut, réglable).
ok(serpGapMs({}, () => 0) === 20000 && serpGapMs({}, () => 1) === 40000, 'Délai par défaut entre deux mots-clés : 20 à 40 s');
ok(serpGapMs({ EREP_SERP_GAP_MIN_MS: '0', EREP_SERP_GAP_MAX_MS: '0' }) === 0 && serpGapMs({ EREP_SERP_GAP_MIN_MS: '5000', EREP_SERP_GAP_MAX_MS: '1000' }, () => 1) === 5000 && serpGapMs({ EREP_SERP_GAP_MIN_MS: 'x' }, () => 0) === 20000, 'Réglage par variables, valeurs invalides ignorées');
ok(serpWaitMs(undefined, 30000, 1000) === 0 && serpWaitMs(1000, 30000, 11000) === 20000 && serpWaitMs(1000, 30000, 50000) === 0, 'Attente restante calculée depuis la fin de la requête précédente du moteur');

// 1 ter. Mode PC (29/11/2026) : requêtes Google exécutées par Chrome sur le poste de l'agence.
const { runsOnDevice, awaitDevice, mergeDeviceSteps, expireDeviceSteps, supersedeDeviceSteps, summarizeSteps } = loadTs('artifacts/api-server/src/lib/plugin-ereputation/watch-steps.ts');
ok(runsOnDevice({ type: 'serp', source: 'google_search' }, 'device') && !runsOnDevice({ type: 'serp', source: 'bing' }, 'device')
  && !runsOnDevice({ type: 'reviews', source: 'google_maps' }, 'device') && !runsOnDevice({ type: 'serp', source: 'google_search' }, 'cloud'), 'Seules les requêtes Google partent sur le PC (Bing, avis, presse restent dans le cloud)');
const t0 = new Date('2026-11-29T10:00:00Z');
let mem = [{ type: 'serp', source: 'google_search', query: 'a', status: 'pending' }, { type: 'serp', source: 'google_search', query: 'b', status: 'pending' }];
awaitDevice(mem[0], t0); awaitDevice(mem[1], t0);
ok(mem[0].status === 'awaiting_device' && mem[0].deviceSince === t0.toISOString(), 'Mise en attente du PC horodatée');
ok(mergeDeviceSteps(mem, [{ ...mem[0], status: 'pending' }, { ...mem[1], status: 'pending' }]) === 0 && mem[0].status === 'awaiting_device', 'Attente pas encore écrite : la mémoire n’est pas écrasée');
ok(mergeDeviceSteps(mem, [{ ...mem[0], status: 'completed', items: 7, via: 'device' }, { ...mem[1] }]) === 1 && mem[0].status === 'completed' && mem[0].items === 7 && mem[1].status === 'awaiting_device',
  'Résultat reçu du PC pendant le passage : conservé à l’écriture suivante');
ok(expireDeviceSteps(mem, new Date('2026-11-30T09:00:00Z')) === 0 && expireDeviceSteps(mem, new Date('2026-11-30T10:00:01Z')) === 1 && mem[1].status === 'failed' && /24 h/.test(mem[1].message), 'Expiration après 24 h exactement, message clair');
mem = [{ type: 'serp', source: 'google_search', status: 'awaiting_device' }, { type: 'news', source: 'google_news', status: 'completed', items: 3 }];
let sum = summarizeSteps(mem, false);
ok(sum.status === 'awaiting_device' && sum.stats.awaitingDevice === 1 && /1 requête\(s\) Google attendent le PC/.test(sum.message), 'Bilan : passage « en attente du PC »');
ok(supersedeDeviceSteps(mem) === 1 && summarizeSteps(mem, false).status === 'completed', 'Remplacée par une veille plus récente : passage clôturé');
mem[0].status = 'awaiting_user';
ok(summarizeSteps(mem, false).status === 'awaiting_user', 'Une vérification cloud reste prioritaire dans le statut du passage');

// 2. Messages réseau lisibles et diagnostic correspondant.
const { networkCause } = loadTs('artifacts/api-server/src/services/cloud-browser.ts', {
  './official-directory': {}, '../lib/enrichment-identity': {}, './cloud-results': {}, '@workspace/db': { pool: {} }, '../routes/v1/sourcing': {},
  '../lib/logger': { logger: {} }, '../lib/diagnostics': {}, '../lib/source-diagnosis': {},
});
const { diagnoseSourceIssue } = loadTs('artifacts/api-server/src/lib/source-diagnosis.ts');
const blocked = networkCause('net::ERR_BLOCKED_BY_CLIENT', 'consent.example.com');
ok(/politique du navigateur cloud \(consent\.example\.com\)/.test(blocked), 'ERR_BLOCKED_BY_CLIENT : refus de politique avec le domaine');
ok(diagnoseSourceIssue({ source: 'google_search', status: 'failed', httpStatus: 502, reason: blocked }).causeCode === 'BROWSER_POLICY_BLOCKED', 'Diagnostic BROWSER_POLICY_BLOCKED');
const dns = networkCause('net::ERR_NAME_NOT_RESOLVED', 'www.google.com');
ok(/DNS du conteneur/.test(dns) && diagnoseSourceIssue({ source: 'google_search', httpStatus: 502, reason: dns }).causeCode === 'SOURCE_NETWORK', 'DNS : message clair et diagnostic SOURCE_NETWORK');
const failed = networkCause('net::ERR_FAILED', 'www.google.com');
ok(/ERR_FAILED/.test(failed) && diagnoseSourceIssue({ source: 'google_search', httpStatus: 502, reason: failed }).causeCode === 'SOURCE_NETWORK', 'ERR_FAILED résiduel classé réseau');
ok(networkCause('net::ERR_CONNECTION_RESET', 'evil host/with path') === 'La source est injoignable depuis le conteneur navigateur (net::ERR_CONNECTION_RESET).', 'Domaine invalide jamais recopié');
ok(networkCause('pas un code', 'x') === null, 'Code inconnu ignoré');

// 3. Résultat du connecteur Chrome : liens filtrés un par un au lieu d'un HTTP 400.
const { deviceReferences } = loadTs('artifacts/api-server/src/lib/device-references.ts');
const long = 'https://www.bing.com/ck/a?!&&p=' + 'a'.repeat(1200);
const refs = deviceReferences([
  { url: 'https://site.example/a', label: '  Site\n  A ' }, { url: long, label: 'trop long' }, { url: '', label: 'vide' },
  { url: 'javascript:alert(1)', label: 'js' }, { url: 'http://ancien.example/', label: 'x'.repeat(400) }, { url: 'https://site.example/a', label: 'doublon' },
  { url: 'https://u:p@site.example/', label: 'identifiants' }, null, 'texte', { label: 'sans url' },
]);
ok(refs.length === 2 && refs[0].label === 'Site A' && refs[1].label.length === 180, 'Liens trop longs, vides, javascript:, doublons et identifiants écartés');
ok(deviceReferences(Array.from({ length: 60 }, (_, i) => ({ url: `https://s${i}.example/`, label: '' }))).length === 20 && deviceReferences(undefined).length === 0, 'Au plus 20 liens ; absence tolérée');
const route = source('artifacts/api-server/src/routes/v1/cloud-browser.ts');
ok(/references:z\.unknown\(\)\.optional\(\)\.transform\(deviceReferences\)/.test(route) && /'READER_ERROR'/.test(route), 'device-result : liens et code motif tolérés côté API');
const ui = source('artifacts/growthos/src/components/LocalBrowserEnrichment.tsx');
ok(/rejected\.current\[j\.id\] \|\| 0\) < 2/.test(ui), 'Interface : au plus 2 envois d’un résultat refusé (plus de boucle toutes les 15 s)');
ok(/rejected\.current = \{\};/.test(ui), 'Interface : « Réessayer la synchronisation » renvoie les résultats refusés');

console.log(`✓ Collecte Google/Bing : ${checks} contrôles (essais bornés, erreurs réseau explicites, résultats Chrome tolérés)`);
