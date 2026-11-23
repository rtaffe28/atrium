import type { Platform } from '../host/types';

/**
 * What xterm would otherwise send indistinguishably, or not at all.
 *
 * Keys first. encodePaste() and encodeDrop(), below, are the same question
 * for the clipboard and for files dropped from the desktop.
 *
 * xterm.js encodes Shift+Enter as a bare carriage return — the same byte as
 * Enter — so a program that means Shift+Enter as "new line, not submit" never
 * hears the difference. Claude Code's own `/terminal-setup` resolves this in
 * VS Code, Zed and Alacritty by binding Shift+Enter to ESC CR, the sequence a
 * terminal with Option-as-Meta sends for Option+Enter, and the sequence the
 * same xterm already sends here for Alt+Enter. Sending it for Shift+Enter is
 * what those terminals do after setup, without the setup.
 *
 * On macOS the line-editing keys are the other gap. Terminal.app, iTerm2 and
 * Ghostty send ESC b and ESC f for Option+Left and Option+Right — the Emacs
 * word-movement keys that zsh, bash, readline and Claude Code all read
 * without setup — and Ghostty also sends Ctrl+A, Ctrl+E and Ctrl+U for
 * Cmd+Left, Cmd+Right and Cmd+Backspace: start of line, end of line, and
 * delete to the start. xterm.js 6 encodes Option+Left as CSI 1;3D, which a
 * zsh with no bindkey for it echoes as `;3D`, and sends nothing at all for
 * Cmd with an arrow. The table below sends what those terminals send.
 * Ctrl+Left and Ctrl+Right stay xterm's CSI 1;5D and 1;5C: that is what every
 * terminal sends for them, programs that bind them expect it, and a shell
 * that echoes `;5D` wants the same `bindkey` it would want anywhere else.
 *
 * Returns the bytes to send instead of letting xterm encode the key, or null
 * to let xterm encode it as it normally would. Everything else — Escape above
 * all — stays with xterm; see the rule in docs/plan/active/10-keyboard.md.
 */
export function encodeKey(event: KeyboardEvent, platform: Platform): string | null {
  // Enter mid-composition confirms the IME's text; it is not a key for the
  // pty, and xterm knows how to let the composition finish.
  if (event.isComposing) return null;
  const chord = `${modifiers(event)}+${event.key}`;
  if (chord === 'Shift+Enter') return '\x1b\r';
  if (platform === 'mac') return MAC_EDITING_KEYS[chord] ?? null;
  return null;
}

/**
 * The Mac line-editing keys and the bytes Ghostty sends for them, keyed by
 * the chord with exactly that one modifier held. Shift+Option+Left is not
 * Option+Left, and stays with xterm.
 */
const MAC_EDITING_KEYS: Record<string, string> = {
  'Alt+ArrowLeft': '\x1bb',
  'Alt+ArrowRight': '\x1bf',
  'Meta+ArrowLeft': '\x01',
  'Meta+ArrowRight': '\x05',
  'Meta+Backspace': '\x15',
};

/** The modifiers held, in one fixed order, so each chord has one spelling. */
function modifiers(event: KeyboardEvent): string {
  return [
    event.ctrlKey && 'Ctrl',
    event.altKey && 'Alt',
    event.shiftKey && 'Shift',
    event.metaKey && 'Meta',
  ]
    .filter(Boolean)
    .join('+');
}

/**
 * Whether a key is the platform's copy or paste, which xterm would send to
 * the pty instead.
 *
 * On macOS these are Cmd+C and Cmd+V, which xterm does not encode, so the
 * Edit menu takes them and nothing is needed here. Everywhere else the
 * modifier is Ctrl, and xterm turns Ctrl+C and Ctrl+V into 0x03 and 0x16 and
 * cancels the key — so the menu's accelerator never runs, and nothing could
 * be copied out of a terminal or pasted into one.
 *
 * Ctrl+Shift+C and Ctrl+Shift+V are what Linux terminals and Windows
 * Terminal both use. Windows Terminal also takes the plain keys: Ctrl+V
 * pastes, and Ctrl+C copies when there is a selection and interrupts when
 * there is not. Linux keeps the plain keys for the program, as its terminals
 * do.
 *
 * Returns the action, or null to leave the key to xterm.
 */
export function clipboardKey(
  event: KeyboardEvent,
  platform: Platform,
  hasSelection: () => boolean,
): 'copy' | 'paste' | null {
  if (platform === 'mac' || !event.ctrlKey || event.altKey || event.metaKey) return null;
  const key = event.key.toLowerCase();
  if (event.shiftKey) return key === 'c' ? 'copy' : key === 'v' ? 'paste' : null;
  if (platform !== 'win') return null;
  if (key === 'v') return 'paste';
  if (key === 'c' && hasSelection()) return 'copy';
  return null;
}

/**
 * What to send for a paste xterm would drop.
 *
 * xterm pastes the clipboard's text and nothing else, so pasting an image on
 * its own — a screenshot, which has no text beside it — did nothing, with no
 * sign that anything had been tried. Claude Code takes images from the
 * clipboard itself: Ctrl+V is its image-paste key everywhere but Windows,
 * and on being sent that byte it reads the clipboard and attaches what it
 * finds. So an image with no text to paste becomes that byte, and Cmd+V on a
 * screenshot does what Ctrl+V would have. In a shell the same byte is
 * quoted-insert, which waits for a key and is harmless; the image was going
 * nowhere there either.
 *
 * Returns the bytes to send, or null to let xterm paste the text as it
 * always has — which it does whenever there is text, image or not.
 */
export function encodePaste(data: DataTransfer | null): string | null {
  if (!data || data.getData('text/plain')) return null;
  const image = Array.from(data.items, (item) => item.type).some((type) =>
    type.startsWith('image/'),
  );
  return image ? '\x16' : null;
}

/**
 * What to type for files dropped onto the terminal.
 *
 * Terminal.app and iTerm2 type a dropped file's path at the cursor, escaped
 * so the shell reads it as one word, and Claude Code's own tip — "you can
 * drag and drop image files into your terminal" — relies on exactly that: it
 * reads an image from the path it is handed. xterm.js does nothing with a
 * drop, and Electron's default for one is to navigate the window to the
 * file. So the paths are typed here, a backslash before anything a shell
 * would read as more than a character, each followed by a space so the next
 * word — or the next drop — starts clean.
 *
 * Returns the text to paste, or null when nothing was dropped that has a
 * path.
 */
export function encodeDrop(paths: string[]): string | null {
  if (paths.length === 0) return null;
  return paths.map((path) => `${escapeForShell(path)} `).join('');
}

/** A backslash before every character outside the set a shell takes as-is. */
function escapeForShell(path: string): string {
  return path.replace(/[^\p{L}\p{N}_\-./+,:@%]/gu, (c) => `\\${c}`);
}
