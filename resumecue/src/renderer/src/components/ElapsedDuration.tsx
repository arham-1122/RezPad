import React, { useEffect, useState } from 'react'
import { formatDuration } from '../utils/dateFormat'

interface ElapsedDurationProps {
  startedAt: string
  prefix?: string
  active?: boolean
}

/**
 * Isolates the 1-second live elapsed duration ticker to the badge text itself so
 * parent views (DashboardView, ActivityView) do not re-render every second.
 */
export const ElapsedDuration: React.FC<ElapsedDurationProps> = ({
  startedAt,
  prefix = '',
  active = true
}) => {
  const [, setTick] = useState<number>(0)

  useEffect(() => {
    if (!active) return
    const interval = setInterval(() => {
      setTick((prev) => prev + 1)
    }, 1000)
    return () => clearInterval(interval)
  }, [active, startedAt])

  return (
    <>
      {prefix}
      {formatDuration(startedAt, null)}
    </>
  )
}

