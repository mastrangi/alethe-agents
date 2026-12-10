import {
  ArrowLeft,
  ListPlus,
  Music,
  Pause,
  Play,
  RefreshCw,
  Repeat,
  Search,
  Shuffle,
  SkipBack,
  SkipForward,
  Users,
  Volume2,
  X,
} from 'lucide-react'
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'

import { useNowPlaying } from '../../hooks/useNowPlaying'
import { searchSpotifyViaServer } from '../../lib/friends/api'
import { type TFunction, useT } from '../../lib/i18n'
import { isMacOS } from '../../lib/platform'
import { spotifyErrorText } from '../../lib/spotify/errors'
import { jamPosition } from '../../lib/spotify/jam'
import { currentForJam, jamTrackFromSpotify } from '../../lib/spotify/jamControls'
import { playOnThisMac } from '../../lib/spotify/playOnMac'
import {
  openInBrowser,
  type SpotifyCredentials,
  type SpotifyLocalAction,
  type SpotifyLocalOptions,
  spotifyPlay,
  type SpotifyPlaylist,
  spotifyPlaylists,
  spotifyPlaylistTracks,
  spotifyQueue,
  spotifyQueueAdd,
  spotifySavedTracks,
  spotifySearch,
  type SpotifyTrack,
} from '../../lib/tauri'
import { useFriendsStore } from '../../stores/friendsStore'
import { extrapolatedProgress, useNowPlayingStore } from '../../stores/nowPlayingStore'
import { useProjectsStore } from '../../stores/projectsStore'
import { useUiStore } from '../../stores/uiStore'
import controls from '../modals/controls.module.css'
import styles from './SpotifyPanel.module.css'

const PANEL_POLL_MS = 3_000
const SEARCH_DEBOUNCE_MS = 350
const DASHBOARD_URL = 'https://developer.spotify.com/dashboard'
const REDIRECT_URI = 'http://127.0.0.1:8888/callback'

type LibraryTab = 'search' | 'playlists' | 'liked' | 'queue'
/** `track` is what a jam needs to share the song; a whole playlist has none. */
type PlayTarget = { uri?: string; context?: string; track?: SpotifyTrack }

function duration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `${minutes}:${seconds.toString().padStart(2, '0')}`
}

