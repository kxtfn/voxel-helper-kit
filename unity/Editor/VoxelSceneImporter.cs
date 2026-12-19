using System;
using System.IO;
using System.Collections.Generic;
using UnityEditor;
using UnityEditor.AssetImporters;
using UnityEngine;
using UnityEngine.Rendering;

namespace VoxelHelper.Editor
{
    [ScriptedImporter(11, "vhkscene")]
    public sealed class VoxelSceneImporter : ScriptedImporter
    {
        // Field names mirror the versioned JSON emitted by bb2unity.
#pragma warning disable CS0649
        [Serializable] sealed class SceneData
        {
            public int schema;
            public string id, png, clipName;
            public bool satin;
            public string orm, normal, mask, emission;
            public Joint[] nodes;
            public CapsuleData capsule;
            public Motion[] clips;
            public VoxelCombat.Profile combat;
        }
        [Serializable] sealed class CapsuleData
        {
            public float[] center;
            public float radius, height;
        }
        [Serializable] sealed class BoxData
        {
            public float[] center, size;
            public bool trigger;
        }
        [Serializable] sealed class Motion
        {
            public string name;
            public bool loop;
            public Joint[] tracks;
            public Marker[] events;
        }
        [Serializable] sealed class Marker
        {
            public string name;
            public float percent, time;
        }
        [Serializable] sealed class Joint
        {
            public string name, parent;
            public float[] offset;
            public float[] times, positions, rotationTimes, rotations;
            public Part[] parts;
            public BoxData boxCollider;
        }
        [Serializable] sealed class Part
        {
            public string material;
            public float opacity;
            public float[] positions, uv;
            public int[] indices;
        }
#pragma warning restore CS0649

        static Vector3 Read3(float[] v, int i) => new Vector3(v[i], v[i+1], v[i+2]);

        // Check the hierarchy and all mesh buffers before allocating any native objects.
        static SceneData Parse(string json,string path)
        {
            var data=JsonUtility.FromJson<SceneData>(json);
            if (data==null || (data.schema!=1 && data.schema!=2) || data.nodes==null)
                throw new InvalidDataException(path+": expected VHK scene v1 or v2");
            var parents=new Dictionary<string,string>();
            var opacities=new Dictionary<string,float>();
            bool Invalid(float value)=>float.IsInfinity(value) || float.IsNaN(value);
            foreach (var node in data.nodes)
            {
                if (node==null || string.IsNullOrEmpty(node.name) || parents.ContainsKey(node.name))
                    throw new InvalidDataException(path+": missing or duplicate joint "+node?.name);
                parents.Add(node.name,node.parent);
                if (node.offset==null || node.offset.Length!=3 || Array.Exists(node.offset,Invalid) || node.parts==null)
                    throw new InvalidDataException(path+": invalid offset or parts for "+node.name);
                var names=new HashSet<string>();
                foreach (var part in node.parts)
                {
                    if (part==null || string.IsNullOrEmpty(part.material) || !names.Add(part.material))
                        throw new InvalidDataException(path+": missing or duplicate material on "+node.name);
                    string key=node.name+"/"+part.material;
                    if (part.positions==null || part.uv==null || part.positions.Length%3!=0 ||
                        part.uv.Length!=part.positions.Length/3*2 || Array.Exists(part.positions,Invalid) || Array.Exists(part.uv,Invalid))
                        throw new InvalidDataException(path+": invalid vertex data for "+key);
                    int count=part.positions.Length/3;
                    if (part.indices==null || part.indices.Length%3!=0 || Array.Exists(part.indices,i=>i<0 || i>=count))
                        throw new InvalidDataException(path+": invalid triangle indices for "+key);
                    if (part.material.StartsWith("glass_",StringComparison.Ordinal))
                    {
                        if (!(part.opacity>=0 && part.opacity<=1) ||
                            (opacities.TryGetValue(part.material,out var prior) && prior!=part.opacity))
                            throw new InvalidDataException(path+": invalid or conflicting opacity for "+key);
                        opacities[part.material]=part.opacity;
                    }
                }
            }
            var checkedNodes=new HashSet<string>();
            foreach (string key in parents.Keys)
            {
                var chain=new HashSet<string>();
                for (string at=key; !string.IsNullOrEmpty(at) && !checkedNodes.Contains(at); at=parents[at])
                {
                    if (!parents.ContainsKey(at)) throw new InvalidDataException(path+": missing parent "+at+" of "+key);
                    if (!chain.Add(at)) throw new InvalidDataException(path+": cyclic parent at "+at);
                }
                checkedNodes.UnionWith(chain);
            }
            return data;
        }

        public static void ValidateGeometry(string json,string path) => Parse(json,path);

