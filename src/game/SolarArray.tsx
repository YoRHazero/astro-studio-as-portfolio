import { useEffect, useMemo } from 'react'
import { useLoader } from '@react-three/fiber'
import { Matrix4, Quaternion, Vector3, type Mesh, type MeshStandardMaterial } from 'three'
import { part } from './cabin'
import { SOLAR_ARRAY } from './layout'
import { EXTERIOR_MODEL_URL, ModelLoader } from './models'

// One wing of the station's solar array, out beyond the Earth port: the cabin is a room in a
// station, not a box on its own. The model (public/models/exterior.glb) is built at the origin with
// its mast along +X and its cells facing +Y; this file roots it on the hull and turns it the way
// layout.ts says. It stays as it is set: it is scenery, and does not follow the sun.

const { root: ROOT, mast: MAST, facing: FACING } = SOLAR_ARRAY
/** The model's name for the material of the slab behind the cells. */
const BACKING = 'array_back'
const TURNED = new Quaternion().setFromRotationMatrix(
  new Matrix4().makeBasis(MAST, FACING, new Vector3().crossVectors(MAST, FACING)),
)

export function SolarArray() {
  const gltf = useLoader(ModelLoader, EXTERIOR_MODEL_URL)
  const wing = useMemo(() => {
    const object = part(gltf.scene, 'solar_array').clone(true)
    object.traverse((child) => {
      const mesh = child as Mesh
      if (!mesh.isMesh) return
      // It is far outside the sun's shadow map, and nothing out there shades it.
      mesh.castShadow = false
      mesh.receiveShadow = false
      const material = (mesh.material as MeshStandardMaterial).clone()
      // What the cabin's metal reflects (Room.tsx) is the inside of the cabin, not open space.
      material.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace('#include <lights_fragment_maps>', '')
      }
      material.customProgramCacheKey = () => 'no-cabin-reflections'
      // The backing slab's edges lie in exactly the same planes as the outsides of the frame's
      // rails, so the two took turns showing and the panel's sides flickered. Drawn a hair
      // further away, the slab loses every tie, and the frame is what borders the panel.
      if (material.name === BACKING) {
        material.polygonOffset = true
        material.polygonOffsetFactor = 1
        material.polygonOffsetUnits = 1
      }
      mesh.material = material
    })
    return object
  }, [gltf.scene])
  useEffect(
    () => () => {
      wing.traverse((child) => ((child as Mesh).material as MeshStandardMaterial | undefined)?.dispose())
    },
    [wing],
  )

  return (
    <group position={ROOT} quaternion={TURNED}>
      <primitive object={wing} dispose={null} />
    </group>
  )
}
