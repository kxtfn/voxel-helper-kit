using System;
using System.IO;
using System.Collections.Generic;
using UnityEditor;
using UnityEditor.AssetImporters;
using UnityEngine;
using UnityEngine.Rendering;

namespace VoxelHelper.Editor
{
    [ScriptedImporter(5, "vhkfx")]
    public sealed class VoxelBurstImporter : ScriptedImporter
    {
#pragma warning disable CS0649
        [Serializable] sealed class Frame { public float[] xyz; public int[] rgba; }
        [Serializable] sealed class Cue { public string group, clip; public float phase; public float[] offset; }
        [Serializable] sealed class Trail { public float start, end, width, seconds; public int color; }
        [Serializable] sealed class Flash { public float range, intensity; public int color, maxLights; }
        [Serializable] sealed class Burst { public bool loop, alphaBlend; public Trail trail; public int schema, fps, warningFrames, poolSize; public Flash light; public string id; public Frame[] frames; public Cue cue; }
#pragma warning restore CS0649

        public override void OnImportAsset(AssetImportContext ctx)
        {
            var data = JsonUtility.FromJson<Burst>(File.ReadAllText(ctx.assetPath));
            if (data == null || data.schema != 1 || data.frames == null || data.frames.Length == 0 || data.fps <= 0)
                throw new InvalidDataException(ctx.assetPath + ": invalid VFX data");
            // Wait for the shader artifact when packages and effects arrive together.
            string shaderPath = AssetDatabase.GUIDToAssetPath("2989dbe41ec16fbd67445db0d6fa95ff");
            Shader shader = null;
            if (!string.IsNullOrEmpty(shaderPath))
            {
                ctx.DependsOnArtifact(shaderPath);
                shader = AssetDatabase.LoadAssetAtPath<Shader>(shaderPath);
            }
            if (!shader) shader = Shader.Find("VoxelHelper/Burst");
            if (!shader) throw new InvalidDataException(ctx.assetPath + ": import VoxelBurst.shader first");
            ctx.DependsOnSourceAsset(AssetDatabase.GetAssetPath(shader));
            var material = new Material(shader) { name = data.id + "_light" };
            material.SetFloat("_DstBlend", (float)(data.alphaBlend ? BlendMode.OneMinusSrcAlpha : BlendMode.One));
            ctx.AddObjectToAsset("light",material);
            var root = new GameObject(data.id);
            ctx.AddObjectToAsset("root",root);
            ctx.SetMainObject(root);
            var filter = root.AddComponent<MeshFilter>();
            var renderer = root.AddComponent<MeshRenderer>();
            renderer.sharedMaterial = material;
            renderer.shadowCastingMode = ShadowCastingMode.Off;
            renderer.receiveShadows = false;
            var effect = root.AddComponent<VoxelBurst>();
            effect.fps = data.fps;
            effect.loop = data.loop;
            if (data.poolSize < 0) throw new InvalidDataException(ctx.assetPath + ": invalid VFX pool size");
            effect.poolSize = data.poolSize;
            if (data.light != null)
            {
                var flash = data.light;
                if (flash.range < 0 || flash.intensity < 0 || flash.maxLights < 0)
                    throw new InvalidDataException(ctx.assetPath + ": invalid VFX light");
                effect.maxLights = flash.maxLights;
                effect.lightIntensity = flash.intensity;
                effect.lightRange = flash.range;
                effect.lightColor = new Color32((byte)(flash.color>>16), (byte)(flash.color>>8), (byte)flash.color, 255);
            }
            var trail = data.trail;
            if (trail != null && trail.width > 0)
            {
                if (data.loop || trail.start < 0 || trail.end > 1 || trail.end <= trail.start || trail.seconds <= 0)
                    throw new InvalidDataException(ctx.assetPath + ": invalid trail");
                effect.trailStart = trail.start;
                effect.trailEnd = trail.end;
                effect.trailWidth = trail.width;
                effect.trailSeconds = trail.seconds;
                int rgb = trail.color;
                effect.trailColor = new Color32((byte)(rgb>>16),(byte)(rgb>>8),(byte)rgb,255);
            }
            if (data.warningFrames < 0 || data.warningFrames >= data.frames.Length)
                throw new InvalidDataException(ctx.assetPath + ": invalid warning duration");
            effect.warningFrames = data.warningFrames;
            effect.frames = new Mesh[data.frames.Length];
            if (data.cue != null && !string.IsNullOrEmpty(data.cue.clip))
            {
                var cue = data.cue;
                if (cue.offset == null || cue.offset.Length != 3 || cue.phase < 0 || cue.phase >= 1)
                    throw new InvalidDataException(ctx.assetPath + ": invalid cue " + cue.clip);
                effect.clipName = cue.clip;
                effect.jointName = cue.group;
                effect.phase = cue.phase;
                effect.offset = new Vector3(cue.offset[0],cue.offset[1],cue.offset[2]);
            }
            for (int i = 0; i < data.frames.Length; i++)
            {
                var f = data.frames[i];
                if (f == null || f.xyz == null || f.rgba == null || f.xyz.Length != 9L*f.rgba.Length)
                    throw new InvalidDataException(ctx.assetPath + ": invalid frame " + i);
                int n = f.xyz.Length / 3;
                var mesh = new Mesh { name = data.id + "_" + i };
                if (n > 65535) mesh.indexFormat = IndexFormat.UInt32;
                var points = new Vector3[n];
                var colors = new Color32[n];
                var indices = new int[n];
                for (int k = 0; k < n; k++)
                {
                    points[k] = new Vector3(f.xyz[3*k],f.xyz[3*k+1],f.xyz[3*k+2]);
                    int c = f.rgba[k/3];
                    colors[k] = new Color32((byte)(c>>24),(byte)(c>>16),(byte)(c>>8),(byte)c);
                    indices[k] = k;
                }
                mesh.vertices = points;
                mesh.colors32 = colors;
                mesh.triangles = indices;
                mesh.RecalculateBounds();
                mesh.UploadMeshData(true);
                ctx.AddObjectToAsset("frame/" + i,mesh);
                effect.frames[i] = mesh;
            }
            filter.sharedMesh = effect.frames[0];
        }

