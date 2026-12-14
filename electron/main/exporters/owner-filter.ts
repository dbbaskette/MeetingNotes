// electron/main/exporters/owner-filter.ts
//
// Shared "is this action item mine?" logic for the task-app exporters
// (Apple Reminders, Google Tasks). Those push items into the user's
// personal to-do list, so we only ever send items assigned to *them* — not
// the whole meeting's action items. Document exporters (Markdown, Google
// Doc) are full records and don't use this.
//
// An item's owner can be a roster speaker (owner_speaker_id) OR free text
// the user typed (owner_name). We match on either so "mine" works whether
// Extract linked the roster entry or the user just typed their own name.

export interface OwnerIdentity {
  /** settings.userSpeakerId — the roster id the user picked as "You are…". */
  userSpeakerId: string | null;
  /** Display name of that roster entry, for matching free-text owners. */
  userDisplayName: string | null;
}

/** Free text is only safe to attribute to one person when the roster agrees. */
export function uniqueOwnerName(people: readonly {id:string;displayName:string}[], id:string|null, fallback:string|null=null):string|null {
  const name=(id?people.find(p=>p.id===id)?.displayName:fallback)?.trim();
  if (!name) return null;
  return people.filter(p=>p.displayName.trim().toLowerCase()===name.toLowerCase()).length>1?null:name;
}

export interface OwnedItem {
  ownerSpeakerId: string | null;
  ownerName: string | null;
}

/** True when the action item is owned by the user — by roster id, or by a
 *  free-text owner name that matches the user's display name (trim +
 *  case-insensitive). Returns false when the user hasn't identified
 *  themselves (no userSpeakerId and no userDisplayName). */
export function isMyItem(item: OwnedItem, me: OwnerIdentity): boolean {
  if (item.ownerSpeakerId) return item.ownerSpeakerId === me.userSpeakerId;
  if (
    me.userDisplayName &&
    item.ownerName &&
    item.ownerName.trim().toLowerCase() === me.userDisplayName.trim().toLowerCase()
  ) {
    return true;
  }
  return false;
}

/** True when the user has told us who they are — required for the
 *  task-app "only mine" filter to mean anything. */
export function userIsIdentified(me: OwnerIdentity): boolean {
  return Boolean(me.userSpeakerId);
}
