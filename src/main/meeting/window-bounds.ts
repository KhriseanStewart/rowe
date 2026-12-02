export type MeetingRect = {
  x: number
  y: number
  width: number
  height: number
}

export const DEFAULT_MEETING_SIZE = { width: 420, height: 560 }
export const MIN_MEETING_SIZE = { width: 320, height: 380 }

/** Keep the user's resized size; only place/clamp against the work area. */
export function resolveMeetingBounds(
  workArea: MeetingRect,
  current?: MeetingRect | null,
  preferred = DEFAULT_MEETING_SIZE
): MeetingRect {
  const width = Math.min(
    workArea.width,
    Math.max(MIN_MEETING_SIZE.width, current?.width || preferred.width)
  )
  const height = Math.min(
    workArea.height,
    Math.max(MIN_MEETING_SIZE.height, current?.height || preferred.height)
  )

  const fallbackX = workArea.x + workArea.width - width - 16
  const fallbackY = workArea.y + 16
  const x = clamp(
    current?.x ?? fallbackX,
    workArea.x,
    workArea.x + workArea.width - width
  )
  const y = clamp(
    current?.y ?? fallbackY,
    workArea.y,
    workArea.y + workArea.height - height
  )

  return { x, y, width, height }
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) {
    return min
  }
  return Math.min(max, Math.max(min, value))
}
