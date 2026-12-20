import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import { diffChars } from 'diff';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import * as Y from 'yjs';

export interface RemoteSelection {
  peerId: string;
  userId: string;
  name: string;
  anchor: string;
  focus: string;
}

export interface SelectionOffsets {
  anchor: number;
  focus: number;
}

const CursorColors = ['#2563eb', '#a855f7', '#d97706', '#db2777', '#0c8c65'];

export function collaboratorColor(userId: string) {
  let hash = 0;
  for (const character of userId)
    hash = (hash * 31 + character.charCodeAt(0)) | 0;
  return CursorColors[Math.abs(hash) % CursorColors.length];
}

export function resolveSelection(
  text: Y.Text,
  selection: RemoteSelection,
): SelectionOffsets | null {
  if (!text.doc) return null;
  try {
    const resolve = (encoded: string) =>
      Y.createAbsolutePositionFromRelativePosition(
        Y.decodeRelativePosition(
          Uint8Array.from(atob(encoded), (character) =>
            character.charCodeAt(0),
          ),
        ),
        text.doc!,
      );
    const anchor = resolve(selection.anchor);
    const focus = resolve(selection.focus);
    return anchor?.type === text && focus?.type === text
      ? { anchor: anchor.index, focus: focus.index }
      : null;
  } catch {
    return null;
  }
}

// Map editor-visible text to shared Markdown coordinates, including formatting
// delimiters that are not shown in the visual editor.
function offsetMapper(from: string, to: string) {
  const changes = diffChars(from, to, { timeout: 50 });
  if (!changes) return () => null;
  return (offset: number) => {
    let input = 0;
    let output = 0;
    for (const change of changes) {
      const length = change.value.length;
      if (change.added) output += length;
      else {
        if (offset < input + length)
          return output + (change.removed ? 0 : offset - input);
        input += length;
        if (!change.removed) output += length;
      }
    }
    return output;
  };
}

interface Point {
  node: Node;
  offset: number;
}
interface Segment {
  start: number;
  end: number;
  head: Point;
  tail: Point;
  textNode?: Text;
}

// DOM text nodes retain exact browser geometry. Virtual newlines distinguish
// adjacent paragraphs, list items, table cells and empty lines.
function readEditor(root: HTMLElement) {
  const walker = document.createTreeWalker(
    root,
    NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
    {
      acceptNode(node) {
        if (node instanceof HTMLElement && node.contentEditable === 'false')
          return NodeFilter.FILTER_REJECT;
        if (
          node instanceof Text ||
          (node instanceof HTMLElement && node.tagName === 'BR')
        )
          return NodeFilter.FILTER_ACCEPT;
        return NodeFilter.FILTER_SKIP;
      },
    },
  );
  const segments: Segment[] = [];
  let visible = '';
  let previousBlock: Element | null = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const block =
      node.parentElement?.closest(
        'p,h1,h2,h3,h4,h5,h6,li,td,th,pre,blockquote',
      ) ?? root;
    if (previousBlock && previousBlock !== block) visible += '\n';
    previousBlock = block;
    const start = visible.length;
    if (node instanceof Text) {
      visible += node.data;
      segments.push({
        start,
        end: visible.length,
        head: { node, offset: 0 },
        tail: { node, offset: node.length },
        textNode: node,
      });
    } else if (node.parentNode) {
      const offset = Array.prototype.indexOf.call(
        node.parentNode.childNodes,
        node,
      );
      visible += '\n';
      segments.push({
        start,
        end: visible.length,
        head: { node: node.parentNode, offset },
        tail: { node: node.parentNode, offset: offset + 1 },
      });
    }
  }
  function pointAt(offset: number): Point {
    for (const segment of segments) {
      if (offset <= segment.end && offset >= segment.start) {
        return segment.textNode
          ? { node: segment.textNode, offset: offset - segment.start }
          : segment.head;
      }
      if (offset < segment.start) return segment.head;
    }
    return segments.at(-1)?.tail ?? { node: root, offset: 0 };
  }
  function offsetAt(node: Node, offset: number) {
    const direct = segments.find((segment) => segment.textNode === node);
    if (direct) return direct.start + offset;
    const range = document.createRange();
    range.setStart(node, offset);
    range.collapse(true);
    for (const segment of segments) {
      if (range.comparePoint(segment.head.node, segment.head.offset) >= 0)
        return segment.start;
      if (range.comparePoint(segment.tail.node, segment.tail.offset) >= 0)
        return segment.end;
    }
    return visible.length;
  }
  return { visible, pointAt, offsetAt };
}

interface Rectangle {
  left: number;
  top: number;
  width: number;
  height: number;
}
interface Marker {
  peer: RemoteSelection;
  caret: Rectangle;
  highlights: Rectangle[];
}

