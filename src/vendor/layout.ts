// From Claude Live Status by Cyberbot (MIT, see licenses/claude-live-status.txt). Adapted for VS Code.
// How the panel's height is shared out, so that all of it shows without scrolling where that is possible.

/** The room between two cards. */
export const GAP = 8

export type Share = { picture: number; way: number }

/**
 * What the picture and the road map get of the room the other cards leave. `ways` are the heights the road map can
 * have, the fullest first. It is told in fewer words before the picture is cut by more than a fifth; the picture keeps
 * three fifths of its height in any case.
 */
export const shareOut = (room: number, picture: number, ways: number[]): Share => {
  const least = Math.round(picture * 0.6)
  const last = Math.max(0, ways.length - 1)
  for (const [way, height] of ways.entries()) {
    const floor = way === last ? least : way === 0 ? picture : Math.round(picture * 0.8)
    if (room - height >= floor) return { picture: Math.min(picture, Math.floor(room - height)), way }
  }
  return { picture: least, way: last }
}
