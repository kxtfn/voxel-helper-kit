// Embedded in Studio with Function.toString(). Validate the portable data
// before changing the current document. Asset references depend on the project
// and are resolved by the editor and buildVariant.
export function normalizePreset(value){
  const version=1;
  const fail=(field,reason)=>{throw Error("Пресет Studio · "+field+" — "+reason)};
  const object=v=>v!==null&&typeof v==="object"&&!Array.isArray(v);
  const text=v=>typeof v==="string"&&v.trim().length>0;
  const positive=v=>Number.isFinite(v)&&v>0;
  const vector=(v,n,valid)=>Array.isArray(v)&&v.length===n&&v.every(valid);
  const percent=v=>Number.isFinite(v)&&v>=0&&v<=100;
  if(!object(value))fail("файл","ожидается объект JSON с параметрами сборки.");
  // The original, unversioned format already uses the v1 field names.
  if(Object.hasOwn(value,"version")){
    if(!Number.isSafeInteger(value.version)||value.version<1)fail("version","нужен целый номер версии от 1.");
    if(value.version>version)fail("version","файл версии "+value.version+" создан в более новой Studio. Обновите Studio для загрузки.");
  }
  if(!text(value.id))fail("id","укажите идентификатор сборки.");
  if(!["sharp","micro","custom","soft"].includes(value.mode))fail("mode","неизвестный режим обработки граней.");
  if(!["34","front","side","portrait","rear"].includes(value.view))fail("view","неизвестный ракурс.");
  if(value.bevel!==undefined&&(!Number.isFinite(value.bevel)||value.bevel<0||value.bevel>=1))
    fail("bevel","фаска должна быть от 0 до 1, не включая 1.");
  if(value.detail!=null&&(!Number.isFinite(value.detail)||value.detail<0||value.detail>1))
    fail("detail","зерно должно быть от 0 до 1.");
  if(value.seed!=null&&!Number.isSafeInteger(value.seed))fail("seed","нужно целое число.");
  for(const key of ["set","style","colorway"])
    if(value[key]!==undefined&&typeof value[key]!=="string")fail(key,"ожидается строка.");
  if(value.colliders!==undefined&&!["","capsule","joints","both"].includes(value.colliders))
    fail("colliders","неизвестный режим коллайдеров.");
  for(const key of ["repairOverlaps","checkMotion","roblox"])
    if(value[key]!==undefined&&typeof value[key]!=="boolean")fail(key,"ожидается true или false.");
  if(value.selection!==undefined&&(!object(value.selection)||!Object.values(value.selection).every(v=>typeof v==="string")))
    fail("selection","ожидается набор идентификаторов снаряжения по слотам.");
  if(value.body!==undefined){
    if(!object(value.body)||!object(value.body.scales))fail("body.scales","укажите пропорции по зонам.");
    if(value.body.profile!==undefined&&!text(value.body.profile))fail("body.profile","укажите имя профиля.");
    for(const [zone,v] of Object.entries(value.body.scales))
      if(!vector(v,3,x=>x===null||positive(x)))fail("body.scales."+zone,"нужны три положительных числа или null по осям.");
  }
  function rows(list,path,key,check){
    if(!Array.isArray(list))fail(path,"ожидается массив.");
    const seen=new Set();
    for(const [i,row] of list.entries()){
      const field=path+"["+i+"]";
      if(!object(row)||!text(row[key]))fail(field+"."+key,"укажите непустое имя.");
      if(path!=="events"&&seen.has(row[key]))fail(field+"."+key,"повторяется "+row[key]+".");
      seen.add(row[key]);
      check(row,field);
    }
  }
  const entries=(key,id,check)=>rows(value[key]===undefined?[]:value[key],key,id,check);
  if(value.edits?.length>128)fail("edits","Допустимо не более 128 правок.");
  entries("edits","key",(e,k)=>{
    for(const field of ["added","hidden"])
      if(e[field]!==undefined&&typeof e[field]!=="boolean")fail(k+"."+field,"ожидается true или false.");
    if(e.copy!==undefined&&!object(e.copy))fail(k+".copy","нужен объект копии.");
    for(const [item,path,required] of [[e,k,e.added],...(e.copy?[[e.copy,k+".copy",true]]:[])]){
      if((required||item.xyz!==undefined)&&!vector(item.xyz,6,(n,i)=>
        Number.isSafeInteger(n)&&(i<3?Math.abs(n)<=4096:n>=1&&n<=256)))
        fail(path+".xyz","нужны координаты от −4096 до 4096 и размеры от 1 до 256.");
      if((item===e&&e.added||item.color!==undefined)&&
        (typeof item.color!=="string"||!/^#[0-9a-f]{6}$/i.test(item.color)))
        fail(path+".color","укажите цвет #RRGGBB.");
    }
  });
  entries("grips","part",(g,k)=>{
    if(g.at!==undefined&&!vector(g.at,3,Number.isFinite))fail(k+".at","нужны три координаты крепления.");
    if(g.yaw!==undefined&&![0,90,180,270].includes(g.yaw))fail(k+".yaw","допустимы 0, 90, 180 или 270 градусов.");
    if(g.attach!==undefined&&!text(g.attach))fail(k+".attach","укажите точку крепления.");
  });
  entries("customClips","clip",(c,k)=>{
    if(!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(c.clip))fail(k+".clip","недопустимое имя клипа.");
    if(!positive(c.seconds))fail(k+".seconds","длительность должна быть больше нуля.");
    if(typeof c.loop!=="boolean")fail(k+".loop","ожидается true или false.");
    if(c.source!==undefined&&!text(c.source))fail(k+".source","укажите исходный клип.");
  });
  entries("animations","clip",(c,k)=>{
    if(c.seconds!==undefined&&!positive(c.seconds))fail(k+".seconds","длительность должна быть больше нуля.");
    rows(c.tracks,k+".tracks","group",(t,p)=>{
      if(!["x","y","z"].includes(t.axis))fail(p+".axis","выберите ось x, y или z.");
      if(!["linear","smooth"].includes(t.interpolation))fail(p+".interpolation","неизвестный переход.");
      if(!Array.isArray(t.keys)||!t.keys.length||t.keys[0]?.[0]!==0)fail(p+".keys","первый ключ должен стоять на 0%.");
      for(const [i,key] of t.keys.entries())
        if(!vector(key,2,Number.isFinite)||!Number.isInteger(key[0])||!percent(key[0])||
          (i&&key[0]<=t.keys[i-1][0])||Math.abs(key[1])>180)
          fail(p+".keys["+i+"]","проверьте порядок кадров, процент и угол от −180° до 180°.");
    });
  });
  entries("events","clip",(e,k)=>{
    if(!text(e.name)||/[\x00-\x1f\x7f]/.test(e.name))fail(k+".name","укажите имя события в одну строку.");
    if(!percent(e.percent))fail(k+".percent","нужен процент от 0 до 100.");
  });
  return {...structuredClone(value),version};
}