/** Spotify in the right sidebar: the track playing, its controls, and the library. */
export function SpotifyPanel() {
  const t = useT()
  const nowPlaying = useNowPlaying(true, PANEL_POLL_MS)
  const { connected, current, source, control, credentials, refresh } = nowPlaying
  const inJam = useFriendsStore((s) => s.jam !== null)
  // Without a Spotify account connected, songs are searched through the friends server.
  const friendsToken = useFriendsStore((s) => s.session?.token ?? null)
  const [tab, setTab] = useState<LibraryTab>('search')
  const [libraryError, setLibraryError] = useState<string | null>(null)
  const mac = isMacOS()
  const onLibraryError = useCallback(
    (error: unknown) => setLibraryError(spotifyErrorText(t, error)),
    [t],
  )

  const play = useCallback(
    async (target: PlayTarget) => {
      setLibraryError(null)
      const { jam, jamControl } = useFriendsStore.getState()
      if (jam) {
        // In a jam the song changes for everyone; one song at a time.
        if (target.track) jamControl('play', { track: jamTrackFromSpotify(target.track) })
        else setLibraryError(t('jam.wholePlaylist'))
        return
      }
      try {
        if (mac) {
          await playOnThisMac({ uri: target.uri, context: target.context })
          // Spotify needs a moment before it reports the new song.
          window.setTimeout(() => void refresh(), 600)
        } else {
          await spotifyPlay(credentials, { uri: target.uri, context: target.context })
        }
      } catch (error) {
        setLibraryError(spotifyErrorText(t, error))
      }
    },
    [credentials, mac, refresh, t],
  )

  const queue = useCallback(
    async (track: SpotifyTrack) => {
      setLibraryError(null)
      const { jam, jamControl } = useFriendsStore.getState()
      if (jam) {
        // The jam's own queue: shared, and no Premium needed.
        jamControl('queue_add', { track: jamTrackFromSpotify(track) })
        useUiStore.getState().pushToast({
          title: t('jam.queued'),
          body: `${track.name} · ${track.artist}`,
        })
        return
      }
      try {
        await spotifyQueueAdd(credentials, track.uri)
        useUiStore.getState().pushToast({
          title: t('spotify.queued'),
          body: `${track.name} · ${track.artist}`,
        })
      } catch (error) {
        setLibraryError(spotifyErrorText(t, error))
      }
    },
    [credentials, t],
  )

  return (
    <div className={styles.panel}>
      <JamInvites />
      <JamBar />

      <Player
        current={current}
        controllable={source === 'local' || (inJam && mac)}
        inJam={inJam}
        onControl={(action, options) => void control(action, options)}
        onVolume={(value) => void control('volume', { value })}
        onSeek={(seconds) => void control('seek', { value: seconds })}
      />

      {!mac && source !== 'local' && current ? (
        <p className={styles.note}>{t('spotify.controlsMacOnly')}</p>
      ) : null}

      <section className={styles.library}>
        {connected === false ? (
          <>
            {friendsToken ? (
              <SearchTab
                credentials={credentials}
                viaServer={friendsToken}
                onPlay={play}
                onQueue={queue}
                onError={onLibraryError}
              />
            ) : null}
            {libraryError ? <LibraryError message={libraryError} state={nowPlaying} /> : null}
            <ConnectCard state={nowPlaying} />
          </>
        ) : connected ? (
          <>
            <div className={styles.segmented} role="tablist">
              {(['search', 'playlists', 'liked', 'queue'] as const).map((id) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={tab === id}
                  className={tab === id ? styles.segmentActive : undefined}
                  onClick={() => {
                    setLibraryError(null)
                    setTab(id)
                  }}
                >
                  {t(`spotify.tab.${id}` as Parameters<TFunction>[0])}
                </button>
              ))}
            </div>
            {libraryError ? <LibraryError message={libraryError} state={nowPlaying} /> : null}
            {tab === 'search' ? (
              <SearchTab
                credentials={credentials}
                onPlay={play}
                onQueue={queue}
                onError={onLibraryError}
              />
            ) : null}
            {tab === 'playlists' ? (
              <PlaylistsTab
                credentials={credentials}
                onPlay={play}
                onQueue={queue}
                onError={onLibraryError}
              />
            ) : null}
            {tab === 'liked' ? (
              <LikedTab
                credentials={credentials}
                onPlay={play}
                onQueue={queue}
                onError={onLibraryError}
              />
            ) : null}
            {tab === 'queue' && inJam ? <JamQueueTab /> : null}
            {tab === 'queue' && !inJam ? (
              <QueueTab
                credentials={credentials}
                currentUri={current?.uri ?? null}
                onPlay={play}
                onError={onLibraryError}
              />
            ) : null}
          </>
        ) : null}
      </section>
    </div>
  )
}

/** Who is in the jam, with a way out. */
function JamBar() {
  const t = useT()
  const jam = useFriendsStore((s) => s.jam)
  const me = useFriendsStore((s) => s.me)
  const jamLeave = useFriendsStore((s) => s.jamLeave)
  if (!jam) return null
  const others = jam.members.filter((m) => m.login.toLowerCase() !== me?.login.toLowerCase())
  return (
    <div className={styles.along}>
      <Users size={13} aria-hidden="true" />
      <span>{t('jam.with', { logins: others.map((m) => `@${m.login}`).join(', ') || '…' })}</span>
      <button
        type="button"
        className={controls.iconBtnSm}
        onClick={jamLeave}
        title={t('jam.leave')}
        aria-label={t('jam.leave')}
      >
        <X size={13} />
      </button>
    </div>
  )
}

