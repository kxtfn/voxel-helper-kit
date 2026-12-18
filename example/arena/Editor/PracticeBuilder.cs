using System;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.SceneManagement;
using VoxelHelper;

public static class PracticeBuilder
{
    [Serializable] public sealed class Outfit { public string variant; public string[] groups; }
    [Serializable] public sealed class Settings
    {
        public string hero, boss;
        public float distance, radius, reach;
        public string[] effects;
        public Outfit outfit;
    }

    static GameObject Load(string file)
    {
        var prefab = AssetDatabase.LoadAssetAtPath<GameObject>("Assets/" + file);
        if (!prefab) throw new Exception("Import failed for " + file);
        return prefab;
    }

    [MenuItem("Tools/Voxel Helper/Create training arena")]
    public static void Build()
    {
        var cfg = JsonUtility.FromJson<Settings>(AssetDatabase.LoadAssetAtPath<TextAsset>("Assets/arena.json").text);
        var scene = EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Additive);
        SceneManager.SetActiveScene(scene);
        var hero = (GameObject)PrefabUtility.InstantiatePrefab(Load(cfg.hero + ".vhkscene"), scene);
        var boss = (GameObject)PrefabUtility.InstantiatePrefab(Load(cfg.boss + ".vhkscene"), scene);
        hero.transform.position = Vector3.back * cfg.distance / 2;
        boss.transform.position = Vector3.forward * cfg.distance / 2;
        boss.transform.rotation = Quaternion.Euler(0,180,0);
        var camera = new GameObject("Arena").AddComponent<Camera>();
        camera.transform.position = new Vector3(6,5,-4);
        camera.transform.LookAt(Vector3.up);
        camera.orthographic = true;
        camera.orthographicSize = 3.5f;
        camera.clearFlags = CameraClearFlags.SolidColor;
        camera.backgroundColor = new Color(.07f,.1f,.16f);
        var arena = camera.gameObject.AddComponent<PracticeArena>();
        arena.hero = hero.GetComponent<VoxelCombat>();
        arena.wardrobe = hero.AddComponent<VoxelWardrobe>();
        arena.wardrobe.reference = Load(cfg.hero + ".vhkscene");
        arena.variant = Load(cfg.outfit.variant + ".vhkscene");
        arena.slots = cfg.outfit.groups;
        arena.radius = cfg.radius;
        arena.reach = cfg.reach;
        foreach (var id in cfg.effects)
        {
            var fx = Load(id + ".vhkfx").GetComponent<VoxelBurst>();
            var actor = fx.warningFrames > 0 ? boss : hero;
            if (!actor.GetComponent<Animation>()[fx.clipName]) throw new Exception("Missing clip for " + id);
            var cue = actor.AddComponent<VoxelBurstCue>();
            cue.effect = fx;
            foreach (var joint in actor.GetComponentsInChildren<Transform>())
                if (joint.name == fx.jointName) { cue.joint = joint; break; }
            if (!cue.joint) throw new Exception("Missing joint for " + id);
            if (actor == boss) arena.boss = cue;
        }
        if (!arena.hero || !arena.boss) throw new Exception("Missing combat or boss warning");
        var light = new GameObject("Sun").AddComponent<Light>();
        light.type = LightType.Directional;
        light.transform.rotation = Quaternion.Euler(52,30,0);
        RenderSettings.ambientLight = Color.gray;
        var path = AssetDatabase.GenerateUniqueAssetPath("Assets/Training.unity");
        if (!EditorSceneManager.SaveScene(scene,path)) throw new Exception("Save failed for " + path);
        Debug.Log("Practice ready: " + path);
    }
}
