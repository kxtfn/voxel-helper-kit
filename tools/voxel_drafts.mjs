// Standalone BBT sources, deliberately separate from both the catalog and Studio edits.
import {lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync, openSync, closeSync} from "node:fs";
import {isAbsolute, join, relative, resolve, sep} from "node:path";
import {configOf} from "./config.mjs";
import {sha256} from "./files.mjs";
import {parseBBT, toBBModel} from "./bbgen.mjs";
import {parseBB} from "./bbmodel.mjs";
import {toRecipe} from "./bb2recipe.mjs";
import {posedBoxes} from "./pose.mjs";
import {FORMS} from "./geometry.mjs";

const pattern = "^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$";
const idField = {type:"string",pattern,description:"Draft ID matching the model line in the BBT source."};
const sourceField = {type:"string",description:"Full BBT text, up to 256 KiB. Example: model sample\npalette primary #12AB34\ngroup Body 0 0 0\nbox Body base 0 0 0 2 3 4 primary"};
const revisionField = {type:"string",pattern:"^[a-f0-9]{64}$",description:"Current revision from voxel_read_draft. Omit only when creating."};
function tool(name,description,properties,required) {
  const write = name==="voxel_save_draft";
  return {name,description,inputSchema:{type:"object",properties,required,additionalProperties:false},
    annotations:{readOnlyHint:!write,destructiveHint:write,openWorldHint:false}};
}
export const tools = [
  tool("voxel_validate_draft","Parse BBT and check geometry without writing files or enforcing game-specific budgets.",{id:idField,source:sourceField},["source"]),
  tool("voxel_save_draft","Create or replace a validated BBT draft. Use draft=true for preview and export. Catalog sources stay untouched.",{id:idField,source:sourceField,revision:revisionField},["id","source"]),
  tool("voxel_read_draft","Read BBT source and the revision needed to edit a draft.",{id:idField},["id"]),
  tool("voxel_list_drafts","List saved draft IDs for this project.",{},[]),
];

const maxBytes = 256*1024;
const validId = id => typeof id==="string" && new RegExp(pattern).test(id) &&
  !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(id);
function checkId(id) {
  if (!validId(id)) throw Error("Invalid draft id: "+id+" (use 1–64 letters, numbers, underscores or hyphens, starting with a letter or number; avoid device names)");
}

// Check each existing component before creating its child. Read-only calls never mkdir.
function directory(cfgOrPath,create,segments) {
  const cfg=configOf(cfgOrPath),root=resolve(cfg.root);
  const sub=relative(root,resolve(cfg.paths.export));
  if (isAbsolute(sub)||sub.split(sep)[0]===".."||segments.some(s=>!validId(s)))
    throw Error(cfg.file+": MCP output must stay inside the project");
  let path=root;
  for (const part of [...sub.split(sep).filter(Boolean),"mcp",...segments]) {
    path=join(path,part);
    if (create) {
      try { mkdirSync(path); } catch (e) { if(e.code!=="EEXIST") throw e; }
    }
    const info=lstatSync(path,{throwIfNoEntry:false});
    if (info&&!info.isDirectory()) throw Error(path+": expected a directory, symlinks are not allowed");
  }
  return path;
}
export function mcpDirectory(cfgOrPath,...segments) {
  return directory(cfgOrPath,true,segments);
}

// Limit untrusted procedural expansion before allocating meshes, independently of rarity budgets.
function preflight(text,file) {
  if (typeof text!=="string"||Buffer.byteLength(text)>maxBytes) throw Error(file+": expected BBT source up to 256 KiB");
  let work=0;
  for (const [i,line] of text.split("\n").entries()) {
    const [kw,...args]=line.trim().split(/\s+/);
    if (!FORMS.includes(kw)&&!["box","boxm","group"].includes(kw)) continue;
    const numbers=(kw==="group"?args.slice(1,4):args.slice(2,8)).map(Number);
    if (numbers.some(n=>Math.abs(n)>65536)) throw Error(file+":"+(i+1)+": coordinate or dimension exceeds MCP safety limit");
    if (!FORMS.includes(kw)) continue;
    const [w,h,d]=numbers.slice(3);
    if (![w,h,d].every(n=>Number.isSafeInteger(n)&&n>0)) continue;
    work+=kw==="sweep"?4096:kw==="plate"||kw==="cloth"?w:
      kw==="arch"||kw==="ring"?h:kw==="octagon"?w*h:h*d;
    if (work>65536) throw Error(file+":"+(i+1)+": procedural expansion too large, split this draft");
  }
}