/** Friends who asked to listen along: join or decline. */
function JamInvites() {
  const t = useT()
  const invites = useFriendsStore((s) => s.jamInvites)
  const jamAccept = useFriendsStore((s) => s.jamAccept)
  const jamDecline = useFriendsStore((s) => s.jamDecline)
  if (invites.length === 0) return null
  return (
    <>
      {invites.map((user) => (
        <div key={user.login} className={styles.along}>
          <Users size={13} aria-hidden="true" />
          <span>{t('jam.invited', { login: user.login })}</span>
          <button
            type="button"
            className={`${controls.btn} ${controls.btnSm} ${controls.btnPrimary}`}
            onClick={() => jamAccept(user.login, currentForJam())}
          >
            {t('jam.join')}
          </button>
          <button
            type="button"
            className={controls.iconBtnSm}
            onClick={() => jamDecline(user.login)}
            title={t('jam.decline')}
            aria-label={t('jam.decline')}
          >
            <X size={13} />
          </button>
        </div>
      ))}
    </>
  )
}

/** The jam's shared queue: everyone adds, plays or removes songs. */
function JamQueueTab() {
  const t = useT()
  const jam = useFriendsStore((s) => s.jam)
  const offset = useFriendsStore((s) => s.jamClockOffset)
  const jamControl = useFriendsStore((s) => s.jamControl)
  if (!jam) return null
  return (
    <div className={styles.tabBody}>
      {jam.track ? (
        <>
          <h5 className={styles.groupTitle}>{t('jam.nowPlaying')}</h5>
          <div className={styles.row}>
            <span className={styles.rowMain}>
              <span className={styles.rowCover}>
                {jam.track.coverUrl ? (
                  <img src={jam.track.coverUrl} alt="" draggable={false} />
                ) : null}
              </span>
              <span className={styles.rowText}>
                <strong>{jam.track.name}</strong>
                <span>{jam.track.artist}</span>
              </span>
              <span className={styles.rowTime}>
                {duration(jamPosition(jam, offset))} / {duration(jam.track.durationMs)}
              </span>
            </span>
          </div>
        </>
      ) : (
        <p className={styles.jamHint}>{t('jam.emptyHint')}</p>
      )}
      {jam.waitingAutoplay ? <p className={styles.jamHint}>{t('jam.autoplayHint')}</p> : null}
      <h5 className={styles.groupTitle}>{t('spotify.upNext')}</h5>
      {jam.queue.map((item) => (
        <div key={item.id} className={styles.row}>
          <button
            type="button"
            className={styles.rowMain}
            onClick={() => jamControl('queue_play', { itemId: item.id })}
            title={t('spotify.playTrack', { name: item.name })}
          >
            <span className={styles.rowCover}>
              {item.coverUrl ? <img src={item.coverUrl} alt="" draggable={false} /> : null}
            </span>
            <span className={styles.rowText}>
              <strong>{item.name}</strong>
              <span>
                {item.artist} · {t('jam.addedBy', { login: item.addedBy })}
              </span>
            </span>
            <span className={styles.rowTime}>{duration(item.durationMs)}</span>
          </button>
          <button
            type="button"
            className={controls.iconBtnSm}
            onClick={() => jamControl('queue_remove', { itemId: item.id })}
            title={t('jam.removeFromQueue')}
            aria-label={t('jam.removeFromQueue')}
          >
            <X size={13} />
          </button>
        </div>
      ))}
      {jam.queue.length === 0 ? <p className={styles.muted}>{t('jam.queueEmpty')}</p> : null}
    </div>
  )
}

type PlayerProps = {
  current: ReturnType<typeof useNowPlaying>['current']
  controllable: boolean
  /** In a jam, shuffle and repeat do not apply: the jam's queue decides what plays next. */
  inJam: boolean
  onControl: (action: SpotifyLocalAction, options?: SpotifyLocalOptions) => void
  onVolume: (value: number) => void
  onSeek: (seconds: number) => void
}

