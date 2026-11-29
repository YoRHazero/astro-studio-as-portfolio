import { createContext, useContext } from 'react'
import {
  AdditiveBlending,
  HalfFloatType,
  ShaderMaterial,
  Vector2,
  WebGLRenderTarget,
  type Camera,
  type Material,
  type Scene,
  type Texture,
  type WebGLRenderer,
} from 'three'
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js'

// The cabin is drawn into a floating-point picture first, so lamps can be brighter than white.
// What is brighter than white then spills into its surroundings (bloom), and only at the very end
// is the picture squeezed into what a screen can show (tone mapping), with a vignette and film grain.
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

/**
 * Puts the glow back on the picture and turns it into screen colours. toneMapping() and
 * linearToOutputTexel() are three's own, so this follows whatever the renderer is set to.
 */
const outputShader = /* glsl */ `
  uniform sampler2D map;
  uniform sampler2D bloom;
  uniform float time;
  varying vec2 vUv;

  float hash(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * 0.1031);
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
  }

  void main() {
    vec4 texel = texture2D(map, vUv);
    vec3 glow = texture2D(bloom, vUv).rgb * ${(BLOOM_STRENGTH / LEVELS).toFixed(4)};
    // 1 for light in the scene, 0 for a picture that is already in screen colours.
    float scene = clamp(texel.a, 0.0, 1.0);

    vec3 lit = texel.rgb + glow;
    vec3 exact = texel.rgb;
    #ifdef TONE_MAPPING
      lit = toneMapping(lit);
      exact += toneMapping(glow);
    #else
      exact += glow;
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
  const target = new WebGLRenderTarget(1, 1, { type: HalfFloatType, samples: 4 })
  const levels = Array.from({ length: LEVELS }, () => new WebGLRenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false }))

  const sample = () => ({ map: { value: null as Texture | null }, texel: { value: new Vector2() } })
  const prefilter = pass(downsampleShader, sample(), { PREFILTER: '' })
  const down = pass(downsampleShader, sample())
  const up = pass(upsampleShader, sample())
  up.blending = AdditiveBlending
  up.premultipliedAlpha = true
  const output = pass(outputShader, { map: { value: target.texture }, bloom: { value: levels[0].texture }, time: { value: 0 } })
  const quad = new FullScreenQuad()

  const draw = (gl: WebGLRenderer, material: ShaderMaterial, from: WebGLRenderTarget, to: WebGLRenderTarget | null) => {
    if (material !== output) {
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
    },
    render(gl, scene, camera) {
      gl.setRenderTarget(target)
      gl.render(scene, camera)

      // Every pass below covers its whole target, and the way back up adds onto what is there.
      const autoClear = gl.autoClear
      gl.autoClear = false
      levels.forEach((level, i) => draw(gl, i === 0 ? prefilter : down, i === 0 ? target : levels[i - 1], level))
      for (let i = LEVELS - 1; i > 0; i--) draw(gl, up, levels[i], levels[i - 1])
      output.uniforms.time.value = performance.now() / 1000
      draw(gl, output, target, null)
      gl.autoClear = autoClear
    },
    dispose() {
      target.dispose()
      for (const level of levels) level.dispose()
      for (const material of [prefilter, down, up, output]) material.dispose()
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
