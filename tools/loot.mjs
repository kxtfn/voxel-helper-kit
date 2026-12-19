import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { configOf } from "./config.mjs";
import { loadCatalog } from "./catalog.mjs";
import { readText } from "./files.mjs";
import { viewFor } from "./art_preview.mjs";
import { buildMesh } from "./scene.mjs";
import { studioFrame } from "./studio.mjs";
import { renderRGBA } from "./voxel_render.mjs";
import { eulerZYX, mulCF } from "./pose.mjs";
import { encodePNG } from "./png.mjs";

// A black/white matte pair recovers coverage even on black, white and antialiased edges.
// Disable shadows and bloom so no backdrop contributes to the final sprite.
export function sprite(scene,rotation,size,mesh=buildMesh(scene)){
  const transform=rotation&&eulerZYX(...rotation);
  const boxes=transform?scene.restBoxes.map(b=>({...b,cf:mulCF(transform,b.cf)})):scene.restBoxes;
  const camera=viewFor(boxes,rotation?"front":"34");
  function pass(background){
    const opts={width:size,height:size,background,edges:false,bloom:false,shadow:false};
    return (mesh.maps||mesh.repaired?studioFrame(mesh,scene.restBoxes,boxes,camera,opts):renderRGBA(boxes,camera,opts)).rgba;
  }
  const pixels=pass("#000000"),white=pass("#FFFFFF");
  for(let i=0;i<pixels.length;i+=4){
    const delta=white[i]-pixels[i]+white[i+1]-pixels[i+1]+white[i+2]-pixels[i+2];
    const alpha=255-Math.round(delta/3);
    pixels[i+3]=alpha;
    if(alpha!==255)for(let k=i;k<i+3;k++)pixels[k]=alpha?Math.min(255,Math.round(pixels[k]*255/alpha)):0;
  }
  return pixels;
}

export function loot(cfgOrPath,check=false){
  const cfg=configOf(cfgOrPath),{size,columns,items,grades}=cfg.generation.loot??{};
  const fail=msg=>{throw Error(cfg.file+": generation.loot: "+msg)};
  if(!Array.isArray(items)||!items.length||!Number.isInteger(size)||size<1||
      !Number.isInteger(columns)||columns<1||columns>items.length)fail("expected items, positive size and valid column count");
  const width=columns*size,height=Math.ceil(items.length/columns)*size;
  if(width>4096||height>4096)fail("atlas exceeds 4096 pixels per side, reduce size or change columns");
  const catalog=loadCatalog(cfg),seen=new Set();
  for(const [i,item] of items.entries()){
    const {id,title,category,rarity,rotation}=item??{};
    if(!catalog.ids.includes(id)||seen.has(id))fail("items["+i+"]: unknown or duplicate model "+id);
    seen.add(id);
    const grade=grades?.[rarity];
    if(!Object.hasOwn(cfg.rarities,rarity)||!/^#[0-9a-f]{6}$/i.test(grade?.color)||
        ![title,category,grade?.title].every(s=>typeof s==="string"&&s.trim()))fail(id+": invalid title, category or grade "+rarity);
    if(rotation!==undefined&&(!Array.isArray(rotation)||rotation.length!==3||!rotation.every(Number.isFinite)))
      fail(id+": expected rotation [x,y,z] in degrees");
  }
  const dir=cfg.paths.export+"/loot";
  if(!check)mkdirSync(dir+"/icons",{recursive:true});
  const stale=[];
  function save(name,bytes){
    const file=dir+"/"+name;
    if(existsSync(file)&&readFileSync(file).equals(bytes))return;
    if(check)stale.push(file);
    else writeFileSync(file,bytes);
  }
  const atlas=Buffer.alloc(width*height*4),icons=[];
  const sprites=items.map(({id,title,category,rarity,rotation},i)=>{
    const x=(i%columns)*size,y=Math.floor(i/columns)*size;
    const rgba=sprite(catalog.build(id),rotation,size),file="icons/"+id+".png";
    for(let row=0;row<size;row++)atlas.set(rgba.subarray(row*size*4,(row+1)*size*4),((y+row)*width+x)*4);
    const png=encodePNG(size,size,rgba);
    save(file,png);icons.push(png.toString("base64"));
    return {id,title,category,rarity,file,x,y,unityY:height-y-size};
  });
  const image=encodePNG(width,height,atlas);
  const manifest={schema:1,texture:"Loot.png",width,height,size,grades,sprites};
  save(manifest.texture,image);
  save("Loot.json",Buffer.from(JSON.stringify(manifest,null,2)+"\n"));
  const payload={manifest,icons,atlas:image.toString("base64")};
  const page=readText(new URL("loot.html",import.meta.url)).replace("/*DATA*/",()=>JSON.stringify(payload).replaceAll("<","\\u003c"));
  save("Loot.html",Buffer.from(page));
  if(stale.length)throw Error("Out of date: "+stale.join(", "));
  return dir+"/Loot.html";
}

if(process.argv[1]?.endsWith("loot.mjs")){
  try{console.log(loot(undefined,process.argv.includes("--check")))}
  catch(e){console.error(e.message);process.exitCode=1}
}
