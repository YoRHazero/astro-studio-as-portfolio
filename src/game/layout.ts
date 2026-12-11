import { Vector3 } from 'three'
import type { SectionId } from '../content'

// The observation module, in metres: an eight-sided tube lying along Z.
// The big round window is at the -Z end, the hatch at the +Z end, the deck at y = 0.
// The Blender model must match these numbers (dev_docs/modeling-spec.md).

/**
 * The hull's cross-section: a regular octagon, described by the distance from its centre to each flat
 * side. That is the inner face of the wall; `skin` is how much farther out its outer face is.
 */
export const HULL = { apothem: 2.1, centerY: 1.45, halfLength: 4.5, skin: 0.14 }

/** The box the visitor and the floating props stay inside. */
export const ROOM = { halfX: 1.5, halfZ: HULL.halfLength, height: 3 }
export const EYE_HEIGHT = 1.6
export const PLAYER_RADIUS = 0.35
export const SPAWN = { x: 0, z: 3.2, yaw: 0, pitch: -0.04 }

/** Things the visitor can open: the three page entrances and the switch to the plain site. */
export type MainId = SectionId | 'switch'

/** The observation window in the -Z end wall: for the telescope and deep sky. No sunlight comes in here. */
export const WINDOW = { centerY: 1.7, radius: 1.45 }
export const HATCH = { centerY: 1.15, radius: 0.75 }

/**
 * The three skylights, where the sun comes in: rounded rectangles in the upper -X slope of the hull,
 * one in each bay between ribs. `out` points out of the cabin and `up` runs up the slope.
 */
export const SKYLIGHTS = {
  out: new Vector3(-Math.SQRT1_2, Math.SQRT1_2, 0),
  up: new Vector3(Math.SQRT1_2, Math.SQRT1_2, 0),
  /** Where each one's middle is along the hull. Across it they are centred on the slope. */
  z: [-2.85, -1.35, 0.15],
  /** Along the hull, and up the slope. */
  length: 1.05,
  width: 1.1,
  center(z: number) {
    return new Vector3(0, HULL.centerY, z).addScaledVector(this.out, HULL.apothem)
  },
}

/** The round port in the +X wall, for looking down at the Earth. */
export const EARTH_PORT = { center: new Vector3(HULL.apothem, 1.55, 1.65), radius: 0.45 }

/**
 * The wing of the solar array outside the Earth port. It is there to be looked at, not to make
 * power, so it does not follow the sun: it is set once, where it looks best from inside.
 *
 * Its mast stands straight out of the +X wall, bolted to the outside high up and nearly two metres
 * toward the observation window from the port. The panel goes on from the mast's end, `length` by
 * `width`, tipped so that its cells face up and back toward the hatch: toward the sun all day, and
 * toward a visitor at the port, who sees it cross the sky above the Earth.
 */
const ARRAY_TIP = (30 * Math.PI) / 180
export const SOLAR_ARRAY = {
  root: new Vector3(HULL.apothem + HULL.skin, 2.3, -0.2),
  mast: new Vector3(1, 0, 0),
  /** The way the cells face. Square to the mast. */
  facing: new Vector3(0, Math.cos(ARRAY_TIP), Math.sin(ARRAY_TIP)),
  mastLength: 1.2,
  length: 12,
  width: 4,
}

/** Every window's pane sits this far outside the wall's inner face: halfway through the shell. */
export const GLASS_DEPTH = 0.07

// --- Telescope (Publications): on a pier in front of the window, pointing up and out.
export const TELESCOPE = {
  pier: new Vector3(0, 0, -3.0),
  eyepiece: new Vector3(0, 1.42, -2.05),
  direction: new Vector3(0, 0.26, -0.966).normalize(),
  length: 1.9,
}

// --- The observer's desk: one console built into the +X wall, holding the monitor and the photo.
export const DESK = { center: new Vector3(1.72, 0.45, -0.9), size: new Vector3(0.65, 0.9, 2.2) }

// --- Terminal (Code): a monitor on the desk, screen facing the room (-X).
export const TERMINAL = {
  screen: {
    center: new Vector3(1.82, DESK.size.y + 0.34, -1.3),
    width: 0.6,
    height: 0.375,
    normal: new Vector3(-1, 0, 0),
  },
}

// --- Photo frame (About): on the same desk, a metre along, photo facing the room (-X).
export const FRAME = {
  photo: { center: new Vector3(1.8, 1.13, -0.35), width: 0.24, height: 0.3 },
}

// --- Main switch (plain site): on the hatch wall, right of the hatch.
export const SWITCH = { center: new Vector3(1.15, 1.35, HULL.halfLength - 0.06) }

// --- Spectrum monitor (decoration): on the -X wall opposite the desk, between two ribs, facing +X.
export const SPECTRUM = { center: new Vector3(-HULL.apothem + 0.05, 1.6, 0.15), width: 1.1, height: 0.63 }

/** Click targets, as spheres. */
export const TARGETS: Record<MainId, { center: Vector3; radius: number }> = {
  publications: {
    center: TELESCOPE.eyepiece.clone().addScaledVector(TELESCOPE.direction, 0.8),
    radius: 0.85,
  },
  code: { center: TERMINAL.screen.center, radius: 0.4 },
  about: { center: FRAME.photo.center, radius: 0.28 },
  switch: { center: SWITCH.center, radius: 0.3 },
}

/** How close the visitor has to be before an object responds. */
export const REACH = 3.4

export interface CameraPose {
  position: Vector3
  target: Vector3
  fov: number
}

export const BASE_FOV = 72

/** Where the camera ends up when an object is opened, just before the page takes over. */
export const POSES: Record<SectionId, CameraPose> = {
  // Eye to the eyepiece, looking along the tube.
  publications: {
    position: TELESCOPE.eyepiece.clone().addScaledVector(TELESCOPE.direction, -0.42),
    target: TELESCOPE.eyepiece.clone().addScaledVector(TELESCOPE.direction, 2),
    fov: 26,
  },
  // Square on to the screen, close enough that it covers the whole view.
  code: {
    position: TERMINAL.screen.center.clone().addScaledVector(TERMINAL.screen.normal, 0.36),
    target: TERMINAL.screen.center,
    fov: 50,
  },
  // The photo fills most of the height, ready to fly out into the page.
  about: {
    position: FRAME.photo.center.clone().add(new Vector3(-0.47, 0, 0)),
    target: FRAME.photo.center,
    fov: 50,
  },
}

/** Deck areas the visitor cannot walk into: [minX, maxX, minZ, maxZ]. */
export const OBSTACLES: [number, number, number, number][] = [
  [1.4, 1.5, -2.0, 0.2], // desk
  [-0.55, 0.55, -4.5, -1.9], // telescope
]
