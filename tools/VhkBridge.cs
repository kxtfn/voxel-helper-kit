using System;
using System.IO;
using System.Collections.Generic;
using UnityEngine;
using UnityEditor;
using UnityEngine.SceneManagement;
using UnityEngine.Rendering;
using VoxelHelper;
using VoxelHelper.Editor;
using System.Linq;

[InitializeOnLoad]
static class VhkBridge
{
    [Serializable] class Request { public string name = ""; public long expires = 0; }
    [Serializable] class Report
    {
        public string editor = Application.unityVersion, error = "";
        public bool playing = EditorApplication.isPlaying;
        public int models, effects, meshes, clips, lodLevels, eventsReceived, bursts, animatedEffects;
        public string bridge = "8";
        public string pipeline = GraphicsSettings.currentRenderPipeline
            ? GraphicsSettings.currentRenderPipeline.GetType().Name : "Built-in";
        public int poolChecks, wardrobeChecks, fitChecks, importChecks, alphaChecks, overlapChecks, rejectedInputs;
        public List<int> lodPixels = new List<int>();
        public List<int> autoLodPixels = new List<int>();
        public List<string> errors = new List<string>();
    }
    const string Key = "VhkBridge.active";
    static readonly Queue<string> Errors = new Queue<string>();
    static readonly string Dir = Path.Combine(Path.GetDirectoryName(Application.dataPath), "VhkBridge");
    static double next, beat;
    static IEnumerator<int> run;
    static Report current;
    static double deadline;
    static bool priorBackground;
    static string stage;
    // Compilation can reload this assembly after the EnteredPlayMode callback.
    static bool entered
    {
        get => SessionState.GetBool(Key+".entered",false);
        set => SessionState.SetBool(Key+".entered",value);
    }
    static VhkBridge()
    {
        if (Application.isBatchMode || !File.Exists(Path.Combine(Dir, "enabled"))) return;
        Application.logMessageReceived += (msg, trace, type) => {
            if (type == LogType.Log || type == LogType.Warning) return;
            if (Errors.Count >= 30) Errors.Dequeue();
            Errors.Enqueue(msg.Substring(0, Math.Min(500, msg.Length)));
        };
        EditorApplication.playModeStateChanged += mode => {
            if (mode == PlayModeStateChange.EnteredPlayMode) entered=true;
            if (mode == PlayModeStateChange.ExitingPlayMode) entered=false;
        };
        EditorApplication.update += Tick;
    }
    static void Reply(string path, Report report)
    {
        string output = Path.ChangeExtension(path, ".reply");
        File.WriteAllText(output+".tmp", JsonUtility.ToJson(report));
        File.Move(output+".tmp", output);
        File.Delete(path);
    }
#pragma warning disable CS0649
    [Serializable] sealed class SceneSpec { public JointSpec[] nodes; }
    [Serializable] sealed class JointSpec { public string name, parent; public float[] offset; public MeshSpec[] parts; }
    [Serializable] sealed class MeshSpec { public string material; public float[] positions; public float opacity; }
#pragma warning restore CS0649
    static void CheckImport(GameObject asset,string path)
    {
        var source=JsonUtility.FromJson<SceneSpec>(File.ReadAllText(path));
        var nodes=asset.GetComponentsInChildren<Transform>(true)
            .Where(t=>t!=asset.transform && !t.GetComponent<MeshFilter>()).ToDictionary(t=>t.name);
        foreach (var node in source.nodes)
        {
            string key=path+": "+node.name;
            Vector3 Point(float[] v,int i)=>new Vector3(v[i],v[i+1],v[i+2]);
            if (!nodes.TryGetValue(node.name,out var joint) || joint.localPosition!=Point(node.offset,0)
                || joint.localScale!=Vector3.one || joint.parent!=(string.IsNullOrEmpty(node.parent)?asset.transform:nodes[node.parent]))
                throw new InvalidDataException(key+" imported joint transform mismatch");
            foreach (var part in node.parts)
            {
                var child=joint.Cast<Transform>().FirstOrDefault(t=>t.name==node.name+"_"+part.material);
                var mesh=child?child.GetComponent<MeshFilter>().sharedMesh:null;
                if (!mesh || child.localPosition!=Vector3.zero || child.localScale!=Vector3.one ||
                    mesh.vertexCount*3!=part.positions.Length) throw new InvalidDataException(key+" mesh scale or vertex count mismatch");
                var vertices=mesh.vertices;
                for (int i=0;i<vertices.Length;i++)
                    if (vertices[i]!=Point(part.positions,3*i)) throw new InvalidDataException(key+" vertex mismatch at "+i);
                var mat=child.GetComponent<MeshRenderer>().sharedMaterial;
                bool universal=GraphicsSettings.currentRenderPipeline &&
                    GraphicsSettings.currentRenderPipeline.GetType().Name=="UniversalRenderPipelineAsset";
                if (!mat || !mat.shader || (mat.shader.name=="Universal Render Pipeline/Lit")!=universal)
                    throw new InvalidDataException(key+" shader does not match the active pipeline. Reimport "+path);
                var atlas=mat.GetTexture(mat.HasProperty("_BaseMap")?"_BaseMap":"_MainTex");
                if (!atlas || atlas.filterMode!=FilterMode.Point || atlas.wrapMode!=TextureWrapMode.Clamp)
                    throw new InvalidDataException(key+" atlas sampling mismatch");
                float opacity=part.material=="ice"?.75f:part.material.StartsWith("glass_",StringComparison.Ordinal)?part.opacity:1f;
                if (opacity<1f && (mat.renderQueue!=3000 || mat.GetFloat("_ZWrite")!=0 ||
                    !Mathf.Approximately(mat.GetColor(mat.HasProperty("_BaseColor")?"_BaseColor":"_Color").a,opacity)))
                    throw new InvalidDataException(key+" opacity mismatch");
            }
        }
    }
    // Exercise importer rejection in memory, without creating intentionally broken assets.
    static void CheckRejections(Report report)
    {
        const string prefix="{\"schema\":2,\"nodes\":[{\"name\":\"joint\",\"offset\":[0,0,0],";
        const string mesh="\"parts\":[{\"material\":\"base\",\"positions\":[0,0,0],\"uv\":[0,0],\"indices\":";
        void Reject(string tail,string reason)
        {
            try { VoxelSceneImporter.ValidateGeometry(prefix+tail+"}]}","probe.vhkscene"); }
            catch (InvalidDataException ex) when (ex.Message.Contains(reason)) { report.rejectedInputs++; return; }
            throw new InvalidDataException("Importer accepted "+reason);
        }
        Reject("\"parent\":\"joint\",\"parts\":[]","cyclic parent");
        Reject("\"parent\":\"missing\",\"parts\":[]","missing parent");
        Reject(mesh+"[0,0,1]}]","invalid triangle indices");
        Reject(mesh+"[0,0]}]","invalid triangle indices");
    }
    static void Inspect(Report report)
    {
        foreach (var path in AssetDatabase.GetAllAssetPaths())
        {
            if (!path.StartsWith("Assets/") || !(path.EndsWith(".vhkscene") || path.EndsWith(".vhkfx"))) continue;
            var asset = AssetDatabase.LoadAssetAtPath<GameObject>(path);
            if (!asset) { report.errors.Add(path+" failed to import"); continue; }
            if (path.EndsWith(".vhkfx")) report.effects++;
            else { CheckImport(asset,path); report.importChecks++; report.models++; }
            var root = report.playing ? UnityEngine.Object.Instantiate(asset) : asset;
            try
            {
                foreach (var r in root.GetComponentsInChildren<Renderer>(true))
                    foreach (var mat in r.sharedMaterials)
                        if (!mat || !mat.shader || !mat.shader.isSupported || mat.shader.name == "Hidden/InternalErrorShader")
                            report.errors.Add(path+" shader: "+r.name);
                foreach (var f in root.GetComponentsInChildren<MeshFilter>(true))
                    if (f.sharedMesh && f.sharedMesh.vertexCount > 0) report.meshes++;
                foreach (var anim in root.GetComponentsInChildren<Animation>(true))
                    foreach (AnimationState state in anim)
                    {
                        report.clips++;
                        if (!state.clip || state.length <= 0) report.errors.Add(path+" invalid clip: "+state.name);
                        else if (report.playing)
                        {
                            if (!anim.Play(state.name)) report.errors.Add(path+" cannot play "+state.name);
                            state.normalizedTime = 0.5f;
                            anim.Sample();
                            anim.Stop();
                        }
                    }
            }
            finally { if (report.playing && root) UnityEngine.Object.Destroy(root); }
        }
        if (report.models == 0 || report.meshes == 0) report.errors.Add("No imported model geometry");
        if (report.errors.Count > 0) report.error = "Import or playback validation failed";
    }
    // Reuse an imported frame with neutral vertex colors so both layers are measurable.
    static void CheckOverlap(Renderer effect,string path,Func<int,Color32[]> draw,Color32[] background)
    {
        var mesh=UnityEngine.Object.Instantiate(effect.GetComponent<MeshFilter>().sharedMesh);
        var material=new Material(effect.sharedMaterial);
        var layers=new GameObject("Vhk transparent layers");
        try
        {
            layers.transform.SetParent(effect.transform,false);
            mesh.colors=Enumerable.Repeat(Color.white,mesh.vertexCount).ToArray();
            material.SetFloat("_DstBlend",(float)BlendMode.OneMinusSrcAlpha);
            Renderer Layer(Color color)
            {
                var layer=new GameObject("Vhk overlap"){layer=31};
                layer.transform.SetParent(layers.transform,false);
                layer.AddComponent<MeshFilter>().sharedMesh=mesh;
                var renderer=layer.AddComponent<MeshRenderer>();
                renderer.sharedMaterial=material;
                var tint=new MaterialPropertyBlock();
                tint.SetColor("_Tint",color);
                renderer.SetPropertyBlock(tint);
                return renderer;
            }
            var red=Layer(new Color(1,0,0,.4f));
            Layer(new Color(0,0,1,.4f));
            red.sortingOrder=1;
            var front=draw(1<<31);
            red.sortingOrder=-1;
            var back=draw(1<<31);
            for(int i=0;i<front.Length;i++)
            {
                // Both layers must contribute. The nearer color must gain intensity.
                if(front[i].r>back[i].r+3 && back[i].b>front[i].b+3 &&
                   back[i].r>background[i].r+3 && front[i].b>background[i].b+3) return;
            }
            throw new InvalidDataException(path+": overlapping particle layers did not blend in sorting order");
        }
        finally
        {
            layers.SetActive(false);
            UnityEngine.Object.Destroy(layers);
            UnityEngine.Object.Destroy(material);
            UnityEngine.Object.Destroy(mesh);
        }
    }
    // Capture the active and inactive layers separately. Both must match the selected level.
    static void Capture(Bounds bounds,string path,List<int> counts=null,int forced=-1,LODGroup automatic=null,Renderer effect=null)
    {
        const int size=384;
        var rig=new GameObject("Vhk render check");
        var camera=rig.AddComponent<Camera>();
        camera.enabled=false;
        var previous=RenderTexture.active;
        var target=RenderTexture.GetTemporary(size,size,24,RenderTextureFormat.ARGB32);
        var image=new Texture2D(size,size,TextureFormat.RGBA32,false);
        try
        {
            float radius=Mathf.Max(.01f,bounds.extents.magnitude);
            var direction=new Vector3(.5f,.3f,-1).normalized;
            rig.transform.position=bounds.center+direction*radius*3;
            rig.transform.LookAt(bounds.center);
            camera.orthographic=true;
            camera.orthographicSize=radius*1.08f;
            camera.nearClipPlane=radius*.1f;
            camera.farClipPlane=radius*6;
            camera.clearFlags=CameraClearFlags.SolidColor;
            camera.backgroundColor=new Color(.085f,.11f,.15f,1);
            camera.allowHDR=false;
            camera.targetTexture=target;
            var light=rig.AddComponent<Light>();
            light.type=LightType.Directional;
            light.intensity=1.2f;
            light.cullingMask=(1<<30)|(1<<31);
            Color32[] Draw(int mask)
            {
                camera.cullingMask=mask;
                camera.Render();
                RenderTexture.active=target;
                image.ReadPixels(new Rect(0,0,size,size),0,0);
                return image.GetPixels32();
            }
            // Compare against a full empty frame, including spatially varying background processing.
            int Visible(int mask, Color32[] background)
            {
                var pixels=Draw(mask);
                int count=0;
                for(int i=0;i<pixels.Length;i++)
                {
                    var a=pixels[i];
                    var b=background[i];
                    if (Math.Abs(a.r-b.r)+Math.Abs(a.g-b.g)+Math.Abs(a.b-b.b)>6) count++;
                }
                return count;
            }
            if (effect)
            {
                var tint=new MaterialPropertyBlock();
                int mask=1<<effect.gameObject.layer;
                var background=Draw(0);
                tint.SetColor("_Tint",new Color(1,1,1,0));
                effect.SetPropertyBlock(tint);
                if (Visible(mask,background)!=0) throw new InvalidDataException(path+": zero alpha remains visible");
                tint.SetColor("_Tint",Color.white);
                effect.SetPropertyBlock(tint);
                int visible=Visible(mask,background);
                if (visible==0) throw new InvalidDataException(path+": effect not visible at full alpha");
                CheckOverlap(effect,path,Draw,background);
                return;
            }
            void Level(int index)
            {
                var background=Draw(0);
                int hidden=Visible(1<<(31-index),background);
                int visible=Visible(1<<(30+index),background);
                if (hidden!=0 || visible==0)
                    throw new InvalidDataException(path+(automatic?": automatic":": forced")+" LOD "+index+
                        " activePixels="+visible+" inactivePixels="+hidden+" orthographicSize="+camera.orthographicSize+
                        " bias="+QualitySettings.lodBias+" frame="+Time.frameCount);
                if (!automatic)
                    File.WriteAllBytes(Path.Combine(Dir,AssetDatabase.AssetPathToGUID(path)+"-lod"+index+".png"),image.EncodeToPNG());
                counts.Add(visible);
            }
            if (!automatic) { Level(forced); return; }
            // Move the same orthographic camera across the configured screen-height threshold in both directions.
            var scale=automatic.transform.lossyScale;
            float worldSize=automatic.size*Mathf.Max(Mathf.Abs(scale.x),Mathf.Abs(scale.y),Mathf.Abs(scale.z));
            float threshold=automatic.GetLODs()[0].screenRelativeTransitionHeight;
            float halfHeight=worldSize*QualitySettings.lodBias/(2*threshold);
            if (!(halfHeight>0) || float.IsInfinity(halfHeight))
                throw new InvalidDataException(path+": invalid LOD transition size");
            foreach (int index in new[]{0,1,0})
            {
                camera.orthographicSize=halfHeight*(index==0?.8f:1.2f);
                Level(index);
            }
        }
        finally
        {
            camera.targetTexture=null;
            RenderTexture.active=previous;
            RenderTexture.ReleaseTemporary(target);
            UnityEngine.Object.Destroy(image);
            rig.SetActive(false);
            UnityEngine.Object.Destroy(rig);
        }
    }
    static void CheckFit(VoxelWardrobe wardrobe,GameObject donor,Transform joint,LODGroup lod,string path)
    {
        var source=wardrobe.reference;
        var baseline=UnityEngine.Object.Instantiate(source);
        var variant=UnityEngine.Object.Instantiate(donor);
        try
        {
            baseline.SetActive(false);
            variant.SetActive(false);
            wardrobe.reference=baseline;
            var original=lod.GetLODs();
            var key=AnimationUtility.CalculateTransformPath(joint,wardrobe.transform);
            var target=baseline.transform.Find(key);
            var piece=variant.transform.Find(key);
            if (!piece || !target) throw new InvalidDataException(path+": missing fit joint "+key);
            BoxCollider Box(Transform t)=>t.TryGetComponent<BoxCollider>(out var box)?box:t.gameObject.AddComponent<BoxCollider>();
            var existing=Box(joint);
            existing.enabled=true;
            var disabled=joint.gameObject.AddComponent<BoxCollider>();
            disabled.enabled=false;
            var body=Box(target.parent);
            body.size=new Vector3(3,2,4);
            body.center=new Vector3(.1f,.2f,.3f);
            var gear=Box(piece);
            gear.enabled=true;
            gear.isTrigger=true;
            gear.center=new Vector3(.03f,.05f,.07f);
            gear.size=new Vector3(.4f,.3f,.2f);
            // Only temporary inactive clones are edited, never the imported assets.
            foreach (var box in piece.parent.GetComponents<BoxCollider>()) UnityEngine.Object.DestroyImmediate(box);
            bool Fit()=>wardrobe.EquipVariant(variant,true,Array.Empty<string>(),joint.name);
            if (Fit() || !existing.enabled || disabled.enabled ||
                lod.GetLODs().Where((l,i)=>!l.renderers.SequenceEqual(original[i].renderers)).Any())
                throw new InvalidDataException(path+": missing parent collider accepted for "+key);
            var other=Box(piece.parent);
            other.size=new Vector3(2,4,2);
            other.center=new Vector3(.2f,.1f,.4f);
            var scale=new Vector3(1.5f,.5f,2);
            var offset=body.center+Vector3.Scale(piece.localPosition-other.center,scale)-target.localPosition;
            var pose=joint.localToWorldMatrix;
            if (!Fit() || existing.enabled || disabled.enabled || joint.localToWorldMatrix!=pose)
                throw new InvalidDataException(path+": fit interrupted original collider or pose "+key);
            var copy=joint.GetComponentsInChildren<BoxCollider>().FirstOrDefault(c=>c.transform.parent==joint && c.enabled);
            if (!copy || !copy.isTrigger || copy.center!=gear.center || copy.size!=gear.size ||
                copy.transform.localScale!=scale || copy.transform.localPosition!=offset ||
                !lod.GetLODs().All(l=>l.renderers.Any(r=>r.transform.parent==copy.transform)))
                throw new InvalidDataException(path+": fit scale, offset or collider mismatch "+key);
            if (!wardrobe.Equip(baseline,joint.name) || !existing.enabled || disabled.enabled ||
                copy.gameObject.activeInHierarchy || joint.localToWorldMatrix!=pose ||
                lod.GetLODs().Where((l,i)=>!l.renderers.SequenceEqual(original[i].renderers)).Any())
                throw new InvalidDataException(path+": fit did not restore original state "+key);
        }
        finally
        {
            wardrobe.reference=source;
            UnityEngine.Object.Destroy(variant);
            UnityEngine.Object.Destroy(baseline);
        }
    }
    static bool CheckWardrobe(GameObject root,GameObject reference,LODGroup lod,string path,Report report)
    {
        var player=root.GetComponent<Animation>();
        if (!player || !player.clip) return false;
        player.enabled=true;
        player.cullingType=AnimationCullingType.AlwaysAnimate;
        var donor=AssetDatabase.LoadAssetAtPath<GameObject>(path);
        var original=lod.GetLODs();
        var candidates=original[0].renderers.Select(r=>r.transform.parent).Distinct()
            .Where(t=>t.parent!=root.transform && original[1].renderers.Any(r=>r.transform.parent==t)
                && original[0].renderers.Any(r=>r.transform.parent==t.parent))
            .OrderBy(t=>t.Cast<Transform>().Count(c=>!c.GetComponent<MeshRenderer>())).ToArray();
        foreach (AnimationState state in player)
        {
            if (!player.Play(state.name)) continue;
            state.normalizedTime=.07f;
            player.Sample();
            var before=candidates.ToDictionary(t=>t,t=>t.localToWorldMatrix);
            state.normalizedTime=.41f;
            player.Sample();
            var joint=candidates.FirstOrDefault(t=>before[t]!=t.localToWorldMatrix);
            if (!joint) continue;
            var wardrobe=root.AddComponent<VoxelWardrobe>();
            wardrobe.reference=reference;
            var hidden=original.SelectMany(l=>l.renderers).Where(r=>r.transform.parent==joint||r.transform.parent==joint.parent).ToArray();
            var pose=joint.localToWorldMatrix;
            bool Playing()=>player.IsPlaying(state.name)&&Mathf.Abs(state.normalizedTime-.41f)<.001f&&joint.localToWorldMatrix==pose;
            if (!wardrobe.EquipVariant(donor,false,new[]{joint.parent.name},joint.name) ||
                !Playing() || hidden.Any(r=>!r.forceRenderingOff))
                throw new InvalidDataException(path+": swap interrupted "+joint.name);
            var equipped=lod.GetLODs();
            var copies=equipped[0].renderers.Except(original[0].renderers).ToArray();
            if (copies.Length==0 || copies.Any(r=>!r.enabled || !r.gameObject.activeInHierarchy ||
                !r.transform.IsChildOf(joint) || !equipped[1].renderers.Contains(r)))
                throw new InvalidDataException(path+": donor LOD not bound to "+joint.name);
            if (wardrobe.Equip(donor,joint.name,joint.name) || !Playing() || hidden.Any(r=>!r.forceRenderingOff))
                throw new InvalidDataException(path+": invalid swap changed "+joint.name);
            state.normalizedTime=.07f;
            player.Sample();
            if (joint.localToWorldMatrix==pose || copies.Any(r=>r.transform.position!=joint.position))
                throw new InvalidDataException(path+": detached equipment "+joint.name);
            if (!wardrobe.Equip(reference,joint.name) || !player.IsPlaying(state.name) ||
                hidden.Any(r=>r.forceRenderingOff) || copies.Any(r=>r.gameObject.activeInHierarchy) ||
                lod.GetLODs().Where((l,i)=>!l.renderers.SequenceEqual(original[i].renderers)).Any())
                throw new InvalidDataException(path+": incomplete restore "+joint.name);
            CheckFit(wardrobe,donor,joint,lod,path);
            report.fitChecks++;
            return true;
        }
        return false;
    }
    static void CheckPool(VoxelBurst fx,string path)
    {
        var host=new GameObject("Vhk pool check");
        var template=UnityEngine.Object.Instantiate(fx);
        VoxelBurst overflow=null;
        try
        {
            template.gameObject.SetActive(false);
            template.poolSize=1;
            template.maxLights=1;
            template.lightRange=template.lightIntensity=1;
            template.warningFrames=0;
            var cue=host.AddComponent<VoxelBurstCue>();
            int calls=0;
            cue.Spawned+=instance=>calls++;
            var first=cue.SpawnOnce(template,Vector3.zero);
            overflow=cue.SpawnOnce(template,Vector3.one);
            bool Lit(VoxelBurst b)=>b.GetComponents<Light>().Any(l=>l.isActiveAndEnabled && l.intensity>0);
            if (!first || !overflow || first==overflow || !first.isActiveAndEnabled || !overflow.isActiveAndEnabled
                || first.destroyOnFinish || !overflow.destroyOnFinish || !Lit(first) || Lit(overflow))
                throw new InvalidDataException(path+": pool overflow or light limit failed");
            first.gameObject.SetActive(false);
            if (first.GetComponents<Light>().Any(l=>l.enabled))
                throw new InvalidDataException(path+": light still enabled after release");
            template.lightRange=2;
            var again=cue.SpawnOnce(template,Vector3.up);
            if (again!=first || !Lit(again) || again.GetComponent<Light>().range!=2
                || again.transform.position!=Vector3.up || calls!=3)
                throw new InvalidDataException(path+": pooled instance did not restart");
        }
        finally
        {
            if (overflow) UnityEngine.Object.Destroy(overflow.gameObject);
            UnityEngine.Object.Destroy(template.gameObject);
            UnityEngine.Object.Destroy(host);
        }
    }
    static IEnumerable<int> Exercise(Report report)
    {
        for (int i=0;i<SceneManager.sceneCount;i++)
        {
            var scene=SceneManager.GetSceneAt(i);
            if (!scene.isLoaded) continue;
            foreach (var obj in scene.GetRootGameObjects())
                foreach (var renderer in obj.GetComponentsInChildren<Renderer>())
                    if (renderer.enabled && renderer.gameObject.layer>=30)
                        throw new InvalidDataException(renderer.name+": occupied test layer "+renderer.gameObject.layer);
        }
        CheckRejections(report);
        var paths = AssetDatabase.GetAllAssetPaths().Where(p => p.StartsWith("Assets/")).ToArray();
        foreach (var path in paths.Where(p => p.EndsWith(".lod1.vhkscene")))
        {
            string full = path.Substring(0,path.Length-".lod1.vhkscene".Length)+".vhkscene";
            var source = AssetDatabase.LoadAssetAtPath<GameObject>(full);
            if (!source) throw new InvalidDataException(path+": missing full model");
            var root = UnityEngine.Object.Instantiate(source);
            try
            {
                // Compare both meshes in the same bind pose, independent of frame time.
                foreach (var player in root.GetComponentsInChildren<Animation>(true))
                {
                    player.playAutomatically=false;
                    player.Stop();
                    player.enabled=false;
                }
                var lod = VoxelAssembly.AttachLod(root,path);
                var levels = lod.GetLODs();
                var bounds=levels[0].renderers[0].bounds;
                for (int i=0;i<levels.Length;i++)
                    foreach (var renderer in levels[i].renderers)
                    {
                        renderer.gameObject.layer=30+i;
                        bounds.Encapsulate(renderer.bounds);
                    }
                for (int i=0; i<levels.Length; i++)
                {
                    stage=path+" LOD "+i;
                    lod.ForceLOD(i);
                    int frame=Time.frameCount;
                    while (Time.frameCount==frame) yield return 0;
                    if (levels[i].renderers.Any(r=>!r || !r.GetComponent<MeshFilter>().sharedMesh))
                        report.errors.Add(path+": invalid LOD "+i);
                    else
                    {
                        Capture(bounds,path,report.lodPixels,forced:i);
                        report.lodLevels++;
                    }
                }
                lod.ForceLOD(-1);
                stage=path+" automatic LOD";
                int resetFrame=Time.frameCount;
                while (Time.frameCount==resetFrame) yield return 0;
                Capture(bounds,path,report.autoLodPixels,automatic:lod);
                stage=path+" animated swap";
                if (CheckWardrobe(root,source,lod,path,report)) report.wardrobeChecks++;
            }
            finally { root.SetActive(false); UnityEngine.Object.Destroy(root); }
        }
        foreach (var path in paths.Where(p=>p.EndsWith(".vhkfx")))
        {
            var asset=AssetDatabase.LoadAssetAtPath<GameObject>(path);
            if (!asset) continue;
            var fx=asset.GetComponent<VoxelBurst>();
            if (!fx || fx.frames.Length<2) continue;
            var test=UnityEngine.Object.Instantiate(fx);
            stage=path+" frame change";
            try
            {
                test.destroyOnFinish=false;
                var filter=test.GetComponent<MeshFilter>();
                float until=Time.time+2f/test.fps+.25f;
                while (filter.sharedMesh==test.frames[0] && Time.time<until) yield return 0;
                if (!filter.sharedMesh || filter.sharedMesh==test.frames[0]) report.errors.Add(path+": frozen effect");
                else
                {
                    report.animatedEffects++;
                    test.gameObject.layer=30;
                    filter.sharedMesh=test.frames.OrderByDescending(m=>m.vertexCount).First();
                    var renderer=test.GetComponent<MeshRenderer>();
                    Capture(renderer.bounds,path,effect:renderer);
                    report.alphaChecks++;
                    report.overlapChecks++;
                }
            }
            finally { test.gameObject.SetActive(false); UnityEngine.Object.Destroy(test.gameObject); }
            if (fx.loop) continue;
            stage=path+" pool";
            CheckPool(fx,path);
            report.poolChecks++;
            yield return 0;
            if (string.IsNullOrEmpty(fx.clipName)) continue;
            var actor=paths.Where(p=>p.EndsWith(".vhkscene")&&!p.EndsWith(".lod1.vhkscene"))
                .Select(p=>AssetDatabase.LoadAssetAtPath<GameObject>(p))
                .FirstOrDefault(a=>a && a.GetComponent<Animation>() && a.GetComponent<Animation>()[fx.clipName]
                    && a.GetComponentsInChildren<Transform>(true).Any(j=>j.name==fx.jointName));
            if (!actor) { report.errors.Add(path+": no compatible actor"); continue; }
            var instance=UnityEngine.Object.Instantiate(actor);
            var anim=instance.GetComponent<Animation>();
            anim.cullingType=AnimationCullingType.AlwaysAnimate;
            anim.playAutomatically=false;
            anim.Stop();
            var clip=UnityEngine.Object.Instantiate(anim[fx.clipName].clip);
            try
            {
                clip.name=fx.clipName;
                clip.wrapMode=WrapMode.Once;
                anim.RemoveClip(fx.clipName);
                clip.events=new [] { new AnimationEvent {time=clip.length*.5f, floatParameter=50,
                    functionName=nameof(VoxelAnimationEvents.OnVoxelAnimationEvent), stringParameter="VhkCheck"} };
                anim.AddClip(clip,clip.name);
                if (!instance.TryGetComponent<VoxelAnimationEvents>(out var receiver))
                    receiver=instance.AddComponent<VoxelAnimationEvents>();
                receiver.Fired+=(id,label,phase)=>{
                    if (id==clip.name && label=="VhkCheck" && phase==50) report.eventsReceived++;
                };
                var cue=instance.AddComponent<VoxelBurstCue>();
                cue.effect=fx;
                cue.Spawned+=burst=>{
                    if (burst && burst.isActiveAndEnabled && burst.GetComponent<MeshFilter>().sharedMesh) report.bursts++;
                };
                foreach (float speed in new[]{.5f,1f,2f})
                {
                    stage=path+" x"+speed;
                    int events=report.eventsReceived,bursts=report.bursts;
                    cue.PlayBurst();
                    anim[clip.name].speed=speed;
                    float end=Time.time+clip.length/speed+1f;
                    while (anim.IsPlaying(clip.name) && Time.time<end) yield return 0;
                    if (report.eventsReceived!=events+1 || report.bursts!=bursts+1)
                        report.errors.Add(path+" x"+speed+": events="+(report.eventsReceived-events)+", bursts="+(report.bursts-bursts));
                }
            }
            finally { UnityEngine.Object.Destroy(instance); UnityEngine.Object.Destroy(clip); }
        }
    }
    static void Tick()
    {
        double now = EditorApplication.timeSinceStartup;
        if (now < next || EditorApplication.isCompiling || EditorApplication.isUpdating) return;
        next = now + (run==null ? .25 : .01);
        long ms = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        if (now >= beat) { File.WriteAllText(Path.Combine(Dir,"heartbeat"),ms.ToString()); beat = now + 2; }
        string active = SessionState.GetString(Key,"");
        if (active != "")
        {
            if (!File.Exists(active) || !EditorApplication.isPlayingOrWillChangePlaymode)
            {
                SessionState.EraseString(Key);
                if (run!=null)
                {
                    Application.runInBackground=priorBackground;
                    run.Dispose();run=null;
                }
                if (File.Exists(active)) Reply(active,new Report {error="Play Mode did not start"});
                else if (EditorApplication.isPlaying) EditorApplication.ExitPlaymode();
                return;
            }
            if (!EditorApplication.isPlaying || !entered)
            {
                EditorApplication.QueuePlayerLoopUpdate();
                if (DateTime.UtcNow-File.GetLastWriteTimeUtc(active)>TimeSpan.FromSeconds(20))
                {
                    SessionState.EraseString(Key);
                    Reply(active,new Report {error="Play Mode entry timed out after script reload. Retry after compilation."});
                    EditorApplication.ExitPlaymode();
                }
                return;
            }
            bool done=false;
            try
            {
                if (run==null)
                {
                    current=new Report();
                    deadline=now+45;
                    priorBackground=Application.runInBackground;
                    Application.runInBackground=true;
                    run=Exercise(current).GetEnumerator();
                    Inspect(current);
                }
                if (now>deadline) throw new TimeoutException("Play Mode stalled at "+stage+" (frame "+Time.frameCount+")");
                if (run.MoveNext())
                {
                    EditorApplication.QueuePlayerLoopUpdate();
                    return;
                }
                current.errors.AddRange(Errors);
                if (current.errors.Count>0) current.error="Runtime validation failed";
                done=true;
                Reply(active,current);
            }
            catch (Exception ex) { done=true; if (File.Exists(active)) Reply(active,new Report {error=ex.ToString()}); }
            finally
            {
                if (done)
                {
                    SessionState.EraseString(Key);
                    if (run!=null) Application.runInBackground=priorBackground;
                    run?.Dispose();run=null;
                    EditorApplication.ExitPlaymode();
                }
            }
            return;
        }
        foreach (var path in Directory.GetFiles(Dir,"*.request"))
        {
            var report = new Report();
            try
            {
                var request = JsonUtility.FromJson<Request>(File.ReadAllText(path));
                if (request.expires < ms) { File.Delete(path); continue; }
                switch (request.name)
                {
                    case "unity_status": break;
                    case "unity_refresh":
                        if (EditorApplication.isPlayingOrWillChangePlaymode)
                            throw new InvalidOperationException("Editor is busy");
                        EditorApplication.delayCall += () => AssetDatabase.Refresh();
                        break;
                    case "unity_errors": report.errors.AddRange(Errors); break;
                    case "unity_validate": Inspect(report); break;
                    case "unity_playtest":
                        if (EditorApplication.isPlayingOrWillChangePlaymode || EditorApplication.isPaused)
                            throw new InvalidOperationException("Editor is busy");
                        for (int i=0; i<SceneManager.sceneCount; i++)
                            if (SceneManager.GetSceneAt(i).isDirty) throw new InvalidOperationException("Unsaved scene");
                        entered=false;
                        SessionState.SetString(Key,path);
                        EditorApplication.EnterPlaymode();
                        return;
                    default: report.error = "Unsupported command"; break;
                }
            }
            catch (Exception ex) { SessionState.EraseString(Key); report.error = ex.Message; }
            if (File.Exists(path)) Reply(path,report);
        }
    }
}
