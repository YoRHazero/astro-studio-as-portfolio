import { useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import { useFrame, useLoader, useThree } from '@react-three/fiber'
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  CubeCamera,
  HalfFloatType,
  Matrix4,
  MeshBasicMaterial,
  PMREMGenerator,
  Quaternion,
  ShaderMaterial,
  Vector3,
  WebGLCubeRenderTarget,
  type Camera,
  type DirectionalLight,
  type Group,
  type HemisphereLight,
  type Mesh,
  type PointLight,
  type SpotLight,
  type Texture,
  type WebGLRenderTarget,
} from 'three'
import { publications } from '../content'
import { modeStore } from '../mode'
import { followSun } from './air'
import { CabinContext } from './cabin'
import { Dust, UNREFLECTED } from './Dust'
import { Earth } from './Earth'
import { earthLight, EARTH_SUNLIGHT } from './earth-model'
import { EARTH_PORT, GLASS_DEPTH, HULL, SKYLIGHTS, TELESCOPE, TERMINAL, WINDOW } from './layout'
import { CABIN_MODEL_URL, ModelLoader } from './models'
import { advanceOrbit, EARTH_DIRECTION, sun } from './orbit'
import { SolarArray } from './SolarArray'

// The module itself is the Blender model in public/models/cabin.glb.
// This file adds what the model leaves to code: the sky outside the windows, the lighting,
// what the metal reflects, the glass in the windows, and the dust in the air (air.ts, Dust.tsx).

const { apothem, centerY, halfLength } = HULL

/** A soft round dot, so stars are not drawn as squares. */
function useDotTexture() {
  return useMemo(() => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 64
    const ctx = canvas.getContext('2d')!
    const glow = ctx.createRadialGradient(32, 32, 0, 32, 32, 32)
    glow.addColorStop(0, 'rgb(255 255 255 / 1)')
    glow.addColorStop(0.3, 'rgb(255 255 255 / 0.6)')
    glow.addColorStop(1, 'rgb(255 255 255 / 0)')
    ctx.fillStyle = glow
    ctx.fillRect(0, 0, 64, 64)
    return new CanvasTexture(canvas)
  }, [])
}

function pointsGeometry(positions: number[]) {
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3))
  return geometry
}

function seeded(seed: number) {
  let s = seed
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 4294967296
  }
}

/** How far away the sun's disc is drawn: beyond the planet, inside what the camera can see. */
const SUN_DISTANCE = 1200
/** Its radius in degrees. The real one is a quarter of a degree; this one has to read as a disc. */
const SUN_RADIUS = 1
/** How many times brighter than white it is. The glow around it is the bloom's doing (post.ts). */
const SUN_BRIGHTNESS = 80

/**
 * The sun itself: a disc far too bright to look at, wherever the sunlight comes from. The hull hides
 * it except through a skylight, and the planet hides it once it has set.
 */
function SunDisc() {
  const disc = useRef<Mesh>(null)
  const material = useMemo(() => new MeshBasicMaterial({ depthWrite: false }), [])
  useEffect(() => () => material.dispose(), [material])
  // Priority 0.5: after the camera has moved (Player.tsx) and before the picture is drawn (Effects.tsx),
  // so the disc never lags behind a turning head.
  useFrame(({ camera }) => {
    const mesh = disc.current
    if (!mesh) return
    mesh.visible = sun.light > 0
    // It is as good as infinitely far away, so it must not shift as the visitor walks.
    mesh.position.copy(camera.position).addScaledVector(sun.direction, SUN_DISTANCE)
    mesh.quaternion.copy(camera.quaternion)
    material.color.copy(sun.colour).multiplyScalar(SUN_BRIGHTNESS * sun.light)
  }, 0.5)
  return (
    // Not in the picture the metal reflects: it would be frozen there (see Dust.tsx).
    <mesh ref={disc} material={material} layers={UNREFLECTED} frustumCulled={false}>
      <circleGeometry args={[SUN_DISTANCE * Math.tan((SUN_RADIUS * Math.PI) / 180), 48]} />
    </mesh>
  )
}

