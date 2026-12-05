import { useRef } from 'react'
import { createPortal } from 'react-dom'
import { Button } from '@/components/ui/button'
import { SAVE_BAR_SLOT, useSlot } from '@/components/admin/page-header'

/**
 * The one Save for an editor page: while the form has changes it is a bar in the middle of the admin's top bar (so the
 * page below does not move), and it is gone otherwise.
 * Inside a <form> it submits it; pass `onSave` for an editor that isn't a form.
 */
export function UnsavedBar({
  dirty,
  saving,
  onDiscard,
  onSave,
  capture,
  message = 'Unsaved changes',
  saveLabel = 'Save',
  savingLabel = 'Saving…',
  saveDisabled,
}: {
  dirty: boolean
  saving: boolean
  onDiscard: () => void
  onSave?: () => void
  /** PostHog capture name for the Save click */
  capture?: string
  /** Texts for a page that creates something ("New order", "Create order", "Creating…") */
  message?: string
  saveLabel?: string
  savingLabel?: string
  /** The page can't be saved yet (something is missing) */
  saveDisabled?: boolean
}) {
  const slot = useSlot(SAVE_BAR_SLOT)
  // Stays where the bar is written (inside the form): the bar is drawn in the top bar, outside the form, so it finds
  // the form to submit from here
  const anchor = useRef<HTMLSpanElement>(null)

  return (
    <>
      <span ref={anchor} hidden />
      {dirty &&
        slot &&
        createPortal(
          <div className="pointer-events-auto flex items-center gap-2 rounded-xl bg-card py-1 pr-1 pl-4 shadow-flyout ring-1 ring-foreground/10">
            <span className="text-sm font-medium max-sm:hidden">{message}</span>
            <Button
              type="button"
              variant="ghost"
              size="sm"

              disabled={saving}
              onClick={onDiscard}
            >
              Discard
            </Button>
            <Button
              data-ph-capture={capture}
              type="button"
              size="sm"

              disabled={saving || saveDisabled}
              onClick={onSave ?? (() => anchor.current?.closest('form')?.requestSubmit())}
            >
              {saving ? savingLabel : saveLabel}
            </Button>
          </div>,
          slot,
        )}
    </>
  )
}
