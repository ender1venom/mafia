import type { Mention, Profile } from './types'

type Participant = Pick<Profile, 'id' | 'name'>

// Match complete names, including spaces and punctuation. Keep the original
// UTF-16 offsets and player IDs so a later rename can't retarget old messages.
export function findMentions(text: string, players: Participant[]): Mention[] {
  if (!text.includes('@')) return []
  const names = players.slice().sort((a,b) => b.name.length - a.name.length).map(p => ({
    id: p.id,
    pattern: new RegExp('^' + p.name.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&') + '(?![\\p{L}\\p{N}\\p{M}_])', 'iu')
  }))
  const mentions: Mention[] = []
  for (const prefix of text.matchAll(/(^|[^\p{L}\p{N}\p{M}_@])@/gu)) {
    const start = prefix.index + prefix[1].length
    if (start < (mentions.at(-1)?.end ?? 0)) continue
    const tail = text.slice(start + 1)
    for (const {id, pattern} of names) {
      const match = pattern.exec(tail)
      if (!match) continue
      mentions.push({id, start, end: start + 1 + match[0].length})
      break
    }
    // Keep even the longest reconnect snapshots small enough for the relay.
    if (mentions.length === 16) break
  }
  return mentions
}
