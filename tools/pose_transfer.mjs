// Standalone for Studio. The caller commits the returned patch as one undo step.
export function transferPose(tracks,percent,loop,pose,angleAt){
  if(!Array.isArray(tracks)||!Array.isArray(pose)||typeof angleAt!=="function"||typeof loop!=="boolean")
    throw Error("Некорректные данные для переноса позы.");
  if(!Number.isInteger(percent)||percent<0||percent>100)
    throw Error("Укажите целый процент от 0 до 100.");
  if(loop&&percent===100)throw Error("Конец цикла совпадает с началом. Выберите 0%.");
  const validAngle=a=>Number.isFinite(a)&&Math.abs(a)<=180;
  const check=(item,seen)=>{
    const name=item?.group;
    if(typeof name!=="string"||!name.trim())throw Error("Не задан сустав.");
    if(seen.has(name))throw Error("Сустав "+name+" указан дважды.");
    if(!["x","y","z"].includes(item.axis))throw Error(name+" — ось должна быть X, Y или Z.");
  };
  const current=new Map();
  for(const t of tracks){
    check(t,current);
    if(!["smooth","linear"].includes(t.interpolation)||!Array.isArray(t.keys)||!t.keys.length)
      throw Error(t.group+" — неверный формат дорожки.");
    let prev=-1;
    for(const key of t.keys){
      if(!Array.isArray(key)||key.length!==2||!Number.isInteger(key[0])||key[0]<=prev||
         key[0]>100||(prev<0&&key[0]!==0)||!validAngle(key[1]))
        throw Error(t.group+" — проверьте порядок, время и углы ключей.");
      prev=key[0];
    }
    current.set(t.group,t);
  }
  const seen=new Set(),patch=[];
  for(const item of pose){
    check(item,seen);
    const {group,axis,angle}=item;
    seen.add(group);
    if(!validAngle(angle))throw Error(group+" — угол должен быть от −180 до 180°.");
    const track=current.get(group);
    const keys=track?.keys??[[0,0]];
    const interpolation=track?.interpolation??"smooth";
    const switchAxis=track&&angle!==0&&axis!==track.axis;
    if(switchAxis&&keys.some(([p,a])=>p!==percent&&a!==0))
      throw Error(group+" — перенос с оси "+axis.toUpperCase()+" на "+track.axis.toUpperCase()+
        " изменит другие ключи. Выберите совпадающую ось.");
    if(!switchAxis&&Math.abs(angleAt(keys,percent,interpolation,loop)-angle)<1e-9)continue;
    const next=keys.filter(([p])=>p!==percent).map(([p,a])=>[p,a]);
    next.push([percent,angle]);
    next.sort((a,b)=>a[0]-b[0]);
    patch.push({group,axis:angle===0&&track?track.axis:axis,keys:next,interpolation});
  }
  return patch;
}
