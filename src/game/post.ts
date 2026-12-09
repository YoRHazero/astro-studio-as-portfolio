import { createContext, useContext } from 'react'
import {
  AdditiveBlending,
  DepthTexture,
  HalfFloatType,
  Matrix4,
  NearestFilter,
  ShaderMaterial,
  Vector2,
  WebGLRenderTarget,
  type Camera,
  type Material,
  type PerspectiveCamera,
  type Scene,
  type Texture,
  type WebGLRenderer,
} from 'three'
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js'
import { air, airShader } from './air'

// The cabin is drawn into a floating-point picture first, so lamps can be brighter than white.
// What is brighter than white then spills into its surroundings (bloom), and only at the very end
// is the picture squeezed into what a screen can show (tone mapping), with a vignette and film grain.
// On the way, the sunlight caught by the cabin's air is worked out from how far away each pixel is,
// and laid over the picture as a shaft of haze.
//
// The alpha channel of that first picture says how to treat each pixel: 1 is light in the scene,
// which gets all of the above; 0 is a picture that must reach the screen exactly as it was drawn.
// See displayReferred().

/** How many times the picture is halved for the bloom. More levels make a wider glow. */
const LEVELS = 6
/** Brightness (white = 1) above which a pixel starts to glow, and how gradually it starts. */
const THRESHOLD = 1
const KNEE = 0.12
const BLOOM_STRENGTH = 0.9
const VIGNETTE = 0.42
const GRAIN = 0.028
/** How much of the sunlight passing through it a metre of cabin air sends toward the eye. */
const HAZE = 0.0065
/** How uneven the haze is: 0 is perfectly smooth air, 1 has clear gaps in it. */
const WISPS = 0.4
/** How many places along each line of sight the haze is measured at. */
const HAZE_STEPS = 16

const vertexShader = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`

/**
 * Halves the picture with a wide 13-tap filter, which does not shimmer when small lights move.
 * The first halving also keeps only what is brighter than white, and holds back single very bright
 * pixels (a glint on metal) so they do not flicker as a large glow.
 */
const downsampleShader = /* glsl */ `
  uniform sampler2D map;
  uniform vec2 texel;
  varying vec2 vUv;

  vec3 tap(float x, float y) {
    return texture2D(map, vUv + vec2(x, y) * texel).rgb;
  }

  #ifdef PREFILTER
    float brightness(vec3 c) {
      return max(c.r, max(c.g, c.b));
    }
    vec4 calm(vec3 c, float weight) {
      weight /= 1.0 + brightness(c);
      return vec4(c * weight, weight);
    }
    vec3 glowing(vec3 c) {
      float b = brightness(c);
      float soft = clamp(b - ${THRESHOLD.toFixed(3)} + ${KNEE.toFixed(3)}, 0.0, ${(2 * KNEE).toFixed(3)});
      soft = soft * soft / ${(4 * KNEE).toFixed(3)};
      return c * max(soft, b - ${THRESHOLD.toFixed(3)}) / max(b, 1e-4);
    }
  #endif

  void main() {
    vec3 a = tap(-2.0, 2.0), b = tap(0.0, 2.0), c = tap(2.0, 2.0);
    vec3 d = tap(-2.0, 0.0), e = tap(0.0, 0.0), f = tap(2.0, 0.0);
    vec3 g = tap(-2.0, -2.0), h = tap(0.0, -2.0), i = tap(2.0, -2.0);
    vec3 j = tap(-1.0, 1.0), k = tap(1.0, 1.0), l = tap(-1.0, -1.0), m = tap(1.0, -1.0);
    #ifdef PREFILTER
      vec4 sum = calm((j + k + l + m) * 0.25, 0.5)
        + calm((a + b + d + e) * 0.25, 0.125)
        + calm((b + c + e + f) * 0.25, 0.125)
        + calm((d + e + g + h) * 0.25, 0.125)
        + calm((e + f + h + i) * 0.25, 0.125);
      gl_FragColor = vec4(glowing(sum.rgb / sum.a), 1.0);
    #else
      vec3 sum = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
      gl_FragColor = vec4(sum, 1.0);
    #endif
  }
