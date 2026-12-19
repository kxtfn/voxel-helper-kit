// Optional Editor-only benchmark. A one-shot marker in the dedicated bridge
// directory enables this on the next Play Mode entry. No scenes are saved.
using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using UnityEditor;
using UnityEngine;
using UnityEngine.Rendering;
using Object = UnityEngine.Object;

[InitializeOnLoad]
static class VhkPerformance
{
    const int Size=512, Warmup=12, Samples=60, Layer=29;
    [Serializable] sealed class Result
    {
        public string asset, clip;
        public int instances, triangles, renderers, visibleCells;
        public double renderMedianMs, totalMedianMs, totalP95Ms, totalMaxMs, totalMeanMs;
    }

    [Serializable] sealed class Report
    {
        public string editor=Application.unityVersion, gpu=SystemInfo.graphicsDeviceName,
            api=SystemInfo.graphicsDeviceType.ToString(), cpu=SystemInfo.processorType,
            pipeline=GraphicsSettings.currentRenderPipeline ? GraphicsSettings.currentRenderPipeline.name : "Built-in",
            error="";
        public int resolution=Size, warmup=Warmup, samples=Samples;
        public List<Result> results=new List<Result>();
    }

    static VhkPerformance()
    {
        if (Application.isBatchMode) return;
        EditorApplication.playModeStateChanged+=mode=>{
            if (mode!=PlayModeStateChange.EnteredPlayMode) return;
            var dir=Path.Combine(Path.GetDirectoryName(Application.dataPath),"VhkBridge");
            string marker=Path.Combine(dir,"performance.run");
            if (!File.Exists(Path.Combine(dir,"enabled")) || !File.Exists(marker)) return;
            File.Delete(marker);
            var report=new Report();
            try
            {
                var pair=AssetDatabase.GetAllAssetPaths().Where(p=>p.StartsWith("Assets/") &&
                    p.EndsWith(".lod1.vhkscene",StringComparison.Ordinal)).OrderBy(p=>p,StringComparer.Ordinal)
                    .FirstOrDefault();
                if (pair==null) throw new InvalidDataException("Expected a Voxel Helper LOD pair");
                var full=pair.Substring(0,pair.Length-".lod1.vhkscene".Length)+".vhkscene";
                foreach (int side in new[]{1,4})
                    foreach (string path in new[]{full,pair})
                        report.results.Add(Measure(path,side));
            }
            catch(Exception e) { report.error=e.ToString(); }
            File.WriteAllText(Path.Combine(dir,"performance.json"),JsonUtility.ToJson(report,true));
        };
    }

    static Result Measure(string path,int side)
    {
        var source=AssetDatabase.LoadAssetAtPath<GameObject>(path);
        if (!source) throw new InvalidDataException(path+": model missing");
        var root=new GameObject("Vhk performance");
        var camera=root.AddComponent<Camera>();
        camera.enabled=false;
        var previous=RenderTexture.active;
        var target=RenderTexture.GetTemporary(Size,Size,24,RenderTextureFormat.ARGB32);
        var image=new Texture2D(Size,Size,TextureFormat.RGBA32,false);
        try
        {
            var result=new Result{asset=path,instances=side*side};
            var actors=new List<(Animation player,AnimationState state)>();
            // Prefab assets may not have up-to-date world bounds. Use the
            // first live instance to determine a common orthographic scale.
            var first=Object.Instantiate(source,root.transform);
            first.transform.position=Vector3.zero;
            first.transform.rotation=Quaternion.identity;
            var renderers=first.GetComponentsInChildren<MeshRenderer>();
            if (renderers.Length==0) throw new InvalidDataException(path+": no renderers");
            var bounds=renderers[0].bounds;
            foreach(var r in renderers)
            {
                bounds.Encapsulate(r.bounds);
                result.triangles+=r.GetComponent<MeshFilter>().sharedMesh.triangles.Length/3*result.instances;
            }
            result.renderers=renderers.Length*result.instances;
            float radius=Mathf.Max(.01f,bounds.extents.magnitude)*1.12f;
            camera.transform.position=Vector3.back*(3*radius);
            camera.orthographic=true;
            camera.orthographicSize=radius*side;
            camera.nearClipPlane=radius*.1f;
            camera.farClipPlane=radius*6;
            camera.clearFlags=CameraClearFlags.SolidColor;
            camera.backgroundColor=Color.black;
            camera.allowHDR=false;
            camera.cullingMask=1<<Layer;
            camera.targetTexture=target;
            var light=root.AddComponent<Light>();
            light.type=LightType.Directional;
            light.intensity=1.2f;
            light.cullingMask=1<<Layer;
            for(int y=0;y<side;y++)for(int x=0;x<side;x++)
            {
                var actor=(x==0 && y==0)?first:Object.Instantiate(source,root.transform);
                foreach(var renderer in actor.GetComponentsInChildren<MeshRenderer>())
                    renderer.gameObject.layer=Layer;
                actor.transform.rotation=Quaternion.Euler(0,30,0);
                actor.transform.position=new Vector3(2*x-side+1,2*y-side+1,0)*radius-
                    actor.transform.rotation*bounds.center;
                if (actor.TryGetComponent<Animation>(out var player) && player.clip)
                {
                    player.cullingType=AnimationCullingType.AlwaysAnimate;
                    result.clip=player.clip.name;
                    player.Play(result.clip);
                    actors.Add((player,player[result.clip]));
                }
            }
            var render=new double[Samples];
            var total=new double[Samples];
            var rect=new Rect(0,0,Size,Size);
            const double ms=1000.0;
            // ReadPixels forces GPU completion. Keep this time separate from
            // command submission and do not infer player FPS from the result.
            for(int frame=-Warmup;frame<Samples;frame++)
            {
                foreach(var actor in actors)
                {
                    actor.state.normalizedTime=(frame+Samples)%Samples/(float)Samples;
                    actor.player.Sample();
                }
                long begin=Stopwatch.GetTimestamp();
                camera.Render();
                long submitted=Stopwatch.GetTimestamp();
                RenderTexture.active=target;
                image.ReadPixels(rect,0,0,false);
                long end=Stopwatch.GetTimestamp();
                if(frame<0)continue;
                render[frame]=(submitted-begin)*ms/Stopwatch.Frequency;
                total[frame]=(end-begin)*ms/Stopwatch.Frequency;
            }
            var cells=new bool[result.instances];
            var pixels=image.GetPixels32();
            for(int i=0;i<pixels.Length;i++)
            {
                var c=pixels[i];
                int row=(i/Size)*side/Size,column=(i%Size)*side/Size;
                if(c.r+c.g+c.b>6)cells[row*side+column]=true;
            }
            result.visibleCells=cells.Count(v=>v);
            if(result.visibleCells!=result.instances)
                throw new InvalidDataException(path+": missing instances in rendered cells");
            Array.Sort(render);
            Array.Sort(total);
            result.renderMedianMs=(render[Samples/2-1]+render[Samples/2])/2;
            result.totalMedianMs=(total[Samples/2-1]+total[Samples/2])/2;
            result.totalP95Ms=total[(int)Math.Ceiling(.95*Samples)-1];
            result.totalMaxMs=total[Samples-1];
            result.totalMeanMs=total.Average();
            return result;
        }
        finally
        {
            camera.targetTexture=null;
            RenderTexture.active=previous;
            RenderTexture.ReleaseTemporary(target);
            root.SetActive(false);
            Object.Destroy(image);
            Object.Destroy(root);
        }
    }
}
