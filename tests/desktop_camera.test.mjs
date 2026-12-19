import test from "node:test";
import assert from "node:assert/strict";
import {hdRecipe,near,nearList} from "./support.mjs";
import {desktopBounds,desktopCamera,parseView} from "../tools/desktop_camera.mjs";
import {viewFor} from "../tools/art_preview.mjs";
import {posedBoxes} from "../tools/pose.mjs";
import {movingBoxes} from "../tools/orbit.mjs";
import {boxCorners,camera} from "../tools/voxel_render.mjs";

test("Desktop presets retain their directions and orbit zoom is optical",()=>{
  const boxes=posedBoxes(hdRecipe());
  for(const [preset,old] of Object.entries({iso:"34",front:"front",side:"side",back:"rear"})){
    const view=desktopCamera(boxes,preset);
    const {yaw,pitch,zoom}=parseView(preset);
    assert.deepEqual(desktopCamera(boxes,"orbit:"+[yaw,pitch,zoom].join(":")),view);
    nearList(camera(view,512,512).f,camera(viewFor(boxes,old),512,512).f);
  }
  const base=desktopCamera(boxes,"orbit:-17.5:35:1");
  for(const zoom of [.25,2,6]){
    const v=desktopCamera(boxes,"orbit:342.5:35:"+zoom);
    nearList(v.eye,base.eye);
    nearList(v.target,base.target);
    near(camera(v,512,512).focal,camera(base,512,512).focal*zoom);
  }
  for(const v of [undefined,{},"__proto__","constructor","orbit::0:1","orbit:0:1:","orbit:1:2:1:",
    "orbit:NaN:0:1","orbit:Infinity:0:1","orbit:0:90:1","orbit:0:-90:1","orbit:0:0:.249","orbit:0:0:6.1"]){
    assert.throws(()=>parseView(v),/desktop\.mjs/);
  }
});

test("Orbit framing includes the animated prop, even on a short off-grid key",()=>{
  const scene=hdRecipe();
  scene.restBoxes=posedBoxes(scene);
  scene.motion=[{group:"Prop",times:[0,.369,.37,.371,1],holdEnd:true,
    deltas:[[3,1,1],[0,0,0],[-8,2,0],[0,0,0],[1,1,8]]}];
  const bounds=desktopBounds(scene);
  const poses=[0,.37,.7,1].flatMap(t=>movingBoxes(scene,t).flatMap(boxCorners));
  for(const pitch of [-89,-45,0,45,89])for(let yaw=0;yaw<360;yaw+=15){
    const view=desktopCamera(scene.restBoxes,"orbit:"+yaw+":"+pitch+":1",bounds);
    near(Math.hypot(...view.eye.map((v,i)=>v-bounds.target[i])),bounds.distance);
    const cam=camera(view,512,512);
    for(const point of poses){
      const [x,y,z]=cam.project(point);
      assert.ok(z>0&&x>0&&x<512&&y>0&&y<512);
    }
  }
});

test("Invisible geometry cannot shift the orbit target or break an empty frame",()=>{
  const boxes=posedBoxes(hdRecipe());
  const hidden={...boxes[0],cf:[123,456,789,...boxes[0].cf.slice(3)]};
  for(const flag of [{transparency:1},{finish:{opacity:0}}]){
    const extra={...hidden,...flag};
    assert.deepEqual(desktopCamera([...boxes,extra],"iso"),desktopCamera(boxes,"iso"));
    const {eye,target,distance}=desktopCamera([extra],"orbit:270:-89:6");
    assert.ok([...eye,...target].every(Number.isFinite)&&distance>0);
  }
});
