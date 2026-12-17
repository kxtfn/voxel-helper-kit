Shader "VoxelHelper/Satin"
{
    Properties
    {
        _MainTex ("Albedo", 2D) = "white" {}
        _MetallicGlossMap ("Metal / AO / smoothness", 2D) = "white" {}
        _BumpMap ("Normal", 2D) = "bump" {}
        _EmissionMap ("Emission", 2D) = "black" {}
        [HDR] _EmissionColor ("Emission", Color) = (0,0,0,1)
        _Rim ("Edge light", Color) = (0.13,0.18,0.25,1)
        _GlossMapScale ("Smoothness limit", Range(0,1)) = 0.7
        _Metallic ("Metal limit", Range(0,1)) = 0.65
    }
    SubShader
    {
        Tags { "RenderType"="Opaque" }
        CGPROGRAM
        #pragma surface surf Standard fullforwardshadows addshadow
        #pragma target 3.0
        sampler2D _MainTex, _MetallicGlossMap, _BumpMap, _EmissionMap;
        half4 _Rim, _EmissionColor;
        half _GlossMapScale, _Metallic;
        struct Input { float2 uv_MainTex; float3 viewDir; };
        void surf(Input i, inout SurfaceOutputStandard o)
        {
            half4 packedMap = tex2D(_MetallicGlossMap, i.uv_MainTex);
            o.Albedo = tex2D(_MainTex, i.uv_MainTex).rgb;
            o.Normal = UnpackNormal(tex2D(_BumpMap, i.uv_MainTex));
            o.Occlusion = packedMap.g;
            o.Metallic = packedMap.r * _Metallic;
            o.Smoothness = packedMap.a * _GlossMapScale;
            half rim = 1 - saturate(dot(normalize(i.viewDir), o.Normal));
            o.Emission = tex2D(_EmissionMap, i.uv_MainTex).rgb * _EmissionColor.rgb
                       + _Rim.rgb * rim * rim * rim * packedMap.g;
            o.Alpha = 1;
        }
        ENDCG
    }
    FallBack "Standard"
}
