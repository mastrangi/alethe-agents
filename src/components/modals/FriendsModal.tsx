import {
  BookOpen,
  Check,
  Copy,
  Download,
  FileText,
  LogOut,
  Mic,
  Music,
  Paperclip,
  Send,
  Settings2,
  Shuffle,
  Square,
  Trophy,
  UserMinus,
  UserPlus,
  Users,
  X,
} from 'lucide-react'
import {
  type ClipboardEvent,
  type FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

import { saveFile } from '../../lib/dialog'
import { chatFileUrl } from '../../lib/friends/api'
import type { ChatFile, Friend, FriendUser, Presence } from '../../lib/friends/types'
import { getLocale, intlLocale, type TFunction, useT } from '../../lib/i18n'
import { isMacOS } from '../../lib/platform'
import { currentForJam } from '../../lib/spotify/jamControls'
import { openInBrowser, saveFriendFile, writeClipboardText } from '../../lib/tauri'
import { compareToBooks } from '../../lib/tokenBooks'
import { type ChatThread, useFriendsStore } from '../../stores/friendsStore'
import { useProjectsStore } from '../../stores/projectsStore'
import { useUiStore } from '../../stores/uiStore'
import controls from './controls.module.css'
import styles from './FriendsModal.module.css'
import { Modal } from './Modal'

type View =
  { kind: 'friend'; login: string } | { kind: 'sharing' } | { kind: 'ranking' } | { kind: 'none' }

const EMPTY_THREAD: ChatThread = { messages: [], hasMore: false, loaded: false, pending: [] }

function compact(value: number): string {
  return new Intl.NumberFormat(intlLocale(getLocale()), {
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(value)
}

function usd(value: number): string {
  return new Intl.NumberFormat(intlLocale(getLocale()), {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 2,
  }).format(value)
}

/** How many comparisons show at once. */
const BOOKS_SHOWN = 3

/**
 * "≈ 50× the whole Harry Potter series · ≈ 4× Wikipedia..." — three comparisons spread over every
 * book that fits, and a button that turns to other ones.
 */
function BookLine({ tokens }: { tokens: number }) {
  const t = useT()
  const [turn, setTurn] = useState(0)
  const all = compareToBooks(tokens)
  if (all.length === 0) return null
  const format = new Intl.NumberFormat(intlLocale(getLocale()), { maximumFractionDigits: 1 })
  const count = Math.min(BOOKS_SHOWN, all.length)
  // Spread over the list (a big book, a middle one, a small one), shifted by one on each turn.
  const picks = [
    ...new Set(
      Array.from(
        { length: count },
        (_, i) => (Math.floor((i * all.length) / count) + turn) % all.length,
      ),
    ),
  ].map((index) => all[index])
  return (
    <div className={styles.bookLine}>
      <BookOpen size={13} />
      <ul>
        {picks.map((comparison) => {
          const book = t(`friends.book.${comparison.book}` as Parameters<TFunction>[0])
          return (
            <li key={comparison.book}>
              {comparison.times < 1
                ? t('friends.bookFraction', {
                    pct: Math.max(1, Math.round(comparison.times * 100)),
                    book,
                  })
                : t('friends.bookTimes', {
                    times:
                      comparison.times < 10
                        ? format.format(comparison.times)
                        : Math.round(comparison.times),
                    book,
                  })}
            </li>
          )
        })}
      </ul>
      {all.length > count ? (
        <button
          type="button"
          className={controls.iconBtnSm}
          onClick={() => setTurn((value) => value + 1)}
          title={t('friends.bookMore')}
          aria-label={t('friends.bookMore')}
        >
          <Shuffle size={13} />
        </button>
      ) : null}
    </div>
  )
}

/** "5 minutes ago", "in 2 hours"... */
function relative(at: number): string {
  const diff = at - Date.now()
  const abs = Math.abs(diff)
  const rtf = new Intl.RelativeTimeFormat(intlLocale(getLocale()), { numeric: 'auto' })
  if (abs < 3_600_000) return rtf.format(Math.round(diff / 60_000), 'minute')
  if (abs < 86_400_000) return rtf.format(Math.round(diff / 3_600_000), 'hour')
  return rtf.format(Math.round(diff / 86_400_000), 'day')
}

function bytes(size: number): string {
  const units = ['B', 'KB', 'MB', 'GB']
  let value = size
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${new Intl.NumberFormat(intlLocale(getLocale()), {
    maximumFractionDigits: unit === 0 ? 0 : 1,
  }).format(value)} ${units[unit]}`
}

/** The status line a friend wrote, while it has not expired. */
function activeStatus(presence: Presence | null | undefined, now = Date.now()): string | null {
  if (!presence?.statusText) return null
  if (presence.statusUntil && presence.statusUntil <= now) return null
  return presence.statusText
}

/** "Track · Artist" while a friend is online and playing something they chose to share. */
function listeningLine(friend: Friend): string | null {
  const listening = friend.online ? friend.presence?.listening : undefined
  if (!listening?.track) return null
  return listening.artist ? `${listening.track} · ${listening.artist}` : listening.track
}

/** "Listen along": asks the friend for a jam, joins theirs, or shows the jam you share. */
function JamButton({ friend }: { friend: Friend }) {
  const t = useT()
  const login = friend.login.toLowerCase()
  const inJamWith = useFriendsStore(
    (s) => s.jam?.members.some((m) => m.login.toLowerCase() === login) ?? false,
  )
  const invited = useFriendsStore((s) => s.jamInvites.some((u) => u.login.toLowerCase() === login))
  const sent = useFriendsStore((s) => s.jamSent.some((l) => l.toLowerCase() === login))
  const jamInvite = useFriendsStore((s) => s.jamInvite)
  const jamAccept = useFriendsStore((s) => s.jamAccept)
  const jamLeave = useFriendsStore((s) => s.jamLeave)
  if (!isMacOS() || !friend.online) return null
  const cls = `${controls.btn} ${controls.btnSm}`
  if (inJamWith) {
    return (
      <button type="button" className={cls} onClick={jamLeave}>
        {t('jam.leave')}
      </button>
    )
  }
  if (invited) {
    return (
      <button
        type="button"
        className={`${cls} ${controls.btnPrimary}`}
        onClick={() => jamAccept(friend.login, currentForJam())}
      >
        {t('jam.join')}
      </button>
    )
  }
  return (
    <button
      type="button"
      className={cls}
      disabled={sent}
      onClick={() => jamInvite(friend.login, currentForJam())}
      title={t('jam.inviteHint')}
    >
      {sent
        ? t('jam.sent')
        : friend.presence?.listening?.track
          ? t('spotify.listenAlong')
          : t('jam.inviteToJam')}
    </button>
  )
}

function time(at: number): string {
  return new Intl.DateTimeFormat(intlLocale(getLocale()), {
    hour: '2-digit',
    minute: '2-digit',
  }).format(at)
}

function lastSeen(t: TFunction, friend: Friend): string {
  if (friend.online) {
    return friend.presence?.status === 'working' ? t('friends.working') : t('friends.online')
  }
  if (!friend.lastSeen) return t('friends.offline')
  return t('friends.lastSeen', { when: relative(friend.lastSeen) })
}

function Avatar({ user, size = 28 }: { user: FriendUser; size?: number }) {
  return user.avatarUrl ? (
    <img
      className={styles.avatar}
      src={`${user.avatarUrl}${user.avatarUrl.includes('?') ? '&' : '?'}s=${size * 2}`}
      width={size}
      height={size}
      alt=""
    />
  ) : (
    <span className={styles.avatarFallback} style={{ width: size, height: size }}>
      {user.login.slice(0, 1).toUpperCase()}
    </span>
  )
}

export function FriendsModal() {
  const t = useT()
  const open = useUiStore((s) => s.openModal === 'friends')
  const closeModal = useUiStore((s) => s.closeModal)
  const session = useFriendsStore((s) => s.session)
  const signIn = useFriendsStore((s) => s.signIn)
  const error = useFriendsStore((s) => s.error)
  const setActiveChat = useFriendsStore((s) => s.setActiveChat)

  useEffect(() => {
    if (!open) setActiveChat(null)
  }, [open, setActiveChat])

  return (
    <Modal open={open} onClose={closeModal} title={t('friends.title')} width={880}>
      {error ? <ErrorBanner code={error} /> : null}
      {session ? <SignedIn /> : signIn ? <SignInCode /> : <SignedOut />}
    </Modal>
  )
}

function ErrorBanner({ code }: { code: string }) {
  const t = useT()
  const clearError = useFriendsStore((s) => s.clearError)
  const known = [
    'serverUnavailable',
    'signInDenied',
    'signInExpired',
    'sessionExpired',
    'not_found',
    'bad_login',
    'self',
    'offline',
    'not_friends',
    'too_long',
    'rate_limited',
    'too_many',
    'fileTooLarge',
    'quotaFull',
    'uploadFailed',
    'downloadFailed',
    'bad_file',
    'micUnavailable',
  ]
  const message = known.includes(code)
    ? t(`friends.error.${code}` as Parameters<TFunction>[0])
    : t('friends.error.generic')
  return (
    <div className={styles.error} role="alert">
      <span>{message}</span>
      <button
        type="button"
        className={controls.iconBtnSm}
        onClick={clearError}
        aria-label={t('common.close')}
      >
        <X size={13} />
      </button>
    </div>
  )
}

function SignedOut() {
  const t = useT()
  const startSignIn = useFriendsStore((s) => s.startSignIn)
  return (
    <div className={styles.center}>
      <Users size={28} className={styles.centerIcon} />
      <h3 className={styles.centerTitle}>{t('friends.signedOutTitle')}</h3>
      <p className={styles.centerText}>{t('friends.signedOutBody')}</p>
      <ul className={styles.privacyList}>
        <li>{t('friends.privacyShared')}</li>
        <li>{t('friends.privacyNever')}</li>
      </ul>
      <button
        type="button"
        className={`${controls.btn} ${controls.btnPrimary}`}
        onClick={() => void startSignIn()}
      >
        {t('friends.signInGithub')}
      </button>
    </div>
  )
}

function SignInCode() {
  const t = useT()
  const signIn = useFriendsStore((s) => s.signIn)
  const cancelSignIn = useFriendsStore((s) => s.cancelSignIn)
  const [copied, setCopied] = useState(false)
  if (!signIn) return null
  return (
    <div className={styles.center}>
      <h3 className={styles.centerTitle}>{t('friends.codeTitle')}</h3>
      <p className={styles.centerText}>{t('friends.codeBody')}</p>
      <div className={styles.code}>{signIn.userCode}</div>
      <div className={styles.row}>
        <button
          type="button"
          className={controls.btn}
          onClick={() => {
            void writeClipboardText(signIn.userCode).then(() => setCopied(true))
          }}
        >
          {copied ? <Check size={13} /> : <Copy size={13} />} {t('friends.copyCode')}
        </button>
        <button
          type="button"
          className={controls.btnLink}
          onClick={() => void openInBrowser(signIn.verificationUri).catch(() => undefined)}
        >
          {signIn.verificationUri}
        </button>
      </div>
      <p className={styles.muted}>{t('friends.codeWaiting')}</p>
      <button type="button" className={controls.btnLink} onClick={cancelSignIn}>
        {t('common.cancel')}
      </button>
    </div>
  )
}

function SignedIn() {
  const t = useT()
  const me = useFriendsStore((s) => s.me)
  const connection = useFriendsStore((s) => s.connection)
  const friendsMap = useFriendsStore((s) => s.friends)
  const incoming = useFriendsStore((s) => s.incoming)
  const outgoing = useFriendsStore((s) => s.outgoing)
  const unread = useFriendsStore((s) => s.unread)
  const signOut = useFriendsStore((s) => s.signOut)
  const sendRequest = useFriendsStore((s) => s.sendRequest)
  const respond = useFriendsStore((s) => s.respond)
  const removeFriend = useFriendsStore((s) => s.removeFriend)
  const setActiveChat = useFriendsStore((s) => s.setActiveChat)
  const [view, setView] = useState<View>({ kind: 'none' })
  const [draft, setDraft] = useState('')

  const friends = useMemo(
    () =>
      Object.values(friendsMap).sort(
        (a, b) => Number(b.online) - Number(a.online) || a.login.localeCompare(b.login),
      ),
    [friendsMap],
  )

  const select = (next: View) => {
    setView(next)
    setActiveChat(next.kind === 'friend' ? next.login : null)
  }

  const add = (event: FormEvent) => {
    event.preventDefault()
    if (!draft.trim()) return
    sendRequest(draft)
    setDraft('')
  }

  const selected = view.kind === 'friend' ? friendsMap[view.login.toLowerCase()] : undefined

  return (
    <div className={styles.layout}>
      <aside className={styles.side}>
        <div className={styles.me}>
          {me ? <Avatar user={me} size={26} /> : null}
          <button
            type="button"
            className={styles.meName}
            onClick={() => select({ kind: 'none' })}
            title={t('friends.youTitle')}
          >
            <strong>{me?.name || me?.login}</strong>
            <span className={styles.connection} data-state={connection}>
              {t(`friends.connection.${connection}` as Parameters<TFunction>[0])}
            </span>
          </button>
          <button
            type="button"
            className={controls.iconBtnSm}
            onClick={() => select({ kind: 'sharing' })}
            title={t('friends.sharingTitle')}
            aria-label={t('friends.sharingTitle')}
          >
            <Settings2 size={14} />
          </button>
          <button
            type="button"
            className={controls.iconBtnSm}
            onClick={() => void signOut()}
            title={t('friends.signOut')}
            aria-label={t('friends.signOut')}
          >
            <LogOut size={14} />
          </button>
        </div>

        <form className={styles.addRow} onSubmit={add}>
          <input
            className={controls.input}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={t('friends.addPlaceholder')}
            spellCheck={false}
            maxLength={40}
          />
          <button
            type="submit"
            className={controls.iconBtnSm}
            title={t('friends.add')}
            aria-label={t('friends.add')}
          >
            <UserPlus size={14} />
          </button>
        </form>

        <button
          type="button"
          className={`${styles.friend} ${view.kind === 'ranking' ? styles.friendActive : ''}`}
          onClick={() => select({ kind: 'ranking' })}
        >
          <span className={styles.rankIcon}>
            <Trophy size={15} />
          </span>
          <span className={styles.friendText}>
            <strong>{t('friends.ranking.title')}</strong>
            <span>{t('friends.ranking.subtitle')}</span>
          </span>
        </button>

        {incoming.length > 0 ? (
          <section className={styles.group}>
            <h4 className={styles.groupTitle}>{t('friends.incoming')}</h4>
            {incoming.map((user) => (
              <div key={user.login} className={styles.request}>
                <Avatar user={user} size={22} />
                <span className={styles.requestName}>{user.login}</span>
                <button
                  type="button"
                  className={controls.iconBtnSm}
                  onClick={() => respond(user.login, true)}
                  title={t('friends.accept')}
                  aria-label={t('friends.accept')}
                >
                  <Check size={14} />
                </button>
                <button
                  type="button"
                  className={controls.iconBtnSm}
                  onClick={() => respond(user.login, false)}
                  title={t('friends.decline')}
                  aria-label={t('friends.decline')}
                >
                  <X size={14} />
                </button>
              </div>
            ))}
          </section>
        ) : null}

        {outgoing.length > 0 ? (
          <section className={styles.group}>
            <h4 className={styles.groupTitle}>{t('friends.outgoing')}</h4>
            {outgoing.map((user) => (
              <div key={user.login} className={styles.request}>
                <Avatar user={user} size={22} />
                <span className={styles.requestName}>{user.login}</span>
                <button
                  type="button"
                  className={controls.iconBtnSm}
                  onClick={() => removeFriend(user.login)}
                  title={t('friends.cancelRequest')}
                  aria-label={t('friends.cancelRequest')}
                >
                  <X size={14} />
                </button>
              </div>
            ))}
          </section>
        ) : null}

        <section className={styles.group}>
          <h4 className={styles.groupTitle}>{t('friends.list', { count: friends.length })}</h4>
          {friends.length === 0 ? <p className={styles.muted}>{t('friends.empty')}</p> : null}
          {friends.map((friend) => {
            const active =
              view.kind === 'friend' && view.login.toLowerCase() === friend.login.toLowerCase()
            const count = unread[friend.login.toLowerCase()] ?? 0
            const status = friend.online ? activeStatus(friend.presence) : null
            const listening = status ? null : listeningLine(friend)
            return (
              <button
                key={friend.login}
                type="button"
                className={`${styles.friend} ${active ? styles.friendActive : ''}`}
                onClick={() => select({ kind: 'friend', login: friend.login })}
              >
                <span className={styles.avatarWrap}>
                  <Avatar user={friend} />
                  <span
                    className={styles.dot}
                    data-state={friend.online ? (friend.presence?.status ?? 'online') : 'offline'}
                  />
                </span>
                <span className={styles.friendText}>
                  <strong>{friend.name || friend.login}</strong>
                  {listening ? (
                    <span className={styles.listening} title={t('friends.listening')}>
                      <Music size={10} aria-hidden="true" />
                      {listening}
                    </span>
                  ) : (
                    <span>{status ?? lastSeen(t, friend)}</span>
                  )}
                </span>
                {count > 0 ? <span className={styles.badge}>{count}</span> : null}
              </button>
            )
          })}
        </section>
      </aside>

      <section className={styles.main}>
        {view.kind === 'sharing' ? (
          <SharingSettings />
        ) : view.kind === 'ranking' ? (
          <Ranking onPick={(login) => select({ kind: 'friend', login })} />
        ) : selected ? (
          <FriendDetail
            friend={selected}
            onRemove={() => {
              removeFriend(selected.login)
              select({ kind: 'none' })
            }}
          />
        ) : (
          <MyOverview onOpenSharing={() => select({ kind: 'sharing' })} />
        )}
      </section>
    </div>
  )
}

function TokenStats({ tokens }: { tokens: NonNullable<Presence['tokens']> }) {
  const t = useT()
  return (
    <>
      <div className={styles.stats}>
        <div className={styles.stat}>
          <span>{t('friends.tokensTotal')}</span>
          <strong>{compact(tokens.total)}</strong>
          <em>{usd(tokens.costUsd)}</em>
        </div>
        {typeof tokens.week === 'number' ? (
          <div className={styles.stat}>
            <span>{t('friends.tokensWeek')}</span>
            <strong>{compact(tokens.week)}</strong>
            <em>{t('friends.tokensTodayShort', { n: compact(tokens.today) })}</em>
          </div>
        ) : (
          <div className={styles.stat}>
            <span>{t('friends.tokensToday')}</span>
            <strong>{compact(tokens.today)}</strong>
            <em>{usd(tokens.todayCostUsd)}</em>
          </div>
        )}
        <div className={styles.stat}>
          <span>{t('friends.tokensByAgent')}</span>
          <span className={styles.byAgent}>
            {tokens.byAgent.slice(0, 3).map((row) => (
              <span key={row.agent}>
                {row.agent} <strong>{compact(row.total)}</strong>
              </span>
            ))}
          </span>
        </div>
      </div>
      <BookLine tokens={tokens.total} />
    </>
  )
}

function FriendDetail({ friend, onRemove }: { friend: Friend; onRemove: () => void }) {
  const t = useT()
  // Offline, the server still has what they showed right before leaving (memory only).
  const shown = friend.online ? friend.presence : (friend.lastPresence ?? null)
  const status = friend.online ? activeStatus(friend.presence) : null
  const [confirmRemove, setConfirmRemove] = useState(false)
  return (
    <div className={styles.detail}>
      <header className={styles.detailHeader}>
        <Avatar user={friend} size={34} />
        <span className={styles.detailName}>
          <strong>{friend.name || friend.login}</strong>
          <span>
            @{friend.login} · {lastSeen(t, friend)}
          </span>
        </span>
        {confirmRemove ? (
          <span className={styles.row}>
            <button
              type="button"
              className={`${controls.btn} ${controls.btnSm}`}
              onClick={onRemove}
            >
              {t('friends.removeConfirm')}
            </button>
            <button
              type="button"
              className={controls.iconBtnSm}
              onClick={() => setConfirmRemove(false)}
              aria-label={t('common.cancel')}
            >
              <X size={14} />
            </button>
          </span>
        ) : (
          <button
            type="button"
            className={controls.iconBtnSm}
            onClick={() => setConfirmRemove(true)}
            title={t('friends.remove')}
            aria-label={t('friends.remove')}
          >
            <UserMinus size={14} />
          </button>
        )}
      </header>

      {status ? <p className={styles.statusLine}>{status}</p> : null}
      {listeningLine(friend) ? (
        <div className={styles.listeningLine}>
          <Music size={12} aria-hidden="true" />
          <span>{t('friends.listening')}</span>
          <strong>{listeningLine(friend)}</strong>
          <JamButton friend={friend} />
        </div>
      ) : null}
      {!friend.online && friend.lastPresence ? (
        <p className={styles.muted}>
          {t('friends.lastState', { when: relative(friend.lastPresence.at) })}
        </p>
      ) : null}

      {shown?.tokens ? (
        <TokenStats tokens={shown.tokens} />
      ) : (
        <p className={styles.muted}>
          {shown ? t('friends.tokensHidden') : t('friends.offlineNoData')}
        </p>
      )}

      {shown?.projects && shown.projects.length > 0 ? (
        <div className={styles.projects} data-stale={friend.online ? undefined : true}>
          {shown.projects.map((project) => (
            <div key={project.name} className={styles.project}>
              <strong>{project.name}</strong>
              {project.agents.length === 0 ? (
                <span className={styles.muted}>{t('friends.noAgents')}</span>
              ) : (
                <span className={styles.agents}>
                  {project.agents.map((agent, index) => (
                    <span key={index} className={styles.agent} data-state={agent.status}>
                      {agent.agent}
                    </span>
                  ))}
                </span>
              )}
            </div>
          ))}
        </div>
      ) : shown ? (
        <p className={styles.muted}>{t('friends.noProjectsShared', { login: friend.login })}</p>
      ) : null}

      <Chat login={friend.login} />
    </div>
  )
}

const MAX_RECORDING_MS = 5 * 60_000

function audioFileName(mime: string): string {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '')
  return `audio-${stamp}.${mime.includes('mp4') ? 'm4a' : mime.includes('ogg') ? 'ogg' : 'webm'}`
}

/** Records a voice message with the webview's microphone. */
function useVoiceRecorder(onDone: (blob: Blob) => void) {
  const [recording, setRecording] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const recorder = useRef<MediaRecorder | null>(null)
  const cancelled = useRef(false)
  const doneRef = useRef(onDone)
  doneRef.current = onDone

  const stop = useCallback((cancel = false) => {
    cancelled.current = cancel
    if (recorder.current?.state === 'recording') recorder.current.stop()
    recorder.current = null
  }, [])

  const start = useCallback(async () => {
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch {
      useFriendsStore.setState({ error: 'micUnavailable' })
      return
    }
    const mime =
      ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'].find((type) =>
        MediaRecorder.isTypeSupported(type),
      ) ?? ''
    const media = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined)
    const chunks: Blob[] = []
    const startedAt = Date.now()
    const tick = window.setInterval(() => {
      const ms = Date.now() - startedAt
      setElapsed(ms)
      if (ms >= MAX_RECORDING_MS) stop()
    }, 250)
    cancelled.current = false
    media.ondataavailable = (event) => {
      if (event.data.size > 0) chunks.push(event.data)
    }
    media.onstop = () => {
      window.clearInterval(tick)
      stream.getTracks().forEach((track) => track.stop())
      setRecording(false)
      setElapsed(0)
      if (!cancelled.current && chunks.length > 0) {
        doneRef.current(new Blob(chunks, { type: media.mimeType || mime || 'audio/webm' }))
      }
    }
    media.start()
    recorder.current = media
    setRecording(true)
  }, [stop])

  useEffect(() => () => stop(true), [stop])
  return { recording, elapsed, start, stop }
}

function Chat({ login }: { login: string }) {
  const t = useT()
  const me = useFriendsStore((s) => s.me)
  const thread = useFriendsStore((s) => s.chats[login.toLowerCase()] ?? EMPTY_THREAD)
  const sendChat = useFriendsStore((s) => s.sendChat)
  const sendFiles = useFriendsStore((s) => s.sendFiles)
  const loadHistory = useFriendsStore((s) => s.loadHistory)
  const [text, setText] = useState('')
  const endRef = useRef<HTMLDivElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const voice = useVoiceRecorder((blob) => {
    void sendFiles(login, [{ blob, name: audioFileName(blob.type) }])
  })

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' })
  }, [thread.messages.length, thread.pending.length])

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!text.trim()) return
    sendChat(login, text)
    setText('')
  }

  const sendPicked = (files: File[]) => {
    if (files.length === 0) return
    void sendFiles(
      login,
      files.map((file) => ({ blob: file, name: file.name || 'file' })),
    )
  }

  const paste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...event.clipboardData.files]
    if (files.length === 0) return
    event.preventDefault()
    sendPicked(
      files.map((file) =>
        file.name && file.name !== 'image.png'
          ? file
          : new File([file], `image-${Date.now()}.${file.type.split('/')[1] || 'png'}`, {
              type: file.type,
            }),
      ),
    )
  }

  const seconds = Math.floor(voice.elapsed / 1000)

  return (
    <div className={styles.chat}>
      <div className={styles.messages}>
        {thread.loaded && thread.hasMore ? (
          <button
            type="button"
            className={controls.btnLink}
            onClick={() => loadHistory(login, true)}
          >
            {t('friends.olderMessages')}
          </button>
        ) : null}
        {thread.loaded && thread.messages.length === 0 && thread.pending.length === 0 ? (
          <p className={styles.muted}>{t('friends.chatEmpty')}</p>
        ) : null}
        {thread.messages.map((message) => {
          const mine = me ? message.from.toLowerCase() === me.login.toLowerCase() : false
          return (
            <div key={message.id} className={`${styles.message} ${mine ? styles.mine : ''}`}>
              {message.file ? <Attachment file={message.file} /> : null}
              {message.text ? <span className={styles.bubble}>{message.text}</span> : null}
              <span className={styles.time}>{time(message.createdAt)}</span>
            </div>
          )
        })}
        {thread.pending.map((pending) => (
          <div
            key={pending.clientId}
            className={`${styles.message} ${styles.mine} ${styles.sending}`}
          >
            <span className={styles.bubble}>
              {pending.fileName ? t('friends.uploading', { name: pending.fileName }) : pending.text}
            </span>
          </div>
        ))}
        <div ref={endRef} />
      </div>
      <form className={styles.composer} onSubmit={submit}>
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            sendPicked([...(event.target.files ?? [])])
            event.target.value = ''
          }}
        />
        {voice.recording ? (
          <>
            <span className={styles.recording}>
              <span className={styles.recordingDot} />
              {t('friends.recording', {
                time: `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`,
              })}
            </span>
            <button
              type="button"
              className={controls.iconBtnSm}
              onClick={() => voice.stop(true)}
              title={t('common.cancel')}
              aria-label={t('common.cancel')}
            >
              <X size={14} />
            </button>
            <button
              type="button"
              className={`${controls.btn} ${controls.btnPrimary} ${controls.btnSm}`}
              onClick={() => voice.stop()}
              title={t('friends.sendAudio')}
              aria-label={t('friends.sendAudio')}
            >
              <Square size={12} />
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className={controls.iconBtnSm}
              onClick={() => fileInput.current?.click()}
              title={t('friends.attach')}
              aria-label={t('friends.attach')}
            >
              <Paperclip size={14} />
            </button>
            <textarea
              className={controls.input}
              value={text}
              rows={1}
              maxLength={4000}
              placeholder={t('friends.messagePlaceholder')}
              onChange={(event) => setText(event.target.value)}
              onPaste={paste}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  submit(event)
                }
              }}
            />
            {text.trim() ? (
              <button
                type="submit"
                className={`${controls.btn} ${controls.btnPrimary} ${controls.btnSm}`}
                aria-label={t('friends.send')}
              >
                <Send size={13} />
              </button>
            ) : (
              <button
                type="button"
                className={controls.iconBtnSm}
                onClick={() => void voice.start()}
                title={t('friends.recordAudio')}
                aria-label={t('friends.recordAudio')}
              >
                <Mic size={14} />
              </button>
            )}
          </>
        )}
      </form>
    </div>
  )
}

/** One attachment in the chat: images, audio and video play inline; anything else downloads. */
function Attachment({ file }: { file: ChatFile }) {
  const t = useT()
  const token = useFriendsStore((s) => s.session?.token)
  const kind = file.mime.startsWith('image/')
    ? 'image'
    : file.mime.startsWith('audio/')
      ? 'audio'
      : file.mime.startsWith('video/')
        ? 'video'
        : 'file'
  const [url, setUrl] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [zoom, setZoom] = useState(false)

  useEffect(() => {
    if (kind === 'file' || !token) return
    let live = true
    chatFileUrl(token, file.id).then(
      (value) => {
        if (live) setUrl(value)
      },
      () => {
        if (live) setFailed(true)
      },
    )
    return () => {
      live = false
    }
  }, [file.id, kind, token])

  const save = async () => {
    if (!token) return
    const path = await saveFile({ title: t('friends.saveFile'), defaultPath: file.name })
    if (!path) return
    try {
      await saveFriendFile(file.id, token, path)
    } catch {
      useFriendsStore.setState({ error: 'downloadFailed' })
    }
  }

  const saveButton = (
    <button
      type="button"
      className={controls.iconBtnSm}
      onClick={() => void save()}
      title={t('friends.saveFile')}
      aria-label={t('friends.saveFile')}
    >
      <Download size={13} />
    </button>
  )

  if (kind === 'file' || failed) {
    return (
      <span className={styles.fileChip}>
        <FileText size={16} />
        <span className={styles.fileMeta}>
          <strong>{file.name}</strong>
          <span>{bytes(file.size)}</span>
        </span>
        {saveButton}
      </span>
    )
  }

  if (!url) {
    return <span className={styles.attachmentLoading}>{t('friends.loadingFile')}</span>
  }

  return (
    <span className={styles.attachment}>
      {kind === 'image' ? (
        <button type="button" className={styles.imageThumb} onClick={() => setZoom(true)}>
          <img src={url} alt={file.name} />
        </button>
      ) : kind === 'audio' ? (
        <audio className={styles.audio} controls src={url} preload="metadata" />
      ) : (
        <video className={styles.video} controls src={url} preload="metadata" />
      )}
      {saveButton}
      {zoom ? (
        <div
          className={styles.lightbox}
          role="dialog"
          aria-label={file.name}
          onClick={() => setZoom(false)}
        >
          <img src={url} alt={file.name} />
        </div>
      ) : null}
    </span>
  )
}

type RankRow = {
  login: string
  user: FriendUser
  week: number | null
  me: boolean
  online: boolean
}

/** This week's tokens, the person and every friend who shares them, biggest first. */
function Ranking({ onPick }: { onPick: (login: string) => void }) {
  const t = useT()
  const me = useFriendsStore((s) => s.me)
  const myTokens = useFriendsStore((s) => s.myTokens)
  const shareTokens = useProjectsStore((s) => s.preferences.friendsSharing.shareTokens)
  const friendsMap = useFriendsStore((s) => s.friends)

  const rows = useMemo(() => {
    const list: RankRow[] = Object.values(friendsMap).map((friend) => {
      const tokens = (friend.online ? friend.presence : friend.lastPresence)?.tokens
      return {
        login: friend.login,
        user: friend,
        week: typeof tokens?.week === 'number' ? tokens.week : null,
        me: false,
        online: friend.online,
      }
    })
    if (me) {
      list.push({
        login: me.login,
        user: me,
        week: shareTokens && myTokens ? myTokens.week : null,
        me: true,
        online: true,
      })
    }
    return list.sort(
      (a, b) => (b.week ?? -1) - (a.week ?? -1) || a.user.login.localeCompare(b.user.login),
    )
  }, [friendsMap, me, myTokens, shareTokens])

  const top = Math.max(1, ...rows.map((row) => row.week ?? 0))
  let place = 0

  return (
    <div className={styles.overview}>
      <h3 className={styles.centerTitle}>{t('friends.ranking.title')}</h3>
      <p className={styles.muted}>{t('friends.ranking.body')}</p>
      <ol className={styles.ranking}>
        {rows.map((row) => {
          if (row.week !== null) place += 1
          return (
            <li key={row.login}>
              <button
                type="button"
                className={styles.rankRow}
                data-me={row.me || undefined}
                disabled={row.me}
                onClick={() => onPick(row.login)}
              >
                <span className={styles.rankPlace}>{row.week !== null ? place : '–'}</span>
                <Avatar user={row.user} size={24} />
                <span className={styles.rankBody}>
                  <span className={styles.rankName}>
                    <strong>
                      {row.me ? t('friends.ranking.you') : row.user.name || row.login}
                    </strong>
                    <span>
                      {row.week !== null ? compact(row.week) : t('friends.ranking.noData')}
                    </span>
                  </span>
                  {row.week !== null ? (
                    <span className={styles.rankBar}>
                      <span style={{ width: `${(row.week / top) * 100}%` }} />
                    </span>
                  ) : null}
                </span>
              </button>
            </li>
          )
        })}
      </ol>
    </div>
  )
}

function SharingSettings() {
  const t = useT()
  const projects = useProjectsStore((s) => s.projects)
  const sharing = useProjectsStore((s) => s.preferences.friendsSharing)
  const setPreferences = useProjectsStore((s) => s.setPreferences)
  const update = (patch: Partial<typeof sharing>) =>
    setPreferences({ friendsSharing: { ...sharing, ...patch } })
  const shared = new Set(sharing.sharedProjectIds)

  return (
    <div className={styles.sharing}>
      <h3 className={styles.centerTitle}>{t('friends.sharingTitle')}</h3>
      <p className={styles.muted}>{t('friends.sharingBody')}</p>
      <label className={styles.toggle}>
        <input
          type="checkbox"
          checked={sharing.shareOnline}
          onChange={(event) => update({ shareOnline: event.target.checked })}
        />
        <span>{t('friends.shareOnline')}</span>
      </label>
      <label className={styles.toggle}>
        <input
          type="checkbox"
          checked={sharing.shareTokens}
          disabled={!sharing.shareOnline}
          onChange={(event) => update({ shareTokens: event.target.checked })}
        />
        <span>{t('friends.shareTokens')}</span>
      </label>
      <label className={styles.toggle}>
        <input
          type="checkbox"
          checked={sharing.shareListening}
          disabled={!sharing.shareOnline}
          onChange={(event) => update({ shareListening: event.target.checked })}
        />
        <span>{t('friends.shareListening')}</span>
      </label>

      <h4 className={styles.groupTitle}>{t('friends.notifyTitle')}</h4>
      <label className={styles.toggle}>
        <input
          type="checkbox"
          checked={sharing.notifyMessages}
          onChange={(event) => update({ notifyMessages: event.target.checked })}
        />
        <span>{t('friends.notifyMessages')}</span>
      </label>
      <label className={styles.toggle}>
        <input
          type="checkbox"
          checked={sharing.notifyOnline}
          onChange={(event) => update({ notifyOnline: event.target.checked })}
        />
        <span>{t('friends.notifyOnline')}</span>
      </label>

      <h4 className={styles.groupTitle}>{t('friends.shareProjects')}</h4>
      <label className={styles.toggle}>
        <input
          type="checkbox"
          checked={sharing.shareAllProjects}
          disabled={!sharing.shareOnline}
          onChange={(event) => update({ shareAllProjects: event.target.checked })}
        />
        <span>{t('friends.shareAllProjects')}</span>
      </label>
      <div className={styles.projectChecks}>
        {projects.map((project) => (
          <label key={project.id} className={styles.toggle}>
            <input
              type="checkbox"
              checked={sharing.shareAllProjects || shared.has(project.id)}
              disabled={!sharing.shareOnline || sharing.shareAllProjects}
              onChange={(event) => {
                const ids = new Set(sharing.sharedProjectIds)
                if (event.target.checked) ids.add(project.id)
                else ids.delete(project.id)
                update({ sharedProjectIds: [...ids] })
              }}
            />
            <span>{project.name}</span>
          </label>
        ))}
      </div>
      <p className={styles.muted}>{t('friends.privacyNever')}</p>
    </div>
  )
}

const STATUS_DURATIONS = [
  { key: 'none', ms: null },
  { key: 'h1', ms: 3_600_000 },
  { key: 'h4', ms: 4 * 3_600_000 },
  { key: 'today', ms: -1 },
] as const

function statusUntil(choice: (typeof STATUS_DURATIONS)[number]['ms']): number | null {
  if (choice === null) return null
  if (choice === -1) {
    const end = new Date()
    end.setHours(23, 59, 59, 0)
    return end.getTime()
  }
  return Date.now() + choice
}

/** The line friends see under the name, with how long it stays. */
function StatusEditor() {
  const t = useT()
  const sharing = useProjectsStore((s) => s.preferences.friendsSharing)
  const setPreferences = useProjectsStore((s) => s.setPreferences)
  const current = activeStatus({
    statusText: sharing.statusText,
    statusUntil: sharing.statusUntil ?? undefined,
  })
  const [draft, setDraft] = useState(current ?? '')
  const [duration, setDuration] = useState<(typeof STATUS_DURATIONS)[number]['key']>('none')

  const save = (event: FormEvent) => {
    event.preventDefault()
    const choice = STATUS_DURATIONS.find((d) => d.key === duration)?.ms ?? null
    setPreferences({
      friendsSharing: {
        ...sharing,
        statusText: draft.trim().slice(0, 80),
        statusUntil: draft.trim() ? statusUntil(choice) : null,
      },
    })
  }

  const clear = () => {
    setDraft('')
    setPreferences({ friendsSharing: { ...sharing, statusText: '', statusUntil: null } })
  }

  return (
    <form className={styles.statusEditor} onSubmit={save}>
      <span className={styles.groupTitle}>{t('friends.status.title')}</span>
      <div className={styles.row}>
        <input
          className={controls.input}
          value={draft}
          maxLength={80}
          placeholder={t('friends.status.placeholder')}
          onChange={(event) => setDraft(event.target.value)}
        />
        <select
          className={controls.input}
          value={duration}
          onChange={(event) =>
            setDuration(event.target.value as (typeof STATUS_DURATIONS)[number]['key'])
          }
          aria-label={t('friends.status.duration')}
        >
          {STATUS_DURATIONS.map((d) => (
            <option key={d.key} value={d.key}>
              {t(`friends.status.for.${d.key}` as Parameters<TFunction>[0])}
            </option>
          ))}
        </select>
        <button type="submit" className={`${controls.btn} ${controls.btnSm}`}>
          {t('friends.status.save')}
        </button>
        {current ? (
          <button
            type="button"
            className={controls.iconBtnSm}
            onClick={clear}
            title={t('friends.status.clear')}
            aria-label={t('friends.status.clear')}
          >
            <X size={14} />
          </button>
        ) : null}
      </div>
      {current && sharing.statusUntil ? (
        <span className={styles.muted}>
          {t('friends.status.until', { when: time(sharing.statusUntil) })}
        </span>
      ) : null}
    </form>
  )
}

/** What the person shares about themselves, shown until they pick a friend. */
function MyOverview({ onOpenSharing }: { onOpenSharing: () => void }) {
  const t = useT()
  const sharing = useProjectsStore((s) => s.preferences.friendsSharing)
  const friendCount = useFriendsStore((s) => Object.keys(s.friends).length)
  const summary = useFriendsStore((s) => s.myTokens)
  const sharesNoProject =
    sharing.shareOnline && !sharing.shareAllProjects && sharing.sharedProjectIds.length === 0

  return (
    <div className={styles.overview}>
      <h3 className={styles.centerTitle}>{t('friends.youTitle')}</h3>
      <StatusEditor />
      {summary ? (
        <TokenStats tokens={summary} />
      ) : (
        <p className={styles.muted}>{t('friends.tokensLoading')}</p>
      )}
      <p className={styles.muted}>{t('friends.tokensSince')}</p>

      {!sharing.shareOnline ? (
        <div className={styles.notice}>
          <span>{t('friends.noticeInvisible')}</span>
          <button
            type="button"
            className={`${controls.btn} ${controls.btnSm}`}
            onClick={onOpenSharing}
          >
            {t('friends.sharingTitle')}
          </button>
        </div>
      ) : sharesNoProject ? (
        <div className={styles.notice}>
          <span>{t('friends.noticeNoProjects')}</span>
          <button
            type="button"
            className={`${controls.btn} ${controls.btnSm}`}
            onClick={onOpenSharing}
          >
            {t('friends.chooseProjects')}
          </button>
        </div>
      ) : null}

      <p className={styles.muted}>{friendCount > 0 ? t('friends.pickOne') : t('friends.empty')}</p>
    </div>
  )
}
