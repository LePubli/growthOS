import {lookup} from 'node:dns/promises';
import {isIP} from 'node:net';

export const SOURCES=['google_maps','google_search','bing','societe_com','pappers','bodacc','pagesjaunes','linkedin','facebook','instagram','tiktok'];
export const AUTOMATIC=['google_maps','google_search','bing','societe_com','pappers','pagesjaunes'];
export const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export class InputError extends Error{constructor(message){super(message);this.status=400;}}
export function scope(input){
  if(!input || !UUID.test(input.tenantId||'') || !UUID.test(input.profileId||'') || !SOURCES.includes(input.source))throw new InputError('Profil navigateur invalide');
  return {tenantId:input.tenantId,profileId:input.profileId,source:input.source};
}
export function searchUrl(source,query='',area='',login=false){
  if(!SOURCES.includes(source))throw new InputError('Source inconnue');
  if(typeof query!=='string'||typeof area!=='string'||query.length>160||area.length>120)throw new InputError('Critères invalides');
  const term=[query.trim(),area.trim()].filter(Boolean).join(' '),q=encodeURIComponent(term);
  const urls={google_maps:'https://www.google.com/maps/search/'+q,google_search:'https://www.google.com/search?q='+q,
    bing:'https://www.bing.com/search?q='+q,societe_com:'https://www.societe.com/recherche?q='+encodeURIComponent(query.trim())+'&ftStatus=0',
    pappers:/^\d{9}(?:\d{5})?$/.test(query.trim())?'https://www.pappers.fr/entreprise/'+query.trim().slice(0,9):'https://www.pappers.fr/recherche?q='+encodeURIComponent(query.trim()),
    bodacc:'https://www.bodacc.fr/explore/dataset/annonces-commerciales/?q='+encodeURIComponent(query.trim()),
    pagesjaunes:'https://www.pagesjaunes.fr/annuaire/chercherlespros?quoiqui='+encodeURIComponent(query.trim())+'&ou='+encodeURIComponent(area.trim()),
    linkedin:'https://www.linkedin.com/search/results/companies/?keywords='+q,
    facebook:'https://www.facebook.com/search/pages/?q='+q,instagram:'https://www.instagram.com/explore/search/keyword/?q='+q,
    tiktok:'https://www.tiktok.com/search/user?q='+q};
  const homes={google_maps:'https://www.google.com/maps/',google_search:'https://www.google.com/',bing:'https://www.bing.com/',
    pappers:'https://www.pappers.fr/',bodacc:'https://www.bodacc.fr/',societe_com:'https://www.societe.com/',pagesjaunes:'https://www.pagesjaunes.fr/',linkedin:'https://www.linkedin.com/login',
    facebook:'https://www.facebook.com/login/',instagram:'https://www.instagram.com/accounts/login/',tiktok:'https://www.tiktok.com/login'};
  // Google OAuth is a separate integration; this does not emulate its consent flow.
  return login||!term?homes[source]:urls[source];
}
const roots={google_maps:['google.com','google.fr'],google_search:['google.com','google.fr'],bing:['bing.com','microsoft.com','live.com'],
  societe_com:['societe.com'],pappers:['pappers.fr'],bodacc:['bodacc.fr'],pagesjaunes:['pagesjaunes.fr'],linkedin:['linkedin.com'],facebook:['facebook.com'],instagram:['instagram.com','facebook.com'],tiktok:['tiktok.com']};
const assets={google_maps:['gstatic.com','googleapis.com','googleusercontent.com'],google_search:['gstatic.com','googleapis.com','googleusercontent.com'],
  bodacc:['opendatasoft.com'],bing:['bing.net','microsoftonline.com','msauth.net'],societe_com:[],pagesjaunes:['pjms.fr','solocal.com'],linkedin:['licdn.com'],
  facebook:['fbcdn.net','fbsbx.com'],instagram:['cdninstagram.com','fbcdn.net'],tiktok:['tiktokcdn.com','tiktokcdn-eu.com','ttwstatic.com','byteoversea.com']};
