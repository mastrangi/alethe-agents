import { Check, Copy, LogOut, Send, Settings2, UserMinus, UserPlus, Users, X } from 'lucide-react'
import { type FormEvent, useEffect, useMemo, useRef, useState } from 'react'

import type { Friend, FriendUser } from '../../lib/friends/types'
import { getLocale, intlLocale, type TFunction, useT } from '../../lib/i18n'
import { openInBrowser, writeClipboardText } from '../../lib/tauri'
import { type ChatThread, useFriendsStore } from '../../stores/friendsStore'
import { useProjectsStore } from '../../stores/projectsStore'
import { useUiStore } from '../../stores/uiStore'
import controls from './controls.module.css'
import styles from './FriendsModal.module.css'
import { Modal } from './Modal'

type View = { kind: 'friend'; login: string } | { kind: 'sharing' } | { kind: 'none' }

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
  return t('friends.lastSeen', {
    when: new Intl.DateTimeFormat(intlLocale(getLocale()), {
      dateStyle: 'short',
      timeStyle: 'short',
    }).format(friend.lastSeen),
  })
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
          <span className={styles.meName}>
            <strong>{me?.name || me?.login}</strong>
            <span className={styles.connection} data-state={connection}>
              {t(`friends.connection.${connection}` as Parameters<TFunction>[0])}
            </span>
          </span>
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
                  <span>{lastSeen(t, friend)}</span>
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
        ) : selected ? (
          <FriendDetail
            friend={selected}
            onRemove={() => {
              removeFriend(selected.login)
              select({ kind: 'none' })
            }}
          />
        ) : (
          <div className={styles.center}>
            <p className={styles.muted}>{t('friends.pickOne')}</p>
          </div>
        )}
      </section>
    </div>
  )
}

function FriendDetail({ friend, onRemove }: { friend: Friend; onRemove: () => void }) {
  const t = useT()
  const presence = friend.online ? friend.presence : null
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

      <div className={styles.stats}>
        {presence?.tokens ? (
          <>
            <div className={styles.stat}>
              <span>{t('friends.tokensTotal')}</span>
              <strong>{compact(presence.tokens.total)}</strong>
              <em>{usd(presence.tokens.costUsd)}</em>
            </div>
            <div className={styles.stat}>
              <span>{t('friends.tokensToday')}</span>
              <strong>{compact(presence.tokens.today)}</strong>
              <em>{usd(presence.tokens.todayCostUsd)}</em>
            </div>
            <div className={styles.stat}>
              <span>{t('friends.tokensByAgent')}</span>
              <span className={styles.byAgent}>
                {presence.tokens.byAgent.slice(0, 3).map((row) => (
                  <span key={row.agent}>
                    {row.agent} <strong>{compact(row.total)}</strong>
                  </span>
                ))}
              </span>
            </div>
          </>
        ) : (
          <p className={styles.muted}>
            {friend.online ? t('friends.tokensHidden') : t('friends.offlineNoData')}
          </p>
        )}
      </div>

      {presence?.projects && presence.projects.length > 0 ? (
        <div className={styles.projects}>
          {presence.projects.map((project) => (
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
      ) : null}

      <Chat login={friend.login} />
    </div>
  )
}

function Chat({ login }: { login: string }) {
  const t = useT()
  const me = useFriendsStore((s) => s.me)
  const thread = useFriendsStore((s) => s.chats[login.toLowerCase()] ?? EMPTY_THREAD)
  const sendChat = useFriendsStore((s) => s.sendChat)
  const loadHistory = useFriendsStore((s) => s.loadHistory)
  const [text, setText] = useState('')
  const endRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' })
  }, [thread.messages.length, thread.pending.length])

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!text.trim()) return
    sendChat(login, text)
    setText('')
  }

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
              <span className={styles.bubble}>{message.text}</span>
              <span className={styles.time}>{time(message.createdAt)}</span>
            </div>
          )
        })}
        {thread.pending.map((pending) => (
          <div
            key={pending.clientId}
            className={`${styles.message} ${styles.mine} ${styles.sending}`}
          >
            <span className={styles.bubble}>{pending.text}</span>
          </div>
        ))}
        <div ref={endRef} />
      </div>
      <form className={styles.composer} onSubmit={submit}>
        <textarea
          className={controls.input}
          value={text}
          rows={1}
          maxLength={4000}
          placeholder={t('friends.messagePlaceholder')}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              submit(event)
            }
          }}
        />
        <button
          type="submit"
          className={`${controls.btn} ${controls.btnPrimary} ${controls.btnSm}`}
          aria-label={t('friends.send')}
        >
          <Send size={13} />
        </button>
      </form>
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
      <h4 className={styles.groupTitle}>{t('friends.shareProjects')}</h4>
      <div className={styles.projectChecks}>
        {projects.map((project) => (
          <label key={project.id} className={styles.toggle}>
            <input
              type="checkbox"
              checked={shared.has(project.id)}
              disabled={!sharing.shareOnline}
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
