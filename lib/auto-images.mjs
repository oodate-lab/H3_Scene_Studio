import {createHash} from 'node:crypto';
import {analyzeImages} from './codex.mjs';
import {reflectScenes} from './planning.mjs';
export async function autoLoadedImages(input,assets,settings={},signal,onProgress=()=>{}){
 const sources=structuredClone(input.promptImages||[]), catalog=structuredClone(input.generationCatalog||[]);
 const loaded=new Set(input.loadedImageIds||[]), pool=[...sources,...catalog];
 for(const a of pool){const physical=assets.get(a.assetId||a.id);a.contentHash=physical.contentHash||createHash('sha256').update(await assets.bytes(physical.id)).digest('hex');}
 const ready=a=>a.metadataManual||a.analysis?.status==='ready';
 const metadata=['role','characters','locations','tags','description','analysis','analysisSuggested','autoSceneIds'];
 // Reuse content-based annotations, without changing stable logical IDs or manual metadata.
 for(const a of pool.filter(a=>loaded.has(a.id)&&!a.metadataManual)){
  const same=pool.find(b=>b.id!==a.id&&b.contentHash===a.contentHash&&ready(b));
  if(same){for(const k of metadata)if(same[k]!==undefined)a[k]=structuredClone(same[k]);a.analysis ||= {status:'ready',reason:'同一画像の手動タグを再利用'};a.sourceImageId=same.id;}
 }
 const pending=pool.filter(a=>loaded.has(a.id)&&!ready(a));
 if(pending.length){const unique=[...new Map(pending.map(a=>[a.contentHash,a])).values()];
  const result=await analyzeImages({...input,promptImages:unique},assets,settings,signal,p=>onProgress({...p,images:undefined}));
  for(const a of pending){const b=result.images.find(b=>b.contentHash===a.contentHash);for(const k of metadata)if(b?.[k]!==undefined)a[k]=structuredClone(b[k]);}
 }
 // Newly analysed source materials also supply identical generation images.
 for(const a of catalog.filter(a=>!a.metadataManual)){const b=sources.find(b=>b.contentHash===a.contentHash&&ready(b));if(b){for(const k of metadata)if(b[k]!==undefined)a[k]=structuredClone(b[k]);a.sourceImageId=b.id;}}
 // Duplicate uploads within one catalog reuse its existing logical image, never filenames.
 const dedup=list=>{const result=[];for(const a of list){const existing=result.find(b=>b.contentHash===a.contentHash);if(existing&&loaded.has(a.id))continue;result.push(a);}return result;};
 const images=sources, generation=dedup(catalog), project=structuredClone(input.previousProject||null);
 let reflected={generationCatalog:generation};
 if(project){
  // Only generation candidates are auto-connected. Prompt-only materials stay separate.
  reflected=reflectScenes(project,generation,generation,null,{usePlannerChoices:false});
  for(const a of [...images,...reflected.generationCatalog]){
   a.sceneIdsAssigned=project.segments.filter(s=>s.references.selected.some(e=>e.imageId===a.id)||s.references.selected.some(e=>reflected.generationCatalog.find(g=>g.id===e.imageId)?.contentHash===a.contentHash)).map(s=>s.id);
   a.sceneNumbers=a.sceneIdsAssigned.map(id=>project.segments.findIndex(s=>s.id===id)+1);
  }
  project.planning={...(project.planning||{}),images,generationCatalog:reflected.generationCatalog,analyzedAt:new Date().toISOString()};
 }
 return {analysisOnly:true,images,project,generationCatalog:reflected.generationCatalog,automatic:true};
}
