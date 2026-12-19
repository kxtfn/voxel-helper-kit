import { configOf } from "./config.mjs";
import { hexToRGB } from "./voxel_render.mjs";

export function styles(cfgOrPath){
  const cfg=configOf(cfgOrPath),profiles=cfg.generation.artStyles??{};
  const fields=["metal","rough","wear","detail","chips","scratches","gradient","occlusion","opacity"];
  const unit=n=>Number.isFinite(n)&&n>=0&&n<=1;
  for(const [id,p] of Object.entries(profiles)){
    const fail=k=>{throw Error(cfg.file+": generation.artStyles."+id+": invalid "+k)};
    if(!/^[a-z][a-z0-9_-]*$/.test(id)||typeof p?.title!=="string"||!p.title.trim())fail("name");
    if(!Array.isArray(p.ramp)||p.ramp.length!==3||p.ramp.some(c=>typeof c!=="string"||!/^#[0-9a-f]{6}$/i.test(c)))fail("ramp");
    if(!unit(p.mix))fail("mix");
    if(p.levels!==undefined&&(!Number.isInteger(p.levels)||p.levels<2||p.levels>256))fail("levels");
    if(!p.finish||typeof p.finish!=="object"||Array.isArray(p.finish))fail("finish");
    for(const [key,n] of Object.entries(p.finish))if(!fields.includes(key)||!unit(n))fail("finish."+key);
  }
  return profiles;
}

// Grade the assembled palette once, after equipment and layout tints.
export function styleScene(scene,profile,parts,params,materials={}){
  const ramp=profile.ramp.map(hexToRGB);
  const edits=new Map(params.edits?.map(e=>[e.key,e]));
  const restBoxes=scene.restBoxes.map(box=>{
    if(box.material==="neon")return box;
    const edit=edits.get(parts[box.pick.part].key);
    const local=box.pick.copy?edit?.copy:edit;
    const rgb=hexToRGB(box.color);
    const luma=(.2126*rgb[0]+.7152*rgb[1]+.0722*rgb[2])*2/255;
    const lo=luma<1?0:1,t=luma-lo;
    const color=local?.color??"#"+rgb.map((v,k)=>{
      const tone=ramp[lo][k]*(1-t)+ramp[lo+1][k]*t;
      const mixed=v+(tone-v)*profile.mix;
      const steps=(profile.levels??256)-1;
      return Math.round(Math.round(mixed*steps/255)*255/steps).toString(16).padStart(2,"0");
    }).join("").toUpperCase();
    const finish={metal:box.material==="metal"?1:0,rough:.65,wear:0,...box.finish,...profile.finish,...materials[local?.material],...local?.finish};
    finish.detail=local?.finish?.detail??params.detail??finish.detail;
    return {...box,color,finish};
  });
  return {...scene,restBoxes};
}
