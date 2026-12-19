using System;
using UnityEngine;

namespace VoxelHelper
{
    [DisallowMultipleComponent]
    public sealed class VoxelAnimationEvents : MonoBehaviour
    {
        // Arguments: clip name, marker name, percentage of clip duration.
        public event Action<string, string, float> Fired;

        // User-provided names are data, never method names.
        public void OnVoxelAnimationEvent(AnimationEvent marker)
        {
            Fired?.Invoke(marker.animationState.name, marker.stringParameter, marker.floatParameter);
        }
    }
}
