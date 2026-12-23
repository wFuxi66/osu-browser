import { lazy, Suspense, useEffect, useSyncExternalStore, type ComponentType } from 'react';
import { hitsounds } from './audio/hitsounds';
import { music } from './audio/music';
import { Toasts } from './editor/ui/Toasts';
import { editor, useEditor } from './editor/store';
import { cloud } from './project/cloud';
import { cleanUpTrash } from './project/storage';
import { openMapLink, takeMapLink } from './project/deeplink';
import { skins } from './skin/skin';
import { applySkinCursor } from './skin/cursor';
import { MainMenu } from './menu/MainMenu';
import { SongSelect } from './songselect/SongSelect';
import { useBackButton } from './ui/backButton';
import { screens, useScreens } from './ui/screens';
import { OptionsPanel } from './ui/OptionsPanel';
import { PromptHost } from './ui/PromptHost';
import { VolumeControl } from './ui/VolumeControl';
import { FullscreenButton, RotateHint } from './ui/TouchChrome';

/**
 * A screen in its own script, so the menu starts without it. App loads it once the menu is up; opening it when that
 * failed (a deploy replaced the file) reloads the page into the new version, before there is anything to lose.
 * Offline, the reload waits for the connection.
 */
const loadFailed = () => {
  if (navigator.onLine) location.reload();
  else {
    editor.closeProject();
    editor.toast('The editor is not downloaded yet. It loads as soon as you are back online.', 'error');
    window.addEventListener('online', () => location.reload(), { once: true });
  }
  return new Promise<never>(() => undefined);
};
const screen = <P,>(load: () => Promise<ComponentType<P>>) =>
  lazy(() => load().then((c) => ({ default: c }), loadFailed));
const loadEditor = () => import('./editor/ui/EditorShell').then((m) => m.EditorShell);
const loadPlayer = () => import('./play/Player').then((m) => m.Player);
const EditorShell = screen(loadEditor);
const Player = screen(loadPlayer);

export function useCloud() {
  return useSyncExternalStore(
    (l) => cloud.onChange(l),
    () => (cloud.offline ? `offline:${cloud.driveConnected}` : cloud.available ? `${cloud.user?.id ?? 0}:${cloud.driveConnected}` : 'unavailable'),
  );
}

/** Stable's flow: the main menu, song select (play or edit mode), then the game or the editor. */
export function App() {
  const ed = useEditor();
  const scr = useScreens();
  useBackButton(ed.hasProject || scr.screen !== 'menu');
  // Mapping (not test play) uses osu!default when that option is on.
  const mapping = ed.hasProject && ed.session === 'edit' && ed.dialog !== 'test';
  useEffect(() => void skins.setEditorDefault(mapping && ed.prefs.editorDefaultSkin), [mapping, ed.prefs.editorDefaultSkin]);
  const cursorSize = ed.prefs.cursorSize;
  // The skin's cursor everywhere but while mapping, which keeps the system one.
  useEffect(() => {
    const apply = () => applySkinCursor(cursorSize, !mapping);
    apply();
    window.addEventListener('resize', apply);
    const off = skins.onChange(apply);
    return () => {
      window.removeEventListener('resize', apply);
      off();
    };
  }, [cursorSize, mapping]);
  useEffect(() => {
    // Back from connecting Google Drive: song select shows the result and syncs.
    if (new URLSearchParams(location.search).has('drive')) screens.select('edit');
    // Opened from an osu.ppy.sh beatmap page (userscript or bookmarklet): straight into the editor.
    const link = takeMapLink();
    void cloud.init().then(() => link && openMapLink(link));
    // Deleted maps past their 30 days (or crowding storage) go for good.
    void cleanUpTrash().catch(() => undefined);
    void skins.use(editor.prefs.skin);
    void Promise.all([loadEditor(), loadPlayer()]).catch(() => undefined);
    // The AudioContext can only start after a user gesture.
    const unlock = () => {
      hitsounds.unlock();
      if (hitsounds.ctx) music.attach(hitsounds.ctx);
    };
    window.addEventListener('pointerdown', unlock, { once: true });
    window.addEventListener('keydown', unlock, { once: true });
  }, []);

  return (
    <>
      {ed.hasProject ? (
        <Suspense>{ed.session === 'play' ? <Player mode="play" /> : <EditorShell />}</Suspense>
      ) : scr.screen === 'menu' ? (
        <MainMenu />
      ) : (
        <SongSelect key={scr.mode} mode={scr.mode} />
      )}
      <OptionsPanel />
      <Toasts />
      <PromptHost />
      <VolumeControl />
      {!ed.hasProject && scr.screen === 'menu' && <FullscreenButton />}
      <RotateHint />
    </>
  );
}
