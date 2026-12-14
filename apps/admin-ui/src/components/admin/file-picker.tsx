// "Choose from library": the shop's uploaded images, newest first. Picking one hands its file to the caller.
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { thumbnailUrl } from '@/lib/image-url'
import { orpc } from '@/lib/orpc'

const PAGE = 24

export type PickedFile = { url: string; alt: string | null; storage: string }

export function FilePickerDialog({
  open,
  onOpenChange,
  onPick,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onPick: (file: PickedFile) => void
}) {
  const [page, setPage] = useState(0)
  const { data, error, isPending } = useQuery({
    ...orpc.admin.files.list.queryOptions({ input: { limit: PAGE, offset: page * PAGE } }),
    enabled: open,
  })
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE)) : 1

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Choose an image</DialogTitle>
          <DialogDescription>Images uploaded to this shop, newest first.</DialogDescription>
        </DialogHeader>
        {error ? (
          <p className="text-sm text-destructive">{error.message}</p>
        ) : isPending ? (
          <div className="grid grid-cols-4 gap-2">
            {Array.from({ length: 8 }, (_, i) => (
              <Skeleton key={i} className="aspect-square" />
            ))}
          </div>
        ) : data.items.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">No uploaded images yet.</p>
        ) : (
          <div className="grid max-h-[60vh] grid-cols-3 gap-2 overflow-y-auto sm:grid-cols-4">
            {data.items.map((file) => (
              <button
                key={file.id}
                type="button"
                title={file.filename}
                className="aspect-square overflow-hidden rounded-md border bg-muted outline-none hover:ring-2 hover:ring-primary focus-visible:ring-2 focus-visible:ring-primary"
                onClick={() => {
                  onPick(file)
                  onOpenChange(false)
                }}
              >
                <img
                  src={thumbnailUrl(file)}
                  alt={file.alt ?? file.filename}
                  loading="lazy"
                  className="h-full w-full object-cover"
                />
              </button>
            ))}
          </div>
        )}
        {pages > 1 && (
          <div className="flex items-center justify-between text-sm text-muted-foreground">
            <Button type="button" variant="outline" size="sm" disabled={page === 0} onClick={() => setPage(page - 1)}>
              Previous
            </Button>
            <span>
              Page {page + 1} of {pages}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={page + 1 >= pages}
              onClick={() => setPage(page + 1)}
            >
              Next
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
