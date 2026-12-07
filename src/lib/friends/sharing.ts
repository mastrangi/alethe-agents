import type { FriendsSharing } from '../types'

export function normalizeFriendsSharing(raw: unknown): FriendsSharing {
  const value = (raw && typeof raw === 'object' ? raw : {}) as Partial<FriendsSharing>
  const ids = Array.isArray(value.sharedProjectIds)
    ? value.sharedProjectIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
    : []
  return {
    shareOnline: value.shareOnline !== false,
    shareTokens: value.shareTokens !== false,
    sharedProjectIds: [...new Set(ids)].slice(0, 200),
  }
}
