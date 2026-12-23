// Simulated /object_info for the synthetic UI fixture. Live installation remains authoritative.
export function vedaInfo(ui){
 const info={};
 const widgets={SaveVideo:['filename_prefix','format','codec'],ResolutionSelector:['aspect_ratio','megapixels','multiple'],VAELoader:['vae_name'],KSamplerSelect:['sampler_name'],BasicScheduler:['scheduler','steps','denoise'],UNETLoader:['unet_name','weight_dtype'],CLIPLoader:['clip_name','type','device'],RandomNoise:['noise_seed'],CreateVideo:['fps','bit_depth'],ComfyMathExpression:['expression'],PrimitiveFloat:['value'],MiniMaxH3ReferenceToVideo:['prompt','width','height','length','resize_mode'],LoadImage:['image'],PrimitiveStringMultiline:['value'],ComfySwitchNode:['switch'],PrimitiveInt:['value'],LoraLoaderModelOnly:['lora_name','strength_model'],PrimitiveBoolean:['value'],VedaSparseAttention:['predictor','query_tile','key_tile','start','end','enabled']};
 for(const n of ui.nodes){if(['MarkdownNote','Note'].includes(n.type))continue;
  const required={},order=[];for(const i of n.inputs||[]){if(i.widget)continue;required[i.name]=[n.type==='ComfySwitchNode'&&i.name.startsWith('on_')?'COMFY_MATCHTYPE_V3':i.type];order.push(i.name);}
  let index=0;for(const name of widgets[n.type]||[]){const value=n.widgets_values?.[index++];const type=typeof value==='boolean'?'BOOLEAN':typeof value==='number'?(Number.isInteger(value)?'INT':'FLOAT'):'STRING';const opt={};if(name==='noise_seed'||(n.type==='PrimitiveInt'&&name==='value')){opt.control_after_generate=true;index++;}required[name]=[type,opt];order.push(name);}
  info[n.type]={input:{required},input_order:{required:order},output:(n.outputs||[]).map(o=>n.type==='ComfySwitchNode'?'COMFY_MATCHTYPE_V3':o.type),output_node:n.type==='SaveVideo'};
 }
 info.LoadImage.output=['IMAGE','MASK'];return info;
}
