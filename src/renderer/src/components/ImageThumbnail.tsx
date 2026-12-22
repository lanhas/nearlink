import { useEffect, useState } from 'react'

// Only failed thumbnails listen. A verified full preview retries just that
// attachment, independently of snapshot changes and other failed images.
const previews = new EventTarget()

export function previewLoaded(id: string) {
  previews.dispatchEvent(new Event(id))
}

export function ImageThumbnail({ id, alt = '' }: { id: string; alt?: string }) {
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    if (!failed) return
    const reload = () => {
      setRetry((n) => n + 1)
      setFailed(false)
    }
    previews.addEventListener(id, reload)
    return () => previews.removeEventListener(id, reload)
  }, [failed, id])

  if (failed) return alt ? <span className="preview-unavailable">无法预览图片，点击重试</span> : null
  return (
    <img
      src={`nearlink-media://file/${id}${retry ? '?retry=' + retry : ''}`}
      alt={alt}
      loading="lazy"
      draggable={false}
      onError={() => setFailed(true)}
    />
  )
}
