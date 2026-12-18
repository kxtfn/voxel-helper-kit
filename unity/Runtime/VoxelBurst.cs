using UnityEngine;

namespace VoxelHelper
{
    [RequireComponent(typeof(MeshFilter), typeof(MeshRenderer))]
    public sealed class VoxelBurst : MonoBehaviour
    {
        [HideInInspector] public Mesh[] frames;
        [HideInInspector] public int fps, warningFrames;
        public bool WarningActive => warningFrames > 0 && previous < warningFrames;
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

        void OnEnable()
        {
            filter = GetComponent<MeshFilter>();
            var props = new MaterialPropertyBlock();
            props.SetColor("_Tint", tint);
            GetComponent<MeshRenderer>().SetPropertyBlock(props);
            start = Time.time;
            previous = -1;
            Update();
        }

        void Update()
        {
            if (frames == null || frames.Length == 0 || fps <= 0) return;
            int index = Mathf.FloorToInt((Time.time - start) * fps * Mathf.Max(speed, 0.01f));
            if (loop) index %= frames.Length;
            if (previous == index) return;
            previous = index;
            if (index < frames.Length) filter.sharedMesh = frames[index];
            else if (destroyOnFinish) Destroy(gameObject);
            else gameObject.SetActive(false);
        }
    }
}
