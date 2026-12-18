using System;
using UnityEngine;

namespace VoxelHelper
{
    [RequireComponent(typeof(Animation))]
    public sealed class VoxelCombat : MonoBehaviour
    {
        [Serializable] public sealed class Step
        {
            public string clip;
            public float contact, queueFrom, queueUntil, cancelFrom;
        }
        [Serializable] public sealed class Profile
        {
            public string idle, dodge, hit;
            public Step[] combo;
            public float evadeStart, evadeEnd;
        }
        public Profile profile;
        public event Action<string> Contact;
        public event Action DodgeStarted;
        Animation player;
        string active;
        int index = -1;
        bool queued, sent;

        float Phase => active != null && player.IsPlaying(active) ? player[active].normalizedTime : 1f;
        public bool Evading => active != null && active == profile.dodge &&
            Phase >= profile.evadeStart && Phase < profile.evadeEnd;
        public bool Busy => active != null;

        void OnEnable() => player = GetComponent<Animation>();
        void OnDisable()
        {
            if (active != null && player && player.IsPlaying(active)) player.Stop(active);
            ResetAction();
        }

        void ResetAction()
        {
            active = null;
            index = -1;
            queued = sent = false;
        }

        bool StartAction(string clip, int step = -1)
        {
            if (!isActiveAndEnabled || !player || !player[clip]) return false;
            player.Stop();
            if (!player.Play(clip)) { ResetAction(); return false; }
            active = clip;
            index = step;
            sent = queued = false;
            return true;
        }

        public bool Attack()
        {
            if (profile?.combo == null || profile.combo.Length == 0) return false;
            if (!Busy) return StartAction(profile.combo[0].clip, 0);
            if (index < 0 || queued || index+1 >= profile.combo.Length) return false;
            var step = profile.combo[index];
            if (Phase < step.queueFrom || Phase > step.queueUntil) return false;
            queued = true;
            return true;
        }

        public bool Dodge()
        {
            if (profile == null || (Busy && (index < 0 || Phase < profile.combo[index].cancelFrom))) return false;
            if (!StartAction(profile.dodge)) return false;
            DodgeStarted?.Invoke();
            return true;
        }

        public bool Hit() => profile != null && !Evading && StartAction(profile.hit);

        public void Cancel()
        {
            if (!Busy) return;
            player.Stop(active);
            ResetAction();
            if (!player.isPlaying) player.Play(profile.idle);
        }

        void LateUpdate()
        {
            if (!Busy) return;
            if (!player.IsPlaying(active))
            {
                if (player.isPlaying) { ResetAction(); return; }
                int next = queued ? index+1 : -1;
                ResetAction();
                if (next < 0 || !StartAction(profile.combo[next].clip,next)) player.Play(profile.idle);
                return;
            }
            if (index >= 0 && !sent && Phase >= profile.combo[index].contact)
            {
                sent = true;
                Contact?.Invoke(active);
            }
        }

        [ContextMenu("Attack")] void TestAttack() { if (Application.isPlaying) Attack(); }
        [ContextMenu("Dodge")] void TestDodge() { if (Application.isPlaying) Dodge(); }
        [ContextMenu("Hit")] void TestHit() { if (Application.isPlaying) Hit(); }
    }
}
