import { Color, DepthTexture, LessEqualCompare, LinearFilter, Matrix4, Vector3, type DirectionalLight, type Texture } from 'three'

// The cabin has air in it, and the air has dust in it. Where the sun comes in through the skylights
// the dust lights up: slanted shafts of haze (drawn by post.ts) with single motes drifting through
// them (Dust.tsx). Both ask the same question — does the sun reach this point? — and answer it from
// the shadow map the sun draws anyway, so the hull, the window frames and the telescope cut their
// shadows out of the shafts just as they do out of the light on the deck.

/** Stands in until the sun has drawn its first shadow map. It reads as shadow everywhere. */
const dark = new DepthTexture(1, 1)
dark.compareFunction = LessEqualCompare
dark.minFilter = dark.magFilter = LinearFilter

/** What the shaders below need to know about the sun. One set, shared by everything that uses them. */
export const air = {
  sunShadow: { value: dark as Texture },
  sunMatrix: { value: new Matrix4() },
  /** Colour times intensity, so the shafts fade with the lamp at sunset and when the main switch is thrown. */
  sunLight: { value: new Color(0, 0, 0) },
  /** The direction the light travels. */
  sunRay: { value: new Vector3(0, -1, 0) },
  airTime: { value: 0 },
  /**
   * 0 while the visitor walks about, rising to 1 as the camera closes in on the eyepiece, the screen or
   * the photo (Player.tsx). The haze and the motes fade out with it: whatever the sun is doing, nothing
   * hangs in the air between the eye and a picture that is about to become the page.
   */
  closeUp: { value: 0 },
}

const from = new Vector3()

/** Call every frame with the sun, and with null once it is gone. */
export function followSun(sun: DirectionalLight | null) {
  air.airTime.value = performance.now() / 1000
  if (!sun) {
    air.sunShadow.value = dark
    air.sunLight.value.setScalar(0)
    return
  }
  // The renderer's shadow maps must stay the filtered kind (PCF), which is what `sunlit` reads.
  air.sunShadow.value = sun.shadow.map?.depthTexture ?? dark
  air.sunMatrix.value.copy(sun.shadow.matrix)
  air.sunLight.value.copy(sun.color).multiplyScalar(sun.intensity)
  air.sunRay.value.setFromMatrixPosition(sun.target.matrixWorld).sub(from.setFromMatrixPosition(sun.matrixWorld)).normalize()
}

/** How strongly dust favours sending light onward over sending it back: 0 is evenly, 1 is straight on. */
const FORWARD = 0.25

const float = (n: number) => n.toFixed(4)

/** For a vertex or a fragment shader. Needs the uniforms in `air`. */
export const airShader = /* glsl */ `
  uniform sampler2DShadow sunShadow;
  uniform mat4 sunMatrix;
  uniform vec3 sunLight;
  uniform vec3 sunRay;
  uniform float airTime;
  uniform float closeUp;

  /** 1 where the sun reaches this point, 0 in shadow, in between on a shadow's edge. */
  float sunlit(vec3 world) {
    vec3 at = (sunMatrix * vec4(world, 1.0)).xyz;
    if (at.x <= 0.0 || at.x >= 1.0 || at.y <= 0.0 || at.y >= 1.0 || at.z >= 1.0) return 0.0;
    return texture(sunShadow, vec3(at.xy, at.z - 0.0004));
  }

  /**
   * How much of the sunlight dust sends along a line of sight. Most of it goes onward, so a shaft is
   * at its brightest looked at toward the sun and faint from behind.
   */
  float scattered(vec3 gaze) {
    const float g = ${float(FORWARD)};
    return (1.0 - g * g) / pow(1.0 + g * g + 2.0 * g * dot(gaze, sunRay), 1.5);
  }

  /** 1 while walking about, 0 once the camera has closed in on something that opens a page. */
  float airShown() {
    return 1.0 - smoothstep(0.25, 0.9, closeUp);
  }
`
