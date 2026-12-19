using System;
using System.Collections.Generic;
using UnityEngine;

namespace VoxelHelper
{
    // Replace renderers, not joints. The animated hierarchy remains bound to its clips.
    public sealed class VoxelWardrobe : MonoBehaviour
    {
        public GameObject reference;
        sealed class Swap
        {
            public Transform joint, donor;
            public Transform[] covers;
            public Vector3 scale = Vector3.one, offset;
            public GameObject root;
            public readonly List<MeshRenderer[]> levels = new List<MeshRenderer[]>();
            public readonly List<BoxCollider> disabled = new List<BoxCollider>();
        }
        readonly Dictionary<Transform, Swap> swaps = new Dictionary<Transform, Swap>();
        readonly HashSet<MeshRenderer> masked = new HashSet<MeshRenderer>();
        LODGroup lod;
        LOD[] originalLevels;

        static Dictionary<string,Transform> Nodes(GameObject root)
        {
            var result = new Dictionary<string,Transform>();
            foreach (var t in root.GetComponentsInChildren<Transform>(true))
                if (t != root.transform && t.name.Length > 0 && !t.GetComponent<MeshFilter>())
                    result[t.name] = t;
            return result;
        }

        static bool Compatible(Transform source, Transform donor, bool fitted)
        {
            while (source.parent && donor.parent)
            {
                if (source.name != donor.name || (!fitted && source.localPosition != donor.localPosition) ||
                    source.localRotation != donor.localRotation || source.localScale != donor.localScale) return false;
                source = source.parent;
                donor = donor.parent;
            }
            return !source.parent && !donor.parent;
        }

        // Fit against the parent body segment's bind-space bounds, never the active animation.
        static bool Fit(Swap swap, Transform target)
        {
            var a = target.parent.GetComponent<BoxCollider>();
            var b = swap.donor.parent.GetComponent<BoxCollider>();
            if (!a || !b) return false;
            for (int i=0; i<3; i++)
            {
                if (!(a.size[i] > 0 && b.size[i] > 0)) return false;
                swap.scale[i] = a.size[i] / b.size[i];
                if (float.IsInfinity(swap.scale[i])) return false;
            }
            swap.offset = a.center + Vector3.Scale(swap.donor.localPosition - b.center,swap.scale)
                - target.localPosition;
            return true;
        }

        static bool ResolveLevels(Swap swap, LOD[] source)
        {
            var pieces = new List<MeshRenderer>();
            foreach (Transform child in swap.donor)
            {
                var filter = child.GetComponent<MeshFilter>();
                var renderer = child.GetComponent<MeshRenderer>();
                if (filter && filter.sharedMesh && renderer && child.gameObject.activeSelf) pieces.Add(renderer);
            }
            if (pieces.Count == 0) return false;
            foreach (var level in source)
            {
                var selected = pieces.FindAll(r => Array.IndexOf(level.renderers,r) >= 0);
                if (selected.Count > 0) swap.levels.Add(selected.ToArray());
            }
            if (swap.levels.Count == 0) swap.levels.Add(pieces.ToArray());
            return true;
        }

        void Remove(Transform joint)
        {
            if (!swaps.TryGetValue(joint,out var swap)) return;
            if (swap.root) { swap.root.SetActive(false); Destroy(swap.root); }
            foreach (var box in swap.disabled) if (box) box.enabled = true;
            swaps.Remove(joint);
        }