function Player({ current, controllable, inJam, onControl, onVolume, onSeek }: PlayerProps) {
  const t = useT()
  const fetchedAt = useNowPlayingStore((s) => s.fetchedAt)
  const [now, setNow] = useState(() => Date.now())
  const [seeking, setSeeking] = useState<number | null>(null)
  const [volume, setVolume] = useState<number | null>(null)
  const volumeTimer = useRef<number | null>(null)

  useEffect(() => {
    if (!current?.playing) return
    const id = window.setInterval(() => setNow(Date.now()), 500)
    return () => window.clearInterval(id)
  }, [current?.playing])

  // The slider follows Spotify unless the person is dragging it.
  useEffect(() => {
    if (volumeTimer.current === null) setVolume(current?.volume ?? null)
  }, [current?.volume])

  if (!current) {
    return (
      <div className={styles.empty}>
        <Music size={22} aria-hidden="true" />
        <p>{t('spotify.nothingPlaying')}</p>
      </div>
    )
  }

  const progress = seeking ?? extrapolatedProgress(current, fetchedAt, now)
  const commitSeek = () => {
    if (seeking === null) return
    onSeek(Math.round(seeking / 1000))
    setSeeking(null)
  }

  return (
    <div className={styles.player}>
      <div className={styles.cover}>
        {current.cover_url ? (
          <img src={current.cover_url} alt="" draggable={false} />
        ) : (
          <Music size={40} aria-hidden="true" />
        )}
      </div>
      <div className={styles.meta}>
        <strong title={current.track}>{current.track}</strong>
        <span title={current.artist}>
          {current.artist}
          {current.album ? ` · ${current.album}` : ''}
        </span>
      </div>

      <div className={styles.progress}>
        <input
          type="range"
          min={0}
          max={Math.max(1, current.duration_ms)}
          step={1000}
          value={Math.min(progress, current.duration_ms || progress)}
          disabled={!controllable || !current.duration_ms}
          aria-label={t('spotify.position')}
          onChange={(event) => setSeeking(Number(event.target.value))}
          onPointerUp={commitSeek}
          onKeyUp={commitSeek}
        />
        <div className={styles.times}>
          <span>{duration(progress)}</span>
          <span>{duration(current.duration_ms)}</span>
        </div>
      </div>

      {controllable ? (
        <>
          <div className={styles.controls}>
            {inJam ? null : (
              <IconButton
                label={t('spotify.shuffle')}
                active={current.shuffle === true}
                onClick={() => onControl('shuffle', { value: current.shuffle ? 0 : 1 })}
              >
                <Shuffle size={15} />
              </IconButton>
            )}
            <IconButton label={t('widget.previous')} onClick={() => onControl('previous')}>
              <SkipBack size={17} />
            </IconButton>
            <button
              type="button"
              className={styles.playButton}
              onClick={() => onControl('playpause')}
              title={current.playing ? t('widget.pause') : t('widget.play')}
              aria-label={current.playing ? t('widget.pause') : t('widget.play')}
            >
              {current.playing ? <Pause size={18} /> : <Play size={18} />}
            </button>
            <IconButton label={t('widget.next')} onClick={() => onControl('next')}>
              <SkipForward size={17} />
            </IconButton>
            {inJam ? null : (
              <IconButton
                label={t('spotify.repeat')}
                active={current.repeat === true}
                onClick={() => onControl('repeat', { value: current.repeat ? 0 : 1 })}
              >
                <Repeat size={15} />
              </IconButton>
            )}
          </div>
          {volume !== null ? (
            <label className={styles.volume}>
              <Volume2 size={14} aria-hidden="true" />
              <input
                type="range"
                min={0}
                max={100}
                value={volume}
                aria-label={t('spotify.volume')}
                onChange={(event) => {
                  const value = Number(event.target.value)
                  setVolume(value)
                  if (volumeTimer.current !== null) window.clearTimeout(volumeTimer.current)
                  volumeTimer.current = window.setTimeout(() => {
                    volumeTimer.current = null
                    onVolume(value)
                  }, 150)
                }}
              />
            </label>
          ) : null}
        </>
      ) : null}
    </div>
  )
}