        // Keep the imported assets linked so reimported clips and effects propagate.
        [MenuItem("Assets/Voxel Helper/Assemble animated prefab")]
        static void Assemble()
        {
            GameObject actor = null;
            VoxelBurst aura = null;
            var bursts = new List<VoxelBurst>();
            foreach (var item in Selection.gameObjects)
            {
                if (!EditorUtility.IsPersistent(item)) continue;
                var fx = item.GetComponent<VoxelBurst>();
                if (!fx && item.GetComponent<Animation>() && !actor) actor = item;
                else if (fx && fx.loop && !aura) aura = fx;
                else if (fx && !fx.loop) bursts.Add(fx);
                else { Debug.LogError("Select one animated actor, one or more bursts and optionally one aura."); return; }
            }
            if (!actor || bursts.Count == 0)
            {
                Debug.LogError("Select an animated actor and at least one burst.");
                return;
            }
            bursts.Sort((a,b) => string.CompareOrdinal(AssetDatabase.GetAssetPath(a), AssetDatabase.GetAssetPath(b)));
            var instance = (GameObject)PrefabUtility.InstantiatePrefab(actor);
            try
            {
                var player = instance.GetComponent<Animation>();
                foreach (var burst in bursts)
                {
                    if (string.IsNullOrEmpty(burst.clipName) || !player[burst.clipName])
                        throw new InvalidDataException(actor.name + ": missing clip for " + burst.name + " / " + burst.clipName);
                    Transform joint = null;
                    foreach (var child in instance.GetComponentsInChildren<Transform>(true))
                        if (child.name == burst.jointName) { joint = child; break; }
                    if (!joint) throw new InvalidDataException(actor.name + ": missing joint " + burst.jointName);
                    var cue = instance.AddComponent<VoxelBurstCue>();
                    cue.effect = burst;
                    cue.joint = joint;
                }
                if (aura)
                {
                    var halo = (GameObject)PrefabUtility.InstantiatePrefab(aura.gameObject, instance.transform);
                    halo.transform.localPosition = Vector3.zero;
                    halo.transform.localRotation = Quaternion.identity;
                }
                var path = Path.ChangeExtension(AssetDatabase.GetAssetPath(actor), null) + "-VFX.prefab";
                Selection.activeObject = PrefabUtility.SaveAsPrefabAsset(instance, AssetDatabase.GenerateUniqueAssetPath(path));
            }
            finally { DestroyImmediate(instance); }
        }

        [MenuItem("Assets/Voxel Helper/Create burst prefab", true)]
        static bool CanCreate()
        {
            return AssetDatabase.GetAssetPath(Selection.activeObject).EndsWith(".vhkfx", StringComparison.OrdinalIgnoreCase);
        }

        [MenuItem("Assets/Voxel Helper/Create burst prefab")]
        static void Create()
        {
            string path = AssetDatabase.GetAssetPath(Selection.activeObject);
            var copy = Instantiate(AssetDatabase.LoadAssetAtPath<GameObject>(path));
            try
            {
                copy.name = Path.GetFileNameWithoutExtension(path);
                string target = AssetDatabase.GenerateUniqueAssetPath(Path.ChangeExtension(path,".prefab"));
                Selection.activeObject = PrefabUtility.SaveAsPrefabAsset(copy,target);
            }
            finally { DestroyImmediate(copy); }
        }
    }
}
