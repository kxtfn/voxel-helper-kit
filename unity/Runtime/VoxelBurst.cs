using UnityEngine;

namespace VoxelHelper
{
    [RequireComponent(typeof(MeshFilter), typeof(MeshRenderer))]
    public sealed class VoxelBurst : MonoBehaviour
    {
        [HideInInspector] public Mesh[] frames;
        [HideInInspector] public int fps, warningFrames;
        public bool WarningActive => isActiveAndEnabled && warningFrames > 0 && previous < warningFrames;
        [Min(0)] public int poolSize, maxLights;
        [Min(0)] public float lightRange, lightIntensity;
        public Color lightColor = Color.white;
        internal uint PlayVersion { get; private set; }
        static int activeLights;
        Light point;
        bool ownsLight;
        MaterialPropertyBlock props;
        public bool loop;
        [HideInInspector] public float trailStart, trailEnd, trailWidth, trailSeconds;
        [HideInInspector] public Color trailColor;
        [HideInInspector] public string clipName, jointName;
        [HideInInspector] public float phase;
        [HideInInspector] public Vector3 offset;
        [Min(0.01f)] public float speed = 1f;
        [ColorUsage(true, true)] public Color tint = Color.white;
        public bool destroyOnFinish = true;
        MeshFilter filter;
        float start;
        int previous;

        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.SubsystemRegistration)]
        static void ResetLights() => activeLights = 0;

        void OnDisable()
        {
            if (!ownsLight) return;
            if (point) point.enabled = false;
            ownsLight = false;
            activeLights = Mathf.Max(0, activeLights - 1);
        }

        void OnEnable()
        {
            filter = GetComponent<MeshFilter>();
            PlayVersion++;
            if (props == null) props = new MaterialPropertyBlock();
            props.SetColor("_Tint", tint);
            GetComponent<MeshRenderer>().SetPropertyBlock(props);
            start = Time.time;
            previous = -1;
            if (Application.isPlaying && activeLights < maxLights && lightRange > 0 && lightIntensity > 0)
            {
                if (!point) point = gameObject.AddComponent<Light>();
                point.type = LightType.Point;
                point.shadows = LightShadows.None;
                point.color = lightColor * tint;
                point.range = lightRange;
                point.enabled = ownsLight = true;
                activeLights++;
            }
            Update();
        }

        void Update()
        {
            if (frames == null || frames.Length == 0 || fps <= 0) return;
            int index = Mathf.FloorToInt((Time.time - start) * fps * Mathf.Max(speed, 0.01f));
            if (loop) index %= frames.Length;
            if (previous == index) return;
            previous = index;
            if (index < frames.Length)
            {
                filter.sharedMesh = frames[index];
                if (ownsLight && point)
                    point.intensity = lightIntensity * (loop ? 1f : index < warningFrames ? 0f :
                        (frames.Length - index) / (float)(frames.Length - warningFrames));
            }
            else if (destroyOnFinish) Destroy(gameObject);
            else gameObject.SetActive(false);
        }
    }
}