function IconButton({
  label,
  active,
  onClick,
  children,
}: {
  label: string
  active?: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      className={`${styles.control} ${active ? styles.controlActive : ''}`}
      onClick={onClick}
      title={label}
      aria-label={label}
      aria-pressed={active}
    >
      {children}
    </button>
  )
}

function ConnectCard({ state }: { state: ReturnType<typeof useNowPlaying> }) {
  const t = useT()
  const clientId = useProjectsStore((s) => s.preferences.spotifyClientId)
  const clientSecret = useProjectsStore((s) => s.preferences.spotifyClientSecret)
  const setPreferences = useProjectsStore((s) => s.setPreferences)
  return (
    <div className={styles.connect}>
      <strong>{t('spotify.connect.title')}</strong>
      <p>{t('spotify.connect.body')}</p>
      <button
        type="button"
        className={`${controls.btn} ${controls.btnPrimary}`}
        disabled={state.loading}
        onClick={() => void state.connect()}
      >
        {state.loading ? t('spotify.connect.waiting') : t('spotify.connect.button')}
      </button>
      {state.error ? <p className={styles.error}>{spotifyErrorText(t, state.error)}</p> : null}
      <details className={styles.ownApp} open={Boolean(clientId.trim()) || undefined}>
        <summary>{t('spotify.connect.ownApp')}</summary>
        <ol>
          <li>
            {t('spotify.connect.step1')}{' '}
            <button
              type="button"
              className={controls.btnLink}
              onClick={() => void openInBrowser(DASHBOARD_URL)}
            >
              developer.spotify.com/dashboard
            </button>
          </li>
          <li>
            {t('spotify.connect.step2')} <code>{REDIRECT_URI}</code>
          </li>
          <li>{t('spotify.connect.step3')}</li>
        </ol>
        <input
          className={controls.input}
          placeholder="Client ID"
          value={clientId}
          spellCheck={false}
          onChange={(event) => setPreferences({ spotifyClientId: event.target.value })}
        />
        <input
          className={controls.input}
          placeholder="Client Secret"
          type="password"
          value={clientSecret}
          spellCheck={false}
          onChange={(event) => setPreferences({ spotifyClientSecret: event.target.value })}
        />
      </details>
    </div>
  )
}

/** The error, with a way out when signing in again fixes it (missing scope or expired login). */
function LibraryError({
  message,
  state,
}: {
  message: string
  state: ReturnType<typeof useNowPlaying>
}) {
  const t = useT()
  const reconnect =
    message === t('spotify.error.spotify_forbidden') ||
    message === t('spotify.error.spotify_not_connected')
  return (
    <div className={styles.error}>
      <span>{message}</span>
      {reconnect ? (
        <button
          type="button"
          className={`${controls.btn} ${controls.btnSm}`}
          disabled={state.loading}
          onClick={() => void state.disconnect().then(() => state.connect())}
        >
          {t('spotify.reconnect')}
        </button>
      ) : null}
    </div>
  )
}

type LibraryProps = {
  credentials: SpotifyCredentials
  onPlay: (target: PlayTarget) => Promise<void>
  onQueue: (track: SpotifyTrack) => Promise<void>
  onError: (error: unknown) => void
}

