import {
  BackSide,
  Color,
  Group,
  Mesh,
  ShaderChunk,
  ShaderMaterial,
  type MeshStandardMaterial,
  type Object3D,
} from 'three'
import { updateEarthRotation } from './earth-rotation'
import { EARTH_ANGULAR_RADIUS, EARTH_DIRECTION, sun } from './orbit'

export const EARTH_MODEL_URL = `${import.meta.env.BASE_URL}models/earth.glb`
export const EARTH_RADIUS = 270
/** Where orbit.ts says the Earth is, at the distance that makes a ball this size look that big. */
export const EARTH_POSITION = EARTH_DIRECTION.clone()
  .multiplyScalar(EARTH_RADIUS / Math.sin(EARTH_ANGULAR_RADIUS))
  .toArray()

/** How bright the city lights are, against the 1 the model gives them. Above 1 the biggest cities glow. */
const CITY_LIGHTS = 2.4

/**
 * The sunlight on the planet. It does not come from the cabin's sun lamp (Room.tsx): its direction
 * is the one orbit.ts keeps for the Earth, and its strength does not redden or fade at the cabin's
 * sunset — the planet's own night side does that. Room.tsx sets the strength every frame.
 */
export const EARTH_SUNLIGHT = new Color('#ffe6c7').multiplyScalar(4.2)
export const earthLight = {
  earthSun: { value: sun.onEarth },
  earthSunlight: { value: EARTH_SUNLIGHT.clone() },
  /** 1 normally; falls to 0 with the rest of the lights when the main switch is thrown. */
  earthNightLights: { value: 1 },
}

/**
 * Makes one of the planet's materials take its sunlight from `earthLight` instead of the scene's
 * lights and reflections, and keeps its glowing parts (the city lights) to the side the sun does not
 * reach.
 */
function lightFromOrbit(material: MeshStandardMaterial) {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, earthLight)
    const lights = ShaderChunk.lights_fragment_begin
      // The only directional light is the cabin's sun. Swap in the planet's own.
      .replace(
        'getDirectionalLightInfo( directionalLight, directLight );',
        'directLight.direction = earthSunSeen; directLight.color = earthSunlight; directLight.visible = true;',
      )
      // The cabin's soft fill light is the glow of its own walls. It does not reach the ground; a
      // trace of moonlight does, so the night side is not a black hole.
      .replace('irradiance += getHemisphereLightIrradiance( hemisphereLights[ i ], geometryNormal );', 'irradiance += earthNightLights * MOONLIGHT;')
    shader.fragmentShader = shader.fragmentShader
      .replace(
        'void main() {',
        /* glsl */ `
        uniform vec3 earthSun;
        uniform vec3 earthSunlight;
        uniform float earthNightLights;
        const vec3 MOONLIGHT = vec3(0.05, 0.075, 0.13);
        void main() {
          vec3 earthSunSeen = normalize((viewMatrix * vec4(earthSun, 0.0)).xyz);
        `,
      )
      .replace('#include <lights_fragment_begin>', lights)
      // What the cabin's metal reflects (Room.tsx) is the inside of the cabin. The planet is not in there.
      .replace('#include <lights_fragment_maps>', '')
      .replace(
        '#include <emissivemap_fragment>',
        /* glsl */ `
        #include <emissivemap_fragment>
        // Lights come on as dusk passes over them.
        totalEmissiveRadiance *= earthNightLights * smoothstep(0.1, -0.12, dot(normalize(vNormal), earthSunSeen));
        `,
      )
  }
  // The patched shader is its own program, not to be shared with an unpatched material.
  material.customProgramCacheKey = () => 'earth-light-from-orbit'
}

/** The thin line of air along the planet's edge: blue where the sun is on it, orange along the edge of night. */
function atmosphereMaterial() {
  return new ShaderMaterial({
    name: 'earth_atmosphere_limb',
    uniforms: {
      glowColor: { value: new Color('#5aafff') },
      duskColor: { value: new Color('#ff8242') },
      sunDirection: earthLight.earthSun,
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
      uniform vec3 glowColor;
      uniform vec3 duskColor;
      uniform vec3 sunDirection;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPosition;
      void main() {
        vec3 n = normalize(vWorldNormal);
        vec3 eye = normalize(cameraPosition - vWorldPosition);
        float mu = abs(dot(n, eye));
        float rim = pow(1.0 - mu, 3.0) * smoothstep(0.0, 0.13, mu);
        float sunward = dot(n, sunDirection);
        float lit = mix(0.16, 1.0, smoothstep(-0.35, 0.55, sunward));
        // Where the sun is on the horizon its light has come the long way through the air.
        float dusk = smoothstep(-0.3, 0.02, sunward) * smoothstep(0.42, 0.02, sunward);
        gl_FragColor = vec4(mix(glowColor, duskColor, dusk * 0.8) * (0.75 + lit), rim * lit * 0.72);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    depthWrite: false,
    side: BackSide,
  })
}

/** Clone the exported model; cached geometry and image textures stay shared. */
export function createEarthInstance(source: Object3D) {
  const earth = new Group()
  earth.name = 'earth_placement'
  earth.position.fromArray(EARTH_POSITION)
  earth.scale.setScalar(EARTH_RADIUS)
  const model = source.clone(true)
  model.traverse((object) => {
    if (!(object instanceof Mesh)) return
    object.castShadow = false
    object.receiveShadow = false
    if (object.name === 'earth_atmosphere') {
      object.material = atmosphereMaterial()
      object.renderOrder = 2
    } else {
      const material = (object.material as MeshStandardMaterial).clone()
      if (material.map) material.map.anisotropy = 8
      lightFromOrbit(material)
      if (object.name === 'earth_clouds') {
        material.depthWrite = false
        object.renderOrder = 1
      } else if (material.emissiveMap) {
        material.emissiveMap.anisotropy = 8
        material.emissiveIntensity = CITY_LIGHTS
      }
      object.material = material
    }
  })
  earth.add(model)
  updateEarthRotation(earth)
  return earth
}

/** Dispose only per-instance materials, not loader-cached geometry or textures. */
export function disposeEarthInstance(earth: Object3D) {
  earth.traverse((object) => {
    if (!(object instanceof Mesh)) return
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) material.dispose()
  })
}
