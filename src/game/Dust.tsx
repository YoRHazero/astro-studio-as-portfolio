import { useEffect, useLayoutEffect, useMemo } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { AdditiveBlending, BufferAttribute, BufferGeometry, ShaderMaterial, Vector2 } from 'three'
import { air, airShader } from './air'
import { HULL } from './layout'

// Motes of dust hanging in the cabin's air. In shadow they are next to invisible; where they drift
// into a shaft of sunlight they light up, and glint as they tumble. The haze of the shafts is post.ts.

/** A station's air is filtered, so there are few, and only a handful are in a shaft of sunlight at a time. */
const COUNT = 60
/** How bright a mote is in full sun, before the glints. Above 1 it glows (see post.ts). */
const BRIGHTNESS = 0.24
/** The camera sees this layer and the reflection probe in Room.tsx does not: a mote caught in the
 * picture of the cabin would hang frozen in every reflection. */
export const UNREFLECTED = 1

function seeded(seed: number) {
  let s = seed
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 4294967296
  }
}

/** Where each mote lives, anywhere inside the eight-sided hull above the deck, and four dice for it. */
function scatter() {
  const { apothem, centerY, halfLength } = HULL
  const random = seeded(23)
  const homes = new Float32Array(COUNT * 3)
  const dice = new Float32Array(COUNT * 4)
  for (let i = 0; i < COUNT; ) {
    const x = (random() * 2 - 1) * apothem
    const y = random() * (centerY + apothem)
    const z = (random() * 2 - 1) * halfLength
    if (Math.abs(x) + Math.abs(y - centerY) > apothem * Math.SQRT2) continue
    homes.set([x, y, z], i * 3)
    dice.set([random(), random(), random(), random()], i * 4)
    i++
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(homes, 3))
  geometry.setAttribute('dice', new BufferAttribute(dice, 4))
  return geometry
}

/** The height of the picture in pixels, which is what a mote's size on screen is worked out from. */
const viewport = { value: 1 }
const pixels = new Vector2()

function dustMaterial() {
  return new ShaderMaterial({
    name: 'dust',
    uniforms: { ...air, viewport },
    vertexShader: /* glsl */ `
      attribute vec4 dice;
      uniform float viewport;
      varying vec3 vLight;
      ${airShader}

      void main() {
        // Each mote circles its own spot, slowly and at its own pace, and all of them ride the same
        // lazy current, so neighbours move together the way they do in real air.
        vec3 turn = airTime * (0.03 + 0.06 * dice.xyz) + dice.yzw * 6.2832;
        vec3 world = (modelMatrix * vec4(position, 1.0)).xyz;
        world += 0.28 * vec3(sin(turn.x), 0.7 * sin(turn.y), cos(turn.z));
        world += 0.14 * sin(world.zxy * 0.9 + airTime * vec3(0.05, 0.04, 0.06));

        vec4 view = viewMatrix * vec4(world, 1.0);
        gl_Position = projectionMatrix * view;
        float distance = length(view.xyz);

        // A few millimetres across. Too far away to cover a pixel or two, a mote is drawn that big
        // anyway and dimmed to match; right in front of the eye it spreads into a faint soft disc.
        float size = (0.005 + 0.007 * dice.w) * projectionMatrix[1][1] * viewport * 0.5 / distance;
        float drawn = clamp(size, viewport * 0.0022, viewport * 0.03);
        float spread = min(1.0, size * size / (drawn * drawn)) * smoothstep(0.12, 0.9, distance);
        gl_PointSize = drawn;

        // A mote is a flake, not a ball: it flashes when it happens to turn its flat side to the sun.
        float glint = 0.3 + 2.2 * pow(0.5 + 0.5 * sin(airTime * (0.6 + 2.4 * dice.x) + dice.z * 50.0), 12.0);
        vec3 gaze = (world - cameraPosition) / distance;
        // Out of the sun, only what the lit deck throws back up reaches it.
        vLight = sunLight * (sunlit(world) * scattered(gaze) * glint * ${BRIGHTNESS.toFixed(3)} + 0.004) * spread * airShown();
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vLight;
      void main() {
        vec2 p = gl_PointCoord * 2.0 - 1.0;
        float r = dot(p, p);
        if (r > 1.0) discard;
        // Alpha 0, added: whatever is behind keeps the alpha it had (see post.ts).
        gl_FragColor = vec4(vLight * exp(-r * 4.0) * (1.0 - r), 0.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    blending: AdditiveBlending,
    premultipliedAlpha: true,
    depthWrite: false,
  })
}

export function Dust() {
  const camera = useThree((s) => s.camera)
  const geometry = useMemo(() => scatter(), [])
  const material = useMemo(() => dustMaterial(), [])
  useEffect(
    () => () => {
      geometry.dispose()
      material.dispose()
    },
    [geometry, material],
  )
  useLayoutEffect(() => {
    camera.layers.enable(UNREFLECTED)
    return () => camera.layers.disable(UNREFLECTED)
  }, [camera])
  useFrame(({ gl }) => {
    viewport.value = gl.getDrawingBufferSize(pixels).y
  })
  // The motes move in the shader, so where the geometry says they are is no guide to what is in view.
  return <points geometry={geometry} material={material} layers={UNREFLECTED} frustumCulled={false} />
}
