import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {existsSync,readFileSync} from "node:fs";
import {at,PROBE_BBT,tempProject,removeProject} from "./support.mjs";
import {desktop} from "../tools/desktop.mjs";
import {camera} from "../tools/voxel_render.mjs";

const side=512, frameBytes=side*side*4;
function project(t){
  const pose={seconds:2,joints:{Head:{axis:"z",angles:[0,20]}}};
  const catalog={
    models:{probe:{kind:"prop",file:"probe.bbt"}},
    layouts:{rig:[{asset:"probe",name:"host",pose}]},
    animationSets:{set:{layout:"rig",clips:[{name:"Once",loop:false}]}}
  };
  const root=tempProject("desktop-orbit",{
    "art/catalog.json":JSON.stringify(catalog),"art/probe.bbt":readFileSync(PROBE_BBT)
  });
  t.after(()=>removeProject(root));
  return root;
}

function cli(root,args,input=""){
  const result=spawnSync(process.execPath,[at("tools/desktop.mjs"),...args],{cwd:root,input,maxBuffer:8*frameBytes});
  assert.equal(result.status,0,result.stderr.toString());
  return result.stdout;
}

// Reproject the native packet using the drag camera, independently of desktop.mjs.
// The only translucent part in this draft is the animated head.
function projectedHead(packet,yaw,pitch,zoom){
  const mesh=packet.subarray(frameBytes);
  assert.equal(mesh.toString("ascii",0,4),"VSP1");
  assert.ok(mesh.length>24);
  assert.equal((mesh.length-24)%40,0);
  const target=[4,8,12].map(i=>mesh.readFloatLE(i));
  const distance=mesh.readFloatLE(16),baseFov=mesh.readFloatLE(20);
  assert.ok(distance>0&&Number.isFinite(distance));
  assert.equal(baseFov,50);
  const a=yaw*Math.PI/180,p=pitch*Math.PI/180;
  const dir=[Math.cos(p)*Math.sin(a),Math.sin(p),-Math.cos(p)*Math.cos(a)];
  const eye=dir.map((v,i)=>target[i]+distance*v);
  const fov=360/Math.PI*Math.atan(Math.tan(baseFov*Math.PI/360)/zoom);
  const lo=[Infinity,Infinity,Infinity],hi=lo.map(v=>-v);
  for(let i=24;i<mesh.length;i+=40){
    if(mesh[i+39]!==153)continue;
    for(let j=0;j<9;j++){
      const n=mesh.readFloatLE(i+j*4);
      lo[j%3]=Math.min(lo[j%3],n);
      hi[j%3]=Math.max(hi[j%3],n);
    }
  }
  // Sample the half of the head that swings away from its original silhouette.
  const point=lo.map((v,i)=>v+(hi[i]-v)*(i===0?0.2:0.5));
  assert.ok(point.every(Number.isFinite),"missing draft opacity or invalid vertex");
  const [x,y]=camera({target,eye,fov},side,side).project(point);
  return [Math.floor(x),Math.floor(y)];
}

test("Off-axis drag geometry matches the selected draft pose, picking and playback",t=>{
  const root=project(t),key="probe/Head/head";
  const draft="@finish\t"+key+"\t-\t-\t0.6\t-\t-\t-\n@edit\tOnce\t0\t0,2\t0,80\n";
  const angles=[-147.5,26.25,1.15],view="orbit:"+angles.join(":");
  const pose=["--time","Once","2"],selected=["--selected",key,"--draft"];
  const packet=cli(root,["interactive","set",view,...pose,...selected],draft);
  const frame=packet.subarray(0,frameBytes);
  assert.ok(frame.equals(desktop(["preview","set",view,...pose,...selected],root,draft)));
  assert.ok(frame.includes(Buffer.from([215,255,63,255])),"expected a selection outline");
  const [x,y]=projectedHead(packet,...angles);
  const pick=["pick","set",view,String(x),String(y),"--time","Once"];
  assert.equal(cli(root,[...pick,"2","--draft"],draft).toString().trim(),key);
  assert.notEqual(desktop([...pick,"0","--draft"],root,draft).trim(),key);
  const frames=cli(root,["frames","set",view,"Once","3","--draft"],draft);
  assert.equal(frames.length,frameBytes*3);
  assert.ok(frames.subarray(2*frameBytes).equals(desktop(["preview","set",view,...pose,"--draft"],root,draft)));
  assert.ok(!frames.subarray(0,frameBytes).equals(frames.subarray(2*frameBytes)));
  assert.ok(!existsSync(root+"/out/export/desktop"));
});

test("Orbit zoom changes the projected area and invalid cameras cannot produce images",t=>{
  const root=project(t);
  const draw=view=>desktop(["preview","probe",view],root);
  function area(image){
    let n=0;
    for(let i=0;i<image.length;i+=4)if(image.readUInt32LE(i)!==0xff161c26)n++;
    return n;
  }
  const full=draw("orbit:-57.25:-18:1"),half=draw("orbit:-57.25:-18:0.5");
  assert.ok(area(half)>0&&area(full)>3.5*area(half));
  assert.ok(!full.equals(draw("orbit:57.25:-18:1")));
  for(const view of ["orbit:10:20","orbit:NaN:0:1","orbit:20:Infinity:1","orbit:5:-90:1","orbit:0:0:0","orbit:0:0:7"]){
    assert.throws(()=>draw(view),/orbit|view|camera|desktop\.mjs/i);
  }
});