`

/** Doubles a level back up with a small tent filter. It is added onto the level above it. */
const upsampleShader = /* glsl */ `
  uniform sampler2D map;
  uniform vec2 texel;
  varying vec2 vUv;

  vec3 tap(float x, float y) {
    return texture2D(map, vUv + vec2(x, y) * texel).rgb;
  }

  void main() {
    vec3 sum = tap(0.0, 0.0) * 4.0
      + (tap(-1.0, 0.0) + tap(1.0, 0.0) + tap(0.0, -1.0) + tap(0.0, 1.0)) * 2.0
      + tap(-1.0, -1.0) + tap(1.0, -1.0) + tap(-1.0, 1.0) + tap(1.0, 1.0);
    gl_FragColor = vec4(sum / 16.0, 1.0);
  }
`

/** How far in front of the eye a pixel is, in metres, from what the depth buffer holds for it. */
const viewDepthShader = /* glsl */ `
  uniform vec2 range;
  float viewDepth(float stored) {
    return range.x * range.y / (range.y - stored * (range.y - range.x));
  }
`

/**
 * The sunlight the air sends toward the eye, at half size. Each pixel walks its line of sight from
 * where it enters the sunbeam to where it leaves or hits something, and adds up the lit stretches.
 * Alpha keeps the distance the pixel was worked out for, which the output needs to enlarge it.
 */
const hazeShader = /* glsl */ `
  uniform sampler2D depth;
  uniform mat4 unproject;
  uniform mat4 cameraWorld;
  varying vec2 vUv;
  ${viewDepthShader}
  ${airShader}

  float noise(vec2 p) {
    return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
  }

  /** Air is never evenly dusty. Slow, soft unevenness that drifts along the cabin; 1 on average. */
  float dustiness(vec3 p) {
    vec3 a = p * 1.9 + vec3(0.0, airTime * 0.03, airTime * 0.05);
    vec3 b = p * 4.7 - vec3(airTime * 0.04, 0.0, airTime * 0.06);
    float wisps = dot(sin(a), cos(a.zxy * 1.3)) / 3.0 + 0.5 * dot(sin(b), cos(b.yzx * 1.2)) / 3.0;
    return 1.0 + ${WISPS.toFixed(3)} * wisps;
  }

  void main() {
    float z = viewDepth(texture2D(depth, vUv).x);
    gl_FragColor = vec4(0.0, 0.0, 0.0, z);

    // The line of sight through this pixel, and how far along it the first solid thing is.
    vec4 beyond = unproject * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
    vec3 gaze = mat3(cameraWorld) * (beyond.xyz / -beyond.z);
    float end = z * length(gaze);
    gaze = normalize(gaze);
    vec3 eye = cameraWorld[3].xyz;

    // Slide every point back along the sunlight onto the window's wall. The beam, which leans, then
    // stands straight behind the window, and the line of sight crosses a plain round tube.
    vec2 lean = sunRay.xy / sunRay.z;
    vec2 o = eye.xy - lean * (eye.z - PORT.z) - PORT.xy;
    vec2 v = gaze.xy - lean * gaze.z;
    float a = dot(v, v), b = dot(o, v), c = dot(o, o) - PORT_RADIUS * PORT_RADIUS;
    float start = 0.0;
    if (a > 1e-8) {
      float inside = b * b - a * c;
      if (inside <= 0.0) return;
      inside = sqrt(inside);
      start = max(start, (-b - inside) / a);
      end = min(end, (-b + inside) / a);
    } else if (c > 0.0) {
      return;
    }
    // There is no air beyond the glass.
    if (abs(gaze.z) > 1e-5) {
      float glass = (GLASS - eye.z) / gaze.z;
      if (gaze.z < 0.0) end = min(end, glass);
      else start = max(start, glass);
    }
    if (end <= start) return;

    // Each pixel starts its steps at a different place, which turns bands into fine grain.
    float stride = (end - start) / ${HAZE_STEPS.toFixed(1)};
    float along = start + stride * noise(gl_FragCoord.xy + fract(airTime * 7.0) * 61.0);
    float lit = 0.0;
    for (int i = 0; i < ${HAZE_STEPS}; i++) {
      vec3 p = eye + gaze * along;
      // The beam thins out toward its rim, as if the dust there had caught less of the light.
      float rim = length(p.xy - lean * (p.z - PORT.z) - PORT.xy) / PORT_RADIUS;
      lit += sunlit(p) * dustiness(p) * smoothstep(1.0, 0.72, rim);
      along += stride;
    }
    gl_FragColor.rgb = sunLight * (lit * stride * ${HAZE.toFixed(4)} * scattered(gaze));
  }
