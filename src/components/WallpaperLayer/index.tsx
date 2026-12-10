import { useEffect, useState } from 'react'

import { appearanceReadWallpaper } from '../../lib/tauri'
import { useProjectsStore } from '../../stores/projectsStore'
import styles from './WallpaperLayer.module.css'

/** The background picture behind the whole window, dimmed and blurred as chosen. */
export function WallpaperLayer() {
  const path = useProjectsStore((s) => s.preferences.customAppearance?.wallpaperPath ?? null)
  const dim = useProjectsStore((s) => s.preferences.customAppearance?.wallpaperDim ?? 0)
  const blur = useProjectsStore((s) => s.preferences.customAppearance?.wallpaperBlur ?? 0)
  const [url, setUrl] = useState<string | null>(null)

  useEffect(() => {
    if (!path) {
      setUrl(null)
      return
    }
    let objectUrl: string | null = null
    let cancelled = false
    void appearanceReadWallpaper(path)
      .then((bytes) => {
        if (cancelled) return
        objectUrl = URL.createObjectURL(new Blob([bytes]))
        setUrl(objectUrl)
      })
      .catch((error) => {
        console.error('[appearance] failed to read the background picture', error)
        if (!cancelled) setUrl(null)
      })
    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [path])

  if (!url) return null
  return (
    <div className={styles.layer} aria-hidden>
      <div
        className={styles.picture}
        style={{
          backgroundImage: `url(${url})`,
          filter: blur > 0 ? `blur(${blur}px)` : undefined,
          // Blur fades the edges toward transparent; growing the picture hides that.
          transform: blur > 0 ? `scale(${1 + (blur * 2.5) / 1000})` : undefined,
        }}
      />
      <div className={styles.dim} style={{ opacity: dim }} />
    </div>
  )
}
