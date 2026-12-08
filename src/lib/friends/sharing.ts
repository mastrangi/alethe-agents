import type { FriendsSharing } from '../types'

export function normalizeFriendsSharing(raw: unknown): FriendsSharing {
  const value = (raw && typeof raw === 'object' ? raw : {}) as Partial<FriendsSharing>
  const ids = Array.isArray(value.sharedProjectIds)
    ? value.sharedProjectIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
    : []
  return {
    shareOnline: value.shareOnline !== false,
    shareTokens: value.shareTokens !== false,
    shareAllProjects: value.shareAllProjects === true,
    sharedProjectIds: [...new Set(ids)].slice(0, 200),
    statusText: typeof value.statusText === 'string' ? value.statusText.slice(0, 80) : '',
    statusUntil:
      typeof value.statusUntil === 'number' && Number.isFinite(value.statusUntil)
        ? value.statusUntil
        : null,
    notifyMessages: value.notifyMessages !== false,
    notifyOnline: value.notifyOnline !== false,
    shareListening: value.shareListening !== false,
  }
}