`

/**
 * Puts the glow back on the picture and turns it into screen colours. toneMapping() and
 * linearToOutputTexel() are three's own, so this follows whatever the renderer is set to.
 */
const outputShader = /* glsl */ `
  uniform sampler2D map;
  uniform sampler2D bloom;
  uniform sampler2D haze;
  uniform sampler2D depth;
  uniform float time;
  varying vec2 vUv;
  ${viewDepthShader}

  float hash(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * 0.1031);
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
  }

  /**
   * The haze, enlarged to full size. Each pixel listens most to the nearby haze pixels that were
   * worked out for about its own distance, so haze behind an object does not smear over its outline.
   */
  vec3 sunbeam() {
    float z = viewDepth(texture2D(depth, vUv).x);
    ivec2 size = textureSize(haze, 0);
    vec2 at = vUv * vec2(size) - 0.5;
    ivec2 corner = ivec2(floor(at));
    vec2 part = at - floor(at);
    vec4 sum = vec4(0.0);
    for (int y = -1; y <= 2; y++) {
      for (int x = -1; x <= 2; x++) {
        vec4 tap = texelFetch(haze, clamp(corner + ivec2(x, y), ivec2(0), size - 1), 0);
        vec2 reach = max(1.5 - abs(vec2(x, y) - part), 0.0);
        float weight = reach.x * reach.y / (0.02 + abs(tap.a - z) / z);
        sum += vec4(tap.rgb, 1.0) * weight;
      }
    }
    return sum.rgb / max(sum.a, 1e-6);
  }

  void main() {
    vec4 texel = texture2D(map, vUv);
    vec3 glow = texture2D(bloom, vUv).rgb * ${(BLOOM_STRENGTH / LEVELS).toFixed(4)};
    // 1 for light in the scene, 0 for a picture that is already in screen colours.
    float scene = clamp(texel.a, 0.0, 1.0);

    // Both are light in the air between the eye and the picture, so they go on top of either kind.
    vec3 veil = glow + sunbeam();
    vec3 lit = texel.rgb + veil;
    vec3 exact = texel.rgb;
    #ifdef TONE_MAPPING
      lit = toneMapping(lit);
      exact += toneMapping(veil);
    #else
      exact += veil;
    #endif

    float edge = length(vUv - 0.5) * 1.4142;
    lit *= 1.0 - ${VIGNETTE.toFixed(3)} * smoothstep(0.45, 1.05, edge);

    gl_FragColor = linearToOutputTexel(vec4(mix(exact, lit, scene), 1.0));
    gl_FragColor.rgb += (hash(gl_FragCoord.xy + fract(time) * 289.0) - 0.5) * ${GRAIN.toFixed(3)} * scene;
  }
