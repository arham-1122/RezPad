import { useEffect, type RefObject } from 'react'

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])'
].join(', ')

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => !el.hasAttribute('disabled') && el.getAttribute('aria-hidden') !== 'true'
  )
}

/**
 * Traps keyboard Tab focus inside an open modal dialog and restores focus to the
 * triggering element when the dialog closes or unmounts.
 */
export function useDialogFocusTrap(
  isOpen: boolean,
  dialogRef: RefObject<HTMLElement | null>,
  options?: {
    initialFocusRef?: RefObject<HTMLElement | null>
    paused?: boolean
  }
): void {
  const initialFocusRef = options?.initialFocusRef
  const paused = options?.paused ?? false

  useEffect(() => {
    if (!isOpen || paused) return

    const previousFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    const container = dialogRef.current

    if (!container) return

    const focusInitial = (): void => {
      const explicitTarget = initialFocusRef?.current
      if (explicitTarget && container.contains(explicitTarget)) {
        explicitTarget.focus()
        return
      }

      if (!container.contains(document.activeElement)) {
        const focusables = getFocusableElements(container)
        if (focusables.length > 0) {
          focusables[0].focus()
        } else {
          container.focus()
        }
      }
    }

    const frameId = window.requestAnimationFrame(focusInitial)

    const handleKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Tab') return

      const currentContainer = dialogRef.current
      if (!currentContainer) return

      const focusables = getFocusableElements(currentContainer)
      if (focusables.length === 0) {
        e.preventDefault()
        currentContainer.focus()
        return
      }

      const first = focusables[0]
      const last = focusables[focusables.length - 1]
      const active = document.activeElement

      if (e.shiftKey) {
        if (!currentContainer.contains(active) || active === first) {
          e.preventDefault()
          last.focus()
        }
      } else if (!currentContainer.contains(active) || active === last) {
        e.preventDefault()
        first.focus()
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.cancelAnimationFrame(frameId)
      window.removeEventListener('keydown', handleKeyDown)
      if (previousFocused && document.contains(previousFocused)) {
        previousFocused.focus()
      }
    }
  }, [isOpen, paused, dialogRef, initialFocusRef])
}

