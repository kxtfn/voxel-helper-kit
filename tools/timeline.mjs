// Embedded into the standalone Studio page. The viewer samples the last GLB
// and overlays only the joint channels changed since the last build.
export function mountTimeline(angleAt,onToggle,transferPose,journal){
  const el=id=>document.getElementById("motion"+id);
  const panel=document.getElementById("timelinePanel");
  let clips=[],changes=[],events=[],undo=[],redo=[],url="",playing=false,time=0,last=0;
  let loaded=[],draft=null,raf;
  let originals=[],custom=[],builtCustom=[],clipboard=null;
  const definition=id=>custom.find(c=>c.clip===id);
  const clip=()=>clips.find(c=>c.clip===el("Clip").value);
  const group=()=>el("Group").value;
  const patch=()=>changes.find(c=>c.clip===clip().clip);
  const seconds=()=>patch()?.seconds??clip().seconds;
  const find=(c,g)=>c?.tracks.find(t=>t.group===g);
  const track=()=>find(patch(),group())??find(clip(),group())??{group:group(),axis:"x",interpolation:"smooth",keys:[[0,0]]};
  const notice=text=>el("Notice").textContent=text;
  function stop(){
    if(playing)cancelAnimationFrame(raf);
    playing=false;el("Play").textContent="Играть";
  }
  function draw(){
    if(!clip())return;
    el("Position").value=time;
    el("Time").textContent=Math.round(time)+"% · "+(time*seconds()/100).toFixed(3)+" с";
    const angles=new Map();
    const set=(name,axis,angle)=>angles.set(name,[axis==="x"?-1:0,axis==="y"?1:0,axis==="z"?-1:0,angle]);
    const id=clip().clip,own=definition(id);
    const ready=!own||builtCustom.some(c=>c.clip===id&&c.source===own.source&&c.loop===own.loop);
    const previewSource=ready?id:own.source??null;
    const saved=loaded.find(c=>c.clip===previewSource);
    for(const t of saved?.tracks??[]){
      if(find(patch(),t.group))continue;
      const base=find(clip(),t.group);
      set(t.group,base?.axis??t.axis,base?angleAt(base.keys,time,base.interpolation,clip().loop):0);
    }
    for(const t of patch()?.tracks??[])set(t.group,t.axis,angleAt(t.keys,time,t.interpolation,clip().loop));
    if(draft!==null)set(group(),el("Axis").value,draft);
    const frame=el("View").contentWindow;
    if(frame&&panel.open)frame.editorPose={clip:id,previewSource,percent:time,angles};
  }
  function seek(p){
    stop();draft=null;time=Math.round(p);
    syncControls();draw();
  }
  function syncControls(){
    const t=track();
    el("Angle").value=Number(angleAt(t.keys,time,t.interpolation,clip().loop).toFixed(4));
    el("Dial").value=el("Angle").value;
    el("Copy").disabled=playing||!t.keys.some(k=>k[0]===time);
    el("Drop").disabled=el("Move").disabled=time===0||el("Copy").disabled;
    el("Set").disabled=playing||(clip().loop&&time===100);
    el("Paste").disabled=el("Set").disabled||!clipboard;
  }
  function button(title,action){
    const b=document.createElement("button");b.textContent=title;b.onclick=action;return b;
  }
  function refresh(){
    if(!journal){el("Undo").disabled=!undo.length;el("Redo").disabled=!redo.length}
    el("Rename").disabled=el("Delete").disabled=!definition(el("Clip").value);
    el("Duplicate").disabled=el("Reset").disabled=el("Controls").hidden=!clip();
    if(!clip()){
      stop();el("Manage").open=true;
      if(panel.open&&el("View").contentWindow)
        el("View").contentWindow.editorPose={previewSource:null,percent:0,angles:new Map()};
      return;
    }
    const c=clip(),t=track();
    el("Seconds").value=seconds();
    el("Loop").textContent=c.loop?"Цикл":"Однократно";
    el("Axis").value=t.axis;el("Ease").value=t.interpolation;
    el("Keys").replaceChildren(...t.keys.map(([p,a])=>button(p+"% · "+Number(a.toFixed(2))+"°",()=>seek(p))));
    el("Events").replaceChildren();
    for(const e of events.filter(e=>e.clip===c.clip)){
      const remove=button("×",()=>change(()=>{events=events.filter(item=>item!==e)}));
      remove.setAttribute("aria-label","Удалить событие "+e.name);
      const move=button("Сюда",()=>{
        const percent=Math.round(time);
        if(e.percent===percent)return;
        if(c.loop&&percent===100)return notice("Для конца цикла выберите 0%.");
        if(events.some(other=>other.clip===c.clip&&other.name===e.name&&other.percent===percent))
          return notice("Такое событие уже есть в этом кадре.");
        change(()=>{e.percent=percent;events.sort((a,b)=>a.percent-b.percent)});
      });
      move.setAttribute("aria-label","Перенести событие "+e.name+" к курсору");
      el("Events").append(button(e.percent+"% · "+e.name,()=>seek(e.percent)),move,remove);
    }
    seek(time);
  }
  function populate(selected){
    clips=[...originals,...custom.map(c=>({...c,tracks:originals.find(o=>o.clip===c.source)?.tracks??[]}))];
    el("Clip").replaceChildren(...clips.map(c=>new Option(c.clip,c.clip)));
    el("Clip").value=clips.some(c=>c.clip===selected)?selected:clips[0]?.clip??"";
  }
  const state=()=>structuredClone({changes,events,custom,selected:el("Clip").value,joint:group(),time});
  function change(action,select){
    const before=state();
    action();
    if(select!==undefined){populate(select);time=0;el("Title").value=""}
    if(journal)journal.record("Анимация",before,state(),restore);
    else{undo.push(before);if(undo.length>64)undo.shift();redo=[]}
    refresh();notice("Правки записаны. Для экспорта пересоберите вариант.");
  }
  function history(from,to){
    if(!from.length)return;
    to.push(state());
    restore(from.pop());
  }
  function restore(previous){
    stop();draft=null;
    ({changes,events,custom,time}=previous);
    populate(previous.selected);
    const joints=el("Group").options;
    el("Group").value=!joints||[...joints].some(o=>o.value===previous.joint)?previous.joint:joints[0]?.value??"";
    refresh();notice("История изменений обновлена.");
  }
  function named(action){
    const name=el("Title").value.trim();
    if(!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(name))
      return notice("Начните с латинской буквы или цифры. Также допустимы дефис и подчёркивание.");
    if(clips.some(c=>c.clip===name))return notice("Такой клип уже существует.");
    change(()=>action(name),name);
  }
  el("New").onclick=()=>named(name=>custom.push({clip:name,seconds:1,loop:!!el("Repeat").checked}));
  el("Duplicate").onclick=()=>named(name=>{
    const id=clip().clip,base=definition(id);
    const source=base?base.source:id;
    custom.push({clip:name,seconds:seconds(),loop:clip().loop,...(source?{source}:{})});
    if(patch())changes.push({clip:name,tracks:structuredClone(patch().tracks)});
    events.push(...events.filter(e=>e.clip===id).map(e=>({...e,clip:name})));
  });
  el("Rename").onclick=()=>named(name=>{
    const id=clip().clip;
    for(const entry of [...custom,...changes,...events])if(entry.clip===id)entry.clip=name;
  });
  el("Delete").onclick=()=>{
    const id=clip().clip;
    if(!definition(id))return;
    change(()=>{
      custom=custom.filter(c=>c.clip!==id);
      changes=changes.filter(c=>c.clip!==id);
      events=events.filter(e=>e.clip!==id);
    },"");
  };
  function write(t){
    let c=patch();
    if(!c){c={clip:clip().clip,tracks:[]};changes.push(c)}
    if(t){
      c.tracks=c.tracks.filter(item=>item.group!==t.group);
      c.tracks.push(t);
    }
    return c;
  }
  function updateTrack(){
    const t=structuredClone(track());
    t.axis=el("Axis").value;t.interpolation=el("Ease").value;
    return t;
  }
  function currentTracks(){
    return new Map([...clip().tracks,...(patch()?.tracks??[])].map(t=>[t.group,t]));
  }
  el("Capture").onclick=()=>{
    if(playing)seek(time);
    clipboard=new Map();
    for(const t of currentTracks().values()){
      const degrees=angleAt(t.keys,time,t.interpolation,clip().loop);
      const angle=Math.abs(degrees)<=180?degrees:((degrees%360+540)%360)-180;
      clipboard.set(t.group,{group:t.group,axis:t.axis,angle});
    }
    if(draft!==null)clipboard.set(group(),{group:group(),axis:el("Axis").value,angle:draft});
    el("Paste").disabled=clip().loop&&time===100;
    notice("Поза скопирована. Выберите клип и кадр для вставки.");
  };
  el("Paste").onclick=()=>{
    if(!clipboard||playing)return;
    const tracks=currentTracks(),pose=new Map(clipboard);
    for(const t of tracks.values())if(!pose.has(t.group))
      pose.set(t.group,{group:t.group,axis:t.axis,angle:0});
    let edits;
    try{edits=transferPose([...tracks.values()],time,clip().loop,[...pose.values()],angleAt)}
    catch(error){return notice(error.message)}
    if(!edits.length)return notice("Поза уже совпадает.");
    change(()=>edits.forEach(write));
  };
  el("Clip").onchange=()=>{
    time=0;el("Group").value=clip().tracks[0]?.group??el("Group").value;
    refresh();
  };
  el("Group").onchange=refresh;
  el("Position").oninput=()=>seek(el("Position").valueAsNumber);
  el("Seconds").onchange=()=>{
    const v=el("Seconds").valueAsNumber;
    if(!Number.isFinite(v)||v<=0){el("Seconds").value=seconds();return notice("Длительность должна быть больше нуля.")}
    change(()=>write().seconds=v);
  };
  el("Axis").onchange=el("Ease").onchange=()=>change(()=>write(updateTrack()));
  el("Dial").oninput=()=>{el("Angle").value=el("Dial").value;el("Angle").oninput()};
  el("Angle").oninput=()=>{
    const n=el("Angle").valueAsNumber;
    if(playing){stop();time=Math.round(time);syncControls();el("Angle").value=n}
    if(!Number.isFinite(n)||Math.abs(n)>180)return notice("Угол от −180 до 180°.");
    draft=n;el("Dial").value=n;draw();
  };
  el("Set").onclick=()=>{
    const angle=el("Angle").valueAsNumber;
    if(!Number.isFinite(angle)||Math.abs(angle)>180)return notice("Угол от −180 до 180°.");
    const p=Math.round(time);
    if(clip().loop&&p===100)return notice("Последний кадр цикла совпадает с первым.");
    const t=updateTrack();
    t.keys=t.keys.filter(k=>k[0]!==p);t.keys.push([p,angle]);t.keys.sort((a,b)=>a[0]-b[0]);
    change(()=>write(t));
  };
  el("Drop").onclick=()=>{
    if(time===0)return;
    const t=updateTrack();t.keys=t.keys.filter(k=>k[0]!==time);
    change(()=>write(t));
  };
  function transfer(copy){
    const p=el("Target").valueAsNumber,t=updateTrack();
    const key=t.keys.find(k=>k[0]===time);
    if(!key||playing||(!copy&&time===0))return;
    if(!Number.isInteger(p)||p<0||p>100)return notice("Введите целый процент от 0 до 100.");
    if(clip().loop&&p===100)return notice("Конец цикла совпадает с началом.");
    if(t.keys.some(k=>k[0]===p))return notice("Позиция занята. Выберите свободный кадр.");
    if(copy)t.keys.push([p,key[1]]);
    else key[0]=p;
    t.keys.sort((a,b)=>a[0]-b[0]);
    change(()=>{write(t);time=p});
  }
  el("Move").onclick=()=>transfer(false);
  el("Copy").onclick=()=>transfer(true);
  el("Revert").onclick=()=>change(()=>{const c=patch();if(c)c.tracks=c.tracks.filter(t=>t.group!==group())});
  el("Add").onclick=()=>{
    const name=el("Name").value.trim(),percent=Math.round(time),id=clip().clip;
    if(!name)return notice("Введите название события.");
    if(clip().loop&&percent===100)return notice("Для конца цикла выберите 0%.");
    if(events.some(e=>e.clip===id&&e.name===name&&e.percent===percent))return notice("Событие уже есть в этом кадре.");
    change(()=>{events.push({clip:id,name,percent});events.sort((a,b)=>a.percent-b.percent);el("Name").value=""});
  };
  el("Reset").onclick=()=>change(()=>{
    const id=clip().clip;changes=changes.filter(c=>c.clip!==id);events=events.filter(e=>e.clip!==id);
  });
  el("Undo").onclick=journal?.undo??(()=>history(undo,redo));
  el("Redo").onclick=journal?.redo??(()=>history(redo,undo));
  el("Build").onclick=()=>document.getElementById("build").click();
  function tick(now){
    const start=time;
    time+=Math.min(now-last,100)*Number(el("Speed").value)/(10*seconds());last=now;
    const fired=events.filter(e=>e.clip===clip().clip&&((e.percent>start&&e.percent<=time)||(clip().loop&&time>=100+e.percent)));
    if(fired.length)notice(fired.map(e=>e.name).join(" · "));
    if(time>=100&&!clip().loop)return seek(100);
    time%=100;syncControls();draw();raf=requestAnimationFrame(tick);
  }
  el("Play").onclick=()=>{
    if(playing)return seek(time);
    if(time>=100)time=0;
    if(time===0)notice(events.filter(e=>e.clip===clip().clip&&e.percent===0).map(e=>e.name).join(" · "));
    draft=null;playing=true;last=performance.now();el("Play").textContent="Пауза";
    syncControls();draw();
    raf=requestAnimationFrame(tick);
  };
  function toggle(){
    const active=panel.open&&!panel.hidden;
    if(!active&&playing)seek(time);
    if(active&&url)el("View").src=url+"#timeline";
    else el("View").src="about:blank";
    onToggle(active);
  }
  el("View").onload=()=>{if(panel.open)draw()};
  panel.ontoggle=toggle;
  return {
    state,restore,
    reset(p){
      stop();url="";time=0;clips=[];undo=[];redo=[];panel.open=false;panel.hidden=true;
      originals=[];clipboard=null;custom=structuredClone(p.customClips??[]);
      el("Title").value="";el("Clip").replaceChildren();el("Group").replaceChildren();
      changes=structuredClone(p.animations??[]);events=structuredClone(p.events??[]);
      el("View").src="about:blank";el("Name").value="";el("Target").value="";notice("");
    },
    load(data,groups,href,applied,appliedCustom=[]){
      stop();url=href;loaded=structuredClone(applied??[]);
      builtCustom=structuredClone(appliedCustom);
      originals=data.filter(c=>!builtCustom.some(entry=>entry.clip===c.clip));
      panel.hidden=!groups.length;
      if(panel.hidden){panel.open=false;return}
      const previous=el("Clip").value,joint=group();
      populate(previous);
      el("Group").replaceChildren(...groups.map(g=>new Option(g,g)));
      el("Group").value=groups.includes(joint)?joint:clip()?.tracks[0]?.group??groups[0];
      refresh();notice("");if(panel.open)toggle();
    },
    focus(id,joint,percent){
      if(!clips.some(c=>c.clip===id))return false;
      el("Clip").value=id;el("Group").value=joint;
      time=percent;panel.open=true;refresh();
      return true;
    },
    value(){return {animations:changes,events,customClips:custom}}
  };
}
