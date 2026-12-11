import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Box3, Ray, Vector3 } from 'three'
import { EARTH_PORT, FRAME, HULL, POSES, SKYLIGHTS, SOLAR_ARRAY, SPAWN, TERMINAL } from '../src/game/layout.ts'
import {
  EARTH_ANGULAR_RADIUS,
  EARTH_DIRECTION,
  ORBIT_SECONDS,
  SUN_DAY,
  sunAt,
  type Sun,
} from '../src/game/orbit.ts'

// The sun's trip is staging, not an ephemeris (src/game/orbit.ts). These are the things a visitor
// can see at a glance, and so the things that have to hold at every moment of it.

/** Every moment of the trip, a quarter of a second apart. */
function eachMoment(see: (sun: Sun, seconds: number) => void) {
  for (let seconds = 0; seconds < ORBIT_SECONDS; seconds += 0.25) see(sunAt(seconds), seconds)
}

test('every visit starts in full daylight, and the trip joins up with its own start', () => {
  const start = sunAt(0)
  assert.equal(start.light, 1)
  assert.ok(start.direction.distanceTo(SUN_DAY) < 1e-6)
  assert.ok(start.onEarth.distanceTo(SUN_DAY) < 1e-6)
  const end = sunAt(ORBIT_SECONDS - 0.001)
  assert.ok(end.direction.distanceTo(start.direction) < 1e-3)
  assert.ok(sunAt(ORBIT_SECONDS + 7).direction.distanceTo(sunAt(7).direction) < 1e-9)
})

test('the sun sets once and rises once: a long slide down, then a short night', () => {
  let night = 0
  let sinking = 0
  let before = sunAt(0)
  let turns = 0
  let falling = true
  eachMoment((sun, seconds) => {
    if (sun.light === 0) night += 0.25
    if (sun.altitude < before.altitude - 1e-9) sinking += 0.25
    const nowFalling = sun.altitude < before.altitude - 1e-9 ? true : sun.altitude > before.altitude + 1e-9 ? false : falling
    if (nowFalling !== falling) turns++
    falling = nowFalling
    // No jumps: the sun never moves more than a degree and a half in a quarter of a second.
    assert.ok(sun.direction.angleTo(before.direction) < 0.026, `the sun jumps at ${seconds}s`)
    before = { ...sun, direction: sun.direction.clone() }
  })
  assert.equal(turns, 1, 'the sun turns round once, at the bottom')
  assert.ok(sinking > ORBIT_SECONDS / 2, `only ${sinking}s of sinking`)
  assert.ok(night > 20 && night < ORBIT_SECONDS / 4, `${night}s of night`)
})

test('its light dims and reddens toward the horizon, and is gone below it', () => {
  eachMoment((sun) => {
    if (sun.altitude < -1) assert.equal(sun.light, 0)
    if (sun.altitude > 10) assert.equal(sun.light, 1)
  })
  const high = sunAt(0).colour
  const low = sunAt(185).colour
  assert.ok(low.g / low.r < high.g / high.r - 0.3 && low.b / low.r < high.b / high.r - 0.3)
})

test('sunlight only ever comes in through the skylights', () => {
  // The observation window is the end the visitor faces on arrival; the Earth port is on the right.
  const windowOut = new Vector3(-Math.sin(SPAWN.yaw), 0, -Math.cos(SPAWN.yaw))
  const portOut = new Vector3(Math.sign(EARTH_PORT.center.x), 0, 0)
  eachMoment((sun, seconds) => {
    if (sun.light === 0) return
    // Not through the observation window, which the telescope looks out of, nor the Earth port.
    assert.ok(sun.direction.dot(windowOut) < -0.15, `sun in the observation window at ${seconds}s`)
    assert.ok(sun.direction.dot(portOut) < -0.4, `sun in the Earth port at ${seconds}s`)
    assert.ok(sun.direction.dot(SKYLIGHTS.out) > 0.4, `sun behind the skylights at ${seconds}s`)
  })
})

/**
 * Everything a close-up camera sees on its way to its picture: a box round the camera and the part
 * of the picture's plane that fills a very wide screen.
 */
function viewOf(pose: { position: Vector3; target: Vector3; fov: number }) {
  const along = pose.target.clone().sub(pose.position)
  const distance = along.length()
  along.normalize()
  const up = new Vector3(0, 1, 0)
  const side = new Vector3().crossVectors(along, up).normalize()
  const tall = distance * Math.tan((pose.fov * Math.PI) / 360)
  const wide = tall * (21 / 9)
  const box = new Box3().expandByPoint(pose.position)
  for (const x of [-1, 1])
    for (const y of [-1, 1])
      box.expandByPoint(pose.target.clone().addScaledVector(side, x * wide).addScaledVector(up, y * tall))
  return box.expandByScalar(0.03)
}

