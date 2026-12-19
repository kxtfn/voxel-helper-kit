-- Replace the EMBED marker with an exported .luau module or a detached RBXMX import.
-- Build outside the DataModel. No edits to the open place.
local asset = (function()
-- EMBED
end)()
local parent = Instance.new("Folder")
local function check()
    local t0 = os.clock()
    local rig = asset.Build(parent,{origin=CFrame.new(100000,-100000,100000),scale=1.25})
    local elapsed = os.clock() - t0
    local stats = {id=asset.Data.id,blocks=#asset.Data.blocks,buildMs=elapsed*1000,clips=#asset.Data.clips,steps=0,shapes={},quaternions=0}
    assert(parent.Parent == nil and rig.Model.Parent == parent)
    local shapes = {box=Enum.PartType.Block,cylinder=Enum.PartType.Cylinder}
    local candidates = {}
    for group,joint in rig.Joints do
        candidates[group]={}
        for _,part in joint:GetChildren() do
            if not part:IsA("BasePart") then continue end
            local list = candidates[group][part.Name] or {}
            table.insert(list,part)
            candidates[group][part.Name]=list
        end
    end
    for _,block in asset.Data.blocks do
        local list = assert(candidates[block.group][block.name],block.name)
        local size=Vector3.new(table.unpack(block.size))*rig.Scale
        local match
        for i,part in list do
            if (part.Size-size).Magnitude<2e-5 and
                ((block.shape=="corner" and part:IsA("CornerWedgePart")) or
                (block.shape=="wedge" and part:IsA("WedgePart")) or
                (part:IsA("Part") and part.Shape==shapes[block.shape])) then
                match=i
                break
            end
        end
        table.remove(list,assert(match,block.group.."/"..block.name.." shape or size"))
        stats.shapes[block.shape]=(stats.shapes[block.shape] or 0)+1
    end
    for _,clip in asset.Data.clips do
        for _,track in clip.tracks do
            if track.rotation and track.rotation.quaternions then
                local rot = track.rotation
                local index = math.ceil(#rot.times/2)
                rig:Seek(clip.name,rot.times[index])
                local expected = CFrame.new(0,0,0,table.unpack(rot.values[index]))
                local actual = rig.Bind[track.group]:ToObjectSpace(rig.Motors[track.group].C0)
                assert((actual.RightVector-expected.RightVector).Magnitude<1e-5,track.group.." right")
                assert((actual.UpVector-expected.UpVector).Magnitude<1e-5,track.group.." up")
                stats.quaternions += 1
            end
        end
        rig:Play(clip.name, 1)
        rig:Pause()
        assert(rig:Step(1) and rig.Playback.time == 0)
        rig:Resume()
        for i=1,60 do rig:Step(clip.duration / 60) end
        stats.steps += 60
        task.wait()
    end
    local low=asset.Data.lod~=nil
    local nextRig=asset.Build(parent,{replace=rig.Model,low=low})
    assert(nextRig.Root == rig.Root and nextRig.Scale == rig.Scale and nextRig.Model:GetAttribute("VHKLow")==low)
    assert(rig.Generated.Parent==nil and not rig:Step(0.1))
    rig.Generated:Destroy()
    stats.lodBlocks=low and #asset.Data.lod.blocks or 0
    return game:GetService("HttpService"):JSONEncode(stats)
end
local ok,result=pcall(check)
parent:Destroy()
if not ok then error(result) end
return result
