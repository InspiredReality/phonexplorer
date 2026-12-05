import { useState } from 'react'

// <img> that renders `fallback` instead of a broken-image box when the file can't be loaded.
export default function SafeImg({ src, className, fallback = null }) {
  const [failedSrc, setFailedSrc] = useState(null)
  if (!src || failedSrc === src) return fallback
  return <img src={src} alt="" className={className} onError={() => setFailedSrc(src)} />
}
