/**
 * A counter every write to the face data bumps: panel_faces, face_groups, cast_members, cast_member_refs, and the
 * panel / chapter deletes that cascade into them. features/cast/faceIndex.ts rebuilds a series' in-memory index
 * when it moves, so the index never serves a pool that a write has changed. One counter for every series: a write
 * anywhere rebuilds whatever is cached, which is one series at a time.
 *
 * Bumped BEFORE the write, at the top of each function: everything here is synchronous, so nothing can read in
 * between, and a write that throws costs one needless rebuild rather than a stale index.
 */
let version = 0

export function faceDataVersion(): number {
  return version
}

export function faceDataChanged(): void {
  version++
}