        static void SetTransparency(Material mat, bool srp, float opacity)
        {
            mat.SetOverrideTag("RenderType", "Transparent");
            mat.SetColor(srp ? "_BaseColor" : "_Color", new Color(1f, 1f, 1f, opacity));
            mat.SetFloat("_SrcBlend", (float)BlendMode.SrcAlpha);
            mat.SetFloat("_DstBlend", (float)BlendMode.OneMinusSrcAlpha);
            mat.SetFloat("_ZWrite", 0f);
            mat.DisableKeyword("_ALPHATEST_ON");
            mat.DisableKeyword("_ALPHAPREMULTIPLY_ON");
            if (srp)
            {
                mat.SetFloat("_Surface", 1f);
                mat.SetFloat("_Blend", 0f);
                if (mat.HasProperty("_SrcBlendAlpha")) mat.SetFloat("_SrcBlendAlpha", (float)BlendMode.One);
                if (mat.HasProperty("_DstBlendAlpha")) mat.SetFloat("_DstBlendAlpha", (float)BlendMode.OneMinusSrcAlpha);
                if (mat.HasProperty("_BlendModePreserveSpecular")) mat.SetFloat("_BlendModePreserveSpecular", 0f);
                mat.EnableKeyword("_SURFACE_TYPE_TRANSPARENT");
                mat.SetShaderPassEnabled("DepthOnly", false);
            }
            else
            {
                mat.SetFloat("_Mode", 2f); // Standard Fade
                mat.EnableKeyword("_ALPHABLEND_ON");
            }
            mat.SetShaderPassEnabled("ShadowCaster", false);
            mat.renderQueue = (int)RenderQueue.Transparent;
        }

        static Texture2D LoadMap(AssetImportContext ctx, string key, string png, Texture2D atlas, bool linear)
        {
            if (string.IsNullOrEmpty(png)) return null;
            var tex = new Texture2D(2, 2, TextureFormat.RGBA32, false, linear);
            if (!tex.LoadImage(Convert.FromBase64String(png)) || tex.width != atlas.width || tex.height != atlas.height)
                throw new InvalidDataException(ctx.assetPath + ": invalid " + key + " map");
            tex.name = key;
            tex.filterMode = FilterMode.Point;
            tex.wrapMode = TextureWrapMode.Clamp;
            var pixels = tex.GetPixels32();
            if (key == "Surface")
            {
                // Unity samples metallic in R, occlusion in G and smoothness in A.
                for (int i = 0; i < pixels.Length; i++)
                {
                    var p = pixels[i];
                    pixels[i] = new Color32(p.b, p.r, 0, (byte)(255 - p.g));
                }
            }
            else if (key == "Normal")
            {
                // UV V was reflected by the exporter. Keep alpha at 1 for UnpackNormal.
                for (int i = 0; i < pixels.Length; i++) pixels[i].g = (byte)(255 - pixels[i].g);
            }
            tex.SetPixels32(pixels);
            tex.Apply(false);
            ctx.AddObjectToAsset("maps/" + key, tex);
            return tex;
        }

