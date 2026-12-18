using UnityEngine;
using VoxelHelper;

public sealed class PracticeArena : MonoBehaviour
{
    public VoxelCombat hero;
    public VoxelWardrobe wardrobe;
    public GameObject variant;
    public string[] slots;
    bool equipped;
    public VoxelBurstCue boss;
    public float radius, reach;
    VoxelBurst zone;
    int hits, received, dodged;
    string status = "Attack, then press again during the swing";
    Animation actor;

    void Start()
    {
        actor = hero.GetComponent<Animation>();
        hero.Contact += Strike;
        boss.Spawned += Track;
    }

    void OnDestroy()
    {
        if (hero) hero.Contact -= Strike;
        if (boss) boss.Spawned -= Track;
    }

    void Strike(string clip)
    {
        if (Vector3.Distance(hero.transform.position,boss.transform.position) > reach)
        {
            status = "Out of reach";
            return;
        }
        hits++;
        status = clip + " landed";
    }

    void Track(VoxelBurst shot) => zone = shot;

    void LateUpdate()
    {
        if (!zone || !zone.isActiveAndEnabled || zone.WarningActive) return;
        var delta = hero.transform.position - zone.transform.position;
        zone = null;
        delta.y = 0;
        if (delta.sqrMagnitude > radius * radius) status = "Outside blast";
        else if (hero.Hit()) { received++; status = "Hit by Slam"; }
        else { dodged++; status = "Evaded"; }
    }

    void OnGUI()
    {
        float scale = Mathf.Max(.1f, Mathf.Min(Screen.width / 780f, Screen.height / 500f));
        var matrix = GUI.matrix;
        GUI.matrix = Matrix4x4.Scale(new Vector3(scale,scale,1));
        GUILayout.BeginArea(new Rect(12,10,755,100), GUI.skin.box);
        GUILayout.Label("Voxel Helper   /   Practice     |     Landed " + hits + "     Taken " + received + "     Evaded " + dodged);
        GUILayout.Label(hero.Evading ? "Evading" : status);
        if (hero.Busy)
            foreach (AnimationState s in actor)
                if (s.enabled) GUILayout.Label(s.name + "   " + Mathf.RoundToInt(s.normalizedTime*100) + "%");
        GUILayout.EndArea();
        GUILayout.BeginArea(new Rect(12,Screen.height/scale-68,755,56));
        GUILayout.BeginHorizontal();
        if (GUILayout.Button("Attack / chain", GUILayout.Height(48))) status = hero.Attack() ? "Attack accepted" : "Queue closed";
        if (GUILayout.Button("Dodge", GUILayout.Height(48))) status = hero.Dodge() ? "Dodge" : "Cannot cancel yet";
        if (GUILayout.Button("Hit", GUILayout.Height(48))) hero.Hit();
        if (GUILayout.Button(equipped ? "Steel" : "Sun gear", GUILayout.Height(48)))
        {
            if (wardrobe.Equip(equipped ? wardrobe.reference : variant,slots)) equipped = !equipped;
            else status = "Incompatible outfit";
        }
        if (GUILayout.Button("Boss slam", GUILayout.Height(48))) boss.PlayBurst();
        if (GUILayout.Button("Interrupt boss", GUILayout.Height(48)))
        {
            zone = null;
            var player = boss.GetComponent<Animation>();
            player.Stop();
            player.Play(player.clip.name);
        }
        GUILayout.EndHorizontal();
        GUILayout.EndArea();
        GUI.matrix = matrix;
    }
}
