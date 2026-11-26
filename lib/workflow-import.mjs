import {assert} from './project.mjs';
// UI widget positions are interpreted with the connected server's object_info,
// not a hard-coded list of third-party node classes.
export function fromUiWorkflow(raw,info){
 assert(info,'通常形式のワークフロー読込にはComfyUIへの接続が必要です（API形式なら読込時の接続は不要）');
 assert(raw.nodes.length<=2000,'ワークフローのノード数が不正です');
 assert(!raw.definitions?.subgraphs?.length,'サブグラフはComfyUIからAPI形式で書き出してください');
 const nodes=new Map(raw.nodes.map(n=>[String(n.id),n])),links=new Map((raw.links||[]).map(l=>[l[0],l]));
 const result={};
 const resolve=(linkId,seen=new Set())=>{
  assert(!seen.has(linkId),'リルート・バイパス接続が循環しています');seen.add(linkId);
  const link=links.get(linkId);assert(Array.isArray(link),`リンク ${linkId} が不正です`);
  const source=nodes.get(String(link[1]));assert(source,`リンク ${linkId} のノードが存在しません`);
  if(source.type==='Reroute')return resolve(source.inputs?.[0]?.link,seen);
  if(source.mode===4){const type=source.outputs?.[link[2]]?.type;const matches=(source.inputs||[]).filter(i=>i.link!=null&&(i.type===type||i.type==='*'||type==='*'));assert(matches.length===1,`${source.id}: バイパス先が曖昧です。ComfyUIからAPI形式で書き出してください`);return resolve(matches[0].link,seen);}
  assert(source.mode!==2,`${source.id}: 無効ノードが接続されています`);
  return [String(link[1]),link[2]];
 };
 for(const node of raw.nodes){
  if(['MarkdownNote','Note','Reroute'].includes(node.type)||node.mode===2||node.mode===4)continue;
  assert(!String(node.type).includes('Subgraph'),`${node.id}: サブグラフはAPI形式で書き出してください`);
  const meta=info[node.type];assert(meta,`${node.id}: ${node.type} が未インストールです`);
  const specs={...meta.input?.required,...meta.input?.optional},inputs={};
  const order=[...(meta.input_order?.required||Object.keys(meta.input?.required||{})),...(meta.input_order?.optional||Object.keys(meta.input?.optional||{}))];
  const values=node.widgets_values||[];assert(Array.isArray(values),`${node.id}: 独自ウィジェット形式です。API形式で書き出してください`);
  let index=0;
  for(const name of order){
   const [type,opts={}]=specs[name]||[],port=node.inputs?.find(i=>i.name===name);
   const widget=Array.isArray(type)||['INT','FLOAT','BOOLEAN','STRING','COMBO'].includes(type);
   if(!widget||(opts.forceInput&&!port?.widget))continue;
   assert(index<values.length,`${node.id}.${name}: ウィジェット値が不足しています。API形式で書き出してください`);
   const value=values[index++];if(port?.link==null)inputs[name]=value;
   if((opts.control_after_generate||['seed','noise_seed'].includes(name))&&['fixed','increment','decrement','randomize'].includes(values[index]))index++;
  }
  for(const port of node.inputs||[])if(port.link!=null)inputs[port.name]=resolve(port.link);
  result[String(node.id)]={class_type:node.type,inputs,_meta:{title:node.title||node.type}};
 }
 return result;
}
export function compatibleTypes(actual,expected){
 if(actual===expected)return true;
 if(actual==='COMFY_MATCHTYPE_V3'||expected==='COMFY_MATCHTYPE_V3')return true;
 if(Array.isArray(actual)&&expected==='COMBO')return true;
 if(typeof actual!=='string'||typeof expected!=='string')return false;
 const a=actual.split(',').map(s=>s.trim()),b=expected.split(',').map(s=>s.trim());
 return a.includes('*')||b.includes('*')||a.some(t=>b.includes(t));
}
