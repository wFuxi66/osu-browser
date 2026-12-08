import { editor } from '../store';
import { touchedRecently } from '../../ui/touch';

/** Touch: the menu a long press on an object opens (stage-local CSS px); TouchBar draws it. */
export const objectMenu: { current: { x: number; y: number } | null } = { current: null };

export function closeObjectMenu() {
  if (!objectMenu.current) return;
  objectMenu.current = null;
  editor.emit();
}

/**
 * Right-click on an object deletes it, like stable. On touch that right-click is a long press, too easy to make by
 * accident, so it selects the object (keeping a selection it belongs to) and opens a menu with Delete in it instead.
 */
export function rightClickObject(id: number, x: number, y: number) {
  if (!touchedRecently()) return editor.deleteObject(id);
  if (!editor.selection.has(id)) editor.select([id]);
  objectMenu.current = { x, y };
  editor.emit();
}
