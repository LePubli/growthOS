/* E-réputation (agent 3) — lecteur des résultats organiques Google de la veille.
   serpResults() est une copie exacte du lecteur du navigateur cloud
   (workers/cloud-browser/erep.mjs) : scripts/test-erep-extension.mjs vérifie que
   les deux restent identiques. Fonctions autonomes injectées dans l'onglet Google
   (chrome.scripting, DOM visible uniquement ; rien n'est cliqué ni rempli). */
function serpResults(){
  const visible=n=>!!n?.getClientRects().length&&getComputedStyle(n).visibility!=='hidden';
  const clean=v=>String(v||'').replace(/\s+/g,' ').trim();
  const bing=location.hostname.includes('bing.com');
  const own=h=>/(?:^|\.)(?:google\.[a-z.]+|bing\.com|microsoft\.com|msn\.com)$/i.test(h);
  const anchors=bing?[...document.querySelectorAll('#b_results li.b_algo h2 a')]:[...document.querySelectorAll('#search a:has(h3),#rso a:has(h3)')];
  const seen=new Set(),out=[];
  for(const a of anchors){
    if(!visible(a))continue;
    let u;try{u=new URL(a.href);}catch{continue;}
    // Liens de redirection des moteurs : Google « /url?q= » (version allégée) et
    // Bing « /ck/a?…&u=a1<base64> ». Sans décodage, tous les résultats étaient
    // écartés comme liens internes du moteur et la page paraissait illisible.
    if(own(u.hostname)){
      let target='';
      try{
        if(!bing&&u.pathname==='/url')target=u.searchParams.get('q')||u.searchParams.get('url')||'';
        if(bing&&u.pathname==='/ck/a'){const raw=u.searchParams.get('u')||'';
          if(raw.startsWith('a1')){const b=raw.slice(2).replace(/-/g,'+').replace(/_/g,'/');target=atob(b+'='.repeat((4-b.length%4)%4));}}
        if(target)u=new URL(target);
      }catch{continue;}
    }
    if(!/^https?:$/.test(u.protocol)||u.username||u.password||own(u.hostname))continue;
    u.hash='';const url=u.href.slice(0,1000);if(seen.has(url))continue;seen.add(url);
    const card=bing?a.closest('li.b_algo'):a.closest('.MjjYud,.g,[data-hveid],[data-sokoban-container]');
    const title=clean(bing?a.innerText:a.querySelector('h3')?.innerText).slice(0,300);
    const snippet=clean(card?.querySelector(bing?'.b_caption p,.b_lineclamp2,.b_lineclamp3,.b_lineclamp4':'.VwiC3b,[data-sncf],.IsZvec,[style*="-webkit-line-clamp"]')?.innerText).slice(0,600);
    out.push({url,title,snippet});
  }
  return out;
}

/* Contrôle de sécurité ou consentement affiché par Google : la lecture s'arrête,
   l'onglet passe au premier plan et l'utilisateur le traite lui-même. */
function erepPageCheck(){
  const text=(document.body?.innerText||'').slice(0,18000),host=location.hostname,path=location.pathname;
  const challenge=/(?:^|\.)google\.[a-z.]+$/.test(host)&&path.startsWith('/sorry')||
    !!document.querySelector('iframe[src*="recaptcha"],#captcha-form,form#challenge-form,form[action*="sorry"]')||
    /(?:one last step|une derni[eè]re [eé]tape|r[eé]solvez le d[eé]fi|solve the challenge|unusual traffic|trafic inhabituel|v[eé]rifiez que vous [eê]tes humain|verify you are human)/i.test(text);
  const consent=/^consent\.(?:google|youtube)\./.test(host)||!!document.querySelector('form[action*="consent"]')||
    /avant d.acc[eé]der [aà] google|before you continue to google|avant de continuer vers google/i.test(text);
  const empty=/aucun (?:document ne correspond|résultat)|did not match any documents|no results found/i.test(text);
  const next=[...document.querySelectorAll('a#pnnext,a[rel="next"]')].map(a=>a.href).find(Boolean)||null;
  return {url:location.href,challenge,consent,empty,next};
}
