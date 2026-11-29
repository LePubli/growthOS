// Liens Web repérés par le connecteur Chrome sur une page de résultats : simple
// indication, jamais appliquée au CRM. Les liens Google/Bing peuvent dépasser
// 1000 caractères, être vides ou en http ; ils étaient refusés en bloc (HTTP 400
// répété toutes les 15 s par l'interface). Ils sont désormais filtrés un par un.
export function deviceReferences(raw:unknown):{url:string;label:string}[]{
  if(!Array.isArray(raw))return [];
  const out:{url:string;label:string}[]=[];
  for(const item of raw.slice(0,100)){
    if(!item||typeof item!=='object')continue;
    const url=(item as any).url,label=(item as any).label;
    if(typeof url!=='string'||url.length>1000)continue;
    try{const u=new URL(url);if(!['https:','http:'].includes(u.protocol)||u.username||u.password)continue;}catch{continue;}
    if(out.some(r=>r.url===url))continue;
    out.push({url,label:typeof label==='string'?label.replace(/\s+/g,' ').trim().slice(0,180):''});
    if(out.length>=20)break;
  }
  return out;
}
