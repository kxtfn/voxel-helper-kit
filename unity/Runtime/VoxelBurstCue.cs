using UnityEngine;
using System.Collections;
using System.Collections.Generic;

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

        // Retain a bounded set per cue. Overflow plays once without stealing a live flight.
        readonly List<(VoxelBurst source, VoxelBurst instance)> pool = new List<(VoxelBurst, VoxelBurst)>();
        // Trigger a one-shot from gameplay code without requiring an animation marker.
        public VoxelBurst SpawnOnce(VoxelBurst prefab, Vector3 worldPosition)
        {
            if (!Application.isPlaying || !isActiveAndEnabled || !prefab || prefab.loop) return null;
            var spawned = Acquire(prefab, worldPosition);
            spawned.transform.localScale = Vector3.Scale(transform.lossyScale, prefab.transform.localScale);
            Spawned?.Invoke(spawned);
            return spawned;
        }

        VoxelBurst Acquire(VoxelBurst prefab, Vector3 position)
        {
            pool.RemoveAll(slot => !slot.instance);
            foreach (var slot in pool)
            {
                var entry = slot.instance;
                if (slot.source != prefab || entry.gameObject.activeSelf) continue;
                entry.transform.SetPositionAndRotation(position, transform.rotation);
                entry.transform.localScale = prefab.transform.localScale;
                entry.tint = prefab.tint;
                entry.speed = prefab.speed;
                entry.destroyOnFinish = false;
                entry.maxLights = prefab.maxLights;
                entry.lightRange = prefab.lightRange;
                entry.lightColor = prefab.lightColor;
                entry.lightIntensity = prefab.lightIntensity;
                entry.enabled = true;
                entry.gameObject.SetActive(true);
                return entry;
            }
            var instance = Instantiate(prefab, position, transform.rotation);
            if (pool.Count < prefab.poolSize)
            {
                instance.destroyOnFinish = false;
                pool.Add((prefab, instance));
            }
            else instance.destroyOnFinish = true;
            instance.enabled = true;
            if (!instance.gameObject.activeSelf) instance.gameObject.SetActive(true);
            return instance;
        }

        IEnumerator Fly(VoxelBurst shot, Transform destination)
        {
            uint version = shot.PlayVersion;
            var start = shot.transform.position;
            var end = destination.TransformPoint(targetOffset);
            for (float time = 0; time < flightSeconds; time += Time.deltaTime)
            {
                if (destination) end = destination.TransformPoint(targetOffset);
                float t = time / flightSeconds;
                if (shot && shot.PlayVersion == version && shot.isActiveAndEnabled)
                    shot.transform.position = Vector3.Lerp(start, end, t)
                    + Vector3.up * (4 * arcHeight * t * (1 - t));
                yield return null;
            }
            if (shot && shot.PlayVersion == version && shot.isActiveAndEnabled) shot.transform.position = end;
            if (impact && !impact.loop)
                Acquire(impact, end);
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
        uint warningVersion;
        public event System.Action<VoxelBurst> Spawned;
        void CancelWarning()
        {
            if (warning && warning.PlayVersion == warningVersion && warning.WarningActive)
            {
                warning.gameObject.SetActive(false);
                if (warning.destroyOnFinish) Destroy(warning.gameObject);
            }
            warning = null;
        }
        void OnDisable() { StopAllCoroutines(); CancelWarning(); ClearTrail(); }

        void OnDestroy()
        {
            if (ribbon) Destroy(ribbon.gameObject);
            foreach (var slot in pool)
                if (slot.instance) Destroy(slot.instance.gameObject);
            pool.Clear();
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
                var spawned = Acquire(effect, joint.TransformPoint(effect.offset));
                if (effect.warningFrames > 0) { warning = spawned; warningVersion = spawned.PlayVersion; }
                if (target) StartCoroutine(Fly(spawned, target));
                spawned.transform.localScale = Vector3.Scale(transform.lossyScale, effect.transform.localScale);
                Spawned?.Invoke(spawned);
            }
            last = tNow;
        }
    }
}
