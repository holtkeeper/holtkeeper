/** What a card in the editor stands for: an include or block line, or a suggestion. */
export type HostSpec = { kind: 'directive'; raw: string } | { kind: 'suggestion'; id: string }

/** A mounted card: its DOM node inside the editor, a stable key for React and what it shows. */
interface Host {
  key: number
  element: HTMLElement
  spec: HostSpec
}

/**
 * The DOM nodes the editor's card widgets create, so React can render the cards into them as
 * portals and keep the app's context. Widgets add their node when CodeMirror draws them and remove
 * it when CodeMirror drops them.
 */
export interface WidgetHosts {
  add: (element: HTMLElement, spec: HostSpec) => void
  remove: (element: HTMLElement) => void
  subscribe: (listener: () => void) => () => void
  snapshot: () => readonly Host[]
}

/** An empty set of hosts. */
export function createWidgetHosts(): WidgetHosts {
  let next = 1
  let hosts: readonly Host[] = []
  const listeners = new Set<() => void>()
  const emit = () => {
    for (const listener of listeners) listener()
  }
  return {
    add: (element, spec) => {
      hosts = [...hosts.filter((host) => host.element !== element), { key: next++, element, spec }]
      emit()
    },
    remove: (element) => {
      const kept = hosts.filter((host) => host.element !== element)
      if (kept.length === hosts.length) return
      hosts = kept
      emit()
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    snapshot: () => hosts,
  }
}
