using System;
using System.IO;
using UnityEditor;
using UnityEngine;

namespace VoxelHelper.Editor
{
    static class VoxelCollision
    {
        const string Menu = "Assets/Voxel Helper/Create collision prefab/";

        [MenuItem(Menu + "Character capsule", true)]
        [MenuItem(Menu + "Static meshes", true)]
        static bool CanBuild()
        {
            return Selection.activeObject is GameObject &&
                AssetDatabase.GetAssetPath(Selection.activeObject).EndsWith(".vhkscene", StringComparison.OrdinalIgnoreCase);
        }

        [MenuItem(Menu + "Character capsule")]
        static void Actor() => Create(true);

        [MenuItem(Menu + "Static meshes")]
        static void StaticLevel() => Create(false);

        static void Create(bool actor)
        {
            var asset = (GameObject)Selection.activeObject;
            var instance = (GameObject)PrefabUtility.InstantiatePrefab(asset);
            try
            {
                if (actor) AddCapsule(instance);
                else
                {
                    if (instance.GetComponentInChildren<Animation>())
                        throw new InvalidDataException(asset.name + ": use static meshes on an unanimated scene");
                    foreach (var filter in instance.GetComponentsInChildren<MeshFilter>())
                        if (filter.sharedMesh) filter.gameObject.AddComponent<MeshCollider>().sharedMesh = filter.sharedMesh;
                }
                var suffix = actor ? "-Capsule.prefab" : "-Static.prefab";
                var path = Path.ChangeExtension(AssetDatabase.GetAssetPath(asset), null) + suffix;
                Selection.activeObject = PrefabUtility.SaveAsPrefabAsset(instance, AssetDatabase.GenerateUniqueAssetPath(path));
            }
            finally { UnityEngine.Object.DestroyImmediate(instance); }
        }

        static void AddCapsule(GameObject instance)
        {
            if (instance.GetComponent<CapsuleCollider>()) return;
            // Assembly joints share one instance prefix. Equipment has its own prefix.
            var all = instance.GetComponentsInChildren<MeshFilter>();
            Transform torso = null;
            foreach (var t in instance.GetComponentsInChildren<Transform>())
            {
                if (t.name == "Body" || t.name.EndsWith(".Body", StringComparison.Ordinal))
                {
                    var prefix = t.name.Substring(0, t.name.Length - "Body".Length);
                    if (t.Find(prefix + "Head") != null) { torso = t; break; }
                }
            }
            if (!torso) throw new InvalidDataException(instance.name + ": expected Body with Head joint");
            string owner = torso.name.Substring(0,torso.name.Length - "Body".Length);
            Bounds body = default, chest = default;
            bool any = false, core = false;
            foreach (var filter in all)
            {
                var joint = filter.transform.parent;
                if (!joint || !filter.sharedMesh || !joint.name.StartsWith(owner,StringComparison.Ordinal)) continue;
                var m = instance.transform.worldToLocalMatrix * filter.transform.localToWorldMatrix;
                var box = filter.sharedMesh.bounds;
                for (int i=0; i<8; i++)
                {
                    var sign = new Vector3((i&1)==0?-1:1,(i&2)==0?-1:1,(i&4)==0?-1:1);
                    var p = m.MultiplyPoint3x4(box.center + Vector3.Scale(sign,box.extents));
                    if (!any) { body = new Bounds(p,Vector3.zero); any = true; }
                    else body.Encapsulate(p);
                    if (joint != torso) continue;
                    if (!core) { chest = new Bounds(p,Vector3.zero); core = true; }
                    else chest.Encapsulate(p);
                }
            }
            if (!core) throw new InvalidDataException(instance.name + ": empty torso");
            var capsule = instance.AddComponent<CapsuleCollider>();
            capsule.center = new Vector3(chest.center.x,body.center.y,chest.center.z);
            capsule.radius = Mathf.Min(body.extents.y,Mathf.Max(chest.extents.x,chest.extents.z));
            capsule.height = body.size.y;
        }
    }
}
