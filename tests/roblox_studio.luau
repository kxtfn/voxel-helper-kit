-- Replace the EMBED marker with an exported .luau module containing a clip and an LOD.
-- Build outside the DataModel. No edits to the open place.
local asset = (function()
-- EMBED
end)()
local parent = Instance.new("Folder")
local function check()
    local t0 = os.clock()
    local rig = asset.Build(parent,{origin=CFrame.new(100000,-100000,100000),scale=1.25})
    local elapsed = os.clock() - t0
    local stats = {id=asset.Data.id,blocks=#asset.Data.blocks,buildMs=elapsed*1000,clips=#asset.Data.clips,steps=0}
    assert(parent.Parent == nil and rig.Model.Parent == parent)
    for _,clip in asset.Data.clips do
        rig:Play(clip.name, 1)
        rig:Pause()
        assert(rig:Step(1) and rig.Playback.time == 0)
        rig:Resume()
        for i=1,60 do rig:Step(clip.duration / 60) end
        stats.steps += 60
        task.wait()
    end
    local nextRig=asset.Build(parent,{replace=rig.Model,low=true})
    assert(nextRig.Root == rig.Root and nextRig.Scale == rig.Scale and nextRig.Model:GetAttribute("VHKLow"))
    assert(rig.Generated.Parent==nil and not rig:Step(0.1))
    rig.Generated:Destroy()
    stats.lodBlocks=#asset.Data.lod.blocks
    return game:GetService("HttpService"):JSONEncode(stats)
end
local ok,result=pcall(check)
parent:Destroy()
if not ok then error(result) end
return result
