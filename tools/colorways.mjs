import { readFileSync,writeFileSync,mkdirSync,existsSync } from "node:fs";
import { configOf } from "./config.mjs";
import { buildVariant,inventory } from "./workbench.mjs";
import { readText } from "./files.mjs";
import { decodePNG } from "./voxel_render.mjs";
import { encodePNG } from "./png.mjs";

export function colorways(id,cfgOrPath,check=false,sets=false,art=false){
  const cfg=configOf(cfgOrPath);
  const job=cfg.generation.jobs?.[id]??{};
  if(art&&sets)throw Error("Choose --styles or --kits");
  if(!/^[a-z0-9_-]+$/i.test(id)||(!art&&(!job.colorways||!Object.hasOwn(cfg.generation.jobs,id))))
    throw Error(cfg.file+": unknown colorway set "+id);
  const dir=cfg.paths.export+(art?"/styles/":sets?"/kits/":"/looks/")+id;
  function save(key,bytes){
    const path=dir+"/"+key;
    if(existsSync(path)&&readFileSync(path).equals(bytes))return;
    if(check)throw Error("Out of date: "+path);
    mkdirSync(dir,{recursive:true});
    writeFileSync(path,bytes);
  }
  const options=art?inventory(cfg).profiles.map(p=>({title:p.title,value:{style:p.id}})):
    sets?[{},...inventory(cfg).presets.filter(p=>p.value.id===id&&p.value.set)]:["",...Object.keys(job.colorways)].map(colorway=>({value:{colorway}}));
  if(!options.length)throw Error(cfg.file+": no generation.artStyles");
  const names=new Set();
  const items=options.map(({value={},title})=>{
    const params={id,view:job.preview?.view??"34",mode:cfg.edges.mode,seed:job.seed,colorway:"",
      ...(cfg.edges.mode==="micro"||cfg.edges.mode==="custom"?{bevel:cfg.edges[cfg.edges.mode]}:{}),...value};
    const {files,clips,id:asset}=buildVariant(params,cfg);
    const name=art?params.style:sets?asset:params.colorway||"default";
    if(names.has(name))throw Error(cfg.file+": duplicate preview name "+name);
    names.add(name);
    save(name+".preset.json",Buffer.from(JSON.stringify(params,null,2)+"\n"));
    const variant=suffix=>{
      const key=asset+suffix;
      const bytes=files[key+".glb"],preview=files[key+".png"],scene=Buffer.from(files[key+".vhkscene"],"base64");
      save(name+suffix+".glb",Buffer.from(bytes,"base64"));
      save(name+suffix+".vhkscene",scene);
      return {bytes,preview,triangles:JSON.parse(scene).triangles,animated:!!clips.length};
    };
    return {id:art?id+"-"+name:sets?asset:params.colorway?id+"-"+params.colorway:id,name:title??job.colorways?.[params.colorway]?.title??job.title??id,
      type:job.category??id,seed:job.seed,...variant(""),lod:job.lod?variant(".lod1"):undefined};
  });
  const html=readText(new URL("./gallery.html",import.meta.url)).replace("/*SLOTS*/","null")
    .replace("/*DATA*/",()=>JSON.stringify(items).replaceAll("<","\\u003c"));
  save("Looks.html",Buffer.from(html));
  const size=360,width=size*items.length,pixels=Buffer.alloc(width*size*4);
  for(const [index,item] of items.entries()){
    const src=decodePNG(Buffer.from(item.preview,"base64"));
    if(src.width!==2*size||src.height!==2*size)throw Error(id+": expected a double resolution preview");
    for(let y=0;y<size;y++)for(let x=0;x<size;x++){
      const i=8*(y*src.width+x),o=4*(y*width+index*size+x);
      for(let k=0;k<4;k++){
        const a=i+k,b=a+4*src.width;
        pixels[o+k]=Math.round((src.rgba[a]+src.rgba[a+4]+src.rgba[b]+src.rgba[b+4])/4);
      }
    }
  }
  save("Lineup.png",encodePNG(width,size,pixels));
  return dir;
}
if(process.argv[1]?.endsWith("colorways.mjs")){
  try{console.log(colorways(process.argv[2],undefined,process.argv.includes("--check"),process.argv.includes("--kits"),process.argv.includes("--styles")))}
  catch(e){console.error(e.message);process.exitCode=1}
}