        void Install(Swap swap)
        {
            var joint = swap.joint;
            swaps.Add(joint,swap);
            // Empty wrapper name keeps generated transforms out of the named joint lookup.
            var root = swap.root = new GameObject("");
            root.layer = joint.gameObject.layer;
            root.transform.SetParent(joint,false);
            root.transform.localPosition = swap.offset;
            root.transform.localScale = swap.scale;
            var count = Mathf.Min(swap.levels.Count,Mathf.Max(1,originalLevels.Length));
            var copies = new Dictionary<MeshRenderer, MeshRenderer>();
            for (int i=0; i<count; i++)
            {
                var level = swap.levels[i];
                for (int k=0; k<level.Length; k++)
                {
                    var renderer = level[k];
                    if (!copies.TryGetValue(renderer,out var copy))
                    {
                        var part = renderer.transform;
                        var obj = new GameObject(part.name);
                        obj.layer = root.layer;
                        obj.transform.SetParent(root.transform,false);
                        obj.transform.localPosition = part.localPosition;
                        obj.transform.localRotation = part.localRotation;
                        obj.transform.localScale = part.localScale;
                        obj.AddComponent<MeshFilter>().sharedMesh = part.GetComponent<MeshFilter>().sharedMesh;
                        copy = obj.AddComponent<MeshRenderer>();
                        copy.sharedMaterials = renderer.sharedMaterials;
                        copy.shadowCastingMode = renderer.shadowCastingMode;
                        copy.receiveShadows = renderer.receiveShadows;
                        copies.Add(renderer,copy);
                    }
                    level[k] = copy;
                }
            }
            // Only replace imported equipment boxes. Preserve body colliders and the root capsule.
            var boxes = swap.donor.GetComponents<BoxCollider>();
            if (boxes.Length == 0) return;
            foreach (var old in joint.GetComponents<BoxCollider>())
                if (old.enabled) { old.enabled = false; swap.disabled.Add(old); }
            foreach (var box in boxes)
            {
                var copy = root.AddComponent<BoxCollider>();
                copy.center = box.center;
                copy.size = box.size;
                copy.isTrigger = box.isTrigger;
                copy.sharedMaterial = box.sharedMaterial;
                copy.enabled = box.enabled;
            }
        }

        void Mask(Transform joint)
        {
            if (!joint) return;
            foreach (Transform child in joint)
            {
                var renderer = child.GetComponent<MeshRenderer>();
                if (!renderer || renderer.forceRenderingOff) continue;
                masked.Add(renderer);
                renderer.forceRenderingOff = true;
            }
        }

        void Refresh()
        {
            foreach (var renderer in masked) if (renderer) renderer.forceRenderingOff = false;
            masked.Clear();
            foreach (var swap in swaps.Values)
            {
                Mask(swap.joint);
                foreach (var body in swap.covers) Mask(body);
            }
            if (!lod || originalLevels.Length == 0) return;
            var levels = (LOD[])originalLevels.Clone();
            for (int i=0; i<levels.Length; i++)
            {
                var renderers = new List<Renderer>(levels[i].renderers);
                foreach (var swap in swaps.Values)
                    renderers.AddRange(swap.levels[Mathf.Min(i,swap.levels.Count-1)]);
                levels[i].renderers = renderers.ToArray();
            }
            lod.SetLODs(levels);
            lod.RecalculateBounds();
        }

        public bool Equip(GameObject variant, params string[] groups)
        {
            return EquipVariant(variant,false,Array.Empty<string>(),groups);
        }

        // Pass the reference prefab to restore a slot. Use fitting only for deformable gear.
        public bool EquipVariant(GameObject variant, bool fitToBody, string[] coveredBodyGroups, params string[] groups)
        {
            if (!Application.isPlaying || !reference || !variant || variant == gameObject ||
                groups == null || groups.Length == 0) return false;
            var live = Nodes(gameObject);
            var baseline = Nodes(reference);
            var donor = Nodes(variant);
            var covers = new List<Transform>();
            foreach (var key in coveredBodyGroups ?? Array.Empty<string>())
            {
                if (string.IsNullOrEmpty(key) || !live.TryGetValue(key,out var body) ||
                    Array.IndexOf(groups,key) >= 0) return false;
                covers.Add(body);
            }
            var source = variant.GetComponent<LODGroup>();
            var donorLevels = source ? source.GetLODs() : Array.Empty<LOD>();
            var unique = new HashSet<string>();
            var pending = new List<Swap>();
            bool fit = fitToBody && variant != reference;
            // Validate every member of a paired swap before touching live renderers.
            foreach (string key in groups)
            {
                if (string.IsNullOrEmpty(key) || !unique.Add(key) || !live.TryGetValue(key,out var joint) ||
                    !baseline.TryGetValue(key,out var original) || !donor.TryGetValue(key,out var piece) ||
                    !Compatible(original,piece,fit)) return false;
                var swap = new Swap { joint = joint, donor = piece, covers = covers.ToArray() };
                if (variant != reference && (!ResolveLevels(swap,donorLevels) || (fit && !Fit(swap,original)))) return false;
                pending.Add(swap);
            }
            if (swaps.Count == 0)
            {
                lod = GetComponent<LODGroup>();
                originalLevels = lod ? lod.GetLODs() : Array.Empty<LOD>();
            }
            foreach (var swap in pending)
            {
                Remove(swap.joint);
                if (variant != reference) Install(swap);
            }
            Refresh();
            return true;
        }

        void OnDestroy()
        {
            foreach (var joint in new List<Transform>(swaps.Keys)) Remove(joint);
            Refresh();
        }
    }
}
