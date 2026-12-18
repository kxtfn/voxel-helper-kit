import { FORMS } from "./geometry.mjs";
import { parseColour } from "./bbmodel.mjs";

// Work on a private copy of the BBT text. Keep comments, material tags and mirror directives.
export function partEditor(edits=[],fail,tones){
  if(!Array.isArray(edits)||edits.length>128)fail("expected at most 128 part edits");
  const parts=[],sources=new Map(),pending=new Map(),labels=new Map();
  for(const entry of edits){
    if(!entry||typeof entry.key!=="string"||pending.has(entry.key))fail("invalid or duplicate part key");
    pending.set(entry.key,entry);
  }
  function transform(id,text){
    const input=text;
    if(tones)text=text.replace(/#[0-9a-f]{6}\b/gi,hex=>tones[hex.toUpperCase()]??hex);
    const lines=text.split("\n"),palette={};
    let changed=text!==input;
    const out=[];
    const label=(copy=false)=>labels.set(id+":"+(out.length+1),{part:parts.length-1,copy,mirror:false});
    for(const line of lines){
      const tokens=line.trim().split(/\s+/);
      if(tokens[0]==="palette")for(let i=1;i<tokens.length-1;i+=2)palette[tokens[i]]=tokens[i+1];
      if(!["box","boxm",...FORMS].includes(tokens[0])){out.push(line);continue}
      const [kind,group,name]=tokens,key=id+"/"+group+"/"+name;
      const colour=parseColour(tokens[9]);
      if(!colour){out.push(line);continue}
      const xyz=tokens.slice(3,9).map(Number);
      parts.push({key,id,group,name,kind,wall:["arch","ring"].includes(kind)?Number(tokens[10]):undefined,xyz,color:colour.rgb??palette[colour.slot],slot:colour.slot});
      const patch=pending.get(key);
      if(!patch){label();out.push(line);continue}
      pending.delete(key);changed=true;
      const reject=why=>fail(key+": "+why);
      function emit(value,copy){
        const row=[...tokens];
        if(copy)row[2]+="_copy";
        if(value.xyz!==undefined){
          if(!Array.isArray(value.xyz)||value.xyz.length!==6||!value.xyz.every((n,i)=>
            Number.isSafeInteger(n)&&(i<3?Math.abs(n)<=4096:n>=1&&n<=256)))reject("invalid position or dimensions");
          row.splice(3,6,...value.xyz);
        }
        const shape=value.shape??kind;
        if(!["box","boxm",...FORMS].includes(shape)||(shape==="boxm")!==(kind==="boxm"))reject("invalid shape");
        if(FORMS.includes(shape)&&Number(row[7])*Number(row[8])>1024)reject("reduce height or depth before generating a form");
        if(["arch","ring"].includes(kind))row.splice(10,1);
        if(["arch","ring"].includes(shape)){
          const wall=value.wall??Number(tokens[10]);
          if(!Number.isSafeInteger(wall)||wall<1)reject("invalid wall thickness");
          row.splice(10,0,wall);
        }
        row[0]=shape;
        if(value.color!==undefined){
          if(typeof value.color!=="string"||!/^#[0-9a-f]{6}$/i.test(value.color))reject("invalid color");
          row[9]=colour.slot+value.color.toUpperCase();
        }
        label(copy);
        out.push(row.join(" "));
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
