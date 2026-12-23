import { editor } from '../store';
import { touchedRecently } from '../../ui/touch';

/**
 * Right-click on an object deletes it, like stable. On touch that right-click is a long press, which adds the object to
 * the selection or takes it out, as on the timeline.
 */
export function rightClickObject(id: number) {
  if (touchedRecently()) editor.toggleSelect(id);
  else editor.deleteObject(id);
}
