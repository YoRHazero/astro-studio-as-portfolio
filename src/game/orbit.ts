import { Color, Vector3 } from 'three'

// The station goes round the Earth, so the sun rises and sets on the cabin every few minutes. This
// file says where the sun and the Earth are at each moment of that trip. The sunlight (Room.tsx),
// the shafts it draws in the air (air.ts, post.ts), the sun's disc and the lit side of the Earth
// (earth-model.ts) all read it from `sun` below, so they cannot disagree.
//
// This is staging, not an ephemeris: directions and timing are chosen for how the cabin looks. What
// has to hold is only what a visitor can see at a glance — light arrives from where the sun is,
// through real openings; the lit side of the Earth is the side the sun is on; the solar array's
// cells are on its sunlit side; and the telescope looks at dark sky. This file imports nothing but three, so the tests can
// load it.

const DEGREES = Math.PI / 180

const smoothstep = (from: number, to: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - from) / (to - from)))
  return t * t * (3 - 2 * t)
}

// --- The Earth ---------------------------------------------------------------------------------

/**
 * Toward the Earth's centre: below, and off toward the Earth port and the observation window, so
 * that from the spawn point its edge cuts the port in half and just shows along the bottom of the
 * big window.
 */
export const EARTH_DIRECTION = new Vector3(0.33, -0.818, -0.471).normalize()
/** Half the angle the Earth takes up in the sky. From a real low orbit it would be about 70°. */
export const EARTH_ANGULAR_RADIUS = 55 * DEGREES

// --- The sun's path ----------------------------------------------------------------------------

/**
 * Toward the sun in full daytime: high on the skylights' side, leaning a little toward the hatch so
 * that it never shines in through the observation window.
 */
export const SUN_DAY = new Vector3(-0.56, 0.79, 0.2).normalize()

/** A direction on the skylights' side: so far round from straight left toward the hatch, so high up. */
function leftward(round: number, up: number, into = new Vector3()) {
  return into.set(-Math.cos(round) * Math.cos(up), Math.sin(up), Math.sin(round) * Math.cos(up))
}

const DAY = { round: Math.atan2(SUN_DAY.z, -SUN_DAY.x), up: Math.asin(SUN_DAY.y) }
/**
 * Where the sun sets and rises: low, and half way round toward the hatch, so that the last shafts
 * stretch the length of the cabin, over the telescope and into the end wall.
 *
 * The Earth's real edge on that side is far below the deck, where no light could get in through the
 * skylights. No window looks that way, so the sun is simply taken to set here.
 */
const SET = { round: 50 * DEGREES, up: 6 * DEGREES }
export const SUN_SET = leftward(SET.round, SET.up)
/**
 * It swings round toward the hatch first, while it is still above this height (see `sunHeight`), and
 * only then sinks. Sinking where it stands by day, the shafts would sweep across the desk; this way
 * they have moved on toward the window end before they are low enough to reach it, and no sunlight
 * ever lands on the terminal or the photo (tests/orbit.test.ts).
 */
const SWING_ABOVE = 0.7

/** Toward the sun when it is at a height: 1 is full daytime, 0 is sunset, below 0 is night. */
function sunToward(height: number, into: Vector3) {
  const round = SET.round + (DAY.round - SET.round) * smoothstep(SWING_ABOVE, 1, height)
  return leftward(round, SET.up + (DAY.up - SET.up) * height, into)
}

/**
 * Where the sunlight on the Earth comes from at the moment the sun sets on the cabin: nearly level
 * with the ground below, from the same side. It has to come down faster than the sun in the cabin's
 * sky does, so that the ground seen through the windows is in darkness by the time the cabin is.
 */
const EARTH_SUN_ABOVE_GROUND = 14 * DEGREES
const EARTH_SUN_SET = (() => {
  const zenith = EARTH_DIRECTION.clone().negate()
  const level = SUN_SET.clone().addScaledVector(zenith, -SUN_SET.dot(zenith)).normalize()
  return level.multiplyScalar(Math.cos(EARTH_SUN_ABOVE_GROUND)).addScaledVector(zenith, Math.sin(EARTH_SUN_ABOVE_GROUND))
})()

/** A turn from one direction toward another, and on past it: 0 is the first, 1 is the second. */
function arc(from: Vector3, to: Vector3) {
  const angle = from.angleTo(to)
  const across = to.clone().addScaledVector(from, -from.dot(to)).normalize()
  return {
    at: (travelled: number, into: Vector3) =>
      into.copy(from).multiplyScalar(Math.cos(travelled * angle)).addScaledVector(across, Math.sin(travelled * angle)),
  }
}

const earthPath = arc(SUN_DAY, EARTH_SUN_SET)