/** Everything outside the windows: stars, the sun, the planet, the station's solar array, and one source per publication. */
export function Sky() {
  const dot = useDotTexture()

  const stars = useMemo(() => {
    const random = seeded(11)
    const positions: number[] = []
    for (let i = 0; i < 2600; i++) {
      const u = random() * 2 - 1
      const phi = random() * Math.PI * 2
      const r = Math.sqrt(1 - u * u)
      positions.push(r * Math.cos(phi) * 600, u * 600, r * Math.sin(phi) * 600)
    }
    return pointsGeometry(positions)
  }, [])

  // The field the telescope is pointed at. Each paper is one source; selected ones are brighter.
  const sources = useMemo(() => {
    const random = seeded(5)
    const faint: number[] = []
    const bright: number[] = []
    const { eyepiece, direction } = TELESCOPE
    for (const pub of publications) {
      const dx = (random() - 0.5) * 0.36
      const dy = (random() - 0.5) * 0.2
      ;(pub.selected ? bright : faint).push(
        eyepiece.x + (direction.x + dx) * 500,
        eyepiece.y + (direction.y + dy) * 500,
        eyepiece.z + direction.z * 500,
      )
    }
    return { faint: pointsGeometry(faint), bright: pointsGeometry(bright) }
  }, [])

  return (
    <group>
      <points geometry={stars}>
        <pointsMaterial map={dot} size={2.2} sizeAttenuation={false} transparent depthWrite={false} />
      </points>
      {(['faint', 'bright'] as const).map((kind) => (
        <points key={kind} geometry={sources[kind]}>
          <pointsMaterial
            map={dot}
            color={kind === 'bright' ? '#ff9a6b' : '#ff6a4a'}
            size={kind === 'bright' ? 13 : 8}
            sizeAttenuation={false}
            transparent
            depthWrite={false}
            blending={AdditiveBlending}
          />
        </points>
      ))}
      <SunDisc />
      <Earth />
      <SolarArray />
    </group>
  )
}

/** The middle of the hull, which the sun's shadow map is centred on, and how far up-sun it is drawn from. */
const HULL_CENTER = new Vector3(0, centerY, 0)
const SUN_LAMP_DISTANCE = 16
const SUNLIGHT = 4.2
/** The soft light the walls pass around between them, and how much of it is left once the sun has set. */
const FILL = 0.3
const FILL_AT_NIGHT = 0.55
/** The blue the sunlit Earth sends up through its port. */
const EARTHSHINE = 14
/** It comes up from where the Earth is, starting a little outside the port. */
const EARTHSHINE_FROM = EARTH_PORT.center.clone().addScaledVector(EARTH_DIRECTION, 1.2)
const EARTH_ZENITH = EARTH_DIRECTION.clone().negate()

/**
 * Lighting. The module is dim: sunlight comes in through the three skylights, crosses the cabin as
 * three shafts and lights the telescope from the side, and everything else is small practical lights.
 * The sun goes round (orbit.ts): at night only the small lights are left. The main switch fades
 * everything out. The reading lamp over the photo hangs from an anchor in the model, so it lives in
 * Objects.tsx.
 */
