import { Pause, Play, SkipBack, SkipForward } from 'lucide-react'

import { useNowPlaying } from '../../hooks/useNowPlaying'
import { useT } from '../../lib/i18n'
import { useProjectsStore } from '../../stores/projectsStore'
import { useUiStore } from '../../stores/uiStore'
import styles from './SidebarNowPlaying.module.css'

/** Compact Now Playing row displayed above the sidebar profile footer. */
export function SidebarNowPlaying() {
  const t = useT()
  const { current, source, control } = useNowPlaying(true)
  const controllable = source === 'local'
  const openPanel = () => {
    useUiStore.getState().showSpotifySidebar()
    useProjectsStore.getState().setPreferences({ rightSidebarVisible: true })
  }

  if (!current) return null

  return (
    <div
      className={`${styles.row} ${controllable ? styles.controllable : ''}`}
      title={`${current.track} — ${current.artist}${current.playing ? '' : ` (${t('widget.paused')})`}`}
    >
      <button
        type="button"
        className={styles.open}
        onClick={openPanel}
        aria-label={t('spotify.openPanel')}
      >
        <div className={styles.cover}>
          {current.cover_url ? (
            <img
              src={current.cover_url}
              alt=""
              draggable={false}
              onError={(e) => {
                ;(e.currentTarget as HTMLImageElement).style.visibility = 'hidden'
              }}
            />
          ) : null}
        </div>
        <div className={styles.text}>
          <div className={styles.track}>{current.track}</div>
          <div className={styles.artist}>{current.artist}</div>
        </div>
      </button>
      <span className={styles.status}>{current.playing ? <Equalizer /> : <Paused />}</span>
      {controllable ? (
        <span className={styles.controls}>
          <button
            type="button"
            className={styles.control}
            onClick={() => void control('previous')}
            title={t('widget.previous')}
            aria-label={t('widget.previous')}
          >
            <SkipBack size={12} />
          </button>
          <button
            type="button"
            className={styles.control}
            onClick={() => void control('playpause')}
            title={current.playing ? t('widget.pause') : t('widget.play')}
            aria-label={current.playing ? t('widget.pause') : t('widget.play')}
          >
            {current.playing ? <Pause size={12} /> : <Play size={12} />}
          </button>
          <button
            type="button"
            className={styles.control}
            onClick={() => void control('next')}
            title={t('widget.next')}
            aria-label={t('widget.next')}
          >
            <SkipForward size={12} />
          </button>
        </span>
      ) : null}
    </div>
  )
}

function Equalizer() {
  return (
    <span className={styles.eq} aria-hidden="true">
      <span className={styles.eqBar} style={{ animationDelay: '0s' }} />
      <span className={styles.eqBar} style={{ animationDelay: '0.18s' }} />
      <span className={styles.eqBar} style={{ animationDelay: '0.36s' }} />
    </span>
  )
}

function Paused() {
  const t = useT()
  return (
    <span className={styles.pausedDot} aria-label={t('widget.paused')} title={t('widget.paused')}>
      ‖
    </span>
  )
}
