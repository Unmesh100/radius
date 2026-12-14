import React from 'react'

export function useLatestValue<T>(value: T): React.MutableRefObject<T> {
  const ref = React.useRef(value)
  React.useEffect(() => {
    ref.current = value
  }, [value])
  return ref
}