export function sourceResource(source,value){
  try{const u=new URL(value);if(u.protocol==='https:'&&u.hostname==='challenges.cloudflare.com'&&!u.port&&!u.username&&!u.password)return true;return [...(roots[source]||[]),...(assets[source]||[]),'didomi.io','privacy-center.org','captcha-delivery.com','datadome.co','geetest.com']
    .some(host=>u.hostname===host||u.hostname.endsWith('.'+host));}catch{return false;}
}
export function sourceNavigation(source,value){
  try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&
    roots[source]?.some(host=>u.hostname===host||u.hostname.endsWith('.'+host));}catch{return false;}
}
export function publicAddress(address){
  if(isIP(address)===4){const b=address.split('.').map(Number);return !(b[0]===0||b[0]===10||b[0]===127||b[0]>=224||
    (b[0]===169&&b[1]===254)||(b[0]===172&&b[1]>=16&&b[1]<=31)||(b[0]===192&&b[1]===168)||
    (b[0]===100&&b[1]>=64&&b[1]<=127)||(b[0]===198&&(b[1]===18||b[1]===19||b[1]===51&&b[2]===100))||
    (b[0]===192&&b[1]===0)||(b[0]===192&&b[1]===88&&b[2]===99)||(b[0]===203&&b[1]===0&&b[2]===113));}
  if(isIP(address)===6){const a=address.toLowerCase();return /^[23]/.test(a)&&!a.startsWith('2002:')&&!/^2001:(?:0:|db8:)/.test(a);}
  return false;
}
// Résolution DNS du contrôle d'adresse publique : une requête de page Google peut
// déclencher des dizaines de sous-requêtes. Sans cache, chaque requête sollicitait
// getaddrinfo (pool libuv limité) et un échec DNS passager suffisait à interrompre
// la navigation principale. Seules les réponses réussies sont gardées 60 s ;
// une erreur temporaire est réessayée une fois.
const DNS_TTL_MS=60_000,DNS_MAX=500,DNS_TRANSIENT=new Set(['EAI_AGAIN','ETIMEOUT','ETIMEDOUT','ESERVFAIL','ECONNREFUSED','ECANCELLED']);
const dnsCache=new Map();
export async function cachedLookup(host,options,resolver=lookup,now=Date.now()){
  const hit=dnsCache.get(host);if(hit&&hit.until>now)return hit.answers;
  let answers;
  try{answers=await resolver(host,options);}
  catch(error){if(!DNS_TRANSIENT.has(error?.code))throw error;await new Promise(r=>setTimeout(r,250));answers=await resolver(host,options);}
  if(Array.isArray(answers)&&answers.length){if(dnsCache.size>=DNS_MAX)dnsCache.clear();dnsCache.set(host,{answers,until:now+DNS_TTL_MS});}
  return answers;
}
export function clearDnsCache(){dnsCache.clear();}
/**
 * Contrôle d'une requête du navigateur. Renvoie null si elle est autorisée, sinon le motif :
 *  - invalid          : URL non HTTPS, identifiants, port ou hôte local ;
 *  - dns_unavailable  : le nom de domaine n'a pas pu être résolu par le conteneur ;
 *  - private_address  : le domaine pointe vers une adresse non publique (protection SSRF).
 */
export async function requestVerdict(value,resolver){
  let host;
  try{
    const u=new URL(value);if(u.protocol!=='https:'||u.username||u.password||u.port)return 'invalid';
    host=u.hostname.toLowerCase();if(host==='localhost'||host.endsWith('.local')||host.endsWith('.internal')||isIP(host))return 'invalid';
  }catch{return 'invalid';}
  let answers;
  try{answers=resolver?await resolver(host,{all:true,verbatim:true}):await cachedLookup(host,{all:true,verbatim:true});}
  catch{return 'dns_unavailable';}
  if(!Array.isArray(answers)||!answers.length)return 'dns_unavailable';
  return answers.every(a=>publicAddress(a.address))?null:'private_address';
}
export async function publicRequest(value,resolver){return await requestVerdict(value,resolver)===null;}
// Codes d'arrêt Chromium choisis pour qu'une navigation refusée par la politique
// ne soit plus confondue avec une panne réseau (net::ERR_FAILED, code par défaut).
export const ABORT_CODES={domain:'blockedbyclient',invalid:'blockedbyclient',dns_unavailable:'namenotresolved',private_address:'addressunreachable'};
export function actionInput(input){
  const event=input?.event;
  if(!event || !['click','text','key','scroll','back'].includes(event.type))throw new InputError('Action invalide');
  if(event.type==='click' && (!Number.isFinite(event.x)||!Number.isFinite(event.y)||event.x<0||event.x>1279||event.y<0||event.y>799))throw new InputError('Coordonnées invalides');
  if(event.type==='text' && (typeof event.text!=='string'||event.text.length>2000))throw new InputError('Texte invalide');
  if(event.type==='key' && !['Enter','Tab','Backspace','Delete','ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Escape','Home','End','Control+A'].includes(event.key))throw new InputError('Touche invalide');
  if(event.type==='scroll' && (!Number.isFinite(event.deltaY)||Math.abs(event.deltaY)>2000))throw new InputError('Défilement invalide');
  return event;
}
