// POSIX-only mock CLI validates separate image-analysis and image-free planning requests.
export const mockPlanner=`#!/usr/bin/env node
const fs=require('fs');let text='';process.stdin.on('data',b=>text+=b);process.stdin.on('end',()=>{
 const args=process.argv.slice(2),schema=JSON.parse(fs.readFileSync(args[args.indexOf('--output-schema')+1],'utf8')),input=JSON.parse(text.split('INPUT_JSON:\\n')[1]);
 if(!args.includes('read-only')||schema.additionalProperties!==false)process.exit(3);
 let result;
 if(schema.properties.images){
  const count=args.filter(a=>a==='--image').length;
  if(count!==input.batch.length || count>6)process.exit(4);
  result={images:input.batch.map((a,i)=>({imageId:a.id,role:'character',characters:[(a.id.endsWith('B')||a.name?.includes('B'))?'B':'A'],locations:[],sceneIds:[],tags:['red'],description:'A character with a red costume.',needsReview:false,reason:'visible character sheet'}))};
 }else{
  if(args.includes('--image'))process.exit(5);
  const durations=JSON.parse(text.match(/durations (\\[[^\\n]+?\\])/)[1]);
  result={mode:'anime',title:'mock',continuityBible:'stable',segments:durations.map((d,i)=>{
    const source=input.catalog[i%input.catalog.length];return {id:i===0?'a':i===1?'b':'scene_'+i,durationSeconds:d,prompt:source?'<Picture 1> waves.':'A landscape.',transition:'cut',synopsis:'wave',endState:'hand lowered',characters:source?.characters||[],locations:['field'],tags:source?.tags||[],continuityNotes:'only this character',referenceImageIds:source?[source.id]:[]};
  })};
 }
 if(process.env.H3_PLANNER_TRACE)fs.appendFileSync(process.env.H3_PLANNER_TRACE,JSON.stringify({stage:schema.properties.images?'analysis':'planning',imageCount:args.filter(a=>a==='--image').length,ids:input.batch?.map(a=>a.id)||input.catalog?.map(a=>a.id)})+'\\n');
 fs.writeFileSync(args[args.indexOf('--output-last-message')+1],JSON.stringify(result));
});
`;