function SearchTab({
  credentials,
  viaServer,
  onPlay,
  onQueue,
  onError,
}: LibraryProps & { viaServer?: string }) {
  const t = useT()
  const [query, setQuery] = useState('')
  const [tracks, setTracks] = useState<SpotifyTrack[]>([])
  const [playlists, setPlaylists] = useState<SpotifyPlaylist[]>([])
  const [loading, setLoading] = useState(false)
  const [offset, setOffset] = useState(0)
  const [openPlaylist, setOpenPlaylist] = useState<SpotifyPlaylist | null>(null)
  const search = useCallback(
    (text: string, from: number) =>
      viaServer
        ? searchSpotifyViaServer(viaServer, text, from)
        : spotifySearch(credentials, text, from),
    [credentials, viaServer],
  )

  useEffect(() => {
    const trimmed = query.trim()
    if (!trimmed) {
      setTracks([])
      setPlaylists([])
      return
    }
    let cancelled = false
    const id = window.setTimeout(() => {
      setLoading(true)
      search(trimmed, 0)
        .then((result) => {
          if (cancelled) return
          setTracks(result.tracks)
          setPlaylists(result.playlists)
          setOffset(0)
        })
        .catch((error) => {
          if (!cancelled) onError(error)
        })
        .finally(() => {
          if (!cancelled) setLoading(false)
        })
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      cancelled = true
      window.clearTimeout(id)
    }
  }, [search, onError, query])

  const more = async () => {
    const next = offset + 10
    setLoading(true)
    try {
      const result = await search(query.trim(), next)
      setTracks((previous) => [...previous, ...result.tracks])
      setOffset(next)
    } catch (error) {
      onError(error)
    } finally {
      setLoading(false)
    }
  }

  if (openPlaylist) {
    return (
      <PlaylistDetail
        playlist={openPlaylist}
        credentials={credentials}
        onBack={() => setOpenPlaylist(null)}
        onPlay={onPlay}
        onQueue={onQueue}
      />
    )
  }

  return (
    <div className={styles.tabBody}>
      <label className={styles.search}>
        <Search size={14} aria-hidden="true" />
        <input
          value={query}
          placeholder={t('spotify.searchPlaceholder')}
          aria-label={t('spotify.searchPlaceholder')}
          spellCheck={false}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      {tracks.length > 0 ? <h5 className={styles.groupTitle}>{t('spotify.songs')}</h5> : null}
      {tracks.map((track) => (
        <TrackRow
          key={track.uri}
          track={track}
          onPlay={() => onPlay({ uri: track.uri, track })}
          onQueue={() => onQueue(track)}
        />
      ))}
      {tracks.length >= 10 && tracks.length % 10 === 0 ? (
        <button
          type="button"
          className={`${controls.btn} ${controls.btnSm}`}
          disabled={loading}
          onClick={() => void more()}
        >
          {t('spotify.more')}
        </button>
      ) : null}
      {playlists.length > 0 ? (
        <h5 className={styles.groupTitle}>{t('spotify.tab.playlists')}</h5>
      ) : null}
      {playlists.map((playlist) => (
        <PlaylistRow
          key={playlist.id}
          playlist={playlist}
          onOpen={() => setOpenPlaylist(playlist)}
        />
      ))}
      {query.trim() && !loading && tracks.length === 0 && playlists.length === 0 ? (
        <p className={styles.muted}>{t('spotify.noResults')}</p>
      ) : null}
    </div>
  )
}

function usePaged<T>(
  load: (offset: number) => Promise<{ items: T[]; total: number }>,
  onError: (error: unknown) => void,
) {
  const [items, setItems] = useState<T[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState<unknown>(null)

  const fetchPage = useCallback(
    async (offset: number) => {
      setLoading(true)
      try {
        const page = await load(offset)
        setItems((previous) => (offset === 0 ? page.items : [...previous, ...page.items]))
        setTotal(page.total)
        setFailed(null)
      } catch (error) {
        setFailed(error)
        onError(error)
      } finally {
        setLoading(false)
      }
    },
    [load, onError],
  )

  useEffect(() => {
    void fetchPage(0)
  }, [fetchPage])

  return { items, total, loading, failed, more: () => void fetchPage(items.length) }
}

function PlaylistsTab({ credentials, onPlay, onQueue, onError }: LibraryProps) {
  const t = useT()
  const [open, setOpen] = useState<SpotifyPlaylist | null>(null)
  const load = useCallback((offset: number) => spotifyPlaylists(credentials, offset), [credentials])
  const { items, total, loading, more } = usePaged(load, onError)

  if (open) {
    return (
      <PlaylistDetail
        playlist={open}
        credentials={credentials}
        onBack={() => setOpen(null)}
        onPlay={onPlay}
        onQueue={onQueue}
      />
    )
  }
  return (
    <div className={styles.tabBody}>
      {items.map((playlist) => (
        <PlaylistRow key={playlist.id} playlist={playlist} onOpen={() => setOpen(playlist)} />
      ))}
      {!loading && items.length === 0 ? (
        <p className={styles.muted}>{t('spotify.noPlaylists')}</p>
      ) : null}
      {items.length < total ? (
        <button
          type="button"
          className={`${controls.btn} ${controls.btnSm}`}
          disabled={loading}
          onClick={more}
        >
          {t('spotify.more')}
        </button>
      ) : null}
    </div>
  )
}

function PlaylistDetail({
  playlist,
  credentials,
  onBack,
  onPlay,
  onQueue,
}: {
  playlist: SpotifyPlaylist
  credentials: SpotifyCredentials
  onBack: () => void
  onPlay: (target: PlayTarget) => Promise<void>
  onQueue: (track: SpotifyTrack) => Promise<void>
}) {
  const t = useT()
  const load = useCallback(
    (offset: number) => spotifyPlaylistTracks(credentials, playlist.id, offset),
    [credentials, playlist.id],
  )
  // Spotify does not list the songs of playlists the person does not own: say so, keep "play all".
  const quiet = useCallback(() => {}, [])
  const { items, total, loading, failed, more } = usePaged(load, quiet)
  const locked = failed !== null && /spotify_(forbidden|not_found)/.test(String(failed))

  return (
    <div className={styles.tabBody}>
      <div className={styles.detailHeader}>
        <button
          type="button"
          className={controls.iconBtnSm}
          onClick={onBack}
          title={t('common.back')}
          aria-label={t('common.back')}
        >
          <ArrowLeft size={14} />
        </button>
        <div className={styles.rowCover}>
          {playlist.cover_url ? <img src={playlist.cover_url} alt="" draggable={false} /> : null}
        </div>
        <span className={styles.rowText}>
          <strong>{playlist.name}</strong>
          <span>{t('spotify.playlistMeta', { owner: playlist.owner, count: playlist.total })}</span>
        </span>
        <button
          type="button"
          className={`${controls.btn} ${controls.btnSm}`}
          onClick={() => void onPlay({ context: playlist.uri })}
        >
          <Play size={12} /> {t('spotify.playAll')}
        </button>
      </div>
      {locked ? <p className={styles.muted}>{t('spotify.playlistLocked')}</p> : null}
      {failed !== null && !locked ? (
        <p className={styles.error}>{spotifyErrorText(t, failed)}</p>
      ) : null}
      {items.map((track, index) => (
        <TrackRow
          key={`${track.uri}-${index}`}
          track={track}
          onPlay={() => onPlay({ uri: track.uri, context: playlist.uri, track })}
          onQueue={() => onQueue(track)}
        />
      ))}
      {items.length < total && !failed ? (
        <button
          type="button"
          className={`${controls.btn} ${controls.btnSm}`}
          disabled={loading}
          onClick={more}
        >
          {t('spotify.more')}
        </button>
      ) : null}
    </div>
  )
}

function LikedTab({ credentials, onPlay, onQueue, onError }: LibraryProps) {
  const t = useT()
  const load = useCallback(
    (offset: number) => spotifySavedTracks(credentials, offset),
    [credentials],
  )
  const { items, total, loading, more } = usePaged(load, onError)
  return (
    <div className={styles.tabBody}>
      {items.map((track) => (
        <TrackRow
          key={track.uri}
          track={track}
          onPlay={() => onPlay({ uri: track.uri, track })}
          onQueue={() => onQueue(track)}
        />
      ))}
      {!loading && items.length === 0 ? (
        <p className={styles.muted}>{t('spotify.noLiked')}</p>
      ) : null}
      {items.length < total ? (
        <button
          type="button"
          className={`${controls.btn} ${controls.btnSm}`}
          disabled={loading}
          onClick={more}
        >
          {t('spotify.more')}
        </button>
      ) : null}
    </div>
  )
}

function QueueTab({
  credentials,
  currentUri,
  onPlay,
  onError,
}: {
  credentials: SpotifyCredentials
  currentUri: string | null
  onPlay: (target: PlayTarget) => Promise<void>
  onError: (error: unknown) => void
}) {
  const t = useT()
  const [items, setItems] = useState<SpotifyTrack[]>([])
  const [loading, setLoading] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setItems(await spotifyQueue(credentials))
    } catch (error) {
      onError(error)
    } finally {
      setLoading(false)
    }
  }, [credentials, onError])

  // Reload when the track changes: the queue moved on.
  useEffect(() => {
    void load()
  }, [load, currentUri])

  return (
    <div className={styles.tabBody}>
      <div className={styles.queueHeader}>
        <h5 className={styles.groupTitle}>{t('spotify.upNext')}</h5>
        <button
          type="button"
          className={controls.iconBtnSm}
          onClick={() => void load()}
          disabled={loading}
          title={t('spotify.refresh')}
          aria-label={t('spotify.refresh')}
        >
          <RefreshCw size={13} />
        </button>
      </div>
      {items.map((track, index) => (
        <TrackRow
          key={`${track.uri}-${index}`}
          track={track}
          onPlay={() => onPlay({ uri: track.uri, track })}
        />
      ))}
      {!loading && items.length === 0 ? (
        <p className={styles.muted}>{t('spotify.queueEmpty')}</p>
      ) : null}
    </div>
  )
}

