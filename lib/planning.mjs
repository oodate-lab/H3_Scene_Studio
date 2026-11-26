import {tags,initScene,autoSelect,bindPictures} from '../public/references.js';
import {assert} from './project.mjs';
export const ANALYSIS_BATCH_SIZE=6; // Request size, not a library count limit.
export function planningImages(input){
 const list=input.promptImages || input.imageCatalog || (input.refs||[]).map(id=>({id,assetId:id}));
 assert(Array.isArray(list),'構成資料の形式が不正です');
 const seen=new Set();return list.map(a=>{assert(a?.id && !seen.has(a.id),'構成資料の画像IDが重複・不正です');seen.add(a.id);return {...a,assetId:a.assetId||a.id};});
}
export function mergeAnnotations(images,annotations){
 const byId=new Map(annotations.map(a=>[a.imageId,a]));
 return images.map(image=>{const a=byId.get(image.id);if(!a)return {...image};
  assert(['character','scene'].includes(a.role),'画像の分析用途が不正です');
  return {...image,...(!image.metadataManual?{role:a.role,characters:tags(a.characters),locations:tags(a.locations),tags:tags(a.tags),autoSceneIds:tags(a.sceneIds),description:String(a.description||'')}:{}),analysis:{status:a.needsReview?'review':'ready',reason:String(a.reason||''),analyzedAt:new Date().toISOString()},analysisSuggested:a};
 });
}
export function reflectScenes(project,images,generationCatalog=[],previousProject=null,{usePlannerChoices=true}={}){
 const catalog=generationCatalog.map(a=>({...a}));
 const byId=new Map([...generationCatalog,...images].map(a=>[a.id,a]));
 for(const s of project.segments){
  const old=previousProject?.segments?.find(x=>x.id===s.id);if(old){s.references=structuredClone(old.references);s.enabled=old.enabled!==false;s.inheritPrevious=old.inheritPrevious;s.inheritanceConfirmed=old.inheritanceConfirmed;s.inheritanceReview=old.inheritanceReview;}
  initScene(s);
  if(old?.references?.locked)for(const field of ['prompt','endState','continuityNotes','synopsis','characters','locations','tags','pictureBindings','referenceImageIds'])if(old[field]!==undefined)s[field]=structuredClone(old[field]);
  const usable=[...byId.values()].filter(a=>a.analysis?.status==='ready'||a.metadataManual);
  let choices=usable;
  if(usePlannerChoices && Array.isArray(s.referenceImageIds)){
   assert(new Set(s.referenceImageIds).size===s.referenceImageIds.length,`${s.id}: AIの参照画像IDが重複しています`);
   for(const id of s.referenceImageIds)assert(byId.has(id),`${s.id}: AIが未登録画像を指定しました (${id})`);
   const ids=new Set(s.referenceImageIds);choices=usable.filter(a=>ids.has(a.id));
  }
  if(!s.references.locked){
   // Preserve manual additions/exclusions. Match roles and tags even for AI-suggested images.
   if(usePlannerChoices){
    const manual=s.references.selected.filter(e=>e.origin==='manual'&&!s.references.excluded.includes(e.imageId));
    const ordered=(s.referenceImageIds||[]).filter(id=>!s.references.excluded.includes(id)).map(id=>byId.get(id));
    for(const a of ordered){
     assert(!s.references.excluded.includes(a.id),`${s.id}: 手動除外画像をAIが指定しました (${a.id})`);
     assert(a.analysis?.status==='ready'||a.metadataManual,`${s.id}: 未確認画像をAIが指定しました (${a.id})`);
     assert(['character','scene'].includes(a.role),`${s.id}: 参照用途が不明です (${a.id})`);
     if(a.role==='character'&&tags(a.characters).length&&s.characters.length)assert(tags(a.characters).some(t=>s.characters.includes(t)),`${s.id}: キャラクター参照の人物が一致しません (${a.id})`);
     if(a.role==='scene'&&tags(a.locations).length&&s.locations.length)assert(tags(a.locations).some(t=>s.locations.includes(t))||tags(a.sceneIds).includes(s.id),`${s.id}: シーン参照の場所が一致しません (${a.id})`);
    }
    s.references.selected=[...manual,...ordered.filter(a=>!manual.some(e=>e.imageId===a.id)).map(a=>({imageId:a.id,role:a.role,origin:'auto',reason:'AI構成でシーンに割り当て'}))];
    s.references.review=ordered.length||manual.length||!images.length?'':'要確認：AIがこのシーンに使える画像を選択できませんでした';
   }else autoSelect(s,choices);
   if(usePlannerChoices){s.pictureBindings={};const ordered=Array.isArray(s.referenceImageIds)?s.referenceImageIds:s.references.selected.map(e=>e.imageId);
    ordered.forEach((id,i)=>s.pictureBindings[i+1]=id);bindPictures(s);
   }
   const count=s.references.selected.length+(s.inheritPrevious?1:0);
   if(count>9)s.references.review=`要確認：生成参照${count}枚。生成ノードの上限9枚以下へ手動で調整してください（自動削除しません）`;
  }
  // Add only chosen generation references to the independent catalog, not every planning image.
  for(const e of s.references.selected){const image=byId.get(e.imageId);if(!image)continue;const index=catalog.findIndex(a=>a.id===image.id);
   if(index<0)catalog.push({...image});else if(!catalog[index].metadataManual)catalog[index]={...catalog[index],...image};}
 }
 return {project,generationCatalog:catalog};
}