function Lights() {
  const ambient = useRef<HemisphereLight>(null)
  const lamp = useRef<DirectionalLight>(null)
  const earthshine = useRef<SpotLight>(null)
  const strips = useRef<(PointLight | null)[]>([])
  const level = useRef(1)
  useFrame(({ scene }, dt) => {
    // The one place time moves the sun on. A tab left in the background does not jump ahead.
    advanceOrbit(Math.min(dt, 0.1))
    const wanted = modeStore.get().fading ? 0 : 1
    level.current += (wanted - level.current) * (1 - Math.exp(-dt * 8))
    scene.environmentIntensity = REFLECTIONS * level.current
    if (ambient.current) ambient.current.intensity = FILL * (FILL_AT_NIGHT + (1 - FILL_AT_NIGHT) * sun.light) * level.current
    strips.current.forEach((light) => light && (light.intensity = 3.2 * level.current))
    // The planet is lit separately (earth-model.ts), and goes dark with everything else.
    earthLight.earthSunlight.value.copy(EARTH_SUNLIGHT).multiplyScalar(level.current)
    earthLight.earthNightLights.value = level.current
    if (earthshine.current) {
      // Only as much as the ground below is in daylight.
      const daylight = Math.min(1, Math.max(0, (sun.onEarth.dot(EARTH_ZENITH) + 0.1) / 0.7))
      earthshine.current.intensity = EARTHSHINE * daylight * level.current
    }
    const light = lamp.current
    if (light) {
      // The lamp stands in for the sun (orbit.ts): same direction, same colour.
      light.position.copy(HULL_CENTER).addScaledVector(sun.direction, SUN_LAMP_DISTANCE)
      light.color.copy(sun.colour)
      light.intensity = SUNLIGHT * sun.light * level.current
    }
    followSun(light)
  })
  useLayoutEffect(() => {
    // The target is not part of the scene, so its matrix has to be brought up to date by hand.
    const target = lamp.current?.target
    if (!target) return
    target.position.copy(HULL_CENTER)
    target.updateMatrixWorld()
    const through = earthshine.current?.target
    if (!through) return
    through.position.copy(EARTH_PORT.center)
    through.updateMatrixWorld()
  }, [])
  useEffect(() => () => followSun(null), [])
  return (
    <>
      <hemisphereLight ref={ambient} args={['#9fb4d8', '#1a1d24', FILL]} />
      {/* What the Earth sends up through its port: a wide, soft patch of blue on the far wall */}
      <spotLight
        ref={earthshine}
        position={EARTHSHINE_FROM}
        angle={Math.atan(EARTH_PORT.radius / 1.2)}
        penumbra={0.7}
        distance={9}
        decay={1}
        intensity={0}
        color="#7fb2ff"
      />
      {/* The sun. Its shadow map takes in the whole hull, whichever side it is on. */}
      <directionalLight
        ref={lamp}
        intensity={SUNLIGHT}
        castShadow
        shadow-mapSize={[2048, 2048]}
        shadow-bias={-0.0004}
        shadow-normalBias={0.012}
      >
        <orthographicCamera attach="shadow-camera" args={[-5.6, 5.6, 5.6, -5.6, SUN_LAMP_DISTANCE - 6, SUN_LAMP_DISTANCE + 6]} />
      </directionalLight>
      {/* A faint cool wash from the ceiling strip, so the far end is never pitch black */}
      {[-1.8, 1.8].map((z, i) => (
        <pointLight
          key={z}
          ref={(light) => {
            strips.current[i] = light
          }}
          position={[0, centerY + apothem - 0.5, z]}
          intensity={3.2}
          distance={7}
          color="#8fb0e8"
        />
      ))}
      {/* The glow of the terminal */}
      <pointLight
        position={[TERMINAL.screen.center.x - 0.35, TERMINAL.screen.center.y, TERMINAL.screen.center.z]}
        intensity={1.0}
        distance={2.8}
        color="#7cc7ff"
      />
    </>
  )
}

/** How strongly surfaces pick up the room around them. */
const REFLECTIONS = 1
/** Where the picture of the cabin is taken from, and the box of walls it is a picture of. */
const PROBE = new Vector3(0, centerY, 0.6)
const WALLS = { min: new Vector3(-apothem, 0, -halfLength), max: new Vector3(apothem, centerY + apothem, halfLength) }

/**
 * The panes in the windows. Glass adds no colour of its own: it only mirrors the cabin faintly,
 * more so at a glancing angle, so the lamps hang ghostly over the stars. A flat mirror shows the room
 * from behind the glass, not from the probe, so each ray is followed to the wall it would hit and the
 * picture is looked up there.
 *
 * `mirrors` turns the reflection down: see SKYLIGHT_MIRRORS_BY_DAY.
 */