function compile(text,id,cfg,file) {
  preflight(text,file);
  const model=parseBBT(text,file);
  checkId(model.id);
  if (id!==undefined && model.id!==id) throw Error(file+": model id mismatch, expected "+id+" but got "+model.id);
  const blocks=model.groups.reduce((n,g)=>n+g.blocks.length,0);
  if (!blocks||blocks>4096) throw Error(file+": expected 1–4096 expanded blocks");
  const recipe=toRecipe(parseBB(toBBModel(model)),{id:model.id,grid:cfg.defaultGrid});
  const scene={...recipe,restBoxes:posedBoxes(recipe)};
  if(cfg.edges?.repairOverlaps) scene.repairOverlaps=true;
  return scene;
}

function readDraft(id,path) {
  const info=lstatSync(path,{throwIfNoEntry:false});
  if (!info) throw Error(path+": draft not found");
  if (!info.isFile()||info.nlink!==1||info.size>maxBytes) throw Error(path+": expected a regular draft file up to 256 KiB, no links");
  const source=readFileSync(path,"utf8");
  return {id,path,source,revision:sha256(source)};
}
function lookup(id,cfg) {
  checkId(id);
  return readDraft(id,join(directory(cfg,false,["drafts"]),id+".bbt"));
}
export function draftScene(id,cfgOrPath) {
  const cfg=configOf(cfgOrPath);
  const {source,path}=lookup(id,cfg);
  return compile(source,id,cfg,path);
}

function save(cfg,id,source,revision) {
  const path=join(mcpDirectory(cfg,"drafts"),id+".bbt");
  // The exclusive staging file serializes writers. Check the revision while holding it.
  const temp=path+".tmp";
  const fd=openSync(temp,"wx");
  let staged=true;
  try {
    try {
      const current=lstatSync(path,{throwIfNoEntry:false})?readDraft(id,path).revision:undefined;
      if (current!==revision) throw Error(path+": revision mismatch, read the current draft before editing or omit revision for a new draft");
      writeFileSync(fd,source);
    } finally { closeSync(fd); }
    renameSync(temp,path);
    staged=false;
    return {path,revision:sha256(source)};
  } finally { if (staged) unlinkSync(temp); }
}

export async function callTool(name,args,cfgOrPath) {
  const cfg=configOf(cfgOrPath),{id,source,revision}=args;
  let value;
  if (name==="voxel_list_drafts") {
    const dir=directory(cfg,false,["drafts"]);
    const entries=lstatSync(dir,{throwIfNoEntry:false})?readdirSync(dir,{withFileTypes:true}):[];
    value={ids:entries.filter(e=>e.isFile()&&e.name.endsWith(".bbt")).map(e=>e.name.slice(0,-4)).filter(validId).sort()};
  } else if (name==="voxel_read_draft") {
    value=lookup(id,cfg);
  } else if (name==="voxel_validate_draft"||name==="voxel_save_draft") {
    if (id!==undefined||name==="voxel_save_draft") checkId(id);
    const scene=compile(source,id,cfg,id?id+".bbt":"<draft.bbt>");
    value={id:scene.id,blocks:scene.restBoxes.length,groups:Object.keys(scene.groups).length};
    if (name==="voxel_save_draft") Object.assign(value,save(cfg,id,source,revision));
  } else throw Error("Unknown draft tool: "+name);
  return {content:[{type:"text",text:JSON.stringify(value)}]};
}
