import { diffChars } from 'diff';
import type * as Y from 'yjs';

/** Translate local text edits to CRDT operations, keeping unrelated edits intact. */
export function updateSharedText(
  text: Y.Text,
  value: string,
  origin?: unknown,
) {
  const current = text.toString();
  if (current === value || !text.doc) return;

  const changes = diffChars(current, value, { timeout: 150 });
  text.doc.transact(() => {
    if (!changes) {
      // A large paste can exceed the diff budget. Retain the unchanged edges.
      let prefix = 0;
      while (
        prefix < current.length &&
        prefix < value.length &&
        current[prefix] === value[prefix]
      )
        prefix++;
      let suffix = 0;
      while (
        suffix < current.length - prefix &&
        suffix < value.length - prefix &&
        current[current.length - suffix - 1] ===
          value[value.length - suffix - 1]
      )
        suffix++;
      text.delete(prefix, current.length - prefix - suffix);
      text.insert(prefix, value.slice(prefix, value.length - suffix));
      return;
    }
    let offset = 0;
    for (const change of changes) {
      if (change.removed) text.delete(offset, change.value.length);
      else if (change.added) {
        text.insert(offset, change.value);
        offset += change.value.length;
      } else offset += change.value.length;
    }
  }, origin);
}