function TrackRow({
  track,
  onPlay,
  onQueue,
}: {
  track: SpotifyTrack
  onPlay: () => void
  onQueue?: () => void
}) {
  const t = useT()
  return (
    <div className={styles.row}>
      <button
        type="button"
        className={styles.rowMain}
        onClick={onPlay}
        title={t('spotify.playTrack', { name: track.name })}
      >
        <span className={styles.rowCover}>
          {track.cover_url ? <img src={track.cover_url} alt="" draggable={false} /> : null}
        </span>
        <span className={styles.rowText}>
          <strong>{track.name}</strong>
          <span>{track.artist}</span>
        </span>
        <span className={styles.rowTime}>{duration(track.duration_ms)}</span>
      </button>
      {onQueue ? (
        <button
          type="button"
          className={controls.iconBtnSm}
          onClick={onQueue}
          title={t('spotify.addToQueue')}
          aria-label={t('spotify.addToQueue')}
        >
          <ListPlus size={14} />
        </button>
      ) : null}
    </div>
  )
}

function PlaylistRow({ playlist, onOpen }: { playlist: SpotifyPlaylist; onOpen: () => void }) {
  const t = useT()
  return (
    <div className={styles.row}>
      <button type="button" className={styles.rowMain} onClick={onOpen}>
        <span className={styles.rowCover}>
          {playlist.cover_url ? <img src={playlist.cover_url} alt="" draggable={false} /> : null}
        </span>
        <span className={styles.rowText}>
          <strong>{playlist.name}</strong>
          <span>{t('spotify.playlistMeta', { owner: playlist.owner, count: playlist.total })}</span>
        </span>
      </button>
    </div>
  )
}
