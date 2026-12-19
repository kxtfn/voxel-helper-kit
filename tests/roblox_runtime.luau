local rb = require("@lune/roblox")
local fs = require("@lune/fs")
local serde = require("@lune/serde")
local luau = require("@lune/luau")
local module = rb.deserializeModel(fs.readFile("probe.rbxmx"))[1]
local env = table.clone(rb)
env.script = module
env.game = {GetService = function(_, service)
    assert(service == "HttpService")
    return {JSONDecode = function(_, s) return serde.decode("json", s) end}
end}

for _, source in {module.Source, fs.readFile("probe.luau")} do
    local asset = luau.load(source, {environment = env, injectGlobals = true})()
    local parent = rb.Instance.new("Folder")
    local origin = rb.CFrame.new(100000, -100000, 100000) * rb.CFrame.Angles(0.1, 0.3, 0.5)
    local rig = asset.Build(parent, {origin = origin, scale = 1.25})
    local pivots = {}
    for _, node in asset.Data.joints do
        local pivot = rb.Vector3.new(table.unpack(node.pivot)) * rig.Scale
        local base = pivots[node.parent] or rb.Vector3.zero
        assert((rig.Bind[node.name].Position - (pivot - base)).Magnitude < 1e-5, node.name)
        pivots[node.name] = pivot
    end
    for _, block in asset.Data.blocks do
        local part = assert(rig.Joints[block.group]:FindFirstChild(block.name))
        local cf = block.cf
        local offset = rb.Vector3.new(cf[1], cf[2], cf[3]) * rig.Scale - pivots[block.group]
        assert((part.Bind.C0.Position - offset).Magnitude < 1e-5, block.name)
        local expected = rb.Vector3.new(table.unpack(block.size)) * rig.Scale
        for _, axis in {"X", "Y", "Z"} do
            assert(math.abs(part.Size[axis] - expected[axis]) <= 1e-5)
        end
        if block.shape == "wedge" then assert(part.ClassName == "WedgePart") end
        if block.shape == "corner" then assert(part.ClassName == "CornerWedgePart") end
        if block.shape == "cylinder" then assert(part.Shape == rb.Enum.PartType.Cylinder) end
    end
    -- Test a non-midpoint sample, then opposite signs of the same quaternion.
    for _, time in {0.25, 1.5} do
        rig:Seek("XYZW", time)
        local t = math.min(time, 1)
        local expected = rig.Bind["host.Head"] * rb.CFrame.new(rb.Vector3.new(1,2,3) * t * rig.Scale)
            * rb.CFrame.fromAxisAngle(rb.Vector3.new(1,1,1).Unit, math.rad(120 * t))
        local components = {expected:GetComponents()}
        for i, value in {rig.Motors["host.Head"].C0:GetComponents()} do
            assert(math.abs(value - components[i]) < 1e-5, "XYZW component " .. i)
        end
    end
    local events = {}
    rig:Play("Loop", 2, function(_, label)
        table.insert(events, label)
        if label == "A" and #events == 2 then rig:Pause() end
    end)
    assert(rig:Step(1.25) and rig.Playback.time == 1)
    assert(rig:Step(4) and rig.Playback.time == 1)
    assert(table.concat(events) == "StartA")
    rig:Resume()
    rig:Step(0.5)
    assert(table.concat(events) == "StartABStart")
    rig:Step(2)
    assert(table.concat(events) == "StartABStartABStartABStart")
    table.clear(events)
    rig:Play("Loop", 1, function(_, label)
        table.insert(events, label)
        if label == "A" then
            rig:Play("Once", 0.5, function(_, key) table.insert(events, key) end)
        end
    end)
    assert(rig:Step(3))
    rig:Pause()
    assert(rig:Step(1) and rig.Playback.time == 0)
    rig:Resume()
    assert(not rig:Step(4) and table.concat(events) == "StartAEnd")
    local custom = rb.Instance.new("Folder")
    custom.Parent = rig.Model
    for _, tiny in {1e-9, 0.001} do
        assert(not pcall(asset.Build, parent, {replace = rig.Model, scale = tiny}))
        assert(rig.Generated.Parent == rig.Model and rig.Model:GetAttribute("VHKScale") == rig.Scale)
    end
    local nextRig = asset.Build(parent, {replace = rig.Model, low = true})
    assert(nextRig.Root == rig.Root and nextRig.Scale == rig.Scale)
    local original = {origin:GetComponents()}
    for i, value in {nextRig.Root.CFrame:GetComponents()} do
        assert(math.abs(value - original[i]) < 1e-5, "origin drift " .. i)
    end
    assert(custom.Parent == nextRig.Model and not rig:Step(1))
    local replacement = asset.Build(parent, {replace = nextRig.Model})
    assert(replacement.Model:GetAttribute("VHKLow") and replacement.Scale == 1.25)
    custom.Parent = replacement.Generated
    assert(not pcall(asset.Build, parent, {replace = replacement.Model}))
    assert(custom.Parent == replacement.Generated and replacement.Generated.Parent == replacement.Model)
end
print("passed both")
