using System;
using System.Collections.Generic;
using UnityEngine;

namespace VoxelHelper
{
    // Equipment nodes share a bind pose. Keep their animated transforms alive across swaps.
    public sealed class VoxelWardrobe : MonoBehaviour
    {
        public GameObject reference;
        readonly Dictionary<Transform, List<GameObject>> replacements = new Dictionary<Transform, List<GameObject>>();
        readonly Dictionary<MeshRenderer, bool> hidden = new Dictionary<MeshRenderer, bool>();

        static Dictionary<string,Transform> Nodes(GameObject root)
        {
            var result = new Dictionary<string,Transform>();
            foreach (var t in root.GetComponentsInChildren<Transform>(true))
                if (t != root.transform && !t.GetComponent<MeshFilter>()) result[t.name] = t;
            return result;
        }

        // Check the whole chain before changing either side of paired equipment.
        static bool Compatible(Transform source, Transform donor)
        {
            while (source.parent && donor.parent)
            {
                if (source.name != donor.name || source.localPosition != donor.localPosition ||
                    source.localRotation != donor.localRotation || source.localScale != donor.localScale) return false;
                source = source.parent;
                donor = donor.parent;
            }
            return !source.parent && !donor.parent;
        }

        void Restore(Transform joint)
        {
            if (replacements.TryGetValue(joint,out var items))
            {
                foreach (var obj in items) if (obj) { obj.SetActive(false); Destroy(obj); }
                replacements.Remove(joint);
            }
            foreach (Transform child in joint)
            {
                var renderer = child.GetComponent<MeshRenderer>();
                if (!renderer || !hidden.TryGetValue(renderer,out bool enabledBefore)) continue;
                renderer.enabled = enabledBefore;
                hidden.Remove(renderer);
            }
        }

        public bool Equip(GameObject variant, params string[] groups)
        {
            if (!Application.isPlaying || !reference || !variant || groups == null || groups.Length == 0) return false;
            var live = Nodes(gameObject);
            var baseline = Nodes(reference);
            var donor = Nodes(variant);
            var unique = new HashSet<string>();
            foreach (string key in groups)
            {
                if (string.IsNullOrEmpty(key) || !unique.Add(key) || !live.ContainsKey(key) ||
                    !baseline.TryGetValue(key,out var original) || !donor.TryGetValue(key,out var piece) ||
                    !Compatible(original,piece)) return false;
                bool mesh = false;
                foreach (Transform child in piece)
                    if (child.GetComponent<MeshFilter>() && child.GetComponent<MeshRenderer>()) mesh = true;
                if (!mesh) return false;
            }
            foreach (string key in groups)
            {
                var joint = live[key];
                Restore(joint);
                if (variant == reference) continue;
                foreach (Transform child in joint)
                {
                    var r = child.GetComponent<MeshRenderer>();
                    if (!child.gameObject.activeSelf || !r || !child.GetComponent<MeshFilter>()) continue;
                    hidden[r] = r.enabled;
                    r.enabled = false;
                }
                var copies = replacements[joint] = new List<GameObject>();
                foreach (Transform part in donor[key])
                {
                    var filter = part.GetComponent<MeshFilter>();
                    var material = part.GetComponent<MeshRenderer>();
                    if (!filter || !material) continue;
                    var obj = new GameObject(part.name);
                    obj.layer = joint.gameObject.layer;
                    obj.transform.SetParent(joint,false);
                    obj.transform.localPosition = part.localPosition;
                    obj.transform.localRotation = part.localRotation;
                    obj.transform.localScale = part.localScale;
                    obj.AddComponent<MeshFilter>().sharedMesh = filter.sharedMesh;
                    obj.AddComponent<MeshRenderer>().sharedMaterials = material.sharedMaterials;
                    copies.Add(obj);
                }
            }
            return true;
        }

        void OnDestroy()
        {
            foreach (var joint in new List<Transform>(replacements.Keys)) if (joint) Restore(joint);
        }
    }
}
