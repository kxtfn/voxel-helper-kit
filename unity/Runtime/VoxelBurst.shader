Shader "VoxelHelper/Burst"
{
    Properties
    {
        [HDR] _Tint ("Tint", Color) = (1,1,1,1)
        [HideInInspector] _DstBlend ("Destination Blend", Float) = 1
    }
    SubShader
    {
        Tags { "Queue"="Transparent" "RenderType"="Transparent" "IgnoreProjector"="True" }
        Pass
        {
            Cull Off ZWrite Off Blend SrcAlpha [_DstBlend]
            ColorMask RGB
            CGPROGRAM
            #pragma vertex vert
            #pragma fragment frag
            #include "UnityCG.cginc"
            float4 _Tint;
            struct Varyings { float4 position : SV_POSITION; float4 color : COLOR0; };
            Varyings vert(float4 vertex : POSITION, float4 color : COLOR)
            {
                Varyings o;
                o.position = UnityObjectToClipPos(vertex);
                o.color = color * _Tint;
                return o;
            }
            float4 frag(Varyings i) : SV_Target { return i.color; }
            ENDCG
        }
    }
}