        public override void OnImportAsset(AssetImportContext ctx)
        {
            var data = Parse(File.ReadAllText(ctx.assetPath),ctx.assetPath);

            bool srp = GraphicsSettings.currentRenderPipeline != null;
            var shader = Shader.Find(srp ? "Universal Render Pipeline/Lit" : "Standard");
            if (!shader) throw new InvalidDataException(ctx.assetPath + ": missing URP Lit or Standard shader");
            var litShader = shader;

            // Keep the pipeline's lit shader for SRP and manual installs without the optional shader.
            bool satin = false;
            if (data.satin && !srp && !string.IsNullOrEmpty(data.orm))
            {
                string path = AssetDatabase.GUIDToAssetPath("d70f130ad41c41ba80a7af420bc3b2b6");
                if (!string.IsNullOrEmpty(path))
                {
                    ctx.DependsOnArtifact(path);
                    var custom = AssetDatabase.LoadAssetAtPath<Shader>(path);
                    if (custom && custom.isSupported) { shader = custom; satin = true; }
                }
            }

            var atlas = new Texture2D(2, 2, TextureFormat.RGBA32, false);
            if (!atlas.LoadImage(Convert.FromBase64String(data.png)))
                throw new InvalidDataException(ctx.assetPath + ": invalid PNG atlas");
            atlas.name = "Atlas";
            atlas.filterMode = FilterMode.Point;
            atlas.wrapMode = TextureWrapMode.Clamp;
            ctx.AddObjectToAsset("atlas", atlas);
            var surface = LoadMap(ctx, "Surface", data.orm, atlas, true);
            var normal = LoadMap(ctx, "Normal", data.normal, atlas, true);
            var emission = LoadMap(ctx, "Emission", data.emission, atlas, false);
            LoadMap(ctx, "TintMask", data.mask, atlas, true);

            var root = new GameObject(data.id);
            ctx.AddObjectToAsset("root", root);
            ctx.SetMainObject(root);
            if (data.capsule?.center != null)
            {
                var c = data.capsule;
                if (c.center.Length != 3 || !(c.radius > 0 && c.height >= 2 * c.radius))
                    throw new InvalidDataException(ctx.assetPath + ": invalid body capsule");
                var capsule = root.AddComponent<CapsuleCollider>();
                capsule.center = Read3(c.center, 0);
                capsule.radius = c.radius;
                capsule.height = c.height;
            }
            var joints = new Dictionary<string, Transform>();
            var materials = new Dictionary<string, Material>();
            foreach (var node in data.nodes)
                joints.Add(node.name, new GameObject(node.name).transform);

            foreach (var node in data.nodes)
            {
                var joint = joints[node.name];
                var parent = root.transform;
                if (!string.IsNullOrEmpty(node.parent) && !joints.TryGetValue(node.parent, out parent))
                    throw new InvalidDataException(ctx.assetPath + ": missing parent of " + node.name);
                joint.SetParent(parent, false);
                joint.localPosition = Read3(node.offset, 0);
                if (node.boxCollider?.center != null)
                {
                    var box = node.boxCollider;
                    if (box.center.Length != 3 || box.size == null || box.size.Length != 3 ||
                        Array.Exists(box.size, v => !(v > 0)))
                        throw new InvalidDataException(ctx.assetPath + ": invalid box for " + node.name);
                    var collider = joint.gameObject.AddComponent<BoxCollider>();
                    collider.center = Read3(box.center, 0);
                    collider.size = Read3(box.size, 0);
                    collider.isTrigger = box.trigger;
                }

                foreach (var part in node.parts)
                {
                    string key = node.name + "/" + part.material;
                    var vertices = new Vector3[part.positions.Length / 3];
                    var uv = new Vector2[vertices.Length];
                    for (int i = 0; i < vertices.Length; i++)
                    {
                        vertices[i] = Read3(part.positions, i * 3);
                        uv[i] = new Vector2(part.uv[i * 2], part.uv[i * 2 + 1]);
                    }
                    var mesh = new Mesh { name = node.name + "_" + part.material };
                    if (vertices.Length > 65535) mesh.indexFormat = IndexFormat.UInt32;
                    mesh.vertices = vertices;
                    mesh.uv = uv;
                    mesh.triangles = part.indices;
                    mesh.RecalculateNormals();
                    if (normal) mesh.RecalculateTangents();
                    mesh.RecalculateBounds();
                    ctx.AddObjectToAsset("mesh/" + key, mesh);
                    if (!materials.TryGetValue(part.material, out var mat))
                    {
                        // Legacy scenes lacked an opacity field, including for ice.
                        float opacity = part.material == "ice" ? 0.75f :
                            part.material.StartsWith("glass_", StringComparison.Ordinal) ? part.opacity : 1f;
                        if (!(opacity >= 0f && opacity <= 1f))
                            throw new InvalidDataException(ctx.assetPath + ": invalid opacity for " + key);
                        bool useSatin = satin && opacity == 1f;
                        mat = new Material(useSatin ? shader : litShader) { name = part.material };
                        if (opacity < 1f) SetTransparency(mat, srp, opacity);
                        mat.SetTexture(srp ? "_BaseMap" : "_MainTex", atlas);
                        if (part.material == "metal") mat.SetFloat("_Metallic", 1f);
                        if (surface)
                        {
                            mat.SetTexture("_MetallicGlossMap", surface);
                            if (!useSatin) mat.SetTexture("_OcclusionMap", surface);
                            if (!useSatin) mat.SetFloat(srp ? "_Smoothness" : "_GlossMapScale", 1f);
                            mat.EnableKeyword(srp ? "_METALLICSPECGLOSSMAP" : "_METALLICGLOSSMAP");
                            mat.EnableKeyword("_OCCLUSIONMAP");
                        }
                        if (normal)
                        {
                            mat.SetTexture("_BumpMap", normal);
                            mat.EnableKeyword("_NORMALMAP");
                        }
                        if (part.material == "neon")
                        {
                            mat.EnableKeyword("_EMISSION");
                            mat.SetTexture("_EmissionMap", emission ? emission : atlas);
                            mat.SetColor("_EmissionColor", Color.white);
                        }
                        materials.Add(part.material, mat);
                        ctx.AddObjectToAsset("material/" + part.material, mat);
                    }
                    var child = new GameObject(mesh.name);
                    child.transform.SetParent(joint, false);
                    child.AddComponent<MeshFilter>().sharedMesh = mesh;
                    child.AddComponent<MeshRenderer>().sharedMaterial = mat;
                }
            }
            var motions = data.schema == 1 ? new[] { new Motion {
                name = string.IsNullOrEmpty(data.clipName) ? "Orbit" : data.clipName,
                loop = true, tracks = data.nodes
            } } : data.clips;
            if (motions == null || motions.Length == 0)
                throw new InvalidDataException(ctx.assetPath + ": missing clips");
            Animation player = null;
            foreach (var motion in motions)
            {
                if (motion == null || motion.tracks == null || string.IsNullOrEmpty(motion.name))
                    throw new InvalidDataException(ctx.assetPath + ": invalid animation");
                AnimationClip clip = null;
                foreach (var node in motion.tracks)
                {
                    if ((node.times == null || node.times.Length == 0) &&
                        (node.rotationTimes == null || node.rotationTimes.Length == 0)) continue;
                    if (!joints.ContainsKey(node.name))
                        throw new InvalidDataException(ctx.assetPath + ": unknown joint " + node.name);
                    if (!clip) clip = new AnimationClip {
                        name = motion.name, legacy = true,
                        wrapMode = motion.loop ? WrapMode.Loop : WrapMode.Once
                    };
                    string path = UnityEditor.AnimationUtility.CalculateTransformPath(joints[node.name], root.transform);
                    void Bind(string property, int size, float[] times, float[] values)
                    {
                        if (times == null || times.Length == 0) return;
                        if (values == null || values.Length != size * times.Length)
                            throw new InvalidDataException(ctx.assetPath + ": invalid animation for " + node.name);
                        for (int axis = 0; axis < size; axis++)
                        {
                            var curve = new AnimationCurve();
                            for (int i = 0; i < times.Length; i++)
                                curve.AddKey(times[i], values[size*i + axis]);
                            for (int i = 0; i < curve.length; i++)
                            {
                                UnityEditor.AnimationUtility.SetKeyLeftTangentMode(curve, i, UnityEditor.AnimationUtility.TangentMode.Linear);
                                UnityEditor.AnimationUtility.SetKeyRightTangentMode(curve, i, UnityEditor.AnimationUtility.TangentMode.Linear);
                            }
                            clip.SetCurve(path, typeof(Transform), property + "." + "xyzw"[axis], curve);
                        }
                    }
                    Bind("localPosition", 3, node.times, node.positions);
                    Bind("localRotation", 4, node.rotationTimes, node.rotations);
                }
                if (!clip) continue;
                clip.EnsureQuaternionContinuity();
                if (motion.events != null && motion.events.Length > 0)
                {
                    if (!root.GetComponent<VoxelAnimationEvents>()) root.AddComponent<VoxelAnimationEvents>();
                    var markers = new AnimationEvent[motion.events.Length];
                    for (int i = 0; i < markers.Length; i++)
                    {
                        var marker = motion.events[i];
                        if (marker == null || string.IsNullOrWhiteSpace(marker.name) ||
                            !(marker.time >= 0 && marker.time <= clip.length &&
                              marker.percent >= 0 && marker.percent <= 100) ||
                            (motion.loop && (marker.percent == 100 || marker.time == clip.length)))
                            throw new InvalidDataException(ctx.assetPath + ": invalid event " + i + " on " + clip.name);
                        markers[i] = new AnimationEvent {
                            time = marker.time,
                            functionName = nameof(VoxelAnimationEvents.OnVoxelAnimationEvent),
                            stringParameter = marker.name,
                            floatParameter = marker.percent
                        };
                    }
                    UnityEditor.AnimationUtility.SetAnimationEvents(clip, markers);
                }
                ctx.AddObjectToAsset(data.schema == 1 ? "orbit" : "clip/" + clip.name, clip);
                if (!player) player = root.AddComponent<Animation>();
                player.AddClip(clip, clip.name);
                if (!player.clip) player.clip = clip;
                player.playAutomatically = true;
            }
            if (data.combat != null && data.combat.combo != null && data.combat.combo.Length > 0)
            {
                var profile = data.combat;
                if (!player || !player[profile.idle] || !player[profile.dodge] || !player[profile.hit])
                    throw new InvalidDataException(ctx.assetPath + ": incomplete combat profile");
                foreach (var step in profile.combo)
                    if (step == null || !player[step.clip])
                        throw new InvalidDataException(ctx.assetPath + ": missing attack clip");
                player.clip = player[profile.idle].clip;
                root.AddComponent<VoxelCombat>().profile = profile;
            }
        }
    }
}