`

function pass(fragmentShader: string, uniforms: Record<string, { value: unknown }>, defines = {}) {
  return new ShaderMaterial({ vertexShader, fragmentShader, uniforms, defines, depthTest: false, depthWrite: false })
}

export interface Post {
  /** The picture the scene is drawn into. Shaders have to be compiled for it, not for the screen. */
  readonly target: WebGLRenderTarget
  setSize(width: number, height: number): void
  render(gl: WebGLRenderer, scene: Scene, camera: Camera): void
  dispose(): void
}

export function createPost(): Post {
  // The canvas itself is not antialiased; this picture is, before anything is blurred from it.
  // It also keeps how far away each pixel is, which is what the haze is measured against.
  const target = new WebGLRenderTarget(1, 1, { type: HalfFloatType, samples: 4, depthTexture: new DepthTexture(1, 1) })
  const hazed = new WebGLRenderTarget(1, 1, {
    type: HalfFloatType,
    depthBuffer: false,
    minFilter: NearestFilter,
    magFilter: NearestFilter,
  })
  const levels = Array.from({ length: LEVELS }, () => new WebGLRenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false }))

  const sample = () => ({ map: { value: null as Texture | null }, texel: { value: new Vector2() } })
  const prefilter = pass(downsampleShader, sample(), { PREFILTER: '' })
  const down = pass(downsampleShader, sample())
  const up = pass(upsampleShader, sample())
  up.blending = AdditiveBlending
  up.premultipliedAlpha = true
  const range = { value: new Vector2(0.1, 1000) }
  const haze = pass(hazeShader, {
    ...air,
    depth: { value: target.depthTexture },
    unproject: { value: new Matrix4() },
    cameraWorld: { value: new Matrix4() },
    range,
  })
  const output = pass(outputShader, {
    map: { value: target.texture },
    bloom: { value: levels[0].texture },
    haze: { value: hazed.texture },
    depth: { value: target.depthTexture },
    range,
    time: { value: 0 },
  })
  const quad = new FullScreenQuad()

  const draw = (gl: WebGLRenderer, material: ShaderMaterial, from: WebGLRenderTarget, to: WebGLRenderTarget | null) => {
    if (material.uniforms.texel) {
      material.uniforms.map.value = from.texture
      material.uniforms.texel.value.set(1 / from.width, 1 / from.height)
    }
    quad.material = material
    gl.setRenderTarget(to)
    quad.render(gl)
  }

  return {
    target,
    setSize(width, height) {
      target.setSize(width, height)
      levels.forEach((level, i) => {
        const scale = 2 ** (i + 1)
        level.setSize(Math.max(1, Math.floor(width / scale)), Math.max(1, Math.floor(height / scale)))
      })
      hazed.setSize(Math.ceil(width / 2), Math.ceil(height / 2))
    },
    render(gl, scene, camera) {
      gl.setRenderTarget(target)
      gl.render(scene, camera)

      // Every pass below covers its whole target, and the way back up adds onto what is there.
      const autoClear = gl.autoClear
      gl.autoClear = false
      levels.forEach((level, i) => draw(gl, i === 0 ? prefilter : down, i === 0 ? target : levels[i - 1], level))
      for (let i = LEVELS - 1; i > 0; i--) draw(gl, up, levels[i], levels[i - 1])
      const lens = camera as PerspectiveCamera
      range.value.set(lens.near, lens.far)
      haze.uniforms.unproject.value.copy(camera.projectionMatrixInverse)
      haze.uniforms.cameraWorld.value.copy(camera.matrixWorld)
      draw(gl, haze, target, hazed)
      output.uniforms.time.value = performance.now() / 1000
      draw(gl, output, target, null)
      gl.autoClear = autoClear
    },
    dispose() {
      target.depthTexture?.dispose()
      target.dispose()
      hazed.dispose()
      for (const level of levels) level.dispose()
      for (const material of [prefilter, down, up, haze, output]) material.dispose()
      quad.dispose()
    },
  }
}

/**
 * Marks an unlit material as a finished picture — a photo, a screen — whose colours must reach the
 * display unchanged, so it matches the web page it hands over to. It writes 0 into the alpha channel.
 */
export function displayReferred<T extends Material>(material: T): T {
  material.toneMapped = false
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <dithering_fragment>',
      '#include <dithering_fragment>\n\tgl_FragColor.a = 0.0;',
    )
  }
  return material
}

/** This visit's effects. Provided by <Effects>. */
export const PostContext = createContext<Post | null>(null)

export function usePost() {
  const post = useContext(PostContext)
  if (!post) throw new Error('usePost() is only available inside <Effects>')
  return post
}