// --- Time --------------------------------------------------------------------------------------

/** One trip round the Earth, in seconds. */
export const ORBIT_SECONDS = 300

/**
 * How high the sun is at each moment of the trip: 1 in full daytime, 0 as it sets or rises, below 0
 * at night. Most of the trip is the long slide down to sunset; the night is short.
 */
const HEIGHTS: [seconds: number, height: number][] = [
  [0, 1], // every visit starts here, in daylight
  [20, 1],
  [100, 0.55],
  [160, 0.2],
  [192, 0], // sunset
  [205, -0.3],
  [244, -0.3],
  [258, 0], // sunrise
  [ORBIT_SECONDS, 1],
]

/**
 * The slope of the curve at each key: the gentler of the two sides where they agree, flat where it
 * turns round. So the sun never speeds up on its way to the horizon, only once it is past it.
 */
const SLOPES = HEIGHTS.map(([, height], i) => {
  const last = HEIGHTS.length - 1
  const before = i === 0 ? HEIGHTS[last - 1] : HEIGHTS[i - 1]
  const after = i === last ? HEIGHTS[1] : HEIGHTS[i + 1]
  const into = (height - before[1]) / (i === 0 ? ORBIT_SECONDS - before[0] : HEIGHTS[i][0] - before[0])
  const out = (after[1] - height) / (i === last ? after[0] : after[0] - HEIGHTS[i][0])
  return into * out > 0 ? Math.sign(into) * Math.min(Math.abs(into), Math.abs(out)) : 0
})

/** The sun's height (see HEIGHTS) at a time, on a smooth curve through the keys. */
export function sunHeight(seconds: number) {
  const time = ((seconds % ORBIT_SECONDS) + ORBIT_SECONDS) % ORBIT_SECONDS
  let i = 0
  while (i < HEIGHTS.length - 2 && time >= HEIGHTS[i + 1][0]) i++
  const [t0, h0] = HEIGHTS[i]
  const [t1, h1] = HEIGHTS[i + 1]
  const span = t1 - t0
  const u = (time - t0) / span
  // A cubic that leaves one key and arrives at the next with the slopes above.
  return (
    (2 * u ** 3 - 3 * u ** 2 + 1) * h0 +
    (u ** 3 - 2 * u ** 2 + u) * span * SLOPES[i] +
    (-2 * u ** 3 + 3 * u ** 2) * h1 +
    (u ** 3 - u ** 2) * span * SLOPES[i + 1]
  )
}

// --- Light -------------------------------------------------------------------------------------

const DAYLIGHT = new Color('#ffe6c7')
const SUNSET = new Color('#ff6a2c')

export interface Sun {
  /** From the cabin toward the sun. */
  direction: Vector3
  /** Where the sunlight on the Earth comes from. The same as `direction` in full daytime. */
  onEarth: Vector3
  /** The colour of its light: nearly white high up, red on the horizon. */
  colour: Color
  /** How much of its light reaches the cabin: 1 in full daytime, 0 once it is behind the Earth. */
  light: number
  /** How far above the horizon it is, in degrees. Below zero it has set. */
  altitude: number
}

const newSun = (): Sun => ({ direction: new Vector3(), onEarth: new Vector3(), colour: new Color(), light: 0, altitude: 0 })

/**
 * The sun at a time into the trip. The Earth casts no shadow in the scene, so going into its shadow
 * is worked out here: the closer the sun is to the horizon, the more air its light has come through,
 * and the dimmer and redder it is.
 */
export function sunAt(seconds: number, into: Sun = newSun()) {
  const height = sunHeight(seconds)
  sunToward(height, into.direction)
  earthPath.at(1 - height, into.onEarth)
  into.altitude = (height * (DAY.up - SET.up)) / DEGREES
  into.light = smoothstep(-0.6, 6, into.altitude)
  into.colour.copy(SUNSET).lerp(DAYLIGHT, smoothstep(0.5, 20, into.altitude))
  return into
}

// --- Now ---------------------------------------------------------------------------------------

/** The sun right now. Shaders hold on to these objects, so they are only ever changed in place. */
export const sun = sunAt(0)

/** This visit's clock. Pause it or set its seconds from the console to look at one moment. */
export const orbit = { seconds: 0, paused: false }

function show() {
  sunAt(orbit.seconds, sun)
}

/** Call once a frame. Time only passes while the cabin is being drawn. */
export function advanceOrbit(dt: number) {
  if (!orbit.paused) orbit.seconds = (orbit.seconds + dt) % ORBIT_SECONDS
  show()
}

/** Every visit starts at the same moment of daylight, whatever the real time is. */
export function resetOrbit() {
  orbit.seconds = 0
  orbit.paused = false
  show()
}
