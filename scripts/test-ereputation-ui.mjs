// E-réputation lot 1 — rendu serveur des écrans et absence de valeurs fictives.
// Lancement : node scripts/test-ereputation-ui.mjs (aucune API ni base requise).
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const require=createRequire(new URL('../artifacts/api-server/build.mjs',import.meta.url));
const {build}=require('esbuild');

// ── Contrôles statiques : plus de valeurs inventées dans le module.
const read=p=>readFileSync(join(root,p),'utf8');
assert.ok(!/Math\.random/.test(read('artifacts/growthos/src/plugins/ereputation/SERPTrackingPage.tsx')),'SERP : aucune variation aléatoire');
for(const file of ['artifacts/api-server/src/routes/v1/client-ereputation.ts','artifacts/growthos/src/plugins/client-portal/ClientDashboardPage.tsx']){
  assert.ok(!/\?\?\s*50\b/.test(read(file)),`${file} : aucun score par défaut à 50`);
}
const service=read('artifacts/api-server/src/lib/plugin-ereputation/CampaignService.ts');
assert.ok(!/mock(Serp|Sentiment|Pbn)/.test(service),'Service : générateurs de données factices supprimés');
assert.ok(!/Planifier 5 posts|Vérifier l'état des sites PBN/.test(service),'Service : aucune tâche codée en dur');
assert.ok(!/catch\s*\{\s*\/\*\s*ignore\s*\*\/\s*\}/.test(service),'Service : aucune écriture en échec ignorée');
console.log('✓ E-réputation : aucune donnée aléatoire, score par défaut ou tâche codée en dur');

const temp=await mkdtemp(join(tmpdir(),'growthos-erep-ui-'));
try{
  await build({stdin:{resolveDir:join(root,'artifacts/growthos'),loader:'tsx',contents:`
    import assert from 'node:assert/strict';
    import {createElement} from 'react';
    import {Router} from 'wouter';
    import {renderToStaticMarkup} from 'react-dom/server';
    import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
    import CampaignsPage from './src/plugins/ereputation/CampaignsPage';
    import ERepDashboardPage from './src/plugins/ereputation/ERepDashboardPage';
    import WatchPage from './src/plugins/ereputation/WatchPage';
    import {syncErepRun} from './src/plugins/ereputation/DeviceGooglePanel';
    const mandate={reference:null,signatory:null,signedAt:null,scope:null,retentionUntil:null};
    const campaigns=[
      {id:'11111111-1111-1111-1111-111111111111',name:'Réputation Acme',targetType:'B2B',targetName:'Acme Lille',targetUrl:null,keywords:['acme avis'],
       description:null,prospectId:'p1',prospectLabel:'Acme SAS',subjectAliases:[],subjectLocation:'Lille (59)',subjectRole:null,mandate,
       status:'active',reputationScore:72,createdAt:'2026-11-28T10:00:00Z'},
      {id:'22222222-2222-2222-2222-222222222222',name:'Réputation Albert Ducamps',targetType:'B2C',targetName:'Albert Ducamps',targetUrl:null,keywords:[],
       description:null,prospectId:null,prospectLabel:null,subjectAliases:['A. Ducamps'],subjectLocation:null,subjectRole:'Dirigeant',
       mandate:{reference:'MAND-2026-014',signatory:'Albert Ducamps',signedAt:'2026-11-28',scope:null,retentionUntil:'2027-11-28'},
       status:'paused',reputationScore:null,createdAt:'2026-11-28T11:00:00Z'},
    ];
    const render=(page,seed,ssrPath='/ereputation/campaigns',ssrSearch='')=>{
      const client=new QueryClient({defaultOptions:{queries:{retry:false,staleTime:Infinity}}});
      seed(client);
      return renderToStaticMarkup(createElement(Router,{ssrPath,ssrSearch},createElement(QueryClientProvider,{client},createElement(page))));
    };
    const list=render(CampaignsPage,c=>c.setQueryData(['erep-campaigns',{showArchived:false}],campaigns));
    assert.ok(list.includes('Entité')&&list.includes('Personne physique'),'Libellés entité / personne physique');
    assert.ok(list.includes('72/100'),'Score mesuré affiché');
    assert.ok(list.includes('Non évalué')&&!list.includes('50/100')&&!list.includes('0/100'),'Score absent affiché « Non évalué »');
    assert.ok(list.includes('Mandat MAND-2026-014'),'Mandat RGPD visible sur la campagne personne');
    assert.ok(list.includes('CRM : Acme SAS'),'Fiche CRM liée visible');
    assert.ok(list.includes('aria-label="Modifier"')&&list.includes('aria-label="Historique"')&&list.includes('aria-label="Supprimer"'),'Actions modifier, historique et supprimer');
    assert.ok(list.includes('En pause')&&list.includes('Archivée'),'Changement de statut proposé');
    const dashboard=render(ERepDashboardPage,c=>c.setQueryData(['erep-campaigns'],campaigns));
    assert.ok(dashboard.includes('Basé sur 1 campagne évaluée sur 2'),'Tableau de bord : moyenne des seules campagnes évaluées');
    assert.ok(dashboard.includes('>72<'),'Tableau de bord : score global = 72 (la campagne non évaluée ne compte pas)');
    console.log('✓ E-réputation : liste, statuts, mandat, lien CRM et score « non évalué » rendus');
    assert.ok(list.includes('aria-label="Veille"')&&list.includes('/ereputation/watch?campaign=11111111-1111-1111-1111-111111111111'),'Accès à la veille depuis la campagne');

    // ── Lot 2 : écran Veille
    const cid='11111111-1111-1111-1111-111111111111';
    const settings={engines:['google_search','bing'],extraQueries:[],mapsUrl:'https://www.google.com/maps/place/Acme',pagesjaunesUrl:null,newsEnabled:true,rssFeeds:[],
      frequency:'daily',dailyDepth:20,weeklyDepth:50,nextRunAt:'2026-11-29T03:46:00Z',nextWeeklyAt:'2026-11-29T03:46:00Z',configured:true};
    const watch=render(WatchPage,c=>{
      c.setQueryData(['erep-campaigns',{showArchived:false}],campaigns);
      c.setQueryData(['erep-watch',cid],{settings,queries:['"Acme Lille"','"Acme Lille" avis'],cloudConfigured:true,profiles:{google_search:true,bing:false,google_maps:true,pagesjaunes:false},lastRun:null});
      c.setQueryData(['erep-watch',cid,'runs'],[
        {id:'r2',kind:'manual',depth:20,status:'awaiting_user',steps:[{type:'reviews',source:'pagesjaunes',url:'https://www.pagesjaunes.fr/pros/1',status:'awaiting_user',message:'Contrôle de sécurité'}],
         stats:{steps:1,newItems:2,dropped:1,moved:3,baseline:false},message:'Une source demande une vérification',createdAt:'2026-11-28T10:00:00Z',finishedAt:'2026-11-28T10:05:00Z'},
        {id:'r1',kind:'daily',depth:20,status:'completed',steps:[],stats:{steps:4,newItems:0,dropped:0,moved:0,baseline:true},message:null,createdAt:'2026-11-27T03:00:00Z',finishedAt:'2026-11-27T03:10:00Z'}]);
      c.setQueryData(['erep-watch',cid,'mentions','new'],{counts:{total:3,new:3,newSinceBaseline:2,negative:1},mentions:[
        {id:'m1',kind:'serp',source:'google_search',url:'https://r6.example/nouveau',title:'Acme Lille arnaque ?',excerpt:'Avis négatif',sentiment:'neg',status:'new',baseline:false,first_seen_at:'2026-11-28T10:01:00Z'},
        {id:'m2',kind:'news',source:'google_news',url:'javascript:alert(1)',title:'Article piégé',excerpt:null,sentiment:'neu',status:'new',baseline:true,first_seen_at:'2026-11-27T03:01:00Z'}]});
      c.setQueryData(['erep-watch',cid,'serp'],[
        {engine:'google_search',query:'"Acme Lille"',position:1,url:'https://r2.example/b',title:'R2',previous_position:2,is_new:false,captured_at:'2026-11-28T10:02:00Z'},
        {engine:'google_search',query:'"Acme Lille"',position:4,url:'https://r6.example/nouveau',title:'R6',previous_position:null,is_new:true,captured_at:'2026-11-28T10:02:00Z'}]);
      c.setQueryData(['erep-watch',cid,'reviews'],{stats:[{source:'google_maps',rating:4.2,review_count:128,captured_at:'2026-11-28T10:03:00Z'}],
        reviews:[{id:'v1',source:'google_maps',author:'Paul',rating:1,review_date:'il y a 1 semaine',text:'Chantier abandonné',sentiment:'neg',owner_response:true}]});
      // Lot 3 : score expliqué, alertes, plan de crise, e-mails
      c.setQueryData(['erep-score',cid],{score:62,level:{key:'good',label:'Bonne réputation'},summary:['62/100 — bonne réputation. Calcul sur 3 composante(s) mesurée(s)','Ce qui pèse le plus : Résultat négatif critique en position 4 (−6,2 pts).','Non mesuré : liens et autorité (aucun site de liens actif)'],
        components:[{key:'serp',label:'Résultats de recherche',measured:true,value:55,weight:0.4,effectiveWeight:0.444,points:24.4,basis:'5 requête(s) analysée(s)',factors:[{label:'Résultat négatif critique en position 4 sur Google sur 5 requêtes',impact:-6.2,tone:'neg',url:'javascript:alert(2)'}]},
          {key:'sentiment',label:'Sentiment des mentions',measured:true,value:60,weight:0.3,effectiveWeight:0.333,points:20,basis:'4 mention(s)',factors:[]},
          {key:'reviews',label:'Avis clients',measured:true,value:80,weight:0.2,effectiveWeight:0.222,points:17.8,basis:'1 fiche',factors:[{label:'Google Maps : 4,2/5 sur 128 avis',impact:3.3,tone:'pos'}]},
          {key:'backlinks',label:'Liens et autorité',measured:false,value:null,weight:0.1,effectiveWeight:0,points:null,basis:'aucun site de liens actif',factors:[]}],
        topFactors:[],unmeasured:[{key:'backlinks',label:'Liens et autorité',basis:'aucun site de liens actif'}],previous:{day:'2026-11-27',score:66,delta:-4,byComponent:[]},history:[{day:'2026-11-27',score:66},{day:'2026-11-28',score:62}]});
      c.setQueryData(['erep-alerts',cid,true],[{id:'a1',campaign_id:cid,campaign_name:'Réputation Acme',type:'critical_mention',severity:'high',title:'Mention critique : Acme Lille',description:'Acme Lille arnaque ?',href:null,is_resolved:false,created_at:'2026-11-28T10:06:00Z',emailed_at:'2026-11-28T10:06:05Z'}]);
      c.setQueryData(['erep-crisis',cid],{current:{level:2,reasons:['1 mention(s) critique(s) en 72 h']},history:[],
        open:{id:'p1',level:2,status:'open',reasons:['1 mention(s) critique(s) en 72 h'],opened_at:'2026-11-28T10:06:00Z',escalated_at:null,closed_at:null,close_note:null,
          actions:[{id:'qualify',label:'Qualifier les nouvelles mentions négatives dans le fil de veille',level:1,done:true,doneAt:null,doneBy:'admin@agence.fr',assigneeId:null},{id:'reply_publish',label:'Publier les réponses validées aux avis négatifs (action humaine)',level:2,done:false,doneAt:null,doneBy:null,assigneeId:null}]}});
      c.setQueryData(['erep-alert-email'],{settings:{daily:true,weekly:false,immediateCritical:true,recipients:['u1'],mode:'log',lastSends:[{kind:'daily',status:'sent',error:null,sent_at:'2026-11-28T07:00:00Z'}]},members:[{id:'u1',email:'admin@agence.fr',name:'Alice Martin',role:'admin'}]});
    },'/ereputation/watch','campaign='+cid);
    assert.ok(watch.includes('Score de réputation expliqué')&&watch.includes('>62<')&&watch.includes('Bonne réputation')&&watch.includes('▼ 4 depuis le'),'Lot 3 : score, niveau et évolution');
    assert.ok(watch.includes('aria-label="Pourquoi ce score"')&&watch.includes('Ce qui pèse le plus')&&watch.includes('−6,2 pts')&&watch.includes('Non mesuré'),'Lot 3 : résumé et facteurs chiffrés, composante non mesurée');
    assert.ok(!watch.includes('javascript:alert(2)'),'Lot 3 : lien de facteur non http(s) neutralisé');
    assert.ok(watch.includes('Mention critique : Acme Lille')&&watch.includes('e-mail envoyé')&&watch.includes('aria-label="Marquer comme traitée"'),'Lot 3 : alertes avec traitement');
    assert.ok(watch.includes('Plan « Alerte » ouvert')&&watch.includes('fait par admin@agence.fr')&&watch.includes('Clôturer le plan'),'Lot 3 : plan de crise et actions');
    assert.ok(watch.includes('Mode recette')&&watch.includes('Alice Martin (admin@agence.fr)')&&watch.includes('Envoyer un test'),'Lot 3 : e-mails internes, destinataires de l’agence');
    assert.ok(watch.includes('aria-label="Corriger le sentiment"'),'Lot 3 : correction manuelle du sentiment');
    assert.ok(watch.includes('Vérification requise')&&watch.includes('Reprendre')&&watch.includes('Annuler'),'Veille : passage en attente avec reprise et annulation');
    assert.ok(watch.includes('2 nouveauté(s) · 1 disparu(s) · 3 déplacé(s)')&&watch.includes('Relevé de référence'),'Veille : nouveautés, disparus, déplacés et référence');
    assert.ok(watch.includes('2 nouveauté(s), 1 négative(s)')&&watch.includes('Nouveau')&&watch.includes('Négatif'),'Veille : fil des mentions avec nouveautés et sentiment');
    assert.ok(!watch.includes('javascript:alert')&&watch.includes('Article piégé'),'Veille : lien non http(s) neutralisé');
    assert.ok(watch.includes('▲ 1')&&watch.includes('4,2/5')&&watch.includes('128 avis')&&watch.includes('réponse publiée'),'Veille : évolution SERP, note et avis');
    assert.ok(watch.includes('Profil navigateur manquant : Bing'),'Veille : profil navigateur manquant signalé');
    assert.ok(watch.includes('aria-label="Qualifier"')&&watch.includes('aria-label="Ignorer"'),'Veille : qualification des mentions');
    console.log('✓ E-réputation : écran Veille (passages, fil, SERP, avis, réglages, score expliqué, alertes, crise, e-mails) rendu');

    // ── Mode Google « mon Chrome » (étape 3) : réglage, carte d'exécution, passage en attente du PC.
    const deviceView=render(WatchPage,c=>{
      c.setQueryData(['erep-campaigns',{showArchived:false}],campaigns);
      c.setQueryData(['erep-watch',cid],{settings:{...settings,googleMode:'device'},queries:['"Acme Lille"'],cloudConfigured:true,profiles:{google_search:false,bing:true,google_maps:true,pagesjaunes:false},lastRun:null,deviceTasks:2});
      c.setQueryData(['erep-watch',cid,'device-tasks'],[
        {runId:'r3',stepIndex:0,campaignId:cid,query:'"Acme Lille"',depth:20,since:'2026-11-29T03:46:00Z',expiresAt:'2026-11-30T03:46:00Z',message:null},
        {runId:'r3',stepIndex:1,campaignId:cid,query:'"Acme Lille" avis',depth:20,since:'2026-11-29T03:46:00Z',expiresAt:'2026-11-30T03:46:00Z',message:null}]);
      c.setQueryData(['erep-watch',cid,'runs'],[{id:'r3',kind:'daily',depth:20,status:'awaiting_device',message:'2 requête(s) Google attendent le PC : ouvrez GrowthOS dans Chrome pour les exécuter.',
        steps:[{type:'serp',source:'google_search',query:'"Acme Lille"',status:'awaiting_device',message:'En attente du PC'},{type:'serp',source:'google_search',query:'"Acme"',status:'completed',items:12,via:'device'}],
        stats:{steps:2,newItems:0,dropped:0,moved:0,baseline:false,awaitingDevice:1},createdAt:'2026-11-29T03:46:00Z',finishedAt:null}]);
      for(const k of ['mentions','serp','reviews'])c.setQueryData(['erep-watch',cid,k,...(k==='mentions'?['new']:[])],k==='mentions'?{counts:{total:0,new:0,newSinceBaseline:0,negative:0},mentions:[]}:k==='serp'?[]:{stats:[],reviews:[]});
    },'/ereputation/watch','campaign='+cid);
    assert.ok(deviceView.includes('Exécuter les requêtes Google sur ce PC')&&deviceView.includes('2 requête(s) en attente du PC')&&deviceView.includes('Exécuter sur ce PC'),'Mode PC : carte d’exécution avec le nombre de requêtes en attente');
    assert.ok(deviceView.includes('En attente du PC')&&deviceView.includes('attendent le PC')&&deviceView.includes('Reprendre')&&deviceView.includes('Annuler'),'Mode PC : passage « En attente du PC » avec reprise et annulation');
    const cloudAt=deviceView.indexOf('Google via le navigateur cloud'),chromeAt=deviceView.indexOf('Google via mon Chrome (ce PC)');
    assert.ok(cloudAt>0&&chromeAt>cloudAt&&deviceView.slice(cloudAt,chromeAt).includes('checked=""')&&!deviceView.slice(deviceView.lastIndexOf('erep-google-mode',cloudAt),cloudAt).includes('checked=""'),'Mode PC : réglage Google « mon Chrome » sélectionné');
    assert.ok(!deviceView.includes('Profil navigateur manquant : Google'),'Mode PC : pas de profil cloud Google exigé');

    // Envoi des résultats lus par l'extension : accusé seulement après enregistrement (ou refus définitif).
    const ready=(i,status='completed')=>({runId:'r3',stepIndex:i,query:'q'+i,depth:20,state:'ready',acked:false,note:null,outcome:{status,results:[{url:'https://a.example/',position:1}],message:null}});
    const posted=[],acked=[],codes={0:200,1:409,2:500,3:400};
    const post=async b=>{posted.push(b);const c=codes[b.stepIndex];if(c!==200){const e=new Error('x');e.response={status:c,data:{error:'Erreur '+c}};throw e;}};
    const ack=async t=>acked.push(t.stepIndex);
    const failures={};
    const erepRun={batchId:'b',status:'finished',createdAt:0,nextAt:null,tasks:[ready(0),ready(1),ready(2),ready(3),{...ready(4),state:'reading',outcome:null}]};
    let r=await syncErepRun(erepRun,post,ack,failures);
    assert.ok(r.sent===1&&acked.join()==='0,1'&&r.errors.length===2&&posted.length===4&&posted[0].results.length===1,'Synchronisation : reçu → accusé ; déjà traité (409) → accusé ; erreur serveur → conservé');
    r=await syncErepRun(erepRun,post,ack,failures);
    assert.ok(acked.includes(3)&&!acked.includes(2)&&!acked.includes(4),'Synchronisation : un refus 400 répété est abandonné, une erreur serveur est réessayée');
    console.log('✓ E-réputation : mode Google « mon Chrome » (réglage, carte d’exécution, envoi des résultats)');
  `},outfile:join(temp,'test.mjs'),platform:'node',format:'esm',bundle:true,jsx:'automatic',
    tsconfig:join(root,'artifacts/growthos/tsconfig.json'),loader:{'.css':'empty'},plugins:[{name:'no-browser-transport',setup(b){
      b.onLoad({filter:/\/lib\/api-client\.ts$/},()=>({contents:'export default {get(){throw Error("Unexpected SSR request")}};',loader:'ts'}));
    }}],banner:{js:"import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);"},logLevel:'warning'});
  await import(pathToFileURL(join(temp,'test.mjs')).href);
}finally{await rm(temp,{recursive:true,force:true});}