function glassMaterial(cabin: Texture, mirrors = { value: 1 }) {
  return new ShaderMaterial({
    name: 'window_glass',
    uniforms: {
      cabin: { value: cabin },
      mirrors,
      probe: { value: PROBE },
      wallsMin: { value: WALLS.min },
      wallsMax: { value: WALLS.max },
    },
    vertexShader: `
      varying vec3 vWorldNormal;
      varying vec3 vWorldPosition;
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        vWorldPosition = world.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * world;
      }
    `,
    fragmentShader: `
      uniform samplerCube cabin;
      uniform float mirrors;
      uniform vec3 probe;
      uniform vec3 wallsMin;
      uniform vec3 wallsMax;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPosition;
      void main() {
        vec3 n = normalize(vWorldNormal);
        vec3 gaze = normalize(vWorldPosition - cameraPosition);
        vec3 ray = reflect(gaze, n);
        ray += step(abs(ray), vec3(1e-5)) * 1e-5;
        vec3 reach = (mix(wallsMin, wallsMax, step(0.0, ray)) - vWorldPosition) / ray;
        vec3 wall = vWorldPosition + ray * min(reach.x, min(reach.y, reach.z));
        // Two faces of a thick pane: about twice the 4% a single air-glass surface sends back.
        float mirror = 0.08 + 0.92 * pow(1.0 - clamp(dot(-gaze, n), 0.0, 1.0), 5.0);
        // Alpha 0, added: the stars behind keep whatever alpha they had.
        gl_FragColor = vec4(textureCube(cabin, wall - probe).rgb * (mirror * mirrors), 0.0);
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

/** A skylight's pane faces down into the cabin, with its long side across the slope. */
const SKYLIGHT_FACING = new Quaternion().setFromRotationMatrix(
  new Matrix4().makeBasis(new Vector3(0, 0, -1), SKYLIGHTS.up, SKYLIGHTS.out.clone().negate()),
)
/**
 * How much of its reflection a skylight keeps with the sun shining in through it. The glass still
 * mirrors by day, but against the glare of the sun nobody would see it; shown at full strength, the
 * sunlit telescope hangs in the very panes the shafts come out of. At night it is all there again.
 */
const SKYLIGHT_MIRRORS_BY_DAY = 0.06
/** How much the skylights mirror right now. The shader holds on to this object. */
const skylightMirrors = { value: 1 }
/** A pane reaches a little way into the wall around its opening, so no gap shows at its edge. */
const SEAT = 0.02

/** The picture of the cabin has six sides. Past the last one it is blurred; after that it rests. */
const SIDES = 6
const RESTING = SIDES + 1
/** How far the sun may move on (see `moved` below) before the picture is out of date. */
const OUT_OF_DATE = 0.006

/**
 * What shiny things reflect: a picture of the cabin in every direction, taken from the middle of the
 * room. Metal gets it blurred for each roughness; without it metal has nothing to mirror and goes
 * black. The window glass gets it sharp. It must come after everything it should show, and before
 * the shaders are compiled.
 *
 * The picture is taken again as the sun moves, or the metal would still mirror sunlit patches at
 * night. A retake is spread over seven frames — one side each, then the blur — so it never shows as
 * a hitch.
 */
function Reflections() {
  const getState = useThree((s) => s.get)
  const panes = useRef<Group>(null)
  const cube = useMemo(() => new WebGLCubeRenderTarget(512, { type: HalfFloatType }), [])
  const glass = useMemo(() => glassMaterial(cube.texture), [cube])
  const skylightGlass = useMemo(() => glassMaterial(cube.texture, skylightMirrors), [cube])
  useEffect(
    () => () => {
      cube.dispose()
      glass.dispose()
      skylightGlass.dispose()
    },
    [cube, glass, skylightGlass],
  )
  const picture = useRef<{
    probe: CubeCamera
    blur: PMREMGenerator
    blurred: WebGLRenderTarget
    /** Which side is taken next, or RESTING. */
    next: number
    /** The sun the picture in use was taken under. */
    direction: Vector3
    onEarth: Vector3
    light: number
  } | null>(null)
  useEffect(() => {
    const { gl, scene } = getState()
    const probe = new CubeCamera(0.05, 1500, cube)
    probe.position.copy(PROBE)
    // The glass cannot be in its own picture: it would be reading the picture while it is drawn.
    if (panes.current) panes.current.visible = false
    probe.update(gl, scene)
    if (panes.current) panes.current.visible = true
    const blur = new PMREMGenerator(gl)
    const blurred = blur.fromCubemap(cube.texture)
    scene.environment = blurred.texture
    picture.current = { probe, blur, blurred, next: RESTING, direction: sun.direction.clone(), onEarth: sun.onEarth.clone(), light: sun.light }
    return () => {
      picture.current = null
      scene.environment = null
      blurred.dispose()
      blur.dispose()
    }
  }, [getState, cube])
  useFrame(({ gl, scene }) => {
    skylightMirrors.value = 1 - (1 - SKYLIGHT_MIRRORS_BY_DAY) * sun.light
    const now = picture.current
    // Not while the main switch is fading the lights: the picture would be of a dimmed room, dimmed again.
    if (!now || modeStore.get().fading) return
    if (now.next === RESTING) {
      const moved =
        now.direction.distanceTo(sun.direction) * Math.min(1, sun.light * 4) +
        now.onEarth.distanceTo(sun.onEarth) * 0.3 +
        Math.abs(now.light - sun.light)
      if (moved < OUT_OF_DATE) return
      now.direction.copy(sun.direction)
      now.onEarth.copy(sun.onEarth)
      now.light = sun.light
      now.next = 0
    }
    if (now.next === SIDES) {
      // The blur's result is a flat sheet, whatever three's types say about the picture to reuse.
      now.blur.fromCubemap(cube.texture, now.blurred as WebGLCubeRenderTarget)
      now.next = RESTING
      return
    }
    // One side, drawn as the first picture was: no glass, metal mirroring nothing, and the sun's
    // shadows as the last frame left them.
    const target = gl.getRenderTarget()
    const shadows = gl.shadowMap.autoUpdate
    const mirrored = scene.environmentIntensity
    gl.shadowMap.autoUpdate = false
    scene.environmentIntensity = 0
    if (panes.current) panes.current.visible = false
    gl.setRenderTarget(cube, now.next)
    gl.render(scene, now.probe.children[now.next] as Camera)
    gl.setRenderTarget(target)
    if (panes.current) panes.current.visible = true
    scene.environmentIntensity = mirrored
    gl.shadowMap.autoUpdate = shadows
    now.next++
  })
  return (
    <group ref={panes}>
      <mesh position={[0, WINDOW.centerY, -halfLength - GLASS_DEPTH]} material={glass} renderOrder={3}>
        <circleGeometry args={[WINDOW.radius + SEAT, 64]} />
      </mesh>
      {SKYLIGHTS.z.map((z) => (
        <mesh
          key={z}
          position={SKYLIGHTS.center(z).addScaledVector(SKYLIGHTS.out, GLASS_DEPTH)}
          quaternion={SKYLIGHT_FACING}
          material={skylightGlass}
          renderOrder={3}
        >
          <planeGeometry args={[SKYLIGHTS.length + 2 * SEAT, SKYLIGHTS.width + 2 * SEAT]} />
        </mesh>
      ))}
      <mesh
        position={[EARTH_PORT.center.x + GLASS_DEPTH, EARTH_PORT.center.y, EARTH_PORT.center.z]}
        rotation={[0, -Math.PI / 2, 0]}
        material={glass}
        renderOrder={3}
      >
        <circleGeometry args={[EARTH_PORT.radius + SEAT, 48]} />
      </mesh>
    </group>
  )
}

/** The module, lit, with whatever goes inside it. Children can reach the model with useCabin(). */
export function Room({ children }: { children?: ReactNode }) {
  const gltf = useLoader(ModelLoader, CABIN_MODEL_URL)
  // A copy per visit, so the materials swapped in below never touch the loader's cached original.
  // Geometry and the model's own materials stay shared, and are never disposed.
  const cabin = useMemo(() => {
    const scene = gltf.scene.clone(true)
    scene.traverse((object) => {
      if (!(object as Mesh).isMesh) return
      object.castShadow = true
      object.receiveShadow = true
    })
    scene.updateMatrixWorld(true)
    return scene
  }, [gltf.scene])

  return (
    <CabinContext value={cabin}>
      <Lights />
      <primitive object={cabin} dispose={null} />
      {children}
      <Dust />
      <Reflections />
    </CabinContext>
  )
}
