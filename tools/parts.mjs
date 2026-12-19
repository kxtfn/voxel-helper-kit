import { FORMS, FORM_ARGS } from "./geometry.mjs";
import { readPath,checkPath } from "./sweep.mjs";
import { parseColour } from "./bbmodel.mjs";
import { toneHex } from "./colors.mjs";

// Keep in sync with parseBBT: a colour or #tag does not start a comment.
const codeOf=line=>line.replace(/^#.*$|(?:^|\s)#(?:\s.*)?$/, "");
const validPosition=xyz=>Array.isArray(xyz)&&xyz.length===6&&xyz.every((n,i)=>
  Number.isSafeInteger(n)&&(i<3?Math.abs(n)<=4096:n>=1&&n<=256));

// Work on a private copy of the BBT text. Keep comments, material tags and mirror directives.
export function partEditor(edits=[],fail,tones,materials={}){
  if(!Array.isArray(edits)||edits.length>128)fail("expected at most 128 part edits");
  const parts=[],sources=new Map(),pending=new Map(),labels=new Map();
  for(const entry of edits){
    if(!entry||typeof entry.key!=="string"||pending.has(entry.key))fail("invalid or duplicate part key");
    for(const field of ["hidden","added"])
      if(entry[field]!==undefined&&typeof entry[field]!=="boolean")fail(entry.key+": invalid "+field);
    pending.set(entry.key,entry);
  }
  function transform(id,text){
    const input=text;
    if(tones)text=text.split("\n").map(line=>{
      const code=codeOf(line);
      return code.replace(/#[0-9a-f]{6}\b/gi,hex=>tones[hex.toUpperCase()]??hex)+line.slice(code.length);
    }).join("\n");
    const lines=text.split("\n"),palette={},occurrences=new Map();
    // Insert authored blocks before parsing, so form expansion, mirrors and picking
    // use exactly the same pipeline as the source model.
    const added=new Set();
    for(const patch of pending.values()){
      if(patch.added!==true||!patch.key.startsWith(id+"/"))continue;
      const [,group,name,...extra]=patch.key.split("/");
      const groupAt=lines.findIndex(line=>{
        const [op,key]=line.trim().split(/\s+/);
        return op==="group"&&key===group;
      });
      if(groupAt<0||extra.length||!name||!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(name)||
         !validPosition(patch.xyz)||typeof patch.color!=="string"||!/^#[0-9a-f]{6}$/i.test(patch.color))
        fail(patch.key+": invalid new block, group, dimensions or colour");
      if(lines.some(line=>{
        const [kind,g,n]=line.trim().split(/\s+/);
        return g===group&&n===name&&["box","boxm",...FORMS].includes(kind);
      }))fail(patch.key+": block already exists");
      const mirrorAt=lines.findIndex(line=>{
        const [op,src]=line.trim().split(/\s+/);return op==="mirror"&&src===group;
      });
      lines.splice(mirrorAt>=0?mirrorAt:lines.length-Number(lines.at(-1)===""),0,
        "box "+group+" "+name+" "+patch.xyz.join(" ")+" primary"+patch.color.toUpperCase());
      added.add(patch.key);
    }
    let changed=text!==input;
    const out=[];
    const label=(copy=false,finish)=>labels.set(id+":"+(out.length+1),{part:parts.length-1,copy,mirror:false,...(finish?{finish}:{})});
    for(const line of lines){
      const code=codeOf(line),comment=line.slice(code.length);
      const tokens=code.trim().split(/\s+/);
      if(tokens[0]==="palette")for(let i=1;i<tokens.length-1;i+=2)palette[tokens[i]]=tokens[i+1];
      if(!["box","boxm",...FORMS].includes(tokens[0])){out.push(line);continue}
      const [kind,group,name]=tokens,baseKey=id+"/"+group+"/"+name;
      const colour=parseColour(tokens[9]);
      if(!colour){out.push(line);continue}
      // Repeated block names are legal. Keep existing keys for first occurrences.
      const ordinal=(occurrences.get(baseKey)??0)+1;
      occurrences.set(baseKey,ordinal);
      const key=ordinal===1?baseKey:baseKey+"/"+ordinal;
      const xyz=tokens.slice(3,9).map(Number);
      const tags=tokens.slice(10).map(tag=>tag.replace(/^#/,""));
      const fields=FORM_ARGS[kind]??[];
      const args=Object.fromEntries(fields.map((k,i)=>[k,k==="path"?readPath(tokens[10+i],why=>fail(key+": "+why)):Number(tokens[10+i])]));
      const base=palette[colour.slot];
      const color=colour.rgb??(colour.tone&&/^#[a-f0-9]{6}$/i.test(base)?toneHex(base,colour.tone):base);
      parts.push({key,id,group,name,kind,...args,xyz,color,slot:colour.slot});
      const part=parts.at(-1);
      if(added.has(key))part.added=true;
      part.neon=tags.includes("neon");
      part.canBevel=!tags.some(tag=>["wedge","corner","cylinder"].includes(tag));
      const patch=pending.get(key);
      if(!patch){label();out.push(line);continue}
      pending.delete(key);changed=true;
      const reject=why=>fail(key+": "+why);
      function emit(value,copy){
        const row=[...tokens];
        if(copy)row[2]+="_copy";
        if(value.xyz!==undefined){
          if(!validPosition(value.xyz))reject("invalid position or dimensions");
          row.splice(3,6,...value.xyz);
        }
        const shape=value.shape??kind;
        if(!["box","boxm",...FORMS].includes(shape)||(shape==="boxm")!==(kind==="boxm"))reject("invalid shape");
        if(FORMS.includes(shape)&&Number(row[7])*Number(row[8])>1024)reject("reduce height or depth before generating a form");
        const params=(FORM_ARGS[shape]??[]).map(k=>{
          const n=value[k]??args[k];
          if(k==="path"){checkPath(n,reject);return n.map(p=>p.join(",")).join(";")}
          if(!Number.isSafeInteger(n)||(k==="wall"&&n<1))reject("invalid "+k);
          return n;
        });
        row.splice(10,fields.length,...params);
        row[0]=shape;
        if(value.color!==undefined){
          if(typeof value.color!=="string"||!/^#[0-9a-f]{6}$/i.test(value.color))reject("invalid color");
          row[9]=colour.slot+value.color.toUpperCase();
        }
        const {finish}=value;
        if(finish!==undefined){
          if(part.neon||!finish||typeof finish!=="object"||Array.isArray(finish)||!Object.keys(finish).length)
            reject("invalid finish or emissive block");
          for(const [field,n] of Object.entries(finish)){
            if(!["bevel","detail","chips","scratches","metal","rough","wear","mix","opacity"].includes(field)||
                !Number.isFinite(n)||n<0||n>1||(field==="bevel"&&(n===1||!part.canBevel)))
              reject("invalid finish."+field);
          }
        }
        if(value.material!==undefined){
          if(part.neon||typeof value.material!=="string"||!Object.hasOwn(materials,value.material))
            reject("invalid material "+value.material);
          label(copy,{...materials[value.material],...finish});
        }else label(copy,finish);
        out.push(row.join(" ")+(copy?"":comment));
      }
      if(patch.hidden!==true)emit(patch,false);
      if(patch.copy){
        if(typeof patch.copy!=="object"||!Array.isArray(patch.copy.xyz))reject("invalid copy");
        emit(patch.copy,true);
      }
    }
    const result=out.join("\n");
    if(changed)sources.set(id,result);
    return result;
  }
  function finish(){
    if(pending.size)fail("unknown part "+pending.keys().next().value);
    return {parts,sources};
  }
  return {transform,finish,trace:(id,line)=>labels.get(id+":"+line)};
}
