-- Run in a trusted, generated release's roblox/ directory with Lune.
local rb = require("@lune/roblox")
local fs = require("@lune/fs")
local serde = require("@lune/serde")
local luau = require("@lune/luau")
local env = table.clone(rb)
env.game = {GetService = function(_, service)
    assert(service == "HttpService")
    return {JSONDecode = function(_, s) return serde.decode("json", s) end}
end}

local totals = {assets=0, formats=0, blocks=0, lod=0, steps=0, clips=0, swaps=0}
local paths=fs.readDir(".")
table.sort(paths)
local t0=os.clock()
local maxTime=0
local slowest=""
local stepTime=0
for _,path in paths do
    if not string.match(path,"%.rbxmx$") then continue end
    local id=string.sub(path,1,-7)
    local module=rb.deserializeModel(fs.readFile(path))[1]
    env.script=module
    local last
    for _,source in {module.Source,fs.readFile(id..".luau")} do
        local asset=luau.load(source,{environment=env,injectGlobals=true})()
        local data=asset.Data
        assert(data.id==id,path)
        local payload=serde.encode("json",data)
        assert(not last or last==payload,id..": payload mismatch")
        last=payload
        local parent=rb.Instance.new("Folder")
        local start=os.clock()
        local rig=asset.Build(parent,{origin=rb.CFrame.new(100000,-100000,100000),scale=1.25,colliders=data.colliders~=nil})
        local elapsed=os.clock()-start
        if elapsed>maxTime then maxTime,slowest=elapsed,id end
        local function validate(inst,blocks)
            local count=0
            for _,obj in inst.Generated:GetDescendants() do
                if obj:IsA("BasePart") and obj.Parent~=inst.Generated then
                    count+=1
                    local weld=assert(obj:FindFirstChild("Bind"),id.." weld")
                    assert(weld.Part0==obj.Parent and weld.Part1==obj,id..": weld")
                end
            end
            assert(count==#blocks,id..": block count "..count.." / "..#blocks)
        end
        validate(rig,data.blocks)
        totals.blocks+=#data.blocks
        for _,clip in data.clips do
            rig:Play(clip.name,1)
            local at=os.clock()
            for i=1,120 do
                rig:Step(clip.duration/120)
            end
            stepTime+=os.clock()-at
            totals.steps+=120
            totals.clips+=1
            rig:Seek(clip.name,clip.duration)
        end
        local custom=rb.Instance.new("Folder")
        custom.Parent=rig.Model
        local low=data.lod~=nil
        local nextRig=asset.Build(parent,{replace=rig.Model,low=low})
        assert(nextRig.Scale==1.25 and nextRig.Root==rig.Root and custom.Parent==nextRig.Model,id)
        assert(nextRig.Model:GetAttribute("VHKLow")==low,id)
        totals.swaps+=1
        validate(nextRig,low and data.lod.blocks or data.blocks)
        if low then totals.lod+=1 end
        rig.Generated:Destroy()
        parent:Destroy()
        totals.formats+=1
    end
    module:Destroy()
    totals.assets+=1
end
assert(totals.assets>0)
print(serde.encode("json",totals))
print("seconds",os.clock()-t0,"maxBuildMs",maxTime*1000,"slowest",slowest,"stepTime",stepTime)
