using System;
using System.IO;
using System.Collections.Generic;
using UnityEditor;
using UnityEditor.AssetImporters;
using UnityEngine;
using UnityEngine.Rendering;

namespace VoxelHelper.Editor
{
    [ScriptedImporter(7, "vhkscene")]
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
            public Motion[] clips;
            public VoxelCombat.Profile combat;
        }
        [Serializable] sealed class Motion
        {
            public string name;
            public bool loop;
            public Joint[] tracks;
        }
        [Serializable] sealed class Joint
        {
            public string name, parent;
            public float[] offset;
            public float[] times, positions, rotationTimes, rotations;
            public Part[] parts;
        }
        [Serializable] sealed class Part
        {
            public string material;
            public float[] positions, uv;
            public int[] indices;
        }
#pragma warning restore CS0649

        static Vector3 Read3(float[] v, int i) => new Vector3(v[i], v[i+1], v[i+2]);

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
            var data = JsonUtility.FromJson<SceneData>(File.ReadAllText(ctx.assetPath));
            if (data == null || (data.schema != 1 && data.schema != 2) || data.nodes == null)
                throw new InvalidDataException(ctx.assetPath + ": expected VHK scene v1");

            bool srp = GraphicsSettings.currentRenderPipeline != null;
            var shader = Shader.Find(srp ? "Universal Render Pipeline/Lit" : "Standard");
            if (!shader) throw new InvalidDataException(ctx.assetPath + ": missing URP Lit or Standard shader");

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

                foreach (var part in node.parts)
                {
                    string key = node.name + "/" + part.material;
                    if (part.positions.Length % 3 != 0 || part.uv.Length != part.positions.Length / 3 * 2)
                        throw new InvalidDataException(ctx.assetPath + ": invalid vertex data for " + key);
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
                        mat = new Material(shader) { name = part.material };
                        mat.SetTexture(srp ? "_BaseMap" : "_MainTex", atlas);
                        if (part.material == "metal") mat.SetFloat("_Metallic", 1f);
                        if (surface)
                        {
                            mat.SetTexture("_MetallicGlossMap", surface);
                            if (!satin) mat.SetTexture("_OcclusionMap", surface);
                            if (!satin) mat.SetFloat(srp ? "_Smoothness" : "_GlossMapScale", 1f);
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
