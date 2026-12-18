using UnityEngine;
using System.Collections;

namespace VoxelHelper
{
    [RequireComponent(typeof(Animation))]
    public sealed class VoxelBurstCue : MonoBehaviour
    {
        public VoxelBurst effect;
        public Transform joint;
        public Transform target;
        public VoxelBurst impact;
        [Min(0)] public float flightSeconds;
        public Vector3 targetOffset;
        public float arcHeight;

        IEnumerator Fly(VoxelBurst shot, Transform destination)
        {
            var start = shot.transform.position;
            var end = destination.TransformPoint(targetOffset);
            for (float time = 0; time < flightSeconds; time += Time.deltaTime)
            {
                if (destination) end = destination.TransformPoint(targetOffset);
                float t = time / flightSeconds;
                if (shot) shot.transform.position = Vector3.Lerp(start, end, t)
                    + Vector3.up * (4 * arcHeight * t * (1 - t));
                yield return null;
            }
            if (shot) shot.transform.position = end;
            if (impact && !impact.loop)
                Instantiate(impact, end, transform.rotation);
        }

        Animation player;
        VoxelBurst bound;
        float last = -1f;
        TrailRenderer ribbon;

        void ClearTrail()
        {
            if (!ribbon) return;
            ribbon.emitting = false;
            ribbon.Clear();
        }

        VoxelBurst warning;
        public event System.Action<VoxelBurst> Spawned;
        void CancelWarning()
        {
            if (warning && warning.WarningActive)
            {
                warning.gameObject.SetActive(false);
                Destroy(warning.gameObject);
            }
            warning = null;
        }
        void OnDisable() { CancelWarning(); ClearTrail(); }

        void OnDestroy()
        {
            if (ribbon) Destroy(ribbon.gameObject);
        }

        void TrackHand(float phase)
        {
            if (effect.trailWidth <= 0) return;
            if (!ribbon)
            {
                var anchor = new GameObject("Voxel trail");
                anchor.transform.SetParent(transform, false);
                ribbon = anchor.AddComponent<TrailRenderer>();
                ribbon.emitting = false;
                ribbon.shadowCastingMode = UnityEngine.Rendering.ShadowCastingMode.Off;
                ribbon.receiveShadows = false;
            }
            ribbon.transform.position = joint.TransformPoint(effect.offset);
            bool active = phase >= effect.trailStart && phase < effect.trailEnd;
            if (active && !ribbon.emitting)
            {
                ribbon.Clear();
                ribbon.sharedMaterial = effect.GetComponent<MeshRenderer>().sharedMaterial;
                ribbon.time = effect.trailSeconds;
                ribbon.startWidth = effect.trailWidth * Mathf.Abs(transform.lossyScale.x);
                ribbon.endWidth = 0;
                ribbon.minVertexDistance = ribbon.startWidth * 0.05f;
                var color = effect.trailColor * effect.tint;
                ribbon.startColor = color;
                color.a = 0;
                ribbon.endColor = color;
            }
            ribbon.emitting = active;
        }

        void OnEnable()
        {
            player = GetComponent<Animation>();
            last = -1f;
            bound = null;
        }

        [ContextMenu("Play burst clip")]
        public void PlayBurst()
        {
            if (!Application.isPlaying || !player || !effect || effect.loop || string.IsNullOrEmpty(effect.clipName)) return;
            last = -1f;
            ClearTrail();
            CancelWarning();
            player.Stop();
            if (player.Play(effect.clipName) && player.clip && player.clip.name != effect.clipName)
                player.PlayQueued(player.clip.name, QueueMode.CompleteOthers);
        }

        void LateUpdate()
        {
            if (!effect || effect.loop || string.IsNullOrEmpty(effect.clipName))
            {
                if (bound) { CancelWarning(); ClearTrail(); }
                bound = null;
                return;
            }
            if (bound != effect)
            {
                ClearTrail();
                CancelWarning();
                bound = effect;
                last = -1f;
                if (!joint || joint.name != effect.jointName)
                {
                    joint = null;
                    foreach (var t in GetComponentsInChildren<Transform>(true))
                        if (t.name == effect.jointName) { joint = t; break; }
                }
                if (!joint || !player[effect.clipName])
                    Debug.LogError("Missing VFX joint or clip: " + effect.jointName + " / " + effect.clipName, this);
            }
            if (!joint || !player.IsPlaying(effect.clipName))
            {
                CancelWarning();
                if (ribbon) ribbon.emitting = false;
                last = -1f;
                return;
            }
            float tNow = player[effect.clipName].normalizedTime;
            if (tNow < last) { CancelWarning(); last = -1f; ClearTrail(); }
            TrackHand(Mathf.Repeat(tNow,1f));
            if (Mathf.FloorToInt(tNow - effect.phase) > Mathf.FloorToInt(last - effect.phase) && tNow >= effect.phase)
            {
                var spawned = Instantiate(effect, joint.TransformPoint(effect.offset), transform.rotation);
                if (effect.warningFrames > 0) warning = spawned;
                if (target) StartCoroutine(Fly(spawned, target));
                spawned.transform.localScale = Vector3.Scale(transform.lossyScale, effect.transform.localScale);
                Spawned?.Invoke(spawned);
            }
            last = tNow;
        }
    }
}
