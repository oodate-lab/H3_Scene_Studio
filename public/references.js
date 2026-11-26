// Shared deterministic reference policy; browser and runner use the same ID/order rules.
export const tags = x => [...new Set((Array.isArray(x) ? x : String(x || '').split(/[,、\n]/)).map(x=>String(x).trim()).filter(Boolean))];
export function initScene(s) {
  if (!s.references) s.references={selected:[],excluded:[],locked:false,review:'要確認：このシーンの参照画像を選択してください'};
  const r=s.references;
  r.selected ||= []; r.excluded ||= []; r.locked=!!r.locked;
  s.characters=tags(s.characters); s.locations=tags(s.locations); s.tags=tags(s.tags);
  s.pictureBindings ||= {};
  if (s.inheritPrevious === undefined) {s.inheritPrevious=s.transition==='inherit'; s.inheritanceReview=s.inheritPrevious;}
  return r;
}
export function promptImageIds(s,kind='ref') {
  initScene(s);
  if(kind==='base' || s.keyframe || s.endFrame)return [...(s.keyframe||s.inheritPrevious?[s.keyframe||'previous-frame']:[]),...(s.endFrame?[s.endFrame]:[])];
  return [...s.references.selected.map(e=>e.imageId),...(s.inheritPrevious?['previous-frame']:[])];
}
export function bindPictures(s) {
  const r=initScene(s);
  const ids=promptImageIds(s);
  for (const m of [s.prompt,s.endState,s.continuityNotes,s.synopsis].filter(Boolean).join('\n').matchAll(/<Picture\s+(\d+)>/g)) {
    const n=+m[1];
    if (!s.pictureBindings[n] && ids[n-1]) s.pictureBindings[n]=ids[n-1];
  }
}
export function addReference(s,image,role=image.role||'character') {
  const r=initScene(s); r.excluded=r.excluded.filter(id=>id!==image.id);
  const entry=r.selected.find(e=>e.imageId===image.id);
  if(entry) Object.assign(entry,{role,origin:'manual',reason:'手動指定'});
  else r.selected.push({imageId:image.id,role,origin:'manual',reason:'手動指定'});
  bindPictures(s); r.review='';
}
export function removeReference(s,id) {
  const r=initScene(s); bindPictures(s);
  r.selected=r.selected.filter(e=>e.imageId!==id); r.excluded=[...new Set([...r.excluded,id])];
}
export function autoSelect(s,catalog) {
  const r=initScene(s); if(r.locked)return false; bindPictures(s);
  const manual=r.selected.filter(e=>e.origin==='manual'&&!r.excluded.includes(e.imageId));
  const selected=[...manual];
  for(const a of catalog) {
    if(r.excluded.includes(a.id)||selected.some(e=>e.imageId===a.id))continue;
    const role=a.role||'character'; let reason='';
    if(role==='character' && tags(a.characters).some(t=>s.characters.includes(t)))reason='登場人物一致';
    if(role==='scene' && (tags(a.locations).some(t=>s.locations.includes(t))||tags(a.sceneIds).includes(s.id)))reason='場所・シーン指定一致';
    if(!reason && tags(a.autoSceneIds).includes(s.id) && !(role==='scene' && tags(a.locations).length && s.locations.length && !tags(a.locations).some(t=>s.locations.includes(t))) && !(role==='character' && tags(a.characters).length && s.characters.length && !tags(a.characters).some(t=>s.characters.includes(t))))reason='画像分析によるシーン一致';
    if(reason && (!tags(a.tags).length || !s.tags.length || tags(a.tags).some(t=>s.tags.includes(t))))selected.push({imageId:a.id,role,origin:'auto',reason});
  }
  r.selected=selected; r.review=selected.length?'':'要確認：一致する人物・場所情報が不足しています'; bindPictures(s); return true;
}
export function resetReferences(s) {s.references={selected:[],excluded:[],locked:false,review:'要確認：リセットしました'};}
export function continuitySignature(previous,s) {return JSON.stringify([previous?.id,tags(previous?.characters).sort(),tags(previous?.locations).sort(),tags(s.characters).sort(),tags(s.locations).sort()]);}
export function needsInheritanceConfirmation(previous,s) {
  if(!s.inheritPrevious)return false;
  const same=previous && s.characters.length && s.locations.length && JSON.stringify([...s.characters].sort())===JSON.stringify(tags(previous.characters).sort()) && JSON.stringify([...s.locations].sort())===JSON.stringify(tags(previous.locations).sort());
  return (s.inheritanceReview||!same) && s.inheritanceConfirmed!==continuitySignature(previous,s);
}
export function resolveReferences(s,catalog) {
  const r=initScene(s), seen=new Set();
  if(!Array.isArray(r.selected)||!Array.isArray(r.excluded))throw Error(`${s.id}: 参照設定の形式が不正です`);
  return r.selected.map(e=>{
    if(seen.has(e.imageId))throw Error(`${s.id}: 参照画像IDが重複しています`); seen.add(e.imageId);
    const a=catalog.find(a=>a.id===e.imageId); if(!a)throw Error(`${s.id}: 参照先が削除されています (${e.imageId})`);
    if(!['character','scene'].includes(e.role))throw Error(`${s.id}: 参照用途が不正です`);
    if(r.excluded.includes(e.imageId))throw Error(`${s.id}: 選択と除外が矛盾しています`);
    return {...a,...e,assetId:a.assetId||a.id};
  });
}
export function renderPicturePrompt(s,sentIds) {
  return s.prompt.replace(/<Picture\s+(\d+)>/g,(_,n)=>{
    const id=s.pictureBindings[n];
    if(!id)throw Error(`${s.id}: Picture ${n} の画像IDが未確定です。「Picture対応を確定」で確認してください`);
    const i=sentIds.indexOf(id); if(i<0)throw Error(`${s.id}: Picture ${n} の参照画像が解除・削除されています (${id})。プロンプトを修正してください`);
    return `<Picture ${i+1}>`;
  });
}
