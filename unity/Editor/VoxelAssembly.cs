using System;
using System.IO;
using System.Linq;
using UnityEngine;
using UnityEditor;

namespace VoxelHelper.Editor
{
    public static class VoxelAssembly
    {
        const string Lod = "Assets/Voxel Helper/Create LOD prefab";
        const string Map = "Assets/Voxel Helper/Assemble dungeon";
#pragma warning disable CS0649
        [Serializable] sealed class Spawn { public string asset; public float[] position; }
        [Serializable] sealed class Options { public float lodScreen; public float[] route; public Spawn[] spawns; }
#pragma warning restore CS0649
        static string PathOfSelection => AssetDatabase.GetAssetPath(Selection.activeObject);

        [MenuItem(Lod,true)]
        static bool HasLod() => PathOfSelection.EndsWith(".vhkscene",StringComparison.OrdinalIgnoreCase)
            && File.Exists(Path.ChangeExtension(PathOfSelection,"lod1.vhkscene"));

        static GameObject Load(string path)
        {
            var obj = AssetDatabase.LoadAssetAtPath<GameObject>(path);
            if (!obj) throw new InvalidDataException(path + ": missing scene");
            return obj;
        }

        static void Save(GameObject obj,string path)
        {
            var saved = PrefabUtility.SaveAsPrefabAsset(obj,AssetDatabase.GenerateUniqueAssetPath(path));
            if (!saved) throw new InvalidDataException(path + ": prefab save failed");
            Selection.activeObject=saved;
        }

        [MenuItem(Lod)]
        static void CreateLod()
        {
            string path=PathOfSelection, lowPath=Path.ChangeExtension(path,"lod1.vhkscene");
            var root=(GameObject)PrefabUtility.InstantiatePrefab(Load(path));
            try
            {
                AttachLod(root,lowPath);
                Save(root,Path.ChangeExtension(path,null)+"-LOD.prefab");
            }
            finally { UnityEngine.Object.DestroyImmediate(root); }
        }

        // Validate every binding before modifying the destination hierarchy.
        public static LODGroup AttachLod(GameObject root,string lowPath)
        {
            if (!root || EditorUtility.IsPersistent(root) || root.GetComponent<LODGroup>())
                throw new InvalidDataException(lowPath+": expected a scene instance without an LODGroup");
            float screen=JsonUtility.FromJson<Options>(File.ReadAllText(lowPath)).lodScreen;
            if (!(screen>0 && screen<1)) throw new InvalidDataException(lowPath+": invalid screen threshold");
            var low=Load(lowPath);
            var high=root.GetComponentsInChildren<MeshRenderer>(true);
            var bindings=low.GetComponentsInChildren<MeshRenderer>(true).Select(renderer=>{
                var joint=renderer.transform.parent;
                string target=AnimationUtility.CalculateTransformPath(joint,low.transform);
                var parent=string.IsNullOrEmpty(target)?root.transform:root.transform.Find(target);
                if (!parent || Vector3.Distance(joint.localPosition,parent.localPosition)>0.0001f)
                    throw new InvalidDataException(lowPath+": incompatible joint "+target);
                var filter=renderer.GetComponent<MeshFilter>();
                if (!filter || !filter.sharedMesh) throw new InvalidDataException(lowPath+": missing mesh "+target);
                return (renderer,parent,mesh:filter.sharedMesh);
            }).ToArray();
            if (high.Length==0 || bindings.Length==0) throw new InvalidDataException(lowPath+": empty LOD");
            var far=bindings.Select(binding=>{
                var source=binding.renderer;
                var obj=new GameObject(source.name+"_LOD1");
                obj.transform.SetParent(binding.parent,false);
                obj.transform.SetLocalPositionAndRotation(source.transform.localPosition,source.transform.localRotation);
                obj.transform.localScale=source.transform.localScale;
                obj.AddComponent<MeshFilter>().sharedMesh=binding.mesh;
                var r=obj.AddComponent<MeshRenderer>();
                r.sharedMaterials=source.sharedMaterials;
                return r;
            }).ToArray();
            var lod=root.AddComponent<LODGroup>();
            lod.SetLODs(new[]{new LOD(screen,high),new LOD(0,far)});
            lod.RecalculateBounds();
            return lod;
        }

        [MenuItem(Map,true)]
        static bool CanBuild() => PathOfSelection.EndsWith(".vhkscene",StringComparison.OrdinalIgnoreCase);

        [MenuItem(Map)]
        static void Assemble()
        {
            string path=PathOfSelection;
            var options=JsonUtility.FromJson<Options>(File.ReadAllText(path));
            if(options.route==null || options.route.Length<6 || options.route.Length%3!=0 || options.spawns==null)
                throw new InvalidDataException(path+": select a generated dungeon scene");
            var root=(GameObject)PrefabUtility.InstantiatePrefab(Load(path));
            try
            {
                foreach(var f in root.GetComponentsInChildren<MeshFilter>())
                    f.gameObject.AddComponent<MeshCollider>().sharedMesh=f.sharedMesh;
                var route=new GameObject("Route").transform;
                route.SetParent(root.transform,false);
                for(int i=0;i<options.route.Length;i+=3)
                {
                    var p=new GameObject("Step"+(i/3)).transform;
                    p.SetParent(route,false);
                    p.localPosition=new Vector3(options.route[i],options.route[i+1],options.route[i+2]);
                }
                foreach(var s in options.spawns)
                {
                    if(s.position==null || s.position.Length!=3 || string.IsNullOrEmpty(s.asset) ||
                       !System.Text.RegularExpressions.Regex.IsMatch(s.asset,"^[A-Za-z0-9_-]+$"))
                        throw new InvalidDataException(path+": invalid spawn");
                    string folder=Path.GetDirectoryName(path).Replace('\\','/');
                    var actor=Load(folder+"/"+s.asset+".vhkscene");
                    var obj=(GameObject)PrefabUtility.InstantiatePrefab(actor,root.transform);
                    obj.transform.localPosition=new Vector3(s.position[0],s.position[1],s.position[2]);
                }
                Save(root,Path.ChangeExtension(path,null)+"-Dungeon.prefab");
            }
            finally { UnityEngine.Object.DestroyImmediate(root); }
        }
    }
}