export default function CollaboratorCursors({
  text,
  selections,
  onSelectionChange,
}: {
  text: Y.Text;
  selections: RemoteSelection[];
  onSelectionChange: (selection: SelectionOffsets | null) => void;
}) {
  const [editor] = useLexicalComposerContext();
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const [markers, setMarkers] = useState<Marker[]>([]);
  const selectionsRef = useRef(selections);
  const refreshRef = useRef<() => void>(() => {});
  useEffect(() => editor.registerRootListener(setRoot), [editor]);
  useEffect(() => {
    if (!root || !root.parentElement) return;
    const container = root.parentElement;
    let frame = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let previous = '';
    let lastSent = 0;
    function refresh() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const projection = readEditor(root!);
        const markdown = text.toString();
        const selection = document.getSelection();
        if (
          selection?.anchorNode &&
          selection.focusNode &&
          root!.contains(selection.anchorNode) &&
          root!.contains(selection.focusNode)
        ) {
          const map = offsetMapper(projection.visible, markdown);
          const anchor = map(
            projection.offsetAt(selection.anchorNode, selection.anchorOffset),
          );
          const focus = map(
            projection.offsetAt(selection.focusNode, selection.focusOffset),
          );
          if (anchor !== null && focus !== null) {
            const next = JSON.stringify({ anchor, focus, markdown });
            if (next !== previous) {
              if (Date.now() - lastSent >= 100) {
                previous = next;
                lastSent = Date.now();
                onSelectionChange({ anchor, focus });
              } else {
                clearTimeout(timer);
                timer = setTimeout(refresh, 100);
              }
            }
          }
        }
        const map = offsetMapper(markdown, projection.visible);
        const origin = container.getBoundingClientRect();
        const relative = (rect: DOMRect): Rectangle => ({
          left: rect.left - origin.left,
          top: rect.top - origin.top,
          width: rect.width,
          height: rect.height,
        });
        const nextMarkers: Marker[] = [];
        for (const peer of selectionsRef.current) {
          const offsets = resolveSelection(text, peer);
          if (!offsets) continue;
          const anchorOffset = map(offsets.anchor);
          const focusOffset = map(offsets.focus);
          if (anchorOffset === null || focusOffset === null) continue;
          const anchor = projection.pointAt(anchorOffset);
          const focus = projection.pointAt(focusOffset);
          const range = document.createRange();
          range.setStart(focus.node, focus.offset);
          range.collapse(true);
          let rect = range.getBoundingClientRect();
          if (!rect.height) {
            // Empty paragraphs use the line box containing their break node.
            const element =
              focus.node instanceof Element
                ? focus.node
                : focus.node.parentElement;
            if (!element) continue;
            rect = element.getBoundingClientRect();
          }
          const caret = relative(rect);
          const highlights: Rectangle[] = [];
          if (anchorOffset !== focusOffset) {
            const [start, end] =
              anchorOffset < focusOffset ? [anchor, focus] : [focus, anchor];
            range.setStart(start.node, start.offset);
            range.setEnd(end.node, end.offset);
            for (const box of range.getClientRects())
              if (box.width && box.height) highlights.push(relative(box));
          }
          nextMarkers.push({ peer, caret: { ...caret, width: 2 }, highlights });
        }
        setMarkers(nextMarkers);
      });
    }
    refreshRef.current = refresh;
    document.addEventListener('selectionchange', refresh);
    window.addEventListener('resize', refresh);
    window.addEventListener('scroll', refresh, true);
    const observer = new ResizeObserver(refresh);
    observer.observe(root);
    const unregister = editor.registerUpdateListener(refresh);
    text.observe(refresh);
    refresh();
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      document.removeEventListener('selectionchange', refresh);
      window.removeEventListener('resize', refresh);
      window.removeEventListener('scroll', refresh, true);
      observer.disconnect();
      unregister();
      text.unobserve(refresh);
      refreshRef.current = () => {};
    };
  }, [editor, root, text, onSelectionChange]);
  useEffect(() => {
    selectionsRef.current = selections;
    refreshRef.current();
  }, [selections]);
  if (!root?.parentElement) return null;
  return createPortal(
    <div
      className="pointer-events-none absolute inset-0 z-10"
      aria-hidden="true"
    >
      {markers.map(({ peer, caret, highlights }) => {
        const color = collaboratorColor(peer.userId);
        return (
          <div
            key={peer.peerId}
            data-collaborator={peer.name}
            className="pointer-events-none"
          >
            {highlights.map((box, index) => (
              <div
                key={index}
                data-collaborator-selection
                className="absolute rounded-sm"
                style={{ ...box, backgroundColor: `${color}33` }}
              />
            ))}
            <div
              data-collaborator-caret
              className="absolute"
              style={{ ...caret, backgroundColor: color }}
            >
              <span
                className="absolute bottom-full left-0 max-w-40 truncate rounded-t rounded-r px-1.5 py-0.5 text-[11px] leading-4 text-white"
                style={{ backgroundColor: color }}
              >
                {peer.name}
              </span>
            </div>
          </div>
        );
      })}
    </div>,
    root.parentElement,
  );
}