test('no sunlight ever reaches the screen or the photo, nor the air in front of them', () => {
  // The screen and the photo are shown exactly as the page will draw them, so a shaft of light
  // across either would break the hand-over. Walls and furniture are ignored here, which can only
  // make this stricter than the scene is.
  const views = { terminal: viewOf(POSES.code), photo: viewOf(POSES.about) }
  assert.ok(views.terminal.containsPoint(TERMINAL.screen.center) && views.photo.containsPoint(FRAME.photo.center))
  const along = new Vector3(0, 0, 1)
  const ray = new Ray()
  const hit = new Vector3()
  eachMoment((sun, seconds) => {
    if (sun.light === 0) return
    ray.direction.copy(sun.direction).negate()
    for (const z of SKYLIGHTS.z)
      for (let i = -8; i <= 8; i++)
        for (let j = -8; j <= 8; j++) {
          ray.origin
            .copy(SKYLIGHTS.center(z))
            .addScaledVector(along, (i / 16) * SKYLIGHTS.length)
            .addScaledVector(SKYLIGHTS.up, (j / 16) * SKYLIGHTS.width)
          for (const [name, box] of Object.entries(views))
            assert.equal(ray.intersectBox(box, hit), null, `sunlight on the ${name} at ${seconds}s`)
        }
  })
})

test('the ground the windows look at is lit by day and dark at night, from the side the sun is on', () => {
  const zenith = EARTH_DIRECTION.clone().negate()
  // The ground straight below, and at the Earth's edge as the Earth port and the big window see it.
  const edgeToward = (out: Vector3) => {
    const level = out.clone().addScaledVector(zenith, -out.dot(zenith)).normalize()
    return zenith.clone().multiplyScalar(Math.sin(EARTH_ANGULAR_RADIUS)).addScaledVector(level, Math.cos(EARTH_ANGULAR_RADIUS))
  }
  const ground = [zenith, edgeToward(new Vector3(Math.sign(EARTH_PORT.center.x), 0, 0)), edgeToward(new Vector3(0, 0, -1))]
  const day = sunAt(0)
  for (const up of ground) assert.ok(day.onEarth.dot(up) > 0.3, 'the ground is lit by day')
  eachMoment((sun, seconds) => {
    // The Earth is lit from the same side of the sky as the cabin is.
    assert.ok(sun.onEarth.angleTo(sun.direction) < (40 * Math.PI) / 180, `two suns at ${seconds}s`)
    assert.ok(Math.abs(sun.onEarth.length() - 1) < 1e-9)
  })
  const night = sunAt(225)
  assert.equal(night.light, 0)
  for (const up of ground) assert.ok(night.onEarth.dot(up) < -0.1, 'the ground is dark at night')
})

test('the solar array stands straight out of the hull, clear of it, with its cells in the sun', () => {
  const { root, mast, facing, mastLength, length, width } = SOLAR_ARRAY
  // Its root is on the outer skin of the flat +X wall, and the mast is square to that wall.
  const flat = HULL.apothem * Math.tan(Math.PI / 8)
  assert.equal(root.x, HULL.apothem + HULL.skin)
  assert.ok(Math.abs(root.y - HULL.centerY) < flat && Math.abs(root.z) < HULL.halfLength)
  assert.deepEqual(mast.toArray(), [1, 0, 0])
  assert.ok(Math.abs(facing.length() - 1) < 1e-9 && Math.abs(facing.dot(mast)) < 1e-9)

  /** How far inside the hull's outer skin a point is. Below zero it is outside. */
  const sides = Array.from({ length: 8 }, (_, k) => new Vector3(Math.cos((k * Math.PI) / 4), Math.sin((k * Math.PI) / 4), 0))
  const inside = (p: Vector3) =>
    Math.abs(p.z) > HULL.halfLength + HULL.skin
      ? -1
      : Math.min(...sides.map((n) => HULL.apothem + HULL.skin - (n.x * p.x + n.y * (p.y - HULL.centerY))))
  const side = new Vector3().crossVectors(mast, facing)
  const point = new Vector3()
  for (let along = mastLength; along <= mastLength + length; along += 0.25)
    for (let across = -width / 2; across <= width / 2; across += 0.5) {
      point.copy(root).addScaledVector(mast, along).addScaledVector(side, across)
      assert.ok(inside(point) < -0.05, 'the panel cuts into the hull')
      // Never out past the observation window's end, where the telescope would see it.
      assert.ok(point.z > -HULL.halfLength, "the panel is in the telescope's sky")
    }

  // It does not turn to follow the sun, but the side with the cells is the sunlit side all day.
  eachMoment((sun, seconds) => {
    if (sun.light > 0) assert.ok(facing.dot(sun.direction) > 0.4, `the cells are in shadow at ${seconds}s`)
  })
})
