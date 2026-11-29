import { useEffect, useLayoutEffect, useMemo, type ReactNode } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { Vector2 } from 'three'
import { createPost, PostContext } from './post'

const pixels = new Vector2()

/** Draws the scene through post.ts instead of straight to the screen. Children can reach it with usePost(). */
export function Effects({ children }: { children?: ReactNode }) {
  const gl = useThree((s) => s.gl)
  const size = useThree((s) => s.size)
  const dpr = useThree((s) => s.viewport.dpr)
  const post = useMemo(() => createPost(), [])
  useEffect(() => () => post.dispose(), [post])

  useLayoutEffect(() => {
    gl.getDrawingBufferSize(pixels)
    post.setSize(pixels.x, pixels.y)
  }, [gl, post, size, dpr])

  // A priority above 0 tells the canvas not to draw the scene itself. It runs after the camera has moved.
  useFrame((state) => post.render(state.gl, state.scene, state.camera), 1)

  return <PostContext value={post}>{children}</PostContext>
}
